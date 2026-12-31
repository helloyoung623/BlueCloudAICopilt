// 整轮时间预算策略（与 api/chat.mjs 的平台时限对齐）。
//
// 背景（2026-12-13）：Preview 演示模式下调研报告以「模型调用超时」收尾。复盘发现两个
// 代码侧问题，都不是「上游挂了」：
//   1) 报告轮次要连做多次模型调用（工具决策 → 完整报告草稿 → 报告 JSON 整理），
//      而每次调用都有独立的 25s 截止时间，整轮却没有预算概念 —— 前面的草稿可以把
//      55s 预算吃光，后面的报告整理只能超时降级；草稿这次调用一超时，演示模式没有
//      降级链，整轮直接以 run.error 结束，已经检索到的资料全废。
//   2) 整轮兜底 guard 写的是 90s，而部署的 maxDuration 是 60s —— 平台会先把函数杀掉，
//      guard 在线上永远不会触发，前端连 run.error 都收不到。
//
// 这里只放纯策略，不碰网络与模型：便于单测覆盖「预算怎么分、什么时候必须收口」。
import { readLimit } from './guards.mjs'
import { DEFAULT_MODEL_CALL_MS, DEFAULT_LONG_MODEL_CALL_MS } from './model-time-policy.mjs'
export function foregroundModelTimeouts(env=process.env){
  const normal=readLimit(env.CHAT_MODEL_CALL_TIMEOUT_MS,DEFAULT_MODEL_CALL_MS)
  return {normal,long:readLimit(env.CHAT_LONG_MODEL_CALL_TIMEOUT_MS,Math.min(DEFAULT_LONG_MODEL_CALL_MS,normal*2))}
}

// Hobby + Fluid Compute: foreground chat and resume are explicitly configured for 300s.
export const PLATFORM_MAX_DURATION_MS = 300_000
// guard 要早于平台时限，才能把「超时」变成一条 run.error，而不是被平台直接掐断连接。
export const PLATFORM_SAFE_MS = 295_000

// 报告轮次整轮预算：从 handleChat 开始计时。
export const REPORT_TURN_BUDGET_MS = Math.min(readLimit(process.env.REPORT_TURN_BUDGET_MS, 290_000), PLATFORM_SAFE_MS - 2_000)
// The scheduled research entry uses /api/automation, NOT /api/chat or the
// separate 60s report-export queue. The automation function and pg_net caller
// both have 120s ceilings, the running lease is 150s, and the scoped token 120s.
// Leave 15s from request start for fenced settlement and response, and another
// buffer between model/tool turn guard and the outer capture timeout.
export const SCHEDULED_PLATFORM_MS = 120_000
export const SCHEDULED_EXECUTION_DEADLINE_MS = 105_000
export const SCHEDULED_CAPTURE_RESERVE_MS = 5_000
export const SCHEDULED_MAX_GUARD_MS = 98_000
export const SCHEDULED_MAX_REPORT_MS = 95_000
export const SCHEDULED_MIN_EXECUTE_MS = 15_000
function scheduledGuardLimit(scheduledGuardLimitMs) {
  const configured = Math.min(readLimit(process.env.SCHEDULED_TURN_GUARD_MS,SCHEDULED_MAX_GUARD_MS),SCHEDULED_MAX_GUARD_MS)
  return Number.isFinite(scheduledGuardLimitMs) ? Math.max(1,Math.min(configured,scheduledGuardLimitMs)) : configured
}
export function resolveReportTurnBudgetMs({ scheduled = false, scheduledGuardLimitMs } = {}) {
  return scheduled ? Math.max(1,Math.min(REPORT_TURN_BUDGET_MS,
    readLimit(process.env.SCHEDULED_REPORT_BUDGET_MS,SCHEDULED_MAX_REPORT_MS),SCHEDULED_MAX_REPORT_MS,
    scheduledGuardLimit(scheduledGuardLimitMs)-2_000)) : REPORT_TURN_BUDGET_MS
}
// 留给报告阶段的固定预算：报告 JSON 整理（≤25s）+ 三份文件渲染与下发（<3s）。
// 检索与草稿阶段都不能动这部分。
export const REPORT_RESERVE_MS = readLimit(process.env.REPORT_RESERVE_MS, 22_000)
// Research preserves a synthesis window proportional to the available deadline.
// Explicit overrides and smaller budgets keep the existing reserve.
export function resolveReportReserveMs({remainingBudget=REPORT_TURN_BUDGET_MS}={}) {
  if(process.env.REPORT_RESERVE_MS !== undefined || remainingBudget <= 55_000) return REPORT_RESERVE_MS
  return Math.max(REPORT_RESERVE_MS, Math.min(124_000, Math.floor(remainingBudget * .42)))
}
export const FOREGROUND_FINAL_RESERVE_MS = 45_000
export function foregroundModelCallMs({requestedMs, remainingMs, reserveMs=0}) {
  const cap=Math.max(1,requestedMs)
  return Number.isFinite(remainingMs)?Math.max(1,Math.min(cap,remainingMs-reserveMs)):cap
}
// 再做一轮「检索 → 草稿」至少要这么多时间；不够就别再调模型，直接带着已有资料收口。
export const REPORT_MIN_AGENT_MS = readLimit(process.env.REPORT_MIN_AGENT_MS, 5_000)
// 「工具决策那次调用就超时」时要不要强制补一次搜索：搜索有自己的一套超时
// （tools.mjs 单个源 8s，Google 失败后还会回退 Bing），至少要给它这么久，
// 不能把留给报告整理的那段也吃掉。默认按 12s（一次完整检索）。
export const REPORT_FORCED_SEARCH_MS = readLimit(process.env.REPORT_FORCED_SEARCH_MS, 12_000)

