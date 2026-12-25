// 加权积分限流的单测：内存后端 + mock 的 Upstash Redis REST 两条路径都跑通，
// 再加上入口级验证（无效 JSON / 无效凭证 / 纯格式追问不扣分、审批恢复不重复扣分、超限 429）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'

process.env.ZHIPU_API_KEY = 'zhipu-quota-test-key-000000000000000'
process.env.ZHIPU_BASE_URL = 'https://zhipu.test'
process.env.DEEPSEEK_API_KEY = ''
process.env.DEEPSEEK_BASE_URL = ''
process.env.MODEL_SWITCH_PASSWORD = '483927'
process.env.MODEL_SWITCH_SECRET = 'test-secret-for-quota-store-tests-0123456789'
delete process.env.VERCEL_ENV
delete process.env.DATABASE_URL
delete process.env.UPSTASH_REDIS_REST_URL
delete process.env.UPSTASH_REDIS_REST_TOKEN

const {
  DEFAULT_QUOTA_LIMITS,
  QUOTA_MODE,
  buildSubjectCookie,
  createMemoryBackend,
  createQuotaStore,
  createRedisBackend,
  nextShanghaiMidnight,
  parseCookies,
  resolveQuotaSubject,
  resolveRoundQuota,
  setQuotaStoreForTests,
  resetQuotaStoreForTests,
  shanghaiDayKey,
  signSubjectId,
  verifySubjectId,
} = await import('./quota-store.mjs')
const { issueModelToken } = await import('./model-access.mjs')
const { handleChat, handleChatResume } = await import('./index.mjs')

const SECRET = process.env.MODEL_SWITCH_SECRET
const FULL_TOKEN = issueModelToken({ secret: SECRET, ttlMs: 60 * 60 * 1000 })
const DEMO_TOKEN = issueModelToken({ secret: SECRET, ttlMs: 60 * 60 * 1000, scope: 'demo' })

const LIMITS = {
  demo: { dailyPoints: 10, burstPerMin: 10 },
  full: { dailyPoints: 200, burstPerMin: 30 },
}

function newStore(options = {}) {
  const now = options.now ?? Date.now
  return createQuotaStore({
    // 注入 now 时后端也要用同一个时钟：短窗窗口与跨天判定必须看同一个时间。
    backend: options.backend ?? createMemoryBackend({ now }),
    limits: options.limits ?? LIMITS,
    now,
    logger: options.logger ?? { warn() {}, error() {} },
  })
}

// ---- 假 Upstash Redis ----------------------------------------------------
function createFakeRedis() {
  const data = new Map()
  const purge = key => {
    const record = data.get(key)
    if (!record) return null
    if (record.expiresAt && record.expiresAt <= Date.now()) {
      data.delete(key)
      return null
    }
    return record
  }
  const run = (command, args) => {
    const name = String(command).toUpperCase()
    const key = args[0]
    if (name === 'GET') {
      const record = purge(key)
      return record ? record.value : null
    }
    if (name === 'SET') {
      data.set(key, { value: String(args[1]), expiresAt: args[2] ? Date.now() + Number(args[2]) * 1000 : 0 })
      return 'OK'
    }
    if (name === 'INCR' || name === 'INCRBY' || name === 'DECRBY') {
      const record = purge(key)
      const base = record ? Number(record.value) : 0
      const delta = name === 'INCR' ? 1 : Number(args[1])
      const value = name === 'DECRBY' ? base - delta : base + delta
      data.set(key, { value: String(value), expiresAt: record?.expiresAt ?? 0 })
      return value
    }
    if (name === 'EXPIRE') {
      const record = purge(key)
      if (!record) return 0
      record.expiresAt = Date.now() + Number(args[1]) * 1000
      return 1
    }
    if (name === 'TTL') {
      const record = purge(key)
      if (!record) return -2
      if (!record.expiresAt) return -1
      return Math.max(0, Math.ceil((record.expiresAt - Date.now()) / 1000))
    }
    throw new Error(`fake redis: 不支持的命令 ${command}`)
  }
  return { data, run }
}

