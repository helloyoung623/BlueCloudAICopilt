// Vercel Serverless：只读核验审批状态。刷新后前端不能仅凭 localStorage 恢复按钮，
// 必须先查这里确认服务端仍有该审批且仍待确认。核验过程绝不批准 / 恢复 / 执行工具。
import { handleApprovalStatus } from '../server/index.mjs'
import { createRateLimiter, getClientIp } from '../server/guards.mjs'

const limiter = createRateLimiter({ max: 60, windowMs: 60_000 })
export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'method not allowed' }))
    return
  }
  const rate = limiter.check(getClientIp(req))
  if (!rate.ok) {
    res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8', 'Retry-After': String(rate.retryAfterSec) })
      .end(JSON.stringify({ error: `请求太频繁，请 ${rate.retryAfterSec} 秒后再试` }))
    return
  }
  return handleApprovalStatus(req, res).catch(error => {
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
        .end(JSON.stringify({ error: error?.message ?? 'internal error' }))
    } else res.end()
  })
}
