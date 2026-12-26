// 模型访问凭证。演示登录只签发受限凭证，非演示登录需要密码和 Google 授权。
// MODEL_SWITCH_SECRET 独立于密码，所有模型请求都在服务端校验签名和有效期。
import { googleConfig, googleLogin } from './google-login.mjs'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { createRateLimiter, getClientIp } from './guards.mjs'
import {
  loadDeepSeekConfig,
  loadModelConfig,
  loadModelSwitch,
  validateModelSwitch,
  SWITCH_CODE_LENGTH,
  MODEL_SWITCH_SECRET_MIN_LENGTH,
  MODEL_SWITCH_SECRET_HINT,
} from './env.mjs'

export const MODEL_IDS = ['zhipu', 'deepseek']

// 凭证有效期：只覆盖一次「打开开关后继续聊天」的时长。用户重新打开开关会拿到新凭证，
// 所以这里不需要很短；太长也只是让人少输几次密码，风险由服务端限流兜住。
export const DEFAULT_TOKEN_TTL_MS = 12 * 60 * 60 * 1000
// 演示凭证：只允许智谱、无需密码，比完整凭证更短，降低被滥用的窗口。
export const DEMO_TOKEN_TTL_MS = 60 * 60 * 1000
// 密码错误限流：6 位字母数字虽然空间更大，但不拦仍可被脚本慢慢试出来。
const VERIFY_PER_MIN = 6
// 演示凭证签发限流：无需密码，按 IP 限流，防止公开链接被用来白嫖智谱额度。
const DEMO_ISSUE_PER_MIN = 30

function jsonResponse(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) })
  res.end(body)
}

async function readJsonBody(req, maxBytes = 8 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBytes) throw new Error('body too large')
    chunks.push(chunk)
  }
  if (!chunks.length) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

/** 常量时间比较：先各自摘要成等长 buffer，避免长度差异和逐字符比较泄露信息。 */
export function safeEqual(left, right) {
  const digest = value => createHmac('sha256', 'model-switch-compare').update(String(value ?? '')).digest()
  return timingSafeEqual(digest(left), digest(right))
}

export function isSwitchCode(value) {
  // 只认字符串：前端传的是文本，6 位字母或数字，空白与符号一律当非法输入
  return typeof value === 'string' && new RegExp(`^[A-Za-z0-9]{${SWITCH_CODE_LENGTH}}$`).test(value)
}

function sign(secret, payload) {
  return createHmac('sha256', secret).update(payload).digest('base64url')
}

/** 签发「模型已解锁」凭证；payload 不透明，带版本、过期时间与可选 scope。 */
export function issueModelToken({ secret, ttlMs = DEFAULT_TOKEN_TTL_MS, now = Date.now(), scope, userId } = {}) {
  if (!secret) return null
  const data = { v: 2, exp: now + ttlMs }
  if (scope) data.scope = scope
  if (userId) data.sub = userId
  const payload = Buffer.from(JSON.stringify(data)).toString('base64url')
  return `${payload}.${sign(secret, payload)}`
}

/** 校验并解出凭证：返回 { ok, scope }。scope 为 null 表示完整凭证（未限定模型），'demo' 表示演示凭证（只允许智谱）。 */
export function decodeModelToken(token, { secret, now = Date.now() } = {}) {
  if (!secret || typeof token !== 'string') return { ok: false, scope: null }
  const parts = token.split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, scope: null }
  const [payload, signature] = parts
  if (!safeEqual(signature, sign(secret, payload))) return { ok: false, scope: null }
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    if (data?.v !== 2 || !(Number(data.exp) > now)) return { ok: false, scope: null }
    return { ok: true, scope: typeof data.scope === 'string' ? data.scope : null }
  } catch {
    return { ok: false, scope: null }
  }
}

export function verifyModelToken(token, { secret, now = Date.now() } = {}) {
  return decodeModelToken(token, { secret, now }).ok
}

/**
 * 为这一轮聊天挑模型：凭证有效才放行，requested 只决定用哪一个。
 * 两个开关都开时前端传 deepseek；凭证缺失/过期一律拒绝，不回退到任何默认模型。
 */
