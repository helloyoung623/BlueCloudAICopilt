// 模型开关与访问凭证。
//
// 产品规则（2026-12-04）：用户菜单「模型」里智谱 / DeepSeek 两个开关默认都关闭，
// 打开任意一个都要先输入 6 位数字密码，关闭不需要密码。
//
// 密码只存在服务端环境变量里，前端永远拿不到明文，也拿不到「已解锁」的开关状态：
// 校验通过后签发一个 HMAC 凭证，/api/chat 必须带着它才允许调用模型。
// 签名密钥是独立的 MODEL_SWITCH_SECRET（≥32 字符），不复用密码 —— 否则凭证泄露即可离线穷举密码。
// 凭证放内存不落库 —— 用户每次打开开关都要重新输入密码，刷新页面即回到全部关闭。
import { createHmac, timingSafeEqual } from 'node:crypto'
import { createRateLimiter, getClientIp } from './guards.mjs'
import {
  loadDeepSeekConfig,
  loadModelConfig,
  loadModelSwitch,
  validateModelSwitch,
  SWITCH_CODE_LENGTH,
} from './env.mjs'

export const MODEL_IDS = ['zhipu', 'deepseek']

// 凭证有效期：只覆盖一次「打开开关后继续聊天」的时长。用户重新打开开关会拿到新凭证，
// 所以这里不需要很短；太长也只是让人少输几次密码，风险由服务端限流兜住。
export const DEFAULT_TOKEN_TTL_MS = 12 * 60 * 60 * 1000
// 密码错误限流：6 位数字一共 100 万种组合，不拦就能被慢慢试出来。
const VERIFY_PER_MIN = 6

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
  // 只认字符串：前端传的是文本，数字或空白一律当非法输入
  return typeof value === 'string' && new RegExp(`^\\d{${SWITCH_CODE_LENGTH}}$`).test(value)
}

function sign(secret, payload) {
  return createHmac('sha256', secret).update(payload).digest('base64url')
}

/** 签发「模型已解锁」凭证；payload 不透明，只带版本与过期时间。 */
export function issueModelToken({ secret, ttlMs = DEFAULT_TOKEN_TTL_MS, now = Date.now() } = {}) {
  if (!secret) return null
  const payload = Buffer.from(JSON.stringify({ v: 1, exp: now + ttlMs })).toString('base64url')
  return `${payload}.${sign(secret, payload)}`
}

export function verifyModelToken(token, { secret, now = Date.now() } = {}) {
  if (!secret || typeof token !== 'string') return false
  const parts = token.split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false
  const [payload, signature] = parts
  if (!safeEqual(signature, sign(secret, payload))) return false
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    return data?.v === 1 && Number(data.exp) > now
  } catch {
    return false
  }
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
    return { error: '模型未启用或解锁已失效，请在用户菜单「模型」中重新输入密码' }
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

/**
 * POST /api/model —— 校验 6 位密码，通过后返回凭证。
 * body: { password: string }  →  200 { ok: true, token, expiresAt } / 401 { ok: false, error }
 */
export function createModelAuthHandler({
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

    const password = String(body?.password ?? '').trim()
    if (!isSwitchCode(password) || !safeEqual(password, switchConfig.password)) {
      jsonResponse(res, 401, { ok: false, error: '密码错误，请重新输入' })
      return
    }

    const issuedAt = now()
    const token = issueModelToken({ secret: switchConfig.secret, now: issuedAt })
    jsonResponse(res, 200, { ok: true, token, expiresAt: issuedAt + DEFAULT_TOKEN_TTL_MS })
  }
}
