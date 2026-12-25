// 加权积分限流：把「单实例内存 + 按 IP 固定次数」升级成「可跨实例共享的加权积分」。
//
// 两层限制：
//   a) 防抖短窗（Burst）：同一主体每分钟最多 N 次请求 —— 演示 10 次 / 正式 30 次。
//   b) 每日积分（Daily Quota）：按 Asia/Shanghai 自然日 00:00 重置。
//      普通问答 / 简单工具问答 1 分，调研报告轮次与工作台生成各 5 分。
//      演示 50 分 / 正式 200 分。
//
// 计费主体：优先用服务端签名的匿名 Cookie（bc_uid），没有才回退到 IP。
// 这样公司同一个 Wi-Fi / NAT 下的人不会互相挤占；演示与正式用不同命名空间，互不挤占。
//
// 存储后端：
//   ・配了 UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN → 走 Upstash Redis REST
//     （原生 fetch，不装重包），多实例共享同一份配额；
//   ・没配 → 进程内存实现，本地开发与单测零依赖可跑。
//
// 兜底策略（配了 Redis 但调用失败时）：
//   ・演示模式：fail-open —— 回退到进程内存继续限流，并打 warn 日志告警；
//   ・正式模式：fail-open —— 本次请求放行（不扣积分），打 error 日志告警。
//   两种情况都不 fail-closed：宁可少扣积分，也不因为 Redis 抖动把正常用户挡在门外。
//   兜底的代价是「跨实例共享」暂时失效，注释与 PR 描述里都写明了这一点。
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { getClientIp } from './guards.mjs'
import { DEFAULT_QUOTA_LIMITS, MODEL_SWITCH_SECRET_MIN_LENGTH, loadModelSwitch, loadQuotaConfig } from './env.mjs'

export { DEFAULT_QUOTA_LIMITS }

/** 配额模式：demo = 未输 6 位密码的演示模式，full = 已解锁的正式模式。 */
export const QUOTA_MODE = { DEMO: 'demo', FULL: 'full' }

/** 一轮对话的积分单价。 */
export const ROUND_POINTS = { chat: 1, report: 5, workbench: 5 }

/** 匿名主体 Cookie 名（HttpOnly，服务端签名）。 */
export const SUBJECT_COOKIE = 'bc_uid'

const DAY_MS = 24 * 60 * 60 * 1000
// 中国自 1991 年起不再使用夏令时，固定 +08:00 就能精确对上「北京时间自然日」。
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000
// 防抖短窗长度（秒）。
export const BURST_WINDOW_SEC = 60