// 真实 Upstash REST 协议：
// ・/pipeline 的请求体是二维数组 [["GET","key"],["INCR","key",1]]；
// ・/pipeline 的响应是对象数组 [{"result":...},{"error":...}]；
// ・单条命令走路径式 /<command>/<arg...>，响应是 {"result":...}。
function createRedisFetch(redis, { fail = false } = {}) {
  const calls = []
  const fetchImpl = async (input, init) => {
    if (fail) throw new Error('redis 连接失败')
    const url = new URL(String(input))
    const segments = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
    const command = segments[0]
    if (command === 'pipeline') {
      const commands = JSON.parse(init.body)
      calls.push({ type: 'pipeline', body: commands })
      const results = commands.map(args => {
        const [name, ...rest] = args
        try {
          return { result: redis.run(name, rest) }
        } catch (error) {
          return { error: String(error?.message ?? error) }
        }
      })
      return Response.json(results)
    }
    calls.push({ type: 'command', command, args: segments.slice(1) })
    return Response.json({ result: redis.run(command, segments.slice(1)) })
  }
  fetchImpl.calls = calls
  return fetchImpl
}

// ---- 入口用的假请求 / 假响应 --------------------------------------------
function fakeReq(body, headers = {}) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body)
  const req = Readable.from([Buffer.from(raw)])
  req.headers = headers
  req.socket = { remoteAddress: '10.0.0.9' }
  return req
}

function fakeRes() {
  const res = new EventEmitter()
  res.statusCode = 200
  res.headersSent = false
  res.headers = {}
  res.chunks = []
  res.setHeader = (name, value) => { res.headers[name] = value; return res }
  res.writeHead = (status, headers = {}) => {
    res.statusCode = status
    res.headers = { ...res.headers, ...headers }
    res.headersSent = true
    return res
  }
  res.write = chunk => { res.chunks.push(String(chunk)); return true }
  res.end = chunk => { if (chunk) res.chunks.push(String(chunk)); res.ended = true; return res }
  res.raw = () => res.chunks.join('')
  res.json = () => JSON.parse(res.raw())
  return res
}

