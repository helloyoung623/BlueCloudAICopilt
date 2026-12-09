import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const DEFAULT_ENV_FILE = path.join(ROOT, '.env.local')

export const DEFAULT_BASE_URL = 'https://open.bigmodel.cn/api/paas/v4'
export const DEFAULT_MODEL = 'glm-4-flash'
// DeepSeek 两套上游，按 API Key 前缀自动选择（线上只需要配 DEEPSEEK_API_KEY 一项）：
//   sk-        → 官方 API。Vercel（境外机房）出网稳定，推荐；模型名用当前官方文档的 deepseek-v4-flash。
//   gpustack_  → 自建 GPUStack 网关。key 由 GPUStack 签发，发给官方必 401；
//                但该网关在大陆、非标准端口 32473，Vercel 函数常因 TCP 握手超时连不上。
// 显式配置 DEEPSEEK_BASE_URL / DEEPSEEK_MODEL 时，以显式配置为准。
export const OFFICIAL_DEEPSEEK_BASE_URL = 'https://api.deepseek.com'
export const OFFICIAL_DEEPSEEK_MODEL = 'deepseek-v4-flash'
export const DEFAULT_DEEPSEEK_BASE_URL = 'https://52op.xyz:32473/gpustack/v1'
export const DEFAULT_DEEPSEEK_MODEL = 'deepseek-v4.1-flash-1017'
// 模型开关密码：打开任意一个模型都要先输入这 6 位数字密码（前端只负责收集，比对在服务端）。
export const SWITCH_CODE_LENGTH = 6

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

/**
 * DeepSeek 配置：key 缺省时也能启动，只有真正切到 DeepSeek 时才报错。
 * 官方 key（sk- 前缀）自动走官方 API，GPUStack key 继续走原网关；显式 BASE_URL/MODEL 优先。
 */
export function loadDeepSeekConfig(options = {}) {
  const filePath = options.envFile ?? DEFAULT_ENV_FILE
  const fromFile = parseEnvFile(filePath)
  // 与 loadModelConfig 不同：这里要区分「没配」和「配了空串」，空串也算显式覆盖。
  const readRaw = key => {
    const value = process.env[key] ?? fromFile[key]
    return value === undefined ? undefined : String(value).trim()
  }

  const apiKey = normalizeApiKey(readRaw('DEEPSEEK_API_KEY'))
  const official = /^sk-/i.test(apiKey)
  const defaultBaseUrl = official ? OFFICIAL_DEEPSEEK_BASE_URL : DEFAULT_DEEPSEEK_BASE_URL
  const defaultModel = official ? OFFICIAL_DEEPSEEK_MODEL : DEFAULT_DEEPSEEK_MODEL
  let rawBaseUrl = readRaw('DEEPSEEK_BASE_URL')
  let rawModel = readRaw('DEEPSEEK_MODEL')
  // 历史上 .env.example 曾把 GPUStack 的基址/模型写成非注释行，Vercel 上可能残留旧值。
  // 换成 sk- key 后若还带着这两个旧值，会继续打不通 / 官方报 404；这里把它们视同未配置。
  if (official && rawBaseUrl?.replace(/\/+$/, '') === DEFAULT_DEEPSEEK_BASE_URL) rawBaseUrl = undefined
  if (official && rawModel === DEFAULT_DEEPSEEK_MODEL) rawModel = undefined

  return {
    apiKey,
    baseUrl: (rawBaseUrl || defaultBaseUrl).replace(/\/+$/, ''),
    model: rawModel || defaultModel,
    provider: official ? 'official' : 'gpustack',
  }
}

/**
 * 模型开关密码。password 用于比对，secret 用于给「已解锁」凭证签名；
 * 没单独配 secret 时退化为用 password 签名，少一个要维护的环境变量。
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

/** 密码必须是 6 位数字：前端是六格输入，位数和类型都定死。 */
export function validateModelSwitch(switchConfig = {}) {
  const errors = []
  const password = String(switchConfig.password ?? '')
  if (!password) {
    errors.push('MODEL_SWITCH_PASSWORD 为空，模型开关无法启用（需在 Vercel 环境变量里配置 6 位数字密码）')
  } else if (!new RegExp(`^\\d{${SWITCH_CODE_LENGTH}}$`).test(password)) {
    errors.push(`MODEL_SWITCH_PASSWORD 必须是 ${SWITCH_CODE_LENGTH} 位数字`)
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

  console.log('模型配置检查')
  console.log(`  配置文件: ${envFile}`)
  console.log(`  智谱 Key:  ${maskSecret(config.apiKey)}`)
  console.log(`  智谱地址:  ${config.baseUrl}`)
  console.log(`  智谱模型:  ${config.model}`)
  console.log(`  DS Key:    ${maskSecret(deepseek.apiKey)}`)
  console.log(`  DS 上游:   ${deepseek.provider === 'official' ? '官方 API（sk- key 自动识别）' : 'GPUStack 网关（gpustack_ key）'}`)
  console.log(`  DS 地址:   ${deepseek.baseUrl}`)
  console.log(`  DS 模型:   ${deepseek.model}`)
  console.log(`  开关密码:  ${modelSwitch.password ? `${modelSwitch.password.length} 位` : '(未配置)'}`)

  for (const error of [...safety.errors, ...result.errors, ...switchResult.errors]) {
    console.log(`  [错误] ${error}`)
  }
  for (const warning of result.warnings) {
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
