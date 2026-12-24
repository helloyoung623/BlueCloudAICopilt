import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { modelRouteWarnings, readModelRouteConfig } from './model-router.mjs'
import { readLimit } from './guards.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const DEFAULT_ENV_FILE = path.join(ROOT, '.env.local')

export const DEFAULT_BASE_URL = 'https://open.bigmodel.cn/api/paas/v4'
export const DEFAULT_MODEL = 'glm-4-flash'
// DeepSeek 的上游地址不内置任何默认值：公开仓库里的默认基址等于把内部网关地址公开，
// 也会让「没配地址」悄悄变成「请求发给某个第三方」。必须显式配 DEEPSEEK_BASE_URL，
// 没配时按配置错误处理，由调用方（resolveChatModel）直接报错，不发任何请求。
export const DEFAULT_DEEPSEEK_BASE_URL = ''
export const DEFAULT_DEEPSEEK_MODEL = 'deepseek-v4.1-flash-1017'
// 模型开关密码：打开任意一个模型都要先输入这 6 位字母或数字密码（前端只负责收集，比对在服务端）。
export const SWITCH_CODE_LENGTH = 6
// 凭证签名密钥：独立于密码的高熵字符串，少于这个长度就挡不住离线穷举。
export const MODEL_SWITCH_SECRET_MIN_LENGTH = 32
// 缺失 secret 时给运维的生成命令，报错信息里原样带出来。
export const MODEL_SWITCH_SECRET_HINT = 'openssl rand -base64 32'
// 撞库脚本第一批就会试的 6 位字母数字密码。统一按小写比对。
const COMMON_WEAK_SWITCH_PASSWORDS = new Set([
  '123456',
  '654321',
  '111111',
  '000000',
  '121212',
  '112233',
  '123123',
  '123321',
  '666666',
  '888888',
  '999999',
  '520520',
  'abcdef',
  'fedcba',
  'abc123',
  '123abc',
  'qwerty',
  'asdfgh',
  'zxcvbn',
  'aaaaaa',
])

export function parseEnvFile(filePath = DEFAULT_ENV_FILE) {
  let content
  try {
    content = readFileSync(filePath, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    throw error
  }

  const result = {}
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const separator = line.indexOf('=')
    if (separator < 0) continue
    const key = line.slice(0, separator).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue

    let value = line.slice(separator + 1).trim()
    const quoted =
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    if (quoted) value = value.slice(1, -1)
    result[key] = value
  }
  return result
}

/**
 * API Key 规范化：Vercel 面板粘贴时常带引号、Bearer 前缀、换行或零宽字符。
 * 这些不会改变错误信息里显示的尾号，却会让上游判定 key 无效（401）；
 * 这里统一清掉，只保留 key 本体。正常 key 不含空白，不受影响。
 */
