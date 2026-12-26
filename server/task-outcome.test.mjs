import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { createTaskOutcome } from './task-outcome.mjs'
import { observeAgentRun, observeEvent, taskOutcomeOf } from './agent-metrics.mjs'
import { executeScheduledTask } from './automation-scheduler.mjs'

const end = ['run.end', { text: '<p>本次处理结果</p>', plainText: '本次处理结果' }]
const empty = ['run.end', { text: '', followUps: [] }]
const attempt = (callId, query, ok) => [
  ['tool.call', { callId, name: 'web_search', args: { query } }],
  ['tool.result', { callId, name: 'web_search', ok, output: {} }],
]
const batch = ['tool.result', { name: 'web_search', ok: true, output: {
  searches: [{ query: '甲', ok: true }, { query: '乙', ok: false }],
} }]
const recovered = [...attempt('a', '甲', false), ...attempt('b', '甲', true), end]
const report = output => ['tool.result', { name: 'report', ok: true, output }]
function replay(events) {
  const task = createTaskOutcome()
  for (const args of events) task.event(...args)
  return task.finish()
}
const job = { owner_id: randomUUID(), task: { prompt: '查询行业资讯' } }
function scheduled(events) {
  return executeScheduledTask(job, {
    secret: 'unit-test-scheduled-task-outcome-0123456789',
    handle(req, res) {
      res.writeHead(200)
      for (const [name, data] of events) {
        if (name === 'close') res.emit('close')
        else res.write('event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n')
      }
      res.end()
    },
  })
}

test('补做成功仅覆盖同一查询，批量部分失败不能算全部完成', () => {
  assert.equal(replay(recovered).status, 'completed')
  assert.equal(replay([...attempt('a', '甲', false), ...attempt('b', '乙', true), end]).status, 'partial')
  assert.equal(replay([batch, end]).status, 'partial')
  assert.equal(replay([batch, ...attempt('c', '乙', true), end]).status, 'completed')
  assert.equal(replay([...attempt('a', '甲', false), end]).status, 'failed')
})

test('缺参数、审批、拒绝、未支持、未知结果不被正文或恢复空结束覆盖', () => {
  for (const [event, status] of [
    [['tool.result', { name: 'create_automation', ok: true, output: { created: false, missing: ['time'] } }], 'waiting_input'],
    [['run.end', { questionRequired: {} }], 'waiting_input'],
    [['run.paused', {}], 'waiting_approval'],
    [['tool.result', { approvalDecision: 'reject', ok: false }], 'cancelled'],
    [['task.signal', 'unsupported'], 'unsupported'],
    [['run.error', { outcome: 'unknown' }], 'unknown'],
    [['run.error', {}], 'failed'],
    [['task.progress', { tasks: [{ status: 'missing' }] }], 'partial'],
    [['verify.result', { ok: false }], 'partial'],
  ]) assert.equal(replay([event, end, empty]).status, status)
  assert.equal(replay([empty]).status, 'failed')
  assert.equal(replay([]).status, 'unknown')
})

test('报告排队、入队结果不明、部分格式失败与文件实际交付分开统计', () => {
  const file = ['report.file', { format: 'pdf' }]
  assert.deepEqual(replay([report({ background: { accepted: true } }), end]), { status: 'partial', reason: 'export_pending' })
  assert.equal(replay([report({ background: { uncertain: true } }), end]).status, 'unknown')
  assert.equal(replay([report({ formats: ['pdf', 'md'], failed: ['md'] }), file, end]).status, 'partial')
  assert.equal(replay([report({ formats: ['pdf'] }), end]).status, 'failed')
  assert.equal(replay([report({ formats: ['pdf'] }), file, end]).status, 'completed')
  assert.equal(replay([['task.export', 'failed'], end]).status, 'failed')
})

test('用户停止后晚到的正文不改判，正常完成后的连接关闭不算取消', () => {
  assert.equal(replay([['close'], end]).status, 'cancelled')
  assert.equal(replay([end, ['close']]).status, 'completed')
  assert.equal(replay([['task.signal', 'timeout'], ['close']]).reason, 'timeout')
})

test('业务结果与流状态并存，日志不带正文、查询、参数，关闭指标也能获取结果', async () => {
  for (const enabled of [true, false]) {
    const res = new EventEmitter()
    const logs = []
    await observeAgentRun('chat', res, async () => {
      observeEvent(res, 'run.start', { runId: 'sensitive' })
      for (const [name, data] of [...attempt('private', 'sensitive', false), end]) observeEvent(res, name, data)
    }, { enabled, emit: line => logs.push(line) })
    assert.equal(taskOutcomeOf(res).status, 'failed')
    assert.equal(logs.length, Number(enabled))
    if (enabled) {
      const row = JSON.parse(logs[0])
      assert.equal(row.outcome, 'completed')
      assert.deepEqual(row.taskOutcome, taskOutcomeOf(res))
      assert.doesNotMatch(logs[0], /sensitive|private|本次处理结果/)
    }
  }
})

test('定时任务兼容现有结果码，恢复成功可交付，残缺结果不写为成功', async () => {
  for (const [events, code, status] of [
    [recovered, 'completed', 'completed'],
    [[batch, end], 'model_error', 'partial'],
    [[['close'], end], 'cancelled', 'cancelled'],
    [[['run.paused', {}]], 'approval_required', 'waiting_approval'],
    [[['run.end', { questionRequired: {} }]], 'question_required', 'waiting_input'],
    [[report({ background: { accepted: true } }), end], 'unsupported', 'unsupported'],
    [[['run.error', { outcome: 'unknown' }]], 'model_error', 'unknown'],
  ]) {
    const output = await scheduled(events)
    assert.equal(output.code, code)
    assert.equal(output.taskOutcome.status, status)
    if (status !== 'completed') assert.equal(output.plainText, undefined)
    if (status === 'unknown') assert.equal(output.retryable, false)
  }
})

test('定时执行使用真实处理器的内部判定，未支持动作不会因为正文完整而成功', async () => {
  const output = await executeScheduledTask(job, {
    secret: 'unit-test-scheduled-task-outcome-0123456789',
    handle: (req, res) => observeAgentRun('automation-scheduled', res, () => {
      observeEvent(res, 'run.start')
      observeEvent(res, 'task.signal', 'unsupported')
      observeEvent(res, ...end)
      res.write('event: run.end\ndata: ' + JSON.stringify(end[1]) + '\n\n')
      res.end()
    }, { enabled: false }),
  })
  assert.equal(output.code, 'unsupported')
  assert.equal(output.taskOutcome.status, 'unsupported')
  assert.equal(output.text, undefined)
})
