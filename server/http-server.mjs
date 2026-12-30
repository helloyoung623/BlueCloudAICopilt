import { handleDesktopInference, DESKTOP_INFERENCE_HEADER } from './desktop-inference.mjs'
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { observeEvent } from './agent-metrics.mjs'
import { loadDeepSeekConfig, loadModelSwitch, validateModelSwitch } from './env.mjs'
import { createModelAuthHandler, createDemoModelAuthHandler } from './model-access.mjs'
import { checkBodySize, readLimit, DEFAULT_MAX_BODY_BYTES } from './guards.mjs'
import { readIconSvg, readKubaiAsset } from './icons.mjs'
import { createCloudWorkbenchesHandler } from './cloud-workbenches.mjs'
import { createCloudProjectFilesHandler } from './cloud-project-files.mjs'
import { createCloudProjectsHandler } from './cloud-projects.mjs'
import { createAgentJobsHandler } from './agent-jobs.mjs'
import { createCloudAutomationHandler } from './cloud-automation.mjs'
import { createCloudGeneratedReportsHandler } from './cloud-generated-reports.mjs'
import { createConversationApiRouter } from './conversation-api-router.mjs'

// 在原入口的初始化位置读取环境变量，并显式使用原入口 URL。
export function readHttpServerConfig(entryUrl) {
  const ROOT = path.resolve(path.dirname(fileURLToPath(entryUrl)), '..')
  const STATIC_DIR = path.join(ROOT, 'dist')
  const PORT = Number(process.env.PORT || 8787)
  // 本地/Vercel 保持回环地址；云端沙箱部署时通过 HOST=0.0.0.0 放开绑定
  const HOST = process.env.HOST || '127.0.0.1'

  // 沙箱独立部署时没有 Vercel 那层防护，这里补上同等入口限流，防止公开链接被刷 key。
  const MAX_BODY_BYTES = readLimit(process.env.CHAT_MAX_BODY_BYTES, DEFAULT_MAX_BODY_BYTES)

  return { STATIC_DIR, PORT, HOST, MAX_BODY_BYTES }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.map': 'application/json; charset=utf-8',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
}

export function sendJson(res, status, payload) {
  if (status >= 400 && ['unknown', 'executed', 'not_executed'].includes(payload?.outcome)) {
    observeEvent(res, 'task.http', { outcome: payload.outcome })
  }
  const body = JSON.stringify(payload)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) })
  res.end(body)
}

