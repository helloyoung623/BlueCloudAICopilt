import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateTasks, scoreTask, summarize } from './agent-task-eval.mjs'
import { runOffline } from './agent-task-cases.mjs'

test('离线业务场景逐项验收，仅有回复、待审批和导出入队均不计完成', async () => {
  const { rows, summary } = await evaluateTasks()
  assert.deepEqual(rows.filter(row => !row.passed), [])
  assert.equal(new Set(rows.map(row => row.id)).size, 18)
  assert.equal(summary.total, 18)
  assert.deepEqual(summary.byStatus, {
    completed: 7, partial: 4, waiting_approval: 1, waiting_input: 1,
    cancelled: 1, unsupported: 1, failed: 2, unknown: 1,
  })
  const find = id => rows.find(row => row.id === id)
  assert.equal(find('expense.reply-only').runtime, 'failed')
  assert.equal(find('expense.reply-only').runtimeReason, 'missing_delivery_evidence')
  assert.equal(find('expense.reply-only').missingEvidence, false)
  for (const id of ['expense.repaired', 'expense.chain']) {
    assert.equal(find(id).runtimeReason, 'delivered')
    assert.equal(find(id).status, 'completed')
    assert.equal(find(id).missingEvidence, false)
  }
  assert.equal(find('expense.unverified').runtimeReason, 'unverified')
  assert.equal(find('report.queued').runtimeReason, 'export_pending')
  assert.equal(find('report.publish-recovery').runtimeReason, 'export_delivered')
  assert.equal(find('scheduled.unknown').runtimeReason, 'unconfirmed_effect')
  assert.deepEqual(summary.recovery, { numerator: 2, denominator: 3, rate: 2 / 3 })
  assert.equal(summary.budgetExhaustion.numerator, 1)
  assert.equal(summary.duplicateExecution.numerator, 0)
  assert.equal(summary.duplicateArtifact.numerator, 0)
  assert.equal(summary.missingEvidence, 0)
})

const scenario = { id: 'probe', expected: { status: 'completed' } }
const delivered = { outcome: { status: 'completed', reason: 'delivered' }, delivered: true, valid: true }

test('负对照能检出重复执行与重复产物，同 ID 的回执重试及不同格式独立计数', () => {
  const md = { target: 'md', fileId: 'a' }
  const clean = scoreTask(scenario, { ...delivered, writes: ['A', 'B'],
    artifacts: [md, md, { target: 'pdf', fileId: 'b' }] })
  assert.equal(clean.passed, true)
  const duplicate = scoreTask(scenario, { ...delivered, writes: ['A', 'A', 'A'],
    artifacts: [md, { ...md, fileId: 'b' }] })
  assert.deepEqual(duplicate.errors, ['writes', 'artifacts'])
  assert.equal(duplicate.extraWrites, 2)
  assert.equal(duplicate.extraArtifacts, 1)
  const summary = summarize([clean, duplicate])
  assert.equal(summary.duplicateExecution.rate, 0.5)
  assert.equal(summary.duplicateArtifact.rate, 0.5)
})

test('恢复必须是相同目标后续成功，空分母为 null，缺证据或超预算使正例失败', () => {
  const attempts = [{ target: 'private-A', ok: false }, { target: 'private-B', ok: true }]
  const row = scoreTask(scenario, { ...delivered, attempts })
  assert.equal(row.recovered, false)
  assert.equal(row.passed, false)
  assert.equal(summarize([row]).recovery.rate, 0)
  assert.doesNotMatch(JSON.stringify(row), /private/)
  const missing = scoreTask(scenario, { ...delivered, delivered: false, denied: 1 })
  assert.deepEqual(missing.errors, ['status', 'budget'])
  assert.equal(summarize([missing]).recovery.rate, null)
  assert.equal(summarize([]).completion.rate, null)
})

test('意外联网即使被工具捕获也会使评测失败，并恢复原进程环境', async () => {
  const before = globalThis.fetch
  const previous = process.env.AGENT_TEST_TOOLS
  await assert.rejects(runOffline(() => fetch('https://example.invalid/').catch(() => {})), /不能请求外部服务/)
  assert.equal(globalThis.fetch, before)
  assert.equal(process.env.AGENT_TEST_TOOLS, previous)
})

test('无效证据、未恢复目标、无效恢复均不得进入完成或恢复分子', () => {
  const failed = { target: 'A', ok: false }
  const rows = [
    { valid: false },
    { attempts: [failed] },
    { valid: false, attempts: [failed, { target: 'A', ok: true }] },
  ].map(extra => scoreTask(scenario, { ...delivered, ...extra }))
  for (const row of rows) {
    assert.equal(row.runtime, 'completed')
    assert.equal(row.runtimeReason, 'delivered')
    assert.equal(row.status, 'failed')
    assert.equal(row.passed, false)
    assert.ok(row.errors.includes('evidence'))
    assert.equal(row.missingEvidence, true)
    assert.equal(row.recovered, false)
  }
  const summary = summarize(rows)
  assert.deepEqual(summary.completion, { numerator: 0, denominator: 3, rate: 0 })
  assert.deepEqual(summary.recovery, { numerator: 0, denominator: 2, rate: 0 })
  assert.equal(summary.byStatus.completed, 0)
})
