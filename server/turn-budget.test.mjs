// 整轮预算策略（纯函数）。这些数值直接决定线上会不会「被平台 60s 掐断」或
// 「草稿把报告阶段的时间吃光」，所以要按部署的真实时限守住。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  PLATFORM_MAX_DURATION_MS,
  PLATFORM_SAFE_MS,
  REPORT_RESERVE_MS,
  REPORT_TURN_BUDGET_MS,
  agentCallTimeoutMs,
  isAgentBudgetExhausted,
  isModelCallTimeout,
  isVercelRuntime,
  reportSearchTimeoutMs,
  resolveTurnGuardMs,
  resolveReportTurnBudgetMs,
  foregroundModelCallMs,
  resolveReportReserveMs,
  shouldForceSearchForReport,
  shouldStopAgentForReport,
} from './turn-budget.mjs'

test('整轮 guard 在 Vercel 上必须早于平台时限，否则兜底永远不触发', () => {
  const report = resolveTurnGuardMs({ reportRound: true, vercel: true })
  const normal = resolveTurnGuardMs({ vercel: true })
  const workbench = resolveTurnGuardMs({ workbenchRound: true, vercel: true })
  for (const [name, value] of Object.entries({ report, normal, workbench })) {
    assert.ok(value <= PLATFORM_SAFE_MS, `${name} 的 guard ${value}ms 必须 ≤ ${PLATFORM_SAFE_MS}ms`)
  }
  assert.ok(report >= REPORT_TURN_BUDGET_MS, '报告轮次不能比整轮预算更早杀掉')
  assert.ok(PLATFORM_SAFE_MS < PLATFORM_MAX_DURATION_MS, '安全线要小于平台时限，留出收尾时间')
})

test('前台和本地使用新的上限，定时任务仍保留独立的旧预算', () => {
  assert.equal(isVercelRuntime({}), false)
  assert.equal(resolveTurnGuardMs({ vercel: false }), 295_000)
  assert.equal(resolveTurnGuardMs({ reportRound: true, vercel: false }), REPORT_TURN_BUDGET_MS + 2_000)
  assert.equal(resolveTurnGuardMs({ workbenchRound: true, vercel: false }), 295_000)
  assert.equal(isVercelRuntime({ VERCEL: '1' }), true)
  assert.equal(isVercelRuntime({ VERCEL_ENV: 'preview' }), true)
})

test('报告轮次的单次调用截止时间要给报告阶段留出固定预留', () => {
  // 预算充足：不超过单调用上限。
  assert.equal(agentCallTimeoutMs({ remainingMs: 55_000, modelTimeoutMs: 25_000 }), 25_000)
  // 预算被吃掉一半：只能用到「剩余 - 预留」。
  assert.equal(agentCallTimeoutMs({ remainingMs: 30_000, reserveMs: 22_000, modelTimeoutMs: 25_000 }), 8_000)
  // 剩余比预留还少：不再给模型时间（返回 1ms 让这次调用立刻失败）。
  // 调用方本该在发起这次尝试之前用 shouldStopAgentForReport 拦住。
  assert.equal(agentCallTimeoutMs({ remainingMs: 10_000, reserveMs: 22_000, modelTimeoutMs: 25_000 }), 1)
})

test('剩余预算不够再走一轮检索/草稿时必须收口', () => {
  assert.equal(shouldStopAgentForReport({ remainingMs: 55_000 }), false)
  assert.equal(shouldStopAgentForReport({ remainingMs: 30_000 }), false)
  assert.equal(shouldStopAgentForReport({ remainingMs: 26_000 }), true)
  assert.equal(shouldStopAgentForReport({ remainingMs: 5_000 }), true)
  // 预留可调（测试用小预算），策略本身不变。
  assert.equal(shouldStopAgentForReport({ remainingMs: 9_000, reserveMs: 1_000, minAgentMs: 5_000 }), false)
})

test('只把「我们自己掐断的那次调用」当超时，4xx/5xx 与断流不算', () => {
  assert.equal(isModelCallTimeout(Object.assign(new Error('模型调用超时'), { code: 'MODEL_CALL_TIMEOUT' })), true)
  assert.equal(isModelCallTimeout(new Error('模型调用超时')), true)
  assert.equal(isModelCallTimeout(Object.assign(new Error('模型服务返回 500'), { code: 500 })), false)
  assert.equal(isModelCallTimeout(Object.assign(new Error('模型响应提前中断'), { code: 'STREAM_ENDED_EARLY' })), false)
  assert.equal(isModelCallTimeout(null), false)
})