const sseLine = obj => `data: ${JSON.stringify(obj)}\n\n`
function streamResponse(text) {
  return new Response(sseLine({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n')
}

function installModelFetch() {
  const original = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    const body = init?.body ? JSON.parse(init.body) : {}
    if (url.pathname.endsWith('/chat/completions')) {
      if (body.stream === true) return streamResponse('好的')
      return Response.json({ choices: [{ message: { content: JSON.stringify({ questions: [] }) }, finish_reason: 'stop' }] })
    }
    return new Response('')
  }
  return () => { globalThis.fetch = original }
}

// 记录每次配额判定，便于断言「这一轮扣了多少分」。
function spyStore(options = {}) {
  const inner = newStore(options)
  const calls = []
  return {
    calls,
    store: {
      name: 'spy',
      async consume(args) { calls.push(args); return inner.consume(args) },
      async peek(args) { return inner.peek(args) },
    },
  }
}

// ---- 单价与时间边界 ------------------------------------------------------
test('一轮对话的积分单价：普通问答 1 分、调研报告 5 分、工作台 5 分、纯格式追问 0 分', () => {
  assert.equal(resolveRoundQuota({}).points, 1)
  assert.equal(resolveRoundQuota({ reportRound: true }).points, 5)
  assert.equal(resolveRoundQuota({ workbenchRound: true }).points, 5)
  assert.equal(resolveRoundQuota({ formatQuestionOnly: true }).points, 0)
})

test('每日积分按 Asia/Shanghai 自然日重置：日期键与下一个 00:00 都按北京时间', () => {
  const late = Date.parse('2026-12-24T15:59:00+08:00') // 北京时间 23:59
  assert.equal(shanghaiDayKey(late), '2026-12-24')
  assert.equal(new Date(nextShanghaiMidnight(late)).toISOString(), '2026-12-24T16:00:00.000Z')
  const early = Date.parse('2026-12-25T00:00:01+08:00')
  assert.equal(shanghaiDayKey(early), '2026-12-25')
})

// ---- 内存后端 ------------------------------------------------------------
test('普通问答扣 1 分、调研报告与工作台各扣 5 分', async () => {
  const store = newStore()
  const chat = await store.consume({ subject: 'uid:a', mode: QUOTA_MODE.FULL, points: 1 })
  assert.equal(chat.ok, true)
  assert.equal(chat.charged, true)
  assert.equal(chat.remainingPoints, 199)

  const report = await store.consume({ subject: 'uid:a', mode: QUOTA_MODE.FULL, points: 5 })
  assert.equal(report.remainingPoints, 194)

  const workbench = await store.consume({ subject: 'uid:a', mode: QUOTA_MODE.FULL, points: 5 })
  assert.equal(workbench.remainingPoints, 189)

  const peeked = await store.peek({ subject: 'uid:a', mode: QUOTA_MODE.FULL })
  assert.equal(peeked.used, 11)
  assert.equal(peeked.dailyLimit, 200)
})

test('默认额度：演示模式每天 50 分，正式模式每天 200 分', () => {
  assert.equal(DEFAULT_QUOTA_LIMITS.demo.dailyPoints, 50)
  assert.equal(DEFAULT_QUOTA_LIMITS.full.dailyPoints, 200)
})

test('演示模式 10 分上限、正式模式 200 分上限，且两个命名空间互不挤占', async () => {
  const store = newStore()
  for (let i = 0; i < 10; i += 1) {
    const result = await store.consume({ subject: 'uid:demo', mode: QUOTA_MODE.DEMO, points: 1 })
    assert.equal(result.ok, true)
  }
  const blocked = await store.consume({ subject: 'uid:demo', mode: QUOTA_MODE.DEMO, points: 1 })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.reason, 'daily')
  assert.equal(blocked.remainingPoints, 0)
  assert.equal(blocked.dailyLimit, 10)
  assert.match(blocked.error, /今日积分已用完/)
  assert.match(blocked.error, /00:00/)

  // 同一个主体在正式模式下的额度一点没被演示模式吃掉
  const full = await store.consume({ subject: 'uid:demo', mode: QUOTA_MODE.FULL, points: 1 })
  assert.equal(full.ok, true)
  assert.equal(full.remainingPoints, 199)

  // 正式模式也有自己的 200 分上限（这里把短窗放宽，只验每日积分这一层）
  const store2 = newStore({ limits: { demo: LIMITS.demo, full: { dailyPoints: 200, burstPerMin: 1000 } } })
  for (let i = 0; i < 200; i += 1) {
    const result = await store2.consume({ subject: 'uid:full', mode: QUOTA_MODE.FULL, points: 1 })
    assert.equal(result.ok, true)
  }
  const fullBlocked = await store2.consume({ subject: 'uid:full', mode: QUOTA_MODE.FULL, points: 1 })
  assert.equal(fullBlocked.ok, false)
  assert.equal(fullBlocked.reason, 'daily')
  assert.equal(fullBlocked.dailyLimit, 200)
})

test('跨天重置：北京时间第二天 00:00 之后额度恢复', async () => {
  let clock = Date.parse('2026-12-24T15:59:00+08:00')
  const store = newStore({ now: () => clock })
  for (let i = 0; i < 10; i += 1) {
    await store.consume({ subject: 'uid:a', mode: QUOTA_MODE.DEMO, points: 1 })
  }
  const blocked = await store.consume({ subject: 'uid:a', mode: QUOTA_MODE.DEMO, points: 1 })
  assert.equal(blocked.ok, false)

  clock = Date.parse('2026-12-25T00:00:01+08:00')
  const fresh = await store.consume({ subject: 'uid:a', mode: QUOTA_MODE.DEMO, points: 1 })
  assert.equal(fresh.ok, true)
  assert.equal(fresh.remainingPoints, 9)
  assert.equal(fresh.resetAt, '2026-12-25T16:00:00.000Z')
})

test('同一 IP 下两个不同主体（不同 uid）互不挤占短窗与日积分', async () => {
  const store = newStore({ limits: { demo: { dailyPoints: 3, burstPerMin: 2 }, full: { dailyPoints: 200, burstPerMin: 30 } } })
  // 同一个出口 IP（公司 Wi-Fi / NAT），两个不同的签名匿名 ID
  const subjectA = resolveQuotaSubject(fakeReq({}, { cookie: `bc_uid=${signSubjectId('alice', SECRET)}`, 'x-forwarded-for': '203.0.113.7' }), { secret: SECRET })
  const subjectB = resolveQuotaSubject(fakeReq({}, { cookie: `bc_uid=${signSubjectId('bob', SECRET)}`, 'x-forwarded-for': '203.0.113.7' }), { secret: SECRET })
  assert.equal(subjectA.key, 'uid:alice')
  assert.equal(subjectB.key, 'uid:bob')

  // A 用满自己的短窗
  assert.equal((await store.consume({ subject: subjectA.key, mode: QUOTA_MODE.DEMO, points: 1 })).ok, true)
  assert.equal((await store.consume({ subject: subjectA.key, mode: QUOTA_MODE.DEMO, points: 1 })).ok, true)
  const aBlocked = await store.consume({ subject: subjectA.key, mode: QUOTA_MODE.DEMO, points: 1 })
  assert.equal(aBlocked.ok, false)
  assert.equal(aBlocked.reason, 'burst')

  // B（另一个 uid）完全不受影响：短窗和日积分都是自己的
  const b = await store.consume({ subject: subjectB.key, mode: QUOTA_MODE.DEMO, points: 1 })
  assert.equal(b.ok, true)
  assert.equal(b.remainingPoints, 2)
})

test('短窗超限返回 burst 原因与中文提示，并带得上 Retry-After', async () => {
  const store = newStore({ limits: { demo: { dailyPoints: 100, burstPerMin: 2 }, full: { dailyPoints: 200, burstPerMin: 30 } } })
  await store.consume({ subject: 'uid:a', mode: QUOTA_MODE.DEMO, points: 1 })
  await store.consume({ subject: 'uid:a', mode: QUOTA_MODE.DEMO, points: 1 })
  const blocked = await store.consume({ subject: 'uid:a', mode: QUOTA_MODE.DEMO, points: 1 })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.reason, 'burst')
  assert.match(blocked.error, /请求太频繁/)
  assert.ok(blocked.retryAfterSec >= 1)
  // 短窗被拒不扣日积分
  const peeked = await store.peek({ subject: 'uid:a', mode: QUOTA_MODE.DEMO })
  assert.equal(peeked.used, 2)
})