export function sse(res, event, payload) {
  observeEvent(res, event, payload)
  try { res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`) } catch { /* 连接已断开，忽略 */ }
}

// 只有 index 的直接运行路径调用；作为 Serverless 模块 import 时不会 listen。
export function startHttpServer({ STATIC_DIR, PORT, HOST, MAX_BODY_BYTES, config, startupErrors, handleApprovalStatus, handleChatResume, handleChat }) {
  async function serveStatic(req, res, urlPath) {
    let decoded
    try {
      decoded = decodeURIComponent(urlPath.split('?')[0])
    } catch {
      // 畸形百分号编码不能让独立 HTTP 服务的异步路由产生未处理的拒绝。
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Bad Request')
      return
    }
    const relative = ['/', '/login', '/login/', '/login.html'].includes(decoded) ? '/index.html' : decoded
    const filePath = path.resolve(STATIC_DIR, `.${relative}`)
    if (!filePath.startsWith(STATIC_DIR + path.sep) && filePath !== STATIC_DIR) {
      res.writeHead(403); res.end('Forbidden'); return
    }
    try {
      const info = await stat(filePath)
      if (info.isDirectory()) throw new Error('is directory')
      const body = await readFile(filePath)
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream',
        'Cache-Control': 'no-cache',
      })
      res.end(body)
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Not found')
    }
  }

  if (startupErrors.length) process.exit(1)

  const handleModelAuth = createModelAuthHandler()
  const handleDemoModelAuth = createDemoModelAuthHandler()
  const handleCloudConversations = createConversationApiRouter()
  const handleCloudProjects = createCloudProjectsHandler()
  const handleCloudProjectFiles = createCloudProjectFilesHandler()
  const handleCloudAutomation = createCloudAutomationHandler()
  const handleAgentJobs = createAgentJobsHandler()
  const handleCloudWorkbenches = createCloudWorkbenchesHandler()
  const handleCloudGeneratedReports = createCloudGeneratedReportsHandler()

// CopilotKit Runtime 懒加载：只有真的用到工作台页面时才把 runtime 依赖拉起来，
// serverless 里也不会因为它拖慢冷启动。
let copilotListenerPromise
function getCopilotListener() {
  copilotListenerPromise ??= import('./copilotkit.mjs').then(module => module.createCopilotListener(config))
  return copilotListenerPromise
}

createServer((req, res) => {
  const url = req.url ?? '/'
  if (req.method === 'GET' && url === '/api/health') {
    const deepseek = loadDeepSeekConfig()
    sendJson(res, 200, {
      ok: true,
      model: config.model,
      models: { zhipu: config.model, deepseek: deepseek.model },
      modelSwitchConfigured: validateModelSwitch(loadModelSwitch()).ok,
    })
    return
  }
  if (url === '/api/automation' || url.startsWith('/api/automation?')) {
    handleCloudAutomation(req, res).catch(() => { if (!res.headersSent) sendJson(res, 503, { ok: false, error: '云端自动化任务暂不可用' }); else res.end() })
    return
  }
  if (url === '/api/agent-jobs' || url.startsWith('/api/agent-jobs?')) {
    void handleAgentJobs(req, res)
    return
  }
  if (url === '/api/workbenches' || url.startsWith('/api/workbenches?')) {
    void handleCloudWorkbenches(req,res)
    return
  }
  if (url === '/api/generated-reports' || url.startsWith('/api/generated-reports?')) {
    void handleCloudGeneratedReports(req, res)
    return
  }
  if (url === '/api/project-files' || url.startsWith('/api/project-files?')) {
    void handleCloudProjectFiles(req,res)
    return
  }
  if (url === '/api/projects' || url.startsWith('/api/projects?')) {
    void handleCloudProjects(req,res)
    return
  }
  if (url === '/api/conversations' || url.startsWith('/api/conversations?')) {
    handleCloudConversations(req, res).catch(() => { if (!res.headersSent) sendJson(res, 503, { ok: false, error: '云端聊天暂不可用' }); else res.end() })
    return
  }
  if (req.method === 'POST' && url === '/api/model') {
    handleModelAuth(req, res).catch(error => {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: error?.message ?? 'internal error' })
      else res.end()
    })
    return
  }
  if (req.method === 'POST' && url === '/api/model/demo') {
    handleDemoModelAuth(req, res).catch(error => {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: error?.message ?? 'internal error' })
      else res.end()
    })
    return
  }
  // 只读审批状态核验（刷新后恢复审批卡前必须经过它，绝不执行工具）。
  if (req.method === 'GET' && url.startsWith('/api/approval-status')) {
    handleApprovalStatus(req, res).catch(error => { if (!res.headersSent) sendJson(res, 500, { status: 'invalid', error: error?.message ?? 'internal error' }); else res.end() })
    return
  }
  if (req.method === 'POST' && url === '/api/chat-resume') {
    const size = checkBodySize(req, MAX_BODY_BYTES)
    if (!size.ok) { sendJson(res, size.status, { error: size.error }); return }
    // 防抖在 handleChatResume 内部做（按人计费、跨实例共享，且不重复扣日积分）。
    handleChatResume(req, res).catch(error => { if (!res.headersSent) sendJson(res, 500, { error: error?.message ?? 'internal error' }); else res.end() })
    return
  }
  if (req.method === 'POST' && url === '/api/chat') {
    const size = checkBodySize(req, MAX_BODY_BYTES)
    if (!size.ok) { sendJson(res, size.status, { error: size.error }); return }
    if (req.headers?.[DESKTOP_INFERENCE_HEADER] === '1') { void handleDesktopInference(req,res); return }
    // 限流不再在这里按 IP 粗拦：统一交给 handleChat 里的加权配额
    // （短窗防抖 + 每日积分，按人/凭证计费，且能跨实例共享）。
    handleChat(req, res).catch(error => {
      if (!res.headersSent) sendJson(res, 500, { error: error?.message ?? 'internal error' })
      else res.end()
    })
    return
  }
  // 客户端诊断上报：点阵球「看起来不动」这类只能在真浏览器里复现的问题，
  // 由前端把引擎状态（running/visible/hidden/reduce/帧数）打过来，落到服务端日志里定位。
  if (req.method === 'POST' && url === '/api/client-diag') {
    const size = checkBodySize(req, 16 * 1024)
    if (!size.ok) { sendJson(res, size.status, { error: size.error }); return }
    void (async () => {
      try {
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        console.log('[client-diag]', JSON.stringify(payload))
      } catch { /* 上报坏了不影响任何事 */ }
      sendJson(res, 200, { ok: true })
    })()
    return
  }
  // CopilotKit Runtime 的预留 agent 通路没有鉴权，只允许显式启用的本机调试。
  if (url.startsWith('/api/copilotkit')) {
    if (process.env.COPILOTKIT_ENABLED !== '1') {
      sendJson(res, 404, { error: 'not found' })
      return
    }
    getCopilotListener().then(listener => listener(req, res)).catch(error => {
      sendJson(res, 500, { error: error?.message ?? 'copilot runtime failed' })
    })
    return
  }
  // 动效图标运行时：/kubai/element.js 与 /kubai/icons/<name>.js（自定义元素按 name 动态 import，
  // 相对路径必须保持这个结构），hover 时播放图标自带的动效。
  if (req.method === 'GET' && url.startsWith('/kubai/')) {
    readKubaiAsset(url.slice('/kubai/'.length)).then(code => {
      if (!code) { sendJson(res, 404, { error: 'asset not found' }); return }
      res.writeHead(200, {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control': 'public, max-age=604800',
      })
      res.end(code)
    }).catch(() => sendJson(res, 500, { error: 'asset fetch failed' }))
    return
  }
  // 任务图标代理：/api/icon?name=mail → icons.kubai.design 上同名图标的 SVG（统一成主色 + 本地缓存）。
  if (req.method === 'GET' && url.startsWith('/api/icon')) {
    const name = new URL(url, 'http://127.0.0.1').searchParams.get('name') ?? ''
    readIconSvg(name).then(svg => {
      if (!svg) { sendJson(res, 404, { error: 'icon not found' }); return }
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'public, max-age=604800',
      })
      res.end(svg)
    }).catch(() => sendJson(res, 500, { error: 'icon fetch failed' }))
    return
  }
  if (req.method === 'GET' || req.method === 'HEAD') {
    serveStatic(req, res, url)
    return
  }
  sendJson(res, 405, { error: 'method not allowed' })
}).listen(PORT, HOST, () => {
  console.log(`BlueCloud AI Copilot 已启动：http://${HOST}:${PORT}/`)
  console.log(`模型：${config.model}（key 仅存于服务端）`)
})
}
