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
  isModelCallTimeout,
  isVercelRuntime,
  resolveTurnGuardMs,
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

test('本地（无平台时限）保留原来的宽松 guard，不改变开发体验', () => {
  assert.equal(isVercelRuntime({}), false)
  assert.equal(resolveTurnGuardMs({ vercel: false }), 90_000)
  assert.equal(resolveTurnGuardMs({ reportRound: true, vercel: false }), REPORT_TURN_BUDGET_MS + 2_000)
  assert.equal(resolveTurnGuardMs({ workbenchRound: true, vercel: false }), 180_000)
  assert.equal(isVercelRuntime({ VERCEL: '1' }), true)
  assert.equal(isVercelRuntime({ VERCEL_ENV: 'preview' }), true)
})

test('报告轮次的单次调用截止时间要给报告阶段留出固定预留', () => {
  // 预算充足：不超过单调用上限。
  assert.equal(agentCallTimeoutMs({ remainingMs: 55_000, modelTimeoutMs: 25_000 }), 25_000)
  // 预算被吃掉一半：只能用到「剩余 - 预留」。
  assert.equal(agentCallTimeoutMs({ remainingMs: 30_000, reserveMs: 22_000, modelTimeoutMs: 25_000 }), 8_000)
  // 剩余比预留还少：不再给模型时间，留一个最小值让调用尽快失败、走降级。
  assert.equal(agentCallTimeoutMs({ remainingMs: 10_000, reserveMs: 22_000, modelTimeoutMs: 25_000 }), 1_500)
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

test('默认常量按 60s 部署时限设计', () => {
  assert.equal(REPORT_TURN_BUDGET_MS, 55_000)
  assert.equal(REPORT_RESERVE_MS, 22_000)
  assert.ok(REPORT_RESERVE_MS < REPORT_TURN_BUDGET_MS)
})