test('计费主体：有效签名的 Cookie 按 uid 计数，伪造签名回退到 IP', () => {
  const cookieValue = signSubjectId('abc-123', SECRET)
  const req = fakeReq({}, { cookie: `bc_uid=${cookieValue}`, 'x-forwarded-for': '198.51.100.4' })
  const subject = resolveQuotaSubject(req, { secret: SECRET })
  assert.equal(subject.key, 'uid:abc-123')
  assert.equal(subject.issued, false)

  const forged = resolveQuotaSubject(fakeReq({}, { cookie: 'bc_uid=abc-123.forged', 'x-forwarded-for': '198.51.100.4' }), { secret: SECRET })
  assert.equal(forged.key, 'ip:198.51.100.4')
  assert.equal(forged.issued, true)
  assert.ok(forged.cookieValue)
  assert.match(buildSubjectCookie(forged.cookieValue), /HttpOnly/)
  assert.equal(verifySubjectId(forged.cookieValue, SECRET), forged.cookieValue.split('.')[0])
  assert.equal(parseCookies('a=1; bc_uid=xyz').bc_uid, 'xyz')
})

// ---- Redis（mock fetch）路径 ---------------------------------------------
test('mock 的 Upstash Redis REST 路径与内存路径行为一致', async () => {
  const redis = createFakeRedis()
  const store = newStore({
    backend: createRedisBackend({ url: 'https://fake.upstash.io', token: 'token', fetchImpl: createRedisFetch(redis) }),
  })
  const first = await store.consume({ subject: 'uid:a', mode: QUOTA_MODE.FULL, points: 1 })
  assert.equal(first.ok, true)
  assert.equal(first.remainingPoints, 199)

  const report = await store.consume({ subject: 'uid:a', mode: QUOTA_MODE.FULL, points: 5 })
  assert.equal(report.remainingPoints, 194)

  // 演示模式 10 分上限在 Redis 路径上也成立
  for (let i = 0; i < 10; i += 1) {
    await store.consume({ subject: 'uid:d', mode: QUOTA_MODE.DEMO, points: 1 })
  }
  const blocked = await store.consume({ subject: 'uid:d', mode: QUOTA_MODE.DEMO, points: 1 })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.reason, 'daily')

  // 短窗也是共享的：两次请求后第三次被挡
  const burstStore = newStore({
    backend: createRedisBackend({ url: 'https://fake.upstash.io', token: 'token', fetchImpl: createRedisFetch(redis) }),
    limits: { demo: { dailyPoints: 100, burstPerMin: 2 }, full: { dailyPoints: 200, burstPerMin: 30 } },
  })
  await burstStore.consume({ subject: 'uid:b', mode: QUOTA_MODE.DEMO, points: 1 })
  await burstStore.consume({ subject: 'uid:b', mode: QUOTA_MODE.DEMO, points: 1 })
  const burstBlocked = await burstStore.consume({ subject: 'uid:b', mode: QUOTA_MODE.DEMO, points: 1 })
  assert.equal(burstBlocked.ok, false)
  assert.equal(burstBlocked.reason, 'burst')
})