export function resolveChatModel({
  requested,
  token,
  now = Date.now(),
  switchConfig = loadModelSwitch(),
  zhipuConfig = loadModelConfig(),
  deepseekConfig = loadDeepSeekConfig(),
} = {}) {
  const check = validateModelSwitch(switchConfig)
  if (!check.ok) return { error: `服务端配置不完整：${check.errors.join('；')}` }
  // 签名密钥只认 MODEL_SWITCH_SECRET：退回用密码签名的话，凭证一泄露就能离线穷举出密码。
  if (!verifyModelToken(token, { secret: switchConfig.secret, now })) {
    return { error: '模型访问已失效，请重新验证' }
  }

  const model = requested === 'deepseek' ? 'deepseek' : 'zhipu'
  const config = model === 'deepseek' ? deepseekConfig : zhipuConfig
  if (model === 'deepseek' && !config.baseUrl) {
    return { error: '服务端未配置 DEEPSEEK_BASE_URL：DeepSeek 必须显式指定上游地址，服务端不会回退到任何内置地址' }
  }
  if (!config.apiKey) {
    return { error: model === 'deepseek' ? '服务端未配置 DEEPSEEK_API_KEY' : '服务端未配置 ZHIPU_API_KEY' }
  }
  return { model, config }
}

/** 单个模型配置不可用的原因；可用返回 null。 */
export function modelConfigProblem(model, config) {
  if (model === 'deepseek' && !config.baseUrl) {
    return '服务端未配置 DEEPSEEK_BASE_URL：DeepSeek 必须显式指定上游地址，服务端不会回退到任何内置地址'
  }
  if (!config.apiKey) {
    return model === 'deepseek' ? '服务端未配置 DEEPSEEK_API_KEY' : '服务端未配置 ZHIPU_API_KEY'
  }
  return null
}

/**
 * 按降级链依次执行 fn(config)；fn 抛错且未中止时换下一个模型，全部失败抛最后一个错误。
 * 供 /api/chat 的模型调用循环使用：降级发生在「单次模型调用」这一层（工具尚未执行），
 * 所以换模型重试不会重复执行工具或重复写入；一旦 isAborted() 为真（用户主动停止 / 连接断开）
 * 立即抛错，不再降级。
 */
export async function withModelFallback(configs, fn, { isAborted = () => false, onFallback } = {}) {
  let lastError = null
  for (let index = 0; index < configs.length; index++) {
    const config = configs[index]
    try {
      return await fn(config)
    } catch (error) {
      lastError = error
      if (isAborted()) throw error
      // 只有确实还有下一个模型、且调用方提供了回调时才通知；最后一个失败不虚报降级。
      if (typeof onFallback === 'function' && index + 1 < configs.length) {
        onFallback(config, configs[index + 1], error)
      }
    }
  }
  throw lastError ?? new Error('没有可用的模型')
}

/**
 * 为这一轮聊天选出「模型降级链」（2026-12-11）：
 * ・显式智谱（演示模式前端强制 zhipu，或用户只开智谱）→ 只允许智谱；
 * ・其余（含缺省）→ 非演示模式默认 DeepSeek，DeepSeek 没配 / 失败时降级到智谱。
 * 返回 models 按顺序尝试的 [{model, config}]；一个都不可用时返回 error。
 * 凭证校验与 resolveChatModel 一致：没有有效凭证一律拒绝，不回退到任何默认模型。
 */
export function resolveChatModels({
  requested,
  token,
  now = Date.now(),
  switchConfig = loadModelSwitch(),
  zhipuConfig = loadModelConfig(),
  deepseekConfig = loadDeepSeekConfig(),
} = {}) {
  const secret = String(switchConfig.secret ?? '')
  if (secret.length < MODEL_SWITCH_SECRET_MIN_LENGTH || secret === String(switchConfig.password ?? '')) {
    return { models: [], error: '服务端模型签名密钥未配置或不安全' }
  }
  const decoded = decodeModelToken(token, { secret: switchConfig.secret, now })
  if (!decoded.ok) {
    return { models: [], error: '模型访问已失效，请重新验证' }
  }
  if (decoded.scope !== 'demo') {
    const check = validateModelSwitch(switchConfig)
    if (!check.ok) return { models: [], error: `服务端配置不完整：${check.errors.join('；')}` }
  }

  // 演示凭证（scope: demo）只允许智谱：即使请求里点名 deepseek 也强制智谱，
  // 前端即使持有完整凭证，演示模式也不会因此拿到 DeepSeek。
  const order = decoded.scope === 'demo' ? ['zhipu'] : (requested === 'zhipu' ? ['zhipu'] : ['deepseek', 'zhipu'])
  const models = []
  const errors = []
  for (const model of order) {
    const config = model === 'deepseek' ? deepseekConfig : zhipuConfig
    const problem = modelConfigProblem(model, config)
    if (problem) { errors.push(problem); continue }
    models.push({ model, config })
  }
  if (!models.length) {
    return { models: [], error: errors[0] ?? '没有可用的模型配置' }
  }
  return { models, error: null, scope: decoded.scope }
}

