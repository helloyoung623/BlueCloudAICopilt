// Vercel Serverless：/api/chat → server/index.mjs 的 handleChat（SSE 流式）。
// Vercel 的 Node runtime 提供真正的 Node http req/res，可直接复用本地服务端逻辑。
import { handleDesktopInference, DESKTOP_INFERENCE_HEADER } from '../server/desktop-inference.mjs'
import { handleChat, getStartupErrors } from '../server/index.mjs'
import { checkBodySize, getClientIp, readLimit, DEFAULT_MAX_BODY_BYTES } from '../server/guards.mjs'

// 可选环境变量：CHAT_MAX_BODY_BYTES（请求体上限，默认 2MB）。
// 限流不再在这里按 IP 粗拦：加权配额（短窗防抖 + 每日积分，按人/凭证计费、跨实例共享）
// 在 handleChat 内部统一判定，因为「这一轮值多少分」只有它算得出来。
const MAX_BODY_BYTES = readLimit(process.env.CHAT_MAX_BODY_BYTES, DEFAULT_MAX_BODY_BYTES)

export default async function handler(req, res) {
  const errors = getStartupErrors()
  if (errors.length > 0) {
    // 提示按真实原因生成：以前无论缺什么、缺不缺都写「缺 ZHIPU_API_KEY？」，
    // 结果技能目录没打进函数包时也会被当成密钥问题去查，白跑一趟。
    const missingKeys = ['ZHIPU_API_KEY', 'DEEPSEEK_API_KEY', 'MODEL_SWITCH_SECRET']
      .filter(key => errors.some(item => item.includes(key)))
    const hint = missingKeys.length
      ? `（Vercel 项目环境变量缺 ${missingKeys.join(' / ')}？）`
      : '（下面就是真实原因，不是密钥问题）'
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({
      error: `服务端配置不完整${hint}：${errors.join('；')}`,
    }))
    return
  }

  if (req.method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'method not allowed' }))
    return
  }

  const size = checkBodySize(req, MAX_BODY_BYTES)
  if (!size.ok) {
    res.writeHead(size.status, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: size.error }))
    return
  }

  if (req.headers?.[DESKTOP_INFERENCE_HEADER] === '1') return handleDesktopInference(req,res)

  // Serverless 入口必须持有整条 SSE 的生命周期，包括超时后的文件渲染与收尾。
  return handleChat(req, res).catch(error => {
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: error?.message ?? 'internal error' }))
    } else {
      res.end()
    }
  })
}