test('Redis 调不通时的兜底：演示模式回退内存并告警，正式模式放行不扣分', async () => {
  const warnings = []
  const errors = []
  const logger = { warn: message => warnings.push(message), error: message => errors.push(message) }
  const backend = createRedisBackend({ url: 'https://fake.upstash.io', token: 'token', fetchImpl: createRedisFetch(createFakeRedis(), { fail: true }) })

  const demoStore = newStore({ backend, logger })
  const demo = await demoStore.consume({ subject: 'uid:a', mode: QUOTA_MODE.DEMO, points: 1 })
  assert.equal(demo.ok, true)
  assert.equal(demo.degraded, true)
  assert.equal(demo.charged, true)
  assert.equal(warnings.length, 1)

  const fullStore = newStore({ backend, logger })
  const full = await fullStore.consume({ subject: 'uid:a', mode: QUOTA_MODE.FULL, points: 5 })
  assert.equal(full.ok, true)
  assert.equal(full.degraded, true)
  assert.equal(full.charged, false)
  assert.equal(errors.length, 1)
})

test('Upstash /pipeline 按真实 REST 格式：请求体二维数组、响应对象数组', async () => {
  const redis = createFakeRedis()
  const fetchImpl = createRedisFetch(redis)
  const store = newStore({ backend: createRedisBackend({ url: 'https://fake.upstash.io', token: 'token', fetchImpl }) })
  await store.consume({ subject: 'uid:a', mode: QUOTA_MODE.FULL, points: 1 })

  const pipelineCall = fetchImpl.calls.find(item => item.type === 'pipeline')
  assert.ok(pipelineCall, '每日积分的读写应该走 pipeline 接口')
  assert.ok(Array.isArray(pipelineCall.body))
  assert.ok(pipelineCall.body.every(entry => Array.isArray(entry) && typeof entry[0] === 'string'))
  assert.equal(pipelineCall.body[0][0], 'GET')
  assert.ok(String(pipelineCall.body[0][1]).startsWith('bc:quota:daily:full:uid:a:'))

  // 单条命令走路径式：/expire/<key>/<ttl>
  const single = fetchImpl.calls.find(item => item.type === 'command')
  assert.ok(single, '首次计数要单独设置过期时间')
  assert.equal(single.command, 'EXPIRE')
  assert.equal(single.args.length, 2)
})