test('预算不足停止换模型是内部状态，不是上游超时 / 失败', () => {
  const stop = Object.assign(new Error('本轮预算不足，停止继续尝试模型'), { code: 'AGENT_BUDGET_EXHAUSTED' })
  assert.equal(isAgentBudgetExhausted(stop), true)
  assert.equal(isModelCallTimeout(stop), false)
  assert.equal(isAgentBudgetExhausted(Object.assign(new Error('模型调用超时'), { code: 'MODEL_CALL_TIMEOUT' })), false)
  assert.equal(isAgentBudgetExhausted(null), false)
})

test('强制补搜索之前必须先看剩余预算，不能吃报告预留', () => {
  // 剩余 - 预留 = 14s：够一次完整检索（默认 12s），可以补搜。
  assert.equal(shouldForceSearchForReport({ remainingMs: 36_000, reserveMs: 22_000, searchMs: 12_000 }), true)
  // 只剩 8s：不够，宁可如实说没资料。
  assert.equal(shouldForceSearchForReport({ remainingMs: 30_000, reserveMs: 22_000, searchMs: 12_000 }), false)
  // 剩余已经低于预留（负数）也一定不搜。
  assert.equal(shouldForceSearchForReport({ remainingMs: 10_000, reserveMs: 22_000, searchMs: 12_000 }), false)
  assert.equal(shouldForceSearchForReport({ remainingMs: 100_000, reserveMs: 22_000 }), true)
})

test('默认前台 5 分钟时限留出收尾，定时任务的预算不变', () => {
  assert.equal(PLATFORM_MAX_DURATION_MS, 300_000)
  assert.equal(PLATFORM_SAFE_MS, 295_000)
  assert.equal(REPORT_TURN_BUDGET_MS, 290_000)
  assert.equal(resolveTurnGuardMs({vercel:true}),295_000)
  assert.equal(resolveTurnGuardMs({vercel:true,scheduled:true}),58_000)
  assert.equal(resolveReportTurnBudgetMs({scheduled:true}),55_000)
  assert.equal(resolveTurnGuardMs({vercel:true,scheduled:true,reportRound:true}),57_000)
  assert.equal(REPORT_RESERVE_MS, 22_000)
  assert.ok(REPORT_RESERVE_MS < REPORT_TURN_BUDGET_MS)
})

test('检索的时间上限 = 剩余预算 - 报告预留，不把预留交给检索', () => {
  assert.equal(reportSearchTimeoutMs({ remainingMs: 55_000, reserveMs: 22_000 }), 33_000)
  assert.equal(reportSearchTimeoutMs({ remainingMs: 30_000, reserveMs: 22_000 }), 8_000)
  // 剩余已经低于预留：返回 0，调用方据此直接不发起检索。
  assert.equal(reportSearchTimeoutMs({ remainingMs: 20_000, reserveMs: 22_000 }), 0)
  assert.equal(reportSearchTimeoutMs({ remainingMs: 100, reserveMs: 22_000 }), 0)
})

test('dynamic foreground model call budgets respect 60/120s ceilings and remaining time',()=>{
  assert.equal(foregroundModelCallMs({requestedMs:60_000,remainingMs:295_000,reserveMs:45_000}),60_000);
  assert.equal(foregroundModelCallMs({requestedMs:120_000,remainingMs:240_000,reserveMs:45_000}),120_000);
  assert.equal(foregroundModelCallMs({requestedMs:120_000,remainingMs:65_000,reserveMs:45_000}),20_000);
  assert.equal(foregroundModelCallMs({requestedMs:120_000,remainingMs:12_000}),12_000);
  assert.equal(foregroundModelCallMs({requestedMs:60_000,remainingMs:0}),1);
  assert.equal(resolveReportReserveMs({remainingBudget:55_000,scheduled:true}),22_000);
  assert.ok(resolveReportReserveMs({remainingBudget:290_000})>=120_000);
});