export function normalizeApiKey(value) {
  let key = String(value ?? '').replace(/^\uFEFF/, '').trim()
  key = key.replace(/^Bearer\s+/i, '').trim()
  key = key.replace(/^["'`]+|["'`]+$/g, '').trim()
  return key.replace(/[\s\u200B-\u200D\uFEFF]/g, '')
}

export function loadModelConfig(options = {}) {
  const filePath = options.envFile ?? DEFAULT_ENV_FILE
  const fromFile = parseEnvFile(filePath)
  const read = (key, fallback = '') => {
    const value = process.env[key] ?? fromFile[key] ?? fallback
    return String(value).trim()
  }

  return {
    apiKey: normalizeApiKey(read('ZHIPU_API_KEY')),
    baseUrl: read('ZHIPU_BASE_URL', DEFAULT_BASE_URL).replace(/\/+$/, ''),
    model: read('ZHIPU_MODEL', DEFAULT_MODEL),
  }
}

/** DeepSeek 配置：key 缺省时也能启动，只有真正切到 DeepSeek 时才报错。 */
export function loadDeepSeekConfig(options = {}) {
  const filePath = options.envFile ?? DEFAULT_ENV_FILE
  const fromFile = parseEnvFile(filePath)
  const read = (key, fallback = '') => {
    const value = process.env[key] ?? fromFile[key] ?? fallback
    return String(value).trim()
  }

  return {
    apiKey: normalizeApiKey(read('DEEPSEEK_API_KEY')),
    baseUrl: read('DEEPSEEK_BASE_URL', DEFAULT_DEEPSEEK_BASE_URL).replace(/\/+$/, ''),
    model: read('DEEPSEEK_MODEL', DEFAULT_DEEPSEEK_MODEL),
  }
}

/**
 * 模型开关配置：password 用于比对，secret 用于给「已解锁」凭证签名。
 * 两者必须都配：secret 缺失时不再退回用 password 签名 —— 6 位数字只有 100 万种组合，
 * 凭证一旦泄露就能离线穷举出密码，进而伪造任意凭证。
 */
export function loadModelSwitch(options = {}) {
  const filePath = options.envFile ?? DEFAULT_ENV_FILE
  const fromFile = parseEnvFile(filePath)
  const read = (key, fallback = '') => {
    const value = process.env[key] ?? fromFile[key] ?? fallback
    return String(value).trim()
  }

  return {
    password: read('MODEL_SWITCH_PASSWORD'),
    secret: read('MODEL_SWITCH_SECRET'),
  }
}

/**
 * 配额（加权积分限流）默认额度：演示模式每人每天 10 分、每分钟 10 次；
 * 正式模式（已输 6 位密码解锁）每天 200 分、每分钟 30 次。
 * 都能用环境变量覆盖，见 .env.example。
 */
export const DEFAULT_QUOTA_LIMITS = {
  // ipDailyCapPoints：演示模式额外按 IP 兜底的每日上限（防止删掉匿名 Cookie 反复换身份刷额度）。
  demo: { dailyPoints: 10, burstPerMin: 10, ipDailyCapPoints: 50 },
  full: { dailyPoints: 200, burstPerMin: 30, ipDailyCapPoints: 0 },
}

/**
 * 配额配置：跨实例共享存储（Upstash Redis REST）+ 两层额度。
 * 没配 Redis 时只返回额度，存储后端由调用方回退到进程内存（见 server/quota-store.mjs）。
 */
export function loadQuotaConfig(options = {}) {
  const filePath = options.envFile ?? DEFAULT_ENV_FILE
  const fromFile = parseEnvFile(filePath)
  const read = (key, fallback = '') => {
    const value = process.env[key] ?? fromFile[key] ?? fallback
    return String(value).trim()
  }

  return {
    redisUrl: read('UPSTASH_REDIS_REST_URL'),
    redisToken: read('UPSTASH_REDIS_REST_TOKEN'),
    limits: {
      demo: {
        dailyPoints: readLimit(read('DEMO_DAILY_QUOTA_POINTS'), DEFAULT_QUOTA_LIMITS.demo.dailyPoints),
        burstPerMin: readLimit(read('CHAT_BURST_DEMO_PER_MIN'), DEFAULT_QUOTA_LIMITS.demo.burstPerMin),
        ipDailyCapPoints: readLimit(read('DEMO_DAILY_IP_CAP_POINTS'), DEFAULT_QUOTA_LIMITS.demo.ipDailyCapPoints),
      },
      full: {
        dailyPoints: readLimit(read('FULL_DAILY_QUOTA_POINTS'), DEFAULT_QUOTA_LIMITS.full.dailyPoints),
        burstPerMin: readLimit(read('CHAT_BURST_FULL_PER_MIN'), DEFAULT_QUOTA_LIMITS.full.burstPerMin),
      },
    },
  }
}

/**
 * 模型分档配置的来源合并：进程环境变量优先，.env.local 兜底 —— 与 loadModelConfig /
 * loadDeepSeekConfig / loadModelSwitch 完全相同的约定。只取实际生效的那一个来源，
 * 这样 warning 也不会对「已经被环境变量覆盖的文件非法值」误报。
 */
function modelRouteEnv(options = {}) {
  const filePath = options.envFile ?? DEFAULT_ENV_FILE
  const fromFile = parseEnvFile(filePath)
  const merged = {}
  for (const key of ['MODEL_ROUTE_FAST', 'MODEL_ROUTE_STRONG']) {
    const value = process.env[key] ?? fromFile[key]
    if (value !== undefined) merged[key] = String(value).trim()
  }
  return merged
}

/** 模型分档配置：非法值由 readModelRouteConfig 回退默认值，绝不把未知模型放进路由。 */
export function loadModelRouteConfig(options = {}) {
  return readModelRouteConfig(modelRouteEnv(options))
}

/** env:check 用的分档 warning，与 loadModelRouteConfig 读同一份合并后的配置。 */
export function modelRouteConfigWarnings(options = {}) {
  return modelRouteWarnings(modelRouteEnv(options))
}

/** 6 位字母数字密码里的弱值：重复、连续、常见撞库值。返回原因文本，空字符串表示不算弱密码。 */
export function describeWeakSwitchPassword(password) {
  const raw = String(password ?? '')
  const value = raw.toLowerCase()
  if (value.length < 2) return ''
  if (COMMON_WEAK_SWITCH_PASSWORDS.has(value)) {
    return `是常见弱密码（${raw}），撞库脚本第一批就会试它`
  }
  if (/^(.)\1+$/i.test(value)) {
    return '所有位都是同一个字符，实际只有几十种可能'
  }
  const chars = [...value]
  const step = chars[1].charCodeAt(0) - chars[0].charCodeAt(0)
  if ((step === 1 || step === -1) && chars.every((char, index) => index === 0 || char.charCodeAt(0) - chars[index - 1].charCodeAt(0) === step)) {
    return '是连续递增/递减字符，实际只有几十种可能'
  }
  if (/^(.{2,3})\1+$/i.test(value)) {
    return '由重复的字符片段拼成，组合数太少'
  }
  return ''
}

/**
 * 模型开关配置校验。密码必须是 6 位字母或数字（不区分大小写）且不是弱值；
 * 签名密钥必须存在、至少 32 个字符，并且不能复用密码。
 */
export function validateModelSwitch(switchConfig = {}) {
  const errors = []
  const password = String(switchConfig.password ?? '')
  const secret = String(switchConfig.secret ?? '')

  if (!password) {
    errors.push('MODEL_SWITCH_PASSWORD 为空，模型开关无法启用（需在 Vercel 环境变量里配置 6 位字母或数字密码）')
  } else if (!new RegExp(`^[A-Za-z0-9]{${SWITCH_CODE_LENGTH}}$`).test(password)) {
    errors.push(`MODEL_SWITCH_PASSWORD 必须是 ${SWITCH_CODE_LENGTH} 位字母或数字`)
  } else {
    const weakReason = describeWeakSwitchPassword(password)
    if (weakReason) {
      errors.push(`MODEL_SWITCH_PASSWORD ${weakReason}，请换一个没有规律的 ${SWITCH_CODE_LENGTH} 位字母数字密码`)
    }
  }

  if (!secret) {
    errors.push(
      `MODEL_SWITCH_SECRET 为空：凭证签名必须用独立密钥，不能拿密码凑合（否则拿到一个凭证就能离线穷举出密码）。生成方式：${MODEL_SWITCH_SECRET_HINT}`,
    )
  } else if (secret === password) {
    errors.push('MODEL_SWITCH_SECRET 不能与 MODEL_SWITCH_PASSWORD 相同，签名密钥必须是独立的高熵字符串')
  } else if (secret.length < MODEL_SWITCH_SECRET_MIN_LENGTH) {
    errors.push(
      `MODEL_SWITCH_SECRET 只有 ${secret.length} 个字符，至少需要 ${MODEL_SWITCH_SECRET_MIN_LENGTH} 个。重新生成：${MODEL_SWITCH_SECRET_HINT}`,
    )
  }

  return { ok: errors.length === 0, errors }
}

export function checkEnvFileSafety(filePath = DEFAULT_ENV_FILE) {
  const errors = []
  for (const key of Object.keys(parseEnvFile(filePath))) {
    if (!key.startsWith('VITE_')) continue
    if (/KEY|SECRET|TOKEN|PASSWORD/i.test(key)) {
      errors.push(`${key} 带 VITE_ 前缀，会被打包进前端，必须去掉前缀`)
    }
  }
  return { ok: errors.length === 0, errors }
}

export function validateModelConfig(config) {
  const errors = []
  const warnings = []
  const key = config.apiKey ?? ''

  if (!key) {
    errors.push('ZHIPU_API_KEY 为空，请把真实 key 粘贴到 .env.local 的等号右边')
  } else {
    if (/^(your-|changeme|placeholder|xxx|sk-xxxx)/i.test(key)) {
      errors.push('ZHIPU_API_KEY 仍是占位符')
    }
    if (/\s/.test(key)) {
      errors.push('ZHIPU_API_KEY 含空白字符，粘贴时可能带了多余内容')
    }
    if (key.length < 20) {
      errors.push(`ZHIPU_API_KEY 长度只有 ${key.length}，疑似不完整`)
    }
  }

  let url
  try {
    url = new URL(config.baseUrl ?? '')
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
      errors.push('ZHIPU_BASE_URL 必须是 https，本地模型才允许 http')
    }
  } catch {
    errors.push('ZHIPU_BASE_URL 不是合法地址')
  }

  if (!(config.model ?? '').trim()) {
    errors.push('ZHIPU_MODEL 为空')
  } else if (!/flash/i.test(config.model)) {
    warnings.push('当前 ZHIPU_MODEL 不是 flash 免费档，调用会消耗账户余额')
  }

  if (url && /open\.bigmodel\.cn/.test(url.hostname)) {
    warnings.push('内置 key 为全体用户共享，上线前必须加每用户调用配额')
  }

  return { ok: errors.length === 0, errors, warnings }
}

export function maskSecret(value) {
  if (!value) return '(未配置)'
  if (value.length <= 12) return '****'
  return `${value.slice(0, 3)}****${value.slice(-4)}`
}

function runCheck() {
  const envFile = DEFAULT_ENV_FILE
  const config = loadModelConfig({ envFile })
  const deepseek = loadDeepSeekConfig({ envFile })
  const modelSwitch = loadModelSwitch({ envFile })
  const safety = checkEnvFileSafety(envFile)
  const result = validateModelConfig(config)
  const switchResult = validateModelSwitch(modelSwitch)
  const routeWarnings = modelRouteConfigWarnings({ envFile })

  console.log('模型配置检查')
  console.log(`  配置文件: ${envFile}`)
  console.log(`  智谱 Key:  ${maskSecret(config.apiKey)}`)
  console.log(`  智谱地址:  ${config.baseUrl}`)
  console.log(`  智谱模型:  ${config.model}`)
  console.log(`  DS Key:    ${maskSecret(deepseek.apiKey)}`)
  console.log(`  DS 地址:   ${deepseek.baseUrl}`)
  console.log(`  DS 模型:   ${deepseek.model}`)
  console.log(`  开关密码:  ${modelSwitch.password ? `${modelSwitch.password.length} 位` : '(未配置)'}`)
  console.log(`  签名密钥:  ${modelSwitch.secret ? `${modelSwitch.secret.length} 个字符` : '(未配置)'}`)

  for (const error of [...safety.errors, ...result.errors, ...switchResult.errors]) {
    console.log(`  [错误] ${error}`)
  }
  for (const warning of [...result.warnings, ...routeWarnings]) {
    console.log(`  [提示] ${warning}`)
  }

  if (safety.ok && result.ok && switchResult.ok) {
    console.log('  检查通过')
  } else {
    console.log('  检查未通过')
  }

  process.exitCode = safety.ok && result.ok && switchResult.ok ? 0 : 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCheck()
}