test('演示模式按 IP 兜底：不同 uid 的额度都被同一个出口 IP 的总上限兜住', async () => {
  const limits = { demo: { dailyPoints: 10, burstPerMin: 100, ipDailyCapPoints: 3 }, full: { dailyPoints: 200, burstPerMin: 30 } }
  const store = newStore({ limits })
  for (const uid of ['u1', 'u2', 'u3']) {
    const result = await store.consume({ subject: `uid:${uid}`, mode: QUOTA_MODE.DEMO, points: 1, ip: '203.0.113.9' })
    assert.equal(result.ok, true)
  }
  const blocked = await store.consume({ subject: 'uid:u4', mode: QUOTA_MODE.DEMO, points: 1, ip: '203.0.113.9' })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.reason, 'daily-ip-cap')
  assert.equal(blocked.dailyLimit, 3)
  assert.match(blocked.error, /网络出口/)

  // 换个出口 IP 不受影响；正式模式也不受这条兜底影响
  const otherIp = await store.consume({ subject: 'uid:u5', mode: QUOTA_MODE.DEMO, points: 1, ip: '203.0.113.10' })
  assert.equal(otherIp.ok, true)
  const full = await store.consume({ subject: 'uid:u1', mode: QUOTA_MODE.FULL, points: 1, ip: '203.0.113.9' })
  assert.equal(full.ok, true)
})

test('生产 HTTPS 环境给匿名 Cookie 加 Secure', () => {
  assert.equal(buildSubjectCookie('abc', { secure: false }).includes('Secure'), false)
  assert.equal(buildSubjectCookie('abc', { secure: true }).includes('; Secure'), true)
  const previous = process.env.VERCEL_ENV
  process.env.VERCEL_ENV = 'production'
  try {
    assert.match(buildSubjectCookie('abc'), /; Secure/)
  } finally {
    if (previous === undefined) delete process.env.VERCEL_ENV
    else process.env.VERCEL_ENV = previous
  }
})

// ---- 入口级：什么情况不扣积分 -------------------------------------------
test('无效 JSON：返回 400 且不扣任何积分', async () => {
  const spy = spyStore()
  setQuotaStoreForTests(spy.store)
  const restore = installModelFetch()
  try {
    const res = fakeRes()
    await handleChat(fakeReq('{ 这不是 JSON'), res)
    assert.equal(res.statusCode, 400)
    assert.equal(spy.calls.length, 0)
    const peeked = await spy.store.peek({ subject: 'ip:10.0.0.9', mode: QUOTA_MODE.FULL })
    assert.equal(peeked.used, 0)
  } finally {
    restore()
    resetQuotaStoreForTests()
  }
})

test('无效凭证：返回 403 且不扣任何积分', async () => {
  const spy = spyStore()
  setQuotaStoreForTests(spy.store)
  const restore = installModelFetch()
  try {
    const res = fakeRes()
    await handleChat(fakeReq({ messages: [{ role: 'user', content: '你好' }], modelToken: 'not-a-token' }), res)
    assert.equal(res.statusCode, 403)
    assert.equal(spy.calls.length, 0)
  } finally {
    restore()
    resetQuotaStoreForTests()
  }
})

test('纯格式追问这一轮不调用模型、不扣日积分', async () => {
  const spy = spyStore()
  setQuotaStoreForTests(spy.store)
  const restore = installModelFetch()
  try {
    const res = fakeRes()
    await handleChat(fakeReq({
      messages: [{ role: 'user', content: '帮我做一份新能源汽车市场的调研报告，不要 Word' }],
      modelToken: FULL_TOKEN,
    }), res)
    assert.equal(spy.calls.length, 1)
    assert.equal(spy.calls[0].points, 0)
    const peeked = await spy.store.peek({ subject: 'ip:10.0.0.9', mode: QUOTA_MODE.FULL })
    assert.equal(peeked.used, 0)
  } finally {
    restore()
    resetQuotaStoreForTests()
  }
})

