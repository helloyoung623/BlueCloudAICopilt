import test from 'node:test'
import assert from 'node:assert/strict'
import {
  issueModelToken,
  verifyModelToken,
  decodeModelToken,
  resolveChatModel,
  resolveChatModels,
  withModelFallback,
  createDemoModelAuthHandler,
  createModelAuthHandler,
  isSwitchCode,
  safeEqual,
  DEFAULT_TOKEN_TTL_MS,
  DEMO_TOKEN_TTL_MS,
} from './model-access.mjs'
import { createRateLimiter } from './guards.mjs'
import { normalizeApiKey, validateModelSwitch, DEFAULT_DEEPSEEK_BASE_URL, MODEL_SWITCH_SECRET_MIN_LENGTH } from './env.mjs'

const PASSWORD = '483927'
const SECRET = 'test-secret-9f2c4b7e1d8a6350f4c2e1b7'
const NOW = 1_700_000_000_000
const zhipuConfig = { apiKey: 'zhipu-key-xxxxxxxxxxxx', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' }
const deepseekConfig = { apiKey: 'deepseek-key-xxxxxxxxxx', baseUrl: 'https://deepseek.example.com/v1', model: 'deepseek-v4.1-flash-1017' }
const switchConfig = { password: PASSWORD, secret: SECRET }

test('isSwitchCode: 只接受 6 位字母或数字', () => {
  assert.equal(isSwitchCode('123456'), true)
  assert.equal(isSwitchCode('aB3dE9'), true)
  assert.equal(isSwitchCode('abcdef'), true)
  for (const bad of ['12345', '1234567', 'aB3dE!', '12 345', '中文密码11', '', null, undefined, 123456]) {
    assert.equal(isSwitchCode(bad), false)
  }
})

test('safeEqual: 相同通过，差一位/不同长度都不通过', () => {
  assert.equal(safeEqual('123456', '123456'), true)
  assert.equal(safeEqual('123456', '123457'), false)
  assert.equal(safeEqual('123456', '1234567'), false)
  assert.equal(safeEqual('', '123456'), false)
})

test('模型凭证：签发后可验证，过期与篡改都失效', () => {
  const token = issueModelToken({ secret: SECRET, now: NOW })
  assert.ok(token)
  assert.equal(verifyModelToken(token, { secret: SECRET, now: NOW + 1000 }), true)
  // 超过有效期（含边界）
  assert.equal(verifyModelToken(token, { secret: SECRET, now: NOW + DEFAULT_TOKEN_TTL_MS }), false)
  // 换了签名密钥
  assert.equal(verifyModelToken(token, { secret: '654321', now: NOW + 1000 }), false)
  // 篡改载荷
  const [payload, signature] = token.split('.')
  const tampered = `${payload.slice(0, -1)}x.${signature}`
  assert.equal(verifyModelToken(tampered, { secret: SECRET, now: NOW + 1000 }), false)
  // 结构不对
  for (const bad of ['', 'abc', 'a.b.c', null, undefined, 123]) {
    assert.equal(verifyModelToken(bad, { secret: SECRET, now: NOW }), false)
  }
})

test('resolveChatModel: 没有凭证一律拒绝，即使请求里点名了模型', () => {
  for (const token of [undefined, null, '', 'bogus']) {
    const result = resolveChatModel({ requested: 'deepseek', token, now: NOW, switchConfig, zhipuConfig, deepseekConfig })
    assert.ok(result.error)
    assert.equal(result.model, undefined)
  }
})

test('resolveChatModel: 凭证有效时按 requested 选模型，缺省落智谱', () => {
  const token = issueModelToken({ secret: SECRET, now: NOW })
  const options = { token, now: NOW + 10, switchConfig, zhipuConfig, deepseekConfig }

  assert.equal(resolveChatModel({ requested: 'deepseek', ...options }).model, 'deepseek')
  assert.equal(resolveChatModel({ requested: 'deepseek', ...options }).config.model, 'deepseek-v4.1-flash-1017')
  assert.equal(resolveChatModel({ requested: 'zhipu', ...options }).model, 'zhipu')
  assert.equal(resolveChatModel({ requested: undefined, ...options }).model, 'zhipu')
  // 未知模型名不允许穿透到 DeepSeek
  assert.equal(resolveChatModel({ requested: 'gpt-4', ...options }).model, 'zhipu')
})

test('resolveChatModel: 选中的模型没配 key 时明确报错，不回退到另一个', () => {
  const token = issueModelToken({ secret: SECRET, now: NOW })
  const result = resolveChatModel({
    requested: 'deepseek',
    token,
    now: NOW + 10,
    switchConfig,
    zhipuConfig,
    deepseekConfig: { ...deepseekConfig, apiKey: '' },
  })
  assert.ok(result.error.includes('DEEPSEEK_API_KEY'))
})

test('resolveChatModel: 服务端没配密码时不放行任何模型', () => {
  const token = issueModelToken({ secret: '', now: NOW })
  assert.equal(token, null)
  const result = resolveChatModel({
    requested: 'zhipu',
    token: 'anything',
    now: NOW,
    switchConfig: { password: '', secret: '' },
    zhipuConfig,
    deepseekConfig,
  })
  assert.ok(result.error.includes('MODEL_SWITCH_PASSWORD'))
})

test('resolveChatModel: 密码不是 6 位数字时算配置错误', () => {
  const result = resolveChatModel({
    requested: 'zhipu',
    token: issueModelToken({ secret: 'abc', now: NOW }),
    now: NOW,
    switchConfig: { password: 'abc', secret: '' },
    zhipuConfig,
    deepseekConfig,
  })
  assert.ok(result.error.includes('MODEL_SWITCH_PASSWORD'))
})

test('validateModelSwitch: 没配 MODEL_SWITCH_SECRET 时拒绝，并给出生成命令', () => {
  const result = validateModelSwitch({ password: PASSWORD, secret: '' })
  assert.equal(result.ok, false)
  const message = result.errors.join('；')
  assert.ok(message.includes('MODEL_SWITCH_SECRET'))
  assert.ok(message.includes('openssl rand -base64 32'))
})

test('resolveChatModel: 没有 secret 时不放行任何模型，即使凭证本身有效', () => {
  const token = issueModelToken({ secret: SECRET, now: NOW })
  assert.ok(token)
  const result = resolveChatModel({
    requested: 'zhipu',
    token,
    now: NOW + 10,
    switchConfig: { password: PASSWORD, secret: '' },
    zhipuConfig,
    deepseekConfig,
  })
  assert.ok(result.error.includes('MODEL_SWITCH_SECRET'))
  assert.equal(result.model, undefined)
})

test('validateModelSwitch: secret 太短或与密码相同都被拒绝，达标才通过', () => {
  const short = validateModelSwitch({ password: PASSWORD, secret: 'a'.repeat(MODEL_SWITCH_SECRET_MIN_LENGTH - 1) })
  assert.equal(short.ok, false)
  assert.ok(short.errors.join('；').includes('至少'))

  const same = validateModelSwitch({ password: PASSWORD, secret: PASSWORD })
  assert.equal(same.ok, false)
  assert.ok(same.errors.join('；').includes('不能与 MODEL_SWITCH_PASSWORD 相同'))

  const exact = 'a'.repeat(MODEL_SWITCH_SECRET_MIN_LENGTH)
  assert.equal(validateModelSwitch({ password: PASSWORD, secret: exact }).ok, true)
})

test('validateModelSwitch: 弱密码（常见值 / 重复 / 连续）都被拒绝', () => {
  for (const password of ['123456', '654321', '000000', '111111', '121212', '234567', '987654', 'abcdef', 'AAAAAA', 'ababab', 'qwerty']) {
    const result = validateModelSwitch({ password, secret: SECRET })
    assert.equal(result.ok, false, `${password} 应该被拒绝`)
    assert.ok(result.errors.join('；').includes('MODEL_SWITCH_PASSWORD'))
  }
  // 没有规律的 6 位数字或字母数字不受影响
  assert.equal(validateModelSwitch({ password: '483927', secret: SECRET }).ok, true)
  assert.equal(validateModelSwitch({ password: 'aB3dE9', secret: SECRET }).ok, true)
})

test('createModelAuthHandler: 密码只启动 Google，签名 cookie 与一次性授权码缺一不可', async () => {
  const config = { password: 'aB3dE9', secret: SECRET }
  const origin = 'https://app.example.org'
  const headers = { origin }
  let time = NOW
  let verifier
  const handler = createModelAuthHandler({
    switchConfig: config, now: () => time,
    config: { site: origin, url: 'https://test.supabase.co', key: 'test' },
    request: async (url, init) => {
      if (String(url).endsWith('/settings')) return Response.json({ external: { google: true } })
      const body = JSON.parse(init.body)
      verifier = body.code_verifier
      return Response.json({
        access_token: 'test', refresh_token: 'refresh', expires_in: 3600,
        user: { id: 'acct', app_metadata: { provider: 'google' }, identities: [{ provider: 'google' }] },
      })
    },
  })
  const ok = mockRes()
  await handler(mockReq({ headers, body: JSON.stringify({ password: 'ab3de9' }) }), ok)
  assert.equal(ok.out.status, 200)
  const payload = JSON.parse(ok.out.body)
  assert.equal(payload.ok, true)
  assert.equal(payload.token, undefined)
  const target = new URL(payload.redirect)
  assert.equal(target.searchParams.get('provider'), 'google')
  assert.equal(target.searchParams.get('redirect_to'), origin + '/login.html')
  assert.ok(target.searchParams.get('code_challenge'))
  const cookie = ok.out.headers['Set-Cookie'].split(';')[0]
  const finish = async cookie => {
    const res = mockRes()
    await handler(mockReq({ headers: { origin, cookie }, body: JSON.stringify({ action: 'google-callback', code: 'test' }) }), res)
    return res.out
  }
  assert.equal((await finish('')).status, 401)
  assert.equal((await finish(cookie + 'x')).status, 401)
  const result = await finish(cookie)
  assert.equal(result.status, 200)
  assert.ok(verifier)
  assert.equal(verifyModelToken(JSON.parse(result.body).token, { secret: SECRET, now: NOW + 1000 }), true)
  time += 601000
  assert.equal((await finish(cookie)).status, 401)

  const bad = mockRes()
  await handler(mockReq({ body: JSON.stringify({ password: 'ab3de8' }) }), bad)
  assert.equal(bad.out.status, 401)
})

const webSite = 'https://app.example.org'
const callback = 'http://127.0.0.1:51337/bluecloud/google/' + Buffer.alloc(32, 0x41).toString('base64url')
const desktopHeaders = { origin: 'bluecloud://app', 'x-bluecloud-desktop-callback': callback }

function loginFixture({ provider = 'google', identities = [{ provider: 'google' }] } = {}) {
  let time = NOW
  const requests = []
  const redeemed = new Set()
  const handler = createModelAuthHandler({
    switchConfig, now: () => time,
    config: { site: webSite, url: 'https://auth.example.invalid', key: 'fixture' },
    request: async (url, init) => {
      requests.push(new URL(url).pathname)
      if (String(url).endsWith('/settings')) return Response.json({ external: { google: true } })
      // 模拟 Supabase 的一次性交换。同一授权码只能成功一次。
      const { auth_code, code_verifier } = JSON.parse(init.body)
      if (!code_verifier || redeemed.has(auth_code)) {
        return Response.json({ message: 'Code expired' }, { status: 400 })
      }
      redeemed.add(auth_code)
      return Response.json({
        access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 3600,
        user: { id: 'account-a', app_metadata: { provider }, identities },
      })
    },
  })
  async function send(headers, body) {
    const res = mockRes()
    await handler(mockReq({ headers, body: JSON.stringify(body) }), res)
    const setCookie = res.out.headers['Set-Cookie']
    return { status: res.out.status, data: JSON.parse(res.out.body), setCookie, cookie: setCookie?.split(';')[0] }
  }
  return {
    requests, advance: ms => { time += ms },
    start: (headers = desktopHeaders, password = PASSWORD) => send(headers, { password }),
    finish: (cookie, headers = desktopHeaders, code = 'one-use') =>
      send({ ...headers, cookie }, { action: 'google-callback', code }),
  }
}

test('桌面登录沿用密码、PKCE 和账号签发流程，兑换后清除 cookie，重复授权码被拒绝', async () => {
  const f = loginFixture()
  assert.equal((await f.start(desktopHeaders, 'zz43xx')).status, 401)
  assert.equal(f.requests.length, 0)
  const start = await f.start()
  assert.equal(start.status, 200)
  assert.equal(start.data.token, undefined)
  assert.match(start.setCookie, /; HttpOnly; SameSite=Lax; Path=\/api\/model; Max-Age=300; Secure$/)
  const params = new URL(start.data.redirect).searchParams
  assert.equal(params.get('provider'), 'google')
  assert.equal(params.get('redirect_to'), callback)
  assert.equal(params.get('code_challenge_method').toLowerCase(), 's256')
  const done = await f.finish(start.cookie)
  assert.equal(done.status, 200)
  assert.match(done.setCookie, /Max-Age=0/)
  assert.equal(done.data.account.id, 'account-a')
  assert.equal(verifyModelToken(done.data.token, { secret: SECRET, now: NOW }), true)
  assert.doesNotMatch(JSON.stringify(done.data), /fixture-access|fixture-refresh|code_verifier/)
  assert.equal((await f.finish(start.cookie)).status, 401)
})

test('桌面回跳只允许规定来源、回环 IP、端口和完整随机路径，拒绝别名及额外 URL 成分', async () => {
  const invalid = [
    undefined, '', callback + '?next=x', callback + '#fragment', callback + '/', callback.slice(0, -1),
    callback + 'x', callback.replace('google', 'other'), callback.replace('google', 'other/../google'),
    callback.replace('http:', 'https:'), callback.replace('127.0.0.1', 'localhost'),
    callback.replace('127.0.0.1', '127.1'), callback.replace('127.0.0.1', '192.168.1.1'),
    callback.replace('127.0.0.1', 'user@127.0.0.1'), callback.replace('51337', '1023'),
    callback.replace('51337', '40000'), callback.replace('51337', '49151'),
    callback.slice(0, -1) + 'x', callback.slice(0, -1) + '=', callback.replace('google/', 'google/%2f'),
    callback.replace('51337', '65536'), callback.replace('51337', '051337'), [callback, callback],
  ]
  for (const headers of [
    ...invalid.map(value => ({ ...desktopHeaders, 'x-bluecloud-desktop-callback': value })),
    ...['null', undefined, 'bluecloud://other', 'bluecloud://app/', 'https://other.invalid'].map(origin =>
      ({ ...desktopHeaders, origin })),
  ]) {
    const f = loginFixture()
    const result = await f.start(headers)
    assert.equal(result.status, 503)
    assert.equal(result.setCookie, undefined)
    assert.equal(result.data.redirect, undefined)
    assert.equal(f.requests.length, 0)
  }
})

test('Mac 回调接受动态端口上下界及规范的 32 字节随机路径', async () => {
  const f = loginFixture()
  for (const port of [49152, 65535]) {
    const nonce = Buffer.alloc(32, port === 49152 ? 0xfb : 0xff).toString('base64url')
    const target = 'http://127.0.0.1:' + port + '/bluecloud/google/' + nonce
    const headers = { ...desktopHeaders, 'x-bluecloud-desktop-callback': target }
    const start = await f.start(headers)
    assert.equal(start.status, 200)
    assert.equal(new URL(start.data.redirect).searchParams.get('redirect_to'), target)
    assert.equal((await f.finish(start.cookie, headers, 'valid-' + port)).status, 200)
  }
})

test('Web 仍固定跳回登录页，两个入口的签名 cookie 不能互换', async () => {
  const f = loginFixture()
  const web = { ...desktopHeaders, origin: webSite }
  const browser = await f.start(web)
  assert.equal(new URL(browser.data.redirect).searchParams.get('redirect_to'), webSite + '/login.html')
  assert.match(browser.setCookie, /Max-Age=600; Secure$/)
  const desktop = await f.start()
  assert.equal((await f.finish(browser.cookie)).status, 401)
  assert.equal((await f.finish(desktop.cookie, web)).status, 401)
  assert.deepEqual(f.requests, ['/auth/v1/settings', '/auth/v1/settings'])
  assert.equal((await f.finish(browser.cookie, { origin: webSite })).status, 200)
})

test('桌面签名绑定端口及随机路径，过期或缺少回调时不发送交换请求', async () => {
  const f = loginFixture()
  const { cookie } = await f.start()
  for (const target of [undefined, callback.replace('51337', '51338'), callback.slice(0, -1) + 'w']) {
    assert.equal((await f.finish(cookie, { ...desktopHeaders, 'x-bluecloud-desktop-callback': target })).status, 401)
  }
  assert.equal((await f.finish(cookie + '.extra')).status, 401)
  f.advance(300_000)
  assert.equal((await f.finish(cookie)).status, 401)
  assert.deepEqual(f.requests, ['/auth/v1/settings'])
})

test('桌面回调拒绝无效授权码、缺失 cookie 及非 Google 身份', async () => {
  for (const identity of [{ provider: 'email' }, { identities: [] }]) {
    const f = loginFixture(identity)
    const { cookie } = await f.start()
    assert.equal((await f.finish('')).status, 401)
    assert.equal((await f.finish(cookie, desktopHeaders, 'bad code')).status, 401)
    assert.deepEqual(f.requests, ['/auth/v1/settings'])
    const result = await f.finish(cookie)
    assert.equal(result.status, 401)
    assert.equal(result.data.token, undefined)
    assert.equal(f.requests.at(-1), '/auth/v1/token')
  }
})

test('旧凭证：用密码当签名密钥签发的凭证在新规则下验证失败', () => {
  const legacyToken = issueModelToken({ secret: PASSWORD, now: NOW })
  assert.ok(legacyToken)
  assert.equal(verifyModelToken(legacyToken, { secret: SECRET, now: NOW + 10 }), false)

  const result = resolveChatModel({
    requested: 'zhipu',
    token: legacyToken,
    now: NOW + 10,
    switchConfig,
    zhipuConfig,
    deepseekConfig,
  })
  assert.ok(result.error)
  assert.equal(result.model, undefined)
})

test('DeepSeek: 没配 base URL 时报配置错误，不回退到任何默认地址', () => {
  assert.equal(DEFAULT_DEEPSEEK_BASE_URL, '')
  const token = issueModelToken({ secret: SECRET, now: NOW })
  const result = resolveChatModel({
    requested: 'deepseek',
    token,
    now: NOW + 10,
    switchConfig,
    zhipuConfig,
    deepseekConfig: { ...deepseekConfig, baseUrl: '' },
  })
  assert.ok(result.error.includes('DEEPSEEK_BASE_URL'))
  assert.equal(result.model, undefined)
})

test('normalizeApiKey: 去掉引号、Bearer 前缀、换行与零宽字符', () => {
  assert.equal(normalizeApiKey('sk-abc123'), 'sk-abc123')
  assert.equal(normalizeApiKey('  "sk-abc123"  '), 'sk-abc123')
  assert.equal(normalizeApiKey("'sk-abc123'"), 'sk-abc123')
  assert.equal(normalizeApiKey('Bearer sk-abc123'), 'sk-abc123')
  assert.equal(normalizeApiKey('Bearer  sk-abc123\n'), 'sk-abc123')
  assert.equal(normalizeApiKey('sk-abc\u200B123'), 'sk-abc123')
  assert.equal(normalizeApiKey('sk-abc 123'), 'sk-abc123')
  assert.equal(normalizeApiKey(null), '')
})

// ── resolveChatModels：模型选择 + 降级链（2026-12-11） ──

test('resolveChatModels: 没凭证 / 过期 / 没 secret 一律拒绝，不给任何降级链', () => {
  for (const token of [undefined, null, '', 'bogus']) {
    const result = resolveChatModels({ requested: 'deepseek', token, now: NOW, switchConfig, zhipuConfig, deepseekConfig })
    assert.ok(result.error)
    assert.deepEqual(result.models, [])
  }
  const noSecret = resolveChatModels({
    requested: 'zhipu',
    token: issueModelToken({ secret: SECRET, now: NOW }),
    now: NOW + 10,
    switchConfig: { password: PASSWORD, secret: '' },
    zhipuConfig,
    deepseekConfig,
  })
  assert.ok(noSecret.error)
  assert.deepEqual(noSecret.models, [])
})

test('resolveChatModels: 显式智谱只给智谱（演示模式只允许智谱）', () => {
  const token = issueModelToken({ secret: SECRET, now: NOW })
  const result = resolveChatModels({ requested: 'zhipu', token, now: NOW + 10, switchConfig, zhipuConfig, deepseekConfig })
  assert.equal(result.error, null)
  assert.deepEqual(result.models.map(m => m.model), ['zhipu'])
})

test('resolveChatModels: 非演示默认 DeepSeek 优先、降级智谱', () => {
  const token = issueModelToken({ secret: SECRET, now: NOW })
  for (const requested of ['deepseek', undefined, 'gpt-4']) {
    const result = resolveChatModels({ requested, token, now: NOW + 10, switchConfig, zhipuConfig, deepseekConfig })
    assert.equal(result.error, null, `requested=${requested}`)
    assert.deepEqual(result.models.map(m => m.model), ['deepseek', 'zhipu'])
  }
})

test('resolveChatModels: DeepSeek 没配时跳过、直接落到智谱', () => {
  const token = issueModelToken({ secret: SECRET, now: NOW })
  const result = resolveChatModels({
    requested: 'deepseek',
    token,
    now: NOW + 10,
    switchConfig,
    zhipuConfig,
    deepseekConfig: { ...deepseekConfig, apiKey: '' },
  })
  assert.equal(result.error, null)
  assert.deepEqual(result.models.map(m => m.model), ['zhipu'])
})

test('resolveChatModels: 两个模型都没配时明确报错', () => {
  const token = issueModelToken({ secret: SECRET, now: NOW })
  const result = resolveChatModels({
    requested: 'deepseek',
    token,
    now: NOW + 10,
    switchConfig,
    zhipuConfig: { ...zhipuConfig, apiKey: '' },
    deepseekConfig: { ...deepseekConfig, apiKey: '' },
  })
  assert.ok(result.error)
  assert.deepEqual(result.models, [])
  assert.match(result.error, /DEEPSEEK_API_KEY|DEEPSEEK_BASE_URL/)
})

// ── withModelFallback：降级 / 主动停止 / 重复执行 ──

test('withModelFallback: 第一个模型失败换第二个，且只执行一次成功的那次', async () => {
  const calls = []
  const result = await withModelFallback(['deepseek', 'zhipu'], async (config) => {
    calls.push(config)
    if (config === 'deepseek') throw new Error('deepseek down')
    return `ok:${config}`
  })
  assert.equal(result, 'ok:zhipu')
  assert.deepEqual(calls, ['deepseek', 'zhipu'])
})

test('withModelFallback: 第一个成功就不换，不重复执行', async () => {
  const calls = []
  const result = await withModelFallback(['deepseek', 'zhipu'], async (config) => {
    calls.push(config)
    return `ok:${config}`
  })
  assert.equal(result, 'ok:deepseek')
  assert.deepEqual(calls, ['deepseek'])
})

test('withModelFallback: 主动停止时立即抛错，不换模型重试', async () => {
  let aborted = false
  const calls = []
  await assert.rejects(
    withModelFallback(['deepseek', 'zhipu'], async (config) => {
      calls.push(config)
      if (config === 'deepseek') { aborted = true; throw new Error('stop') }
      return 'ok'
    }, { isAborted: () => aborted }),
    /stop/,
  )
  assert.deepEqual(calls, ['deepseek'])
})

test('withModelFallback: 两个模型都失败时抛最后一个错误，且都尝试过', async () => {
  const calls = []
  await assert.rejects(
    withModelFallback(['deepseek', 'zhipu'], async (config) => {
      calls.push(config)
      throw new Error(`fail:${config}`)
    }),
    /fail:zhipu/,
  )
  assert.deepEqual(calls, ['deepseek', 'zhipu'])
})

// ── 演示凭证（scope: demo，只允许智谱）与 /api/model/demo ──

function mockRes() {
  const out = { status: 0, headers: {}, body: '' }
  return {
    out,
    writeHead(status, headers) { out.status = status; Object.assign(out.headers, headers); return this },
    setHeader(name, value) { out.headers[name] = value },
    end(body) { out.body = String(body ?? '') },
  }
}

function mockReq(overrides = {}) {
  const { body, ...rest } = overrides
  return {
    method: 'POST',
    headers: {},
    socket: { remoteAddress: '127.0.0.1' },
    ...(body !== undefined
      ? { [Symbol.asyncIterator]: async function* () { yield Buffer.from(body) } }
      : {}),
    ...rest,
  }
}

test('decodeModelToken: 完整凭证 scope=null，演示凭证 scope=demo', () => {
  const full = issueModelToken({ secret: SECRET, now: NOW })
  assert.deepEqual(decodeModelToken(full, { secret: SECRET, now: NOW + 1000 }), { ok: true, scope: null })

  const demo = issueModelToken({ secret: SECRET, now: NOW, scope: 'demo', ttlMs: DEMO_TOKEN_TTL_MS })
  assert.deepEqual(decodeModelToken(demo, { secret: SECRET, now: NOW + 1000 }), { ok: true, scope: 'demo' })
  // 过期后失效
  assert.equal(decodeModelToken(demo, { secret: SECRET, now: NOW + DEMO_TOKEN_TTL_MS }).ok, false)
})

test('resolveChatModels: 演示凭证即使请求 deepseek 也强制只给智谱', () => {
  const demo = issueModelToken({ secret: SECRET, now: NOW, scope: 'demo' })
  // 浏览器即使持有完整凭证（非演示），演示模式也走 demo scope → 拿不到 DeepSeek
  const result = resolveChatModels({ requested: 'deepseek', token: demo, now: NOW + 10, switchConfig, zhipuConfig, deepseekConfig })
  assert.equal(result.error, null)
  assert.deepEqual(result.models.map(m => m.model), ['zhipu'])
})

test('演示凭证无需配置非演示密码，但完整凭证仍须配置密码', () => {
  const configWithoutPassword = { password: '', secret: SECRET }
  const demo = issueModelToken({ secret: SECRET, now: NOW, scope: 'demo' })
  const full = issueModelToken({ secret: SECRET, now: NOW })
  const options = { requested: 'deepseek', now: NOW + 10, switchConfig: configWithoutPassword, zhipuConfig, deepseekConfig }
  assert.deepEqual(resolveChatModels({ ...options, token: demo }).models.map(m => m.model), ['zhipu'])
  assert.ok(resolveChatModels({ ...options, token: full }).error)
})

test('createDemoModelAuthHandler: 无需密码签发 demo 凭证，且凭证不能调 DeepSeek', async () => {
  const handler = createDemoModelAuthHandler({ switchConfig, now: () => NOW })
  const res = mockRes()
  await handler(mockReq(), res)
  assert.equal(res.out.status, 200)
  const payload = JSON.parse(res.out.body)
  assert.equal(payload.ok, true)
  assert.equal(payload.scope, 'demo')
  assert.ok(payload.token)
  assert.equal(payload.expiresAt, NOW + DEMO_TOKEN_TTL_MS)
  // 演示凭证解析出 demo scope，进 /api/chat 只允许智谱
  const resolved = resolveChatModels({ requested: 'deepseek', token: payload.token, now: NOW + 10, switchConfig, zhipuConfig, deepseekConfig })
  assert.deepEqual(resolved.models.map(m => m.model), ['zhipu'])
})

test('createDemoModelAuthHandler: 按 IP 限流，超限返回 429', async () => {
  const limiter = createRateLimiter({ max: 2, windowMs: 60_000, now: () => NOW })
  const handler = createDemoModelAuthHandler({ switchConfig, now: () => NOW, limiter })
  const first = mockRes(); await handler(mockReq(), first)
  const second = mockRes(); await handler(mockReq(), second)
  const third = mockRes(); await handler(mockReq(), third)
  assert.equal(first.out.status, 200)
  assert.equal(second.out.status, 200)
  assert.equal(third.out.status, 429)
})

test('createDemoModelAuthHandler: 没配签名密钥时明确失败、不发凭证', async () => {
  const handler = createDemoModelAuthHandler({ switchConfig: { password: PASSWORD, secret: '' }, now: () => NOW })
  const res = mockRes()
  await handler(mockReq(), res)
  assert.equal(res.out.status, 500)
  const payload = JSON.parse(res.out.body)
  assert.equal(payload.ok, false)
  assert.match(payload.error, /MODEL_SWITCH_SECRET|签名密钥/)
})

test('createDemoModelAuthHandler: 非 POST 返回 405', async () => {
  const handler = createDemoModelAuthHandler({ switchConfig, now: () => NOW })
  const res = mockRes()
  await handler(mockReq({ method: 'GET' }), res)
  assert.equal(res.out.status, 405)
})