// 密码仅启动 Google 授权。完成一次性 PKCE 交换后才签发模型凭证。
export function createModelAuthHandler({
  config = googleConfig(), request = fetch,
  switchConfig = loadModelSwitch(),
  now = Date.now,
  limiter = createRateLimiter({ max: VERIFY_PER_MIN, windowMs: 60_000 }),
} = {}) {
  return async function handleModelAuth(req, res) {
    if (req.method !== 'POST') {
      jsonResponse(res, 405, { ok: false, error: 'method not allowed' })
      return
    }

    const rate = limiter.check(getClientIp(req))
    if (!rate.ok) {
      res.setHeader?.('Retry-After', String(rate.retryAfterSec))
      jsonResponse(res, 429, { ok: false, error: `尝试次数过多，请 ${rate.retryAfterSec} 秒后再试` })
      return
    }

    let body
    try {
      body = await readJsonBody(req)
    } catch {
      jsonResponse(res, 400, { ok: false, error: 'invalid JSON body' })
      return
    }

    const check = validateModelSwitch(switchConfig)
    if (!check.ok) {
      jsonResponse(res, 500, { ok: false, error: `服务端配置不完整：${check.errors.join('；')}` })
      return
    }

    const completing = body?.action === 'google-callback'
    if (!completing) {
      const password = String(body?.password ?? '').trim()
      if (!isSwitchCode(password) || !safeEqual(password.toLowerCase(), switchConfig.password.toLowerCase())) {
        jsonResponse(res, 401, { ok: false, error: '密码错误，请重新输入' })
        return
      }
    }
    const issuedAt = now()
    res.setHeader('Cache-Control', 'no-store')
    try {
      const result = await googleLogin({
        config, secret: switchConfig.secret, req, res, request, now: issuedAt,
        code: completing ? body.code ?? null : undefined,
      })
      if (result.redirect) return jsonResponse(res, 200, { ok: true, redirect: result.redirect })
      const token = issueModelToken({ secret: switchConfig.secret, now: issuedAt, userId: result.account.id })
      jsonResponse(res, 200, { ok: true, account: result.account, token, expiresAt: issuedAt + DEFAULT_TOKEN_TTL_MS })
    } catch {
      jsonResponse(res, completing ? 401 : 503, { ok: false, error: completing
        ? '谷歌授权失败或已过期，请重新登录' : '谷歌登录暂不可用，请稍后重试' })
    }
  }
}

/**
 * POST /api/model/demo —— 签发「演示模式」凭证。
 * 无需密码，但：
 * ・带 scope:"demo"，/api/chat 校验后只允许智谱，不能借此调用 DeepSeek 或进入非演示模式；
 * ・按 IP 限流（复用 createRateLimiter），防止公开链接白嫖智谱额度；
 * ・签名密钥仍走 MODEL_SWITCH_SECRET，前端拿不到任何明文密钥。
 */
export function createDemoModelAuthHandler({
  switchConfig = loadModelSwitch(),
  now = Date.now,
  limiter = createRateLimiter({ max: DEMO_ISSUE_PER_MIN, windowMs: 60_000 }),
} = {}) {
  return async function handleDemoModelAuth(req, res) {
    if (req.method !== 'POST') {
      jsonResponse(res, 405, { ok: false, error: 'method not allowed' })
      return
    }

    const rate = limiter.check(getClientIp(req))
    if (!rate.ok) {
      res.setHeader?.('Retry-After', String(rate.retryAfterSec))
      jsonResponse(res, 429, { ok: false, error: `尝试次数过多，请 ${rate.retryAfterSec} 秒后再试` })
      return
    }

    // 只要求签名密钥可用（无需密码）；密钥缺失/过短时演示模式拿不到凭证，走明确报错。
    const secret = String(switchConfig.secret ?? '')
    if (secret.length < MODEL_SWITCH_SECRET_MIN_LENGTH || secret === String(switchConfig.password ?? '')) {
      jsonResponse(res, 500, {
        ok: false,
        error: `服务端未配置模型签名密钥，演示模式暂时不可用（生成方式：${MODEL_SWITCH_SECRET_HINT}）`,
      })
      return
    }

    const issuedAt = now()
    const token = issueModelToken({ secret, now: issuedAt, scope: 'demo', ttlMs: DEMO_TOKEN_TTL_MS })
    if (!token) {
      jsonResponse(res, 500, { ok: false, error: '演示凭证签发失败' })
      return
    }
    jsonResponse(res, 200, { ok: true, token, expiresAt: issuedAt + DEMO_TOKEN_TTL_MS, scope: 'demo' })
  }
}