test('普通问答这一轮扣 1 分；调研报告 / 工作台按 5 分计价', async () => {
  const spy = spyStore()
  setQuotaStoreForTests(spy.store)
  const restore = installModelFetch()
  try {
    const res = fakeRes()
    await handleChat(fakeReq({ messages: [{ role: 'user', content: '你好' }], modelToken: FULL_TOKEN }), res)
    assert.equal(spy.calls.length, 1)
    assert.equal(spy.calls[0].points, 1)
    assert.equal(spy.calls[0].mode, QUOTA_MODE.FULL)
    const peeked = await spy.store.peek({ subject: 'ip:10.0.0.9', mode: QUOTA_MODE.FULL })
    assert.equal(peeked.used, 1)

    // 演示模式走的是另一套命名空间
    const demoRes = fakeRes()
    await handleChat(fakeReq({ messages: [{ role: 'user', content: '你好' }], modelToken: DEMO_TOKEN }), demoRes)
    assert.equal(spy.calls[1].mode, QUOTA_MODE.DEMO)
    const demoPeek = await spy.store.peek({ subject: 'ip:10.0.0.9', mode: QUOTA_MODE.DEMO })
    assert.equal(demoPeek.used, 1)
  } finally {
    restore()
    resetQuotaStoreForTests()
  }
})

test('审批恢复不重复扣日积分：只做短窗防抖', async () => {
  const spy = spyStore()
  setQuotaStoreForTests(spy.store)
  const restore = installModelFetch()
  try {
    const res = fakeRes()
    await handleChatResume(fakeReq({
      threadId: '11111111-2222-4333-8444-555555555555',
      approvalId: 'approval-1',
      decision: 'approve',
      modelToken: FULL_TOKEN,
    }), res)
    // 恢复入口只做防抖：points = 0 且不看日积分
    assert.equal(spy.calls.length, 1)
    assert.equal(spy.calls[0].points, 0)
    const peeked = await spy.store.peek({ subject: 'ip:10.0.0.9', mode: QUOTA_MODE.FULL })
    assert.equal(peeked.used, 0)
  } finally {
    restore()
    resetQuotaStoreForTests()
  }
})

test('额度用完返回 429：带 Retry-After 与区分清楚的中文提示', async () => {
  const spy = spyStore({ limits: { demo: { dailyPoints: 1, burstPerMin: 10 }, full: { dailyPoints: 1, burstPerMin: 10 } } })
  setQuotaStoreForTests(spy.store)
  const restore = installModelFetch()
  try {
    const first = fakeRes()
    await handleChat(fakeReq({ messages: [{ role: 'user', content: '你好' }], modelToken: FULL_TOKEN }), first)
    assert.equal(first.statusCode, 200)

    const second = fakeRes()
    await handleChat(fakeReq({ messages: [{ role: 'user', content: '再来一次' }], modelToken: FULL_TOKEN }), second)
    assert.equal(second.statusCode, 429)
    assert.ok(Number(second.headers['Retry-After']) >= 1)
    const payload = second.json()
    assert.equal(payload.code, 'QUOTA_DAILY_EXCEEDED')
    assert.match(payload.error, /今日积分已用完/)
    assert.match(payload.error, /00:00/)
    assert.equal(payload.remainingPoints, 0)
    assert.equal(payload.dailyLimit, 1)
  } finally {
    restore()
    resetQuotaStoreForTests()
  }
})

test('短窗太频繁返回 429：文案与「今日积分用完」区分开', async () => {
  const spy = spyStore({ limits: { demo: { dailyPoints: 100, burstPerMin: 1 }, full: { dailyPoints: 100, burstPerMin: 1 } } })
  setQuotaStoreForTests(spy.store)
  const restore = installModelFetch()
  try {
    const first = fakeRes()
    await handleChat(fakeReq({ messages: [{ role: 'user', content: '你好' }], modelToken: FULL_TOKEN }), first)
    assert.equal(first.statusCode, 200)

    const second = fakeRes()
    await handleChat(fakeReq({ messages: [{ role: 'user', content: '再来一次' }], modelToken: FULL_TOKEN }), second)
    assert.equal(second.statusCode, 429)
    assert.ok(Number(second.headers['Retry-After']) >= 1)
    const payload = second.json()
    assert.equal(payload.code, 'QUOTA_BURST')
    assert.match(payload.error, /请求太频繁/)
  } finally {
    restore()
    resetQuotaStoreForTests()
  }
})
