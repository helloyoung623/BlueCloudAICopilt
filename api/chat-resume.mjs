// Vercel Serverless：审批后恢复已有 LangGraph checkpoint。
import { handleChatResume, getStartupErrors } from '../server/index.mjs'
import { checkBodySize, readLimit, DEFAULT_MAX_BODY_BYTES } from '../server/guards.mjs'
// 可选环境变量：CHAT_MAX_BODY_BYTES（请求体上限，默认 2MB）。
// 防抖限流在 handleChatResume 内部做：按人/凭证计费、跨实例共享，
// 而且审批恢复不算新的消费，不会重复扣每日积分。
const MAX_BODY_BYTES = readLimit(process.env.CHAT_MAX_BODY_BYTES, DEFAULT_MAX_BODY_BYTES)
export default async function handler(req, res) {
  if (req.method !== 'POST') { res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: 'method not allowed' })); return }
  const errors = getStartupErrors()
  if (errors.length) { res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: errors.join('；') })); return }
  const size = checkBodySize(req, MAX_BODY_BYTES)
  if (!size.ok) { res.writeHead(size.status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: size.error })); return }
  return handleChatResume(req, res).catch(error => { if (!res.headersSent) { res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: error?.message ?? 'internal error' })) } else res.end() })
}
