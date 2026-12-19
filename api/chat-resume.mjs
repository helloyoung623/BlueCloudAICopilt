// Vercel Serverless：审批后恢复已有 LangGraph checkpoint。
import { handleChatResume, getStartupErrors } from '../server/index.mjs'
import { checkBodySize, createRateLimiter, getClientIp, readLimit, DEFAULT_MAX_BODY_BYTES, DEFAULT_RATE_PER_MIN } from '../server/guards.mjs'
const MAX_BODY_BYTES = readLimit(process.env.CHAT_MAX_BODY_BYTES, DEFAULT_MAX_BODY_BYTES)
const limiter = createRateLimiter({ max: readLimit(process.env.CHAT_RATE_LIMIT_PER_MIN, DEFAULT_RATE_PER_MIN) })
export default async function handler(req, res) {
  if (req.method !== 'POST') { res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: 'method not allowed' })); return }
  const errors = getStartupErrors()
  if (errors.length) { res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: errors.join('；') })); return }
  const size = checkBodySize(req, MAX_BODY_BYTES)
  if (!size.ok) { res.writeHead(size.status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: size.error })); return }
  const rate = limiter.check(getClientIp(req))
  if (!rate.ok) { res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8', 'Retry-After': String(rate.retryAfterSec) }); res.end(JSON.stringify({ error: `请求太频繁，请 ${rate.retryAfterSec} 秒后再试` })); return }
  return handleChatResume(req, res).catch(error => { if (!res.headersSent) { res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: error?.message ?? 'internal error' })) } else res.end() })
}