/** 是否跑在 Vercel（前台聊天有 300s 函数时限）。 */
export function isVercelRuntime(env = process.env) {
  return env.VERCEL === '1' || Boolean(env.VERCEL_ENV)
}

/**
 * 整轮兜底 guard：到点主动 abort，让主流程发 run.error。
 * 线上必须 ≤ PLATFORM_SAFE_MS，否则平台先杀函数，兜底形同虚设。
 */
export function resolveTurnGuardMs({ reportRound = false, scheduled = false, scheduledGuardLimitMs, vercel = isVercelRuntime() } = {}) {
  // Foreground turns finish as soon as a result is ready; 295s is a ceiling, not a delay.
  if(scheduled) {
    const cap = scheduledGuardLimit(scheduledGuardLimitMs)
    return reportRound ? Math.min(cap,resolveReportTurnBudgetMs({ scheduled,scheduledGuardLimitMs })+2_000) : cap
  }
  const configured = reportRound ? resolveReportTurnBudgetMs() + 2_000 : PLATFORM_SAFE_MS
  return vercel ? Math.min(configured, PLATFORM_SAFE_MS) : configured
}

/**
 * 报告轮次里「检索 / 草稿」阶段单次模型调用的截止时间：
 * 不能用满 25s，必须给报告阶段留下 REPORT_RESERVE_MS。
 * 剩余可支配时间已经不够时不要再给模型时间（返回 1ms 让这次调用立刻失败），
 * 由调用方在发起下一次尝试之前用 shouldStopAgentForReport 拦住。
 */
export function agentCallTimeoutMs({ remainingMs, reserveMs = REPORT_RESERVE_MS, modelTimeoutMs = 25_000 }) {
  const left = Math.max(0, remainingMs - reserveMs)
  return Math.max(1, Math.min(modelTimeoutMs, left))
}

/** 预算已经不够再做一轮检索/草稿时返回 true：带已有资料直接进报告阶段。 */
export function shouldStopAgentForReport({ remainingMs, reserveMs = REPORT_RESERVE_MS, minAgentMs = REPORT_MIN_AGENT_MS }) {
  return remainingMs - reserveMs < minAgentMs
}

/**
 * 报告轮次里一次检索最多能用掉多少时间：剩余预算减去报告预留。
 *
 * 只在「开始前」判一次「还剩 ≥12s」是不够的：检索本身（Google 8s，失败再回退 Bing 8s）
 * 仍然可能一路跑到把预留吃光。这个上限会传给 tools.mjs，逐次压到每个来源请求上，
 * 返回 0 表示现在就不该再发起检索（不占用预留）。
 */
export function reportSearchTimeoutMs({ remainingMs, reserveMs = REPORT_RESERVE_MS }) {
  return Math.max(0, remainingMs - reserveMs)
}

/**
 * 「工具决策那次调用就超时」时，还值不值得强制补一次搜索？
 * 强制搜索同样不能吃掉报告预留：剩余可支配时间必须够覆盖一次完整检索
 * （Google 失败会回退 Bing，单个源 8s），否则宁可如实说没资料。
 */
export function shouldForceSearchForReport({ remainingMs, reserveMs = REPORT_RESERVE_MS, searchMs = REPORT_FORCED_SEARCH_MS }) {
  return remainingMs - reserveMs >= searchMs
}

/** 这次失败是不是「单次模型调用被截止时间掐断」。只看计时器打上的标记与该计时器的文案。 */
export function isModelCallTimeout(error) {
  return error?.code === 'MODEL_CALL_TIMEOUT' || /模型调用超时/.test(String(error?.message ?? ''))
}

/** 预算不足、主动停止继续换模型（不是上游失败）：报告轮次据此带着已有资料进报告阶段。 */
export function isAgentBudgetExhausted(error) {
  return error?.code === 'AGENT_BUDGET_EXHAUSTED'
}
