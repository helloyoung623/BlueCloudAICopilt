/**
 * 上游请求的重试策略。
 *
 * 背景：52op 那条 DeepSeek 中转（非标准端口 32473、大陆机房）在 Vercel 函数出网时会偶发
 * TCP 握手丢包，undici 默认 10s 连接超时后整轮直接失败，前端只看到「模型调用失败」。
 * 这类错误发生在握手阶段、还没有任何字节进出，重试一次既不会重复消费流，也不会重复计费。
 *
 * 只对「连不上 / 连接被掐断」类错误重试；4xx/5xx 与用户主动取消一律不重试：
 * 前者重试也是同样的结果，后者重试会与关闭连接打架。
 */
const RETRYABLE_CONNECT_CODES = new Set([
  'UND_ERR_CONNECT_TIMEOUT', // 握手超时（本次线上问题）
  'ETIMEDOUT',
  'ECONNRESET',
  'UND_ERR_SOCKET', // 对端提前关掉连接
  'EAI_AGAIN', // 机房 DNS 临时解析失败
])

export function isRetryableUpstreamError(error) {
  const code = error?.cause?.code ?? error?.code ?? ''
  return RETRYABLE_CONNECT_CODES.has(String(code))
}

/**
 * fetch 的包装：连不上时按 attempts 重试（默认 2 次，即最多再试一次）。
 * 返回值与 fetch 一致；只有全部尝试都失败才抛出最后一次的错误，保证 describeUpstreamError 仍能拿到 cause。
 */
export async function fetchUpstream(url, init = {}, options = {}) {
  const requested = Number(options.attempts)
  const attempts = Number.isFinite(requested) ? Math.max(1, Math.floor(requested)) : 2
  let lastError
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      // Optional local observation only; callback failures cannot affect transport or retry.
      try { options.onAttempt?.() } catch {}
      const response = await fetch(url, init)
      try { options.onResponse?.(response) } catch {}
      return response
    } catch (error) {
      lastError = error
      if (init?.signal?.aborted) break
      if (!isRetryableUpstreamError(error)) break
    }
  }
  throw lastError
}

/**
 * 解析上游非 2xx 响应体，给前端一句能直接用于排查的提示。
 * 官方 OpenAI 风格返回 { error: { message } }，GPUStack 网关返回顶层 { message }，
 * 两种都要认；401 额外点明是 API Key 问题，避免只显示「模型服务返回 401」。
 */
export function describeUpstreamResponse(status, detail) {
  let message = `模型服务返回 ${status}`
  try {
    const parsed = JSON.parse(detail)
    const raw = parsed?.error?.message ?? parsed?.message ?? (typeof parsed?.error === 'string' ? parsed.error : '')
    if (typeof raw === 'string' && raw.trim()) message = raw.trim()
  } catch { /* 响应不是 JSON，保留默认提示 */ }
  if (Number(status) === 401) return `模型认证失败：${message}（请检查服务端 DEEPSEEK_API_KEY / ZHIPU_API_KEY）`
  return message
}