/** 北京时间自然日的日期键，例如 2026-12-24。 */
export function shanghaiDayKey(nowMs = Date.now()) {
  const shifted = new Date(nowMs + SHANGHAI_OFFSET_MS)
  const pad = value => String(value).padStart(2, '0')
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`
}

/** 下一个北京时间 00:00 的时间戳（毫秒）。 */
export function nextShanghaiMidnight(nowMs = Date.now()) {
  const shifted = nowMs + SHANGHAI_OFFSET_MS
  const dayStart = Math.floor(shifted / DAY_MS) * DAY_MS
  return dayStart + DAY_MS - SHANGHAI_OFFSET_MS
}

/**
 * 这一轮该扣多少积分。
 * ・调研报告轮次（reportRound）与工作台生成（workbenchRound）更贵，5 分；
 * ・普通问答 / 简单工具问答 1 分；
 * ・纯格式追问（不调用模型的提示轮次）0 分。
 */
export function resolveRoundQuota({ reportRound = false, workbenchRound = false, formatQuestionOnly = false } = {}) {
  if (formatQuestionOnly) return { points: 0, kind: 'format-question' }
  if (reportRound) return { points: ROUND_POINTS.report, kind: 'report' }
  if (workbenchRound) return { points: ROUND_POINTS.workbench, kind: 'workbench' }
  return { points: ROUND_POINTS.chat, kind: 'chat' }
}

/** 解析 Cookie 头。 */
export function parseCookies(header) {
  const result = {}
  const text = typeof header === 'string' ? header : ''
  for (const part of text.split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    const name = part.slice(0, index).trim()
    if (!name) continue
    const raw = part.slice(index + 1).trim()
    try {
      result[name] = decodeURIComponent(raw)
    } catch {
      result[name] = raw
    }
  }
  return result
}

/** 给匿名主体 ID 签名：cookie 值形如 `${uid}.${sig}`。 */
export function signSubjectId(uid, secret) {
  const signature = createHmac('sha256', String(secret ?? '')).update(String(uid)).digest('base64url').slice(0, 32)
  return `${uid}.${signature}`
}

/** 校验签名主体 ID；签名不对一律当没有 Cookie（不许伪造身份重置配额）。 */
export function verifySubjectId(value, secret) {
  const text = String(value ?? '')
  const index = text.lastIndexOf('.')
  if (index <= 0) return null
  const uid = text.slice(0, index)
  const signature = text.slice(index + 1)
  const expected = createHmac('sha256', String(secret ?? '')).update(uid).digest('base64url').slice(0, 32)
  if (signature.length !== expected.length) return null
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null
  return uid
}

// 没有 MODEL_SWITCH_SECRET 时（本地开发）用一个进程级随机密钥：
// 签名仍然有效，但进程重启后旧 Cookie 失效、用户会被当成新主体（只在开发环境可接受）。
let fallbackSubjectSecret = randomBytes(32).toString('base64url')

/** 主体签名密钥：优先用 MODEL_SWITCH_SECRET（跨实例稳定），否则退回进程级随机密钥。 */
export function resolveQuotaSubjectSecret(switchConfig = loadModelSwitch()) {
  const secret = String(switchConfig?.secret ?? '')
  if (secret.length >= MODEL_SWITCH_SECRET_MIN_LENGTH) return secret
  return fallbackSubjectSecret
}

/** 是否是 HTTPS 生产环境：生产环境给 Cookie 加 Secure，避免明文传输。 */
export function isSecureCookieEnv(env = process.env) {
  return env.VERCEL === '1' || env.VERCEL_ENV === 'production'
}

/** Set-Cookie 头：HttpOnly，前端读不到；SameSite=Lax 够用；HTTPS 生产环境加 Secure。 */
export function buildSubjectCookie(value, { maxAgeSec = 60 * 60 * 24 * 365, secure = isSecureCookieEnv() } = {}) {
  return `${SUBJECT_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`
}

/**
 * 解析这一次请求的计费主体。
 * ・带有效签名的 bc_uid Cookie → `uid:<id>`；
 * ・没有 / 签名不对 → `ip:<getClientIp(req)>`，同时给浏览器签发一个新 Cookie，
 *   下一次请求就按 uid 计费（第一次请求仍算在共享 IP 上，避免「换个 Cookie 就重置配额」）。
 */
export function resolveQuotaSubject(req, { secret = resolveQuotaSubjectSecret() } = {}) {
  const ip = getClientIp(req)
  const cookies = parseCookies(req?.headers?.cookie)
  const uid = verifySubjectId(cookies[SUBJECT_COOKIE], secret)
  if (uid) return { key: `uid:${uid}`, kind: 'uid', uid, issued: false, cookieValue: null, ip }
  const issuedUid = randomUUID()
  return {
    key: `ip:${ip}`,
    kind: 'ip',
    uid: null,
    issued: true,
    cookieValue: signSubjectId(issuedUid, secret),
    ip,
  }
}

// ---- 存储后端 ------------------------------------------------------------

/**
 * 进程内存后端：本地开发与单测的默认实现。
 * 计数放在当前函数实例内存里，多实例之间不共享 —— 这正是要用 Redis 解决的问题。
 */
export function createMemoryBackend({ now = Date.now } = {}) {
  const daily = new Map()
  const burst = new Map()

  function prune(map, current) {
    for (const [key, record] of map) {
      if (!record || record.expiresAt <= current) map.delete(key)
    }
  }

  return {
    name: 'memory',
    async readDaily(key) {
      const record = daily.get(key)
      const current = now()
      if (!record || record.expiresAt <= current) {
        daily.delete(key)
        return { used: 0, ttlSec: 0 }
      }
      return { used: record.used, ttlSec: Math.max(0, Math.ceil((record.expiresAt - current) / 1000)) }
    },
    async addDaily(key, points, ttlSec) {
      const current = now()
      const record = daily.get(key) ?? { used: 0, expiresAt: current + ttlSec * 1000 }
      record.used += points
      record.expiresAt = current + ttlSec * 1000
      daily.set(key, record)
      if (daily.size > 2000) prune(daily, current)
      return { used: record.used }
    },
    async refundDaily(key, points) {
      const record = daily.get(key)
      if (!record) return { used: 0 }
      record.used = Math.max(0, record.used - points)
      return { used: record.used }
    },
    async incrBurst(key, windowSec) {
      const current = now()
      const record = burst.get(key)
      if (!record || record.expiresAt <= current) {
        const fresh = { count: 1, expiresAt: current + windowSec * 1000 }
        burst.set(key, fresh)
        if (burst.size > 2000) prune(burst, current)
        return { count: 1, ttlSec: windowSec }
      }
      record.count += 1
      return { count: record.count, ttlSec: Math.max(0, Math.ceil((record.expiresAt - current) / 1000)) }
    },
    async clear() {
      daily.clear()
      burst.clear()
    },
  }
}

/**
 * Upstash Redis REST 后端：只用原生 fetch，不引入 redis 客户端。
 * 调不通就抛错，由上层按模式决定兜底策略（见文件头说明）。
 */
export function createRedisBackend({ url, token, fetchImpl = globalThis.fetch } = {}) {
  const base = String(url ?? '').replace(/\/+$/, '')
  const auth = { Authorization: `Bearer ${token}` }

  async function single(command, args = []) {
    const path = args.map(arg => encodeURIComponent(String(arg))).join('/')
    const response = await fetchImpl(`${base}/${command}${path ? `/${path}` : ''}`, { method: 'POST', headers: auth })
    if (!response?.ok) throw new Error(`upstash ${command} http ${response?.status ?? 'unknown'}`)
    const data = await response.json()
    if (data?.error) throw new Error(`upstash ${command}: ${data.error}`)
    return data?.result
  }

  // Upstash 的 /pipeline 请求体是二维数组：[["GET","key"],["INCR","key",1]]。
  // 响应是对象数组：[{"result":...},{"result":...}]，每条命令各自带 result 或 error。
  async function pipeline(commands) {
    const response = await fetchImpl(`${base}/pipeline`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify(commands.map(item => [item.command, ...item.args.map(arg => String(arg))])),
    })
    if (!response?.ok) throw new Error(`upstash pipeline http ${response?.status ?? 'unknown'}`)
    const data = await response.json()
    if (!Array.isArray(data)) throw new Error('upstash pipeline: 响应格式不对')
    return data.map((item, index) => {
      if (item?.error) throw new Error(`upstash pipeline[${index}]: ${item.error}`)
      return item?.result
    })
  }

  return {
    name: 'redis',
    async readDaily(key) {
      const [used, ttl] = await pipeline([
        { command: 'GET', args: [key] },
        { command: 'TTL', args: [key] },
      ])
      return { used: Number(used ?? 0) || 0, ttlSec: Math.max(0, Number(ttl ?? 0) || 0) }
    },
    async addDaily(key, points, ttlSec) {
      const [used] = await pipeline([
        { command: 'INCRBY', args: [key, points] },
        { command: 'EXPIRE', args: [key, ttlSec] },
      ])
      return { used: Number(used ?? 0) || 0 }
    },
    async refundDaily(key, points) {
      const [used] = await pipeline([{ command: 'DECRBY', args: [key, points] }])
      return { used: Number(used ?? 0) || 0 }
    },
    async incrBurst(key, windowSec) {
      const [count, ttl] = await pipeline([
        { command: 'INCR', args: [key] },
        { command: 'TTL', args: [key] },
      ])
      let ttlSec = Number(ttl ?? -1)
      // 第一次计数要顺手把窗口时间设上（固定窗口：从窗口内第一次请求起算 60 秒）。
      if (ttlSec < 0) {
        await single('EXPIRE', [key, windowSec])
        ttlSec = windowSec
      }
      return { count: Number(count ?? 0) || 0, ttlSec }
    },
  }
}

// 单测环境默认不限额。
// node --test 会给每个测试文件进程注入 NODE_TEST_CONTEXT（直接 `node xxx.test.mjs` 跑时没有）。
// 不豁免的话，一个测试文件里跑几十轮对话就会把「演示 50 分」的额度用光，
// 让与配额无关的用例莫名其妙地 429。要验配额行为的用例自己注入 limits
// （见 server/quota-store.test.mjs）。
const TEST_RUNNER_LIMITS = {
  demo: { dailyPoints: 1_000_000, burstPerMin: 1_000_000, ipDailyCapPoints: 1_000_000 },
  full: { dailyPoints: 1_000_000, burstPerMin: 1_000_000, ipDailyCapPoints: 1_000_000 },
}

/** 默认额度：单测环境不限额，其余按环境变量 / .env.local 里的配置来。 */
export function defaultQuotaLimits(env = process.env) {
  if (env.NODE_TEST_CONTEXT) return TEST_RUNNER_LIMITS
  return loadQuotaConfig().limits
}

/** 按环境变量决定用哪个后端：配了 Redis 就用 Redis，否则用进程内存。 */
export function resolveQuotaBackend(env = process.env) {
  const url = String(env.UPSTASH_REDIS_REST_URL ?? '').trim()
  const token = String(env.UPSTASH_REDIS_REST_TOKEN ?? '').trim()
  if (url && token) return createRedisBackend({ url, token })
  return createMemoryBackend()
}

// ---- 配额存储 ------------------------------------------------------------

function dailyLimitOf(limits, mode) {
  const config = limits?.[mode] ?? limits?.full ?? DEFAULT_QUOTA_LIMITS.full
  return config.dailyPoints
}

/**
 * 配额存储：把「短窗防抖」和「每日积分」统一到一个入口。
 * limits 可以是对象，也可以是函数（默认每次读环境变量，方便运维改配置后立即生效）。
 */
export function createQuotaStore({ backend, limits, now = Date.now, logger = console } = {}) {
  const memoryBackend = backend?.name === 'memory' ? backend : createMemoryBackend({ now })
  const activeBackend = backend ?? memoryBackend
  const resolveLimits = typeof limits === 'function' ? limits : () => limits ?? defaultQuotaLimits()

  function configFor(mode) {
    const all = resolveLimits() ?? DEFAULT_QUOTA_LIMITS
    const fallback = mode === QUOTA_MODE.DEMO ? DEFAULT_QUOTA_LIMITS.demo : DEFAULT_QUOTA_LIMITS.full
    const picked = all[mode] ?? fallback
    return {
      dailyPoints: Math.max(0, Math.floor(picked.dailyPoints ?? fallback.dailyPoints)),
      burstPerMin: Math.max(1, Math.floor(picked.burstPerMin ?? fallback.burstPerMin)),
      ipDailyCapPoints: Math.max(0, Math.floor(picked.ipDailyCapPoints ?? fallback.ipDailyCapPoints ?? 0)),
    }
  }

  function dailyExceeded({ mode, subject, points, used, config, resetAtMs, allLimits, limit, reason }) {
    const fullLimit = dailyLimitOf(allLimits, QUOTA_MODE.FULL)
    const cap = limit ?? config.dailyPoints
    const isIpCap = reason === 'daily-ip-cap'
    return {
      ok: false,
      reason: reason ?? 'daily',
      charged: false,
      points,
      retryAfterSec: Math.max(1, Math.ceil((resetAtMs - now()) / 1000)),
      error: isIpCap
        ? `这个网络出口今天的演示额度已用完（${used}/${cap} 分），明天 00:00（北京时间）自动重置；也可以输入 6 位密码解锁正式模式，把每日额度提到 ${fullLimit} 分。`
        : `今日积分已用完（${used}/${cap} 分），明天 00:00（北京时间）自动重置；也可以输入 6 位密码解锁正式模式，把每日额度提到 ${fullLimit} 分。`,
      remainingPoints: Math.max(0, cap - used),
      dailyLimit: cap,
      resetAt: new Date(resetAtMs).toISOString(),
      mode,
      subject,
      degraded: false,
    }
  }

  function burstExceeded({ mode, subject, config, burst, used, resetAtMs }) {
    const retryAfterSec = Math.max(1, burst.ttlSec ?? BURST_WINDOW_SEC)
    return {
      ok: false,
      reason: 'burst',
      charged: false,
      points: 0,
      retryAfterSec,
      error: `请求太频繁：同一账号每分钟最多 ${config.burstPerMin} 次，请 ${retryAfterSec} 秒后再试。`,
      remainingPoints: Math.max(0, config.dailyPoints - used),
      dailyLimit: config.dailyPoints,
      resetAt: new Date(resetAtMs).toISOString(),
      mode,
      subject,
      degraded: false,
    }
  }

  async function consumeWith(be, { subject, mode, points, consumeBurst, skipDaily, ip }) {
    const config = configFor(mode)
    const current = now()
    const dayKey = shanghaiDayKey(current)
    const resetAtMs = nextShanghaiMidnight(current)
    const dailyKey = `bc:quota:daily:${mode}:${subject}:${dayKey}`
    const burstKey = `bc:quota:burst:${mode}:${subject}`
    const ttlSec = Math.max(60, Math.ceil((resetAtMs - current) / 1000) + 60)

    // 每日积分的账本：主体自己那本 + 演示模式的 IP 兜底那本。
    // 演示模式额外按 IP 兜一层（阈值更高），防止删掉匿名 Cookie 反复换身份刷额度。
    const buckets = []
    if (!skipDaily) {
      buckets.push({ key: dailyKey, limit: config.dailyPoints, kind: 'subject' })
      if (mode === QUOTA_MODE.DEMO && config.ipDailyCapPoints > 0 && ip) {
        buckets.push({ key: `bc:quota:daily-ip:${mode}:ip:${ip}:${dayKey}`, limit: config.ipDailyCapPoints, kind: 'ip-cap' })
      }
    }

    let used = 0
    for (const bucket of buckets) {
      const record = await be.readDaily(bucket.key)
      const bucketUsed = Number(record?.used ?? 0) || 0
      // 先看额度够不够：不够就直接拒，绝不先扣了再退。
      if (bucketUsed + points > bucket.limit) {
        return dailyExceeded({
          mode,
          subject,
          points,
          used: bucketUsed,
          config,
          resetAtMs,
          allLimits: resolveLimits(),
          limit: bucket.limit,
          reason: bucket.kind === 'ip-cap' ? 'daily-ip-cap' : 'daily',
        })
      }
      if (bucket.kind === 'subject') used = bucketUsed
    }

    if (consumeBurst) {
      const burst = await be.incrBurst(burstKey, BURST_WINDOW_SEC)
      if (burst.count > config.burstPerMin) {
        return burstExceeded({ mode, subject, config, burst, used, resetAtMs })
      }
    }

    if (points > 0 && buckets.length) {
      for (const bucket of buckets) {
        const after = await be.addDaily(bucket.key, points, ttlSec)
        const afterUsed = Number(after?.used ?? used + points) || 0
        if (afterUsed > bucket.limit) {
          // 并发下被别的请求抢先把额度用掉了：这一轮全部退还并拒绝。
          for (const done of buckets) await be.refundDaily(done.key, points)
          return dailyExceeded({
            mode,
            subject,
            points,
            used: Math.max(0, afterUsed - points),
            config,
            resetAtMs,
            allLimits: resolveLimits(),
            limit: bucket.limit,
            reason: bucket.kind === 'ip-cap' ? 'daily-ip-cap' : 'daily',
          })
        }
        if (bucket.kind === 'subject') used = afterUsed
      }
    }

    return {
      ok: true,
      reason: null,
      charged: points > 0,
      points,
      retryAfterSec: 0,
      error: null,
      remainingPoints: Math.max(0, config.dailyPoints - used),
      dailyLimit: config.dailyPoints,
      resetAt: new Date(resetAtMs).toISOString(),
      mode,
      subject,
      degraded: false,
    }
  }

  return {
    name: activeBackend.name,
    /**
     * 扣一次配额。
     * ・points = 0 且 skipDaily = true → 只做短窗防抖（审批恢复用，绝不碰日积分）；
     * ・points = 0（纯格式追问）→ 不扣日积分，但仍受短窗防抖约束。
     */
    async consume({ subject, mode = QUOTA_MODE.FULL, points = 1, consumeBurst = true, skipDaily = false, ip = '' } = {}) {
      const key = String(subject ?? 'unknown')
      try {
        return await consumeWith(activeBackend, { subject: key, mode, points, consumeBurst, skipDaily, ip: String(ip ?? '') })
      } catch (error) {
        // Redis 抖动 / 网络不通：按模式兜底，绝不 fail-closed 把正常用户挡在门外。
        const config = configFor(mode)
        const resetAtMs = nextShanghaiMidnight(now())
        if (mode === QUOTA_MODE.DEMO) {
          logger.warn?.(`[quota] 共享存储不可用（${error?.message ?? error}），演示模式回退到进程内存限流`)
          try {
            const fallback = await consumeWith(memoryBackend, { subject: key, mode, points, consumeBurst, skipDaily, ip: String(ip ?? '') })
            return { ...fallback, degraded: true }
          } catch (fallbackError) {
            logger.error?.(`[quota] 内存兜底也失败（${fallbackError?.message ?? fallbackError}）`)
          }
        } else {
          logger.error?.(`[quota] 共享存储不可用（${error?.message ?? error}），正式模式本次放行不扣积分`)
        }
        return {
          ok: true,
          reason: null,
          charged: false,
          points: 0,
          retryAfterSec: 0,
          error: null,
          remainingPoints: config.dailyPoints,
          dailyLimit: config.dailyPoints,
          resetAt: new Date(resetAtMs).toISOString(),
          mode,
          subject: key,
          degraded: true,
        }
      }
    },
    /** 只查不扣：给「剩余额度」展示用。 */
    async peek({ subject, mode = QUOTA_MODE.FULL } = {}) {
      const config = configFor(mode)
      const current = now()
      const key = `bc:quota:daily:${mode}:${subject}:${shanghaiDayKey(current)}`
      let used = 0
      try {
        used = Number((await activeBackend.readDaily(key))?.used ?? 0) || 0
      } catch {
        used = 0
      }
      return {
        used,
        remainingPoints: Math.max(0, config.dailyPoints - used),
        dailyLimit: config.dailyPoints,
        resetAt: new Date(nextShanghaiMidnight(current)).toISOString(),
        mode,
        subject: String(subject ?? 'unknown'),
      }
    },
  }
}

let defaultStore = null
let storeOverride = null

/** 进程级默认配额存储（第一次用时才创建，避免导入即读环境变量）。 */
export function getQuotaStore() {
  if (storeOverride) return storeOverride
  defaultStore ??= createQuotaStore({ backend: resolveQuotaBackend() })
  return defaultStore
}

export function setQuotaStoreForTests(store) {
  storeOverride = store
}

export function resetQuotaStoreForTests() {
  storeOverride = null
  defaultStore = null
}
