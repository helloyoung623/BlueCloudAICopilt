// 风险策略采用 fail-closed：只有明确登记的工具允许通过策略检查。
export const TOOL_RISK = Object.freeze({
  ask_user_question: 'interactive', get_current_time: 'read', calculate: 'read', get_weather: 'read', web_search: 'read', read_url: 'read',
  stock_quote: 'read', data_compute: 'read', create_automation: 'write', create_workbench: 'write', load_skill: 'read',
  debug_delete_note: 'dangerous',
})
export function riskOf(name) { return typeof name === 'string' && Object.hasOwn(TOOL_RISK, name) ? TOOL_RISK[name] : 'unclassified' }
export const TEST_DANGEROUS_TOOL_NAME = 'debug_delete_note'
export function testToolsEnabled(env = process.env) {
  return env.AGENT_TEST_TOOLS === '1' && env.VERCEL_ENV !== 'production'
}
export function assertToolAllowed(name) {
  const risk = riskOf(name)
  if (risk === 'unclassified') throw new Error(`拒绝执行未登记风险等级的工具：${name}`)
  return risk
}

export function assertDangerousExecutionAvailable(name, env = process.env) {
  if (riskOf(name) !== 'dangerous' || env.VERCEL_ENV !== 'production') return
  // 生产只有「显式启用 + DATABASE_URL 非空 + handler 已完成原子 claim」才允许危险工具执行。
  // claim 由 /api/chat-resume 在 graph.invoke 之前完成；这里只核对配置前置条件。
  const configured = env.AGENT_APPROVAL_PERSISTENCE === '1' && Boolean(String(env.DATABASE_URL ?? '').trim())
  if (configured) return
  const error = new Error('生产环境尚未配置可跨进程恢复且原子防重的审批存储，危险工具执行已阻断')
  error.code = 'APPROVAL_PERSISTENCE_UNAVAILABLE'
  throw error
}

// Only explicitly supported delete-tool schemas can surface a target for human approval.
// Missing, malformed, overlong or control-character targets fail closed.
export function getApprovalTarget(name, args) {
  if (name !== TEST_DANGEROUS_TOOL_NAME) return null
  const target = String(args?.noteId ?? '').trim()
  if (!target || target.length > 80 || /[\u0000-\u001f\u007f]/.test(target)) return null
  return target
}
