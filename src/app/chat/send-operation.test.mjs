import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { retryUserMessages } from './conversation-state.ts'
import { automationDeletion, automationSlots, insertAutomation, readOnlyChat, recordAutomationDeletion, sendOperation } from './send-operation.ts'

const daily = { cycle: '每天', time: '09:00', weekdays: [], monthDays: [] }

test('断流后持久化原消息，刷新和不同 runId 重试复用操作标识及原导出键', () => {
  const first = sendOperation()
  const saved = JSON.parse(JSON.stringify([{ role: 'user', text: '提醒我', sendState: 'failed', ...first },
    { role: 'process', runId: 1, thinking: true }]))
  const retry = retryUserMessages(saved, 0, { role: 'process', runId: 2 })
  assert.deepEqual(sendOperation(retry[0]), first)
  assert.equal(retry[1].runId, 2)
  const key = randomUUID()
  assert.equal(sendOperation({ reportExportKey: key }).operationId, key)
  assert.notEqual(sendOperation().operationId, first.operationId)
  assert.notEqual(sendOperation({ operationId: 'invalid' }).operationId, 'invalid')
})

test('同轮弹窗工具和兜底仅创建一次，重放不能覆盖已编辑、暂停和运行历史', () => {
  const op = sendOperation()
  const id = automationSlots(op, 5, false)('原值', daily, true)
  const retry = automationSlots(sendOperation(JSON.parse(JSON.stringify(op))), 5, false)
  assert.equal(retry('模型重新概括', daily, true), id)
  const saved = { id, title: '修改后的任务名', schedule: daily, status: '已暂停', records: [{ id: 'first' }] }
  const current = [saved]
  const result = insertAutomation(current, { id, title: '工具回放', status: '已启用', records: [] })
  assert.equal(result.tasks, current)
  assert.equal(result.card.title, saved.title)
  assert.equal(result.card.status, '已暂停')
  assert.equal(result.tasks[0].records.length, 1)
})

test('同轮多个自动化目标可重排，等价排期合并，新发送、会话和模式相互隔离', () => {
  const op = sendOperation()
  const actions = []
  const slot = automationSlots(op, 45, false, actions)
  const weekly = { ...daily, cycle: '每周', weekdays: ['周三', '周五'] }
  const a = slot('喝水', daily, false)
  const b = slot('运动', weekly, false)
  assert.notEqual(a, b)
  assert.equal(slot('运动', { ...weekly, weekdays: ['周五', '周三', '周三'], time: '9:00' }, false), b)
  const replay = automationSlots(op, 45, false, JSON.parse(JSON.stringify(actions)))
  assert.equal(replay('运动', weekly, false), b)
  assert.equal(replay('喝水', daily, false), a)
  const ids = [a, b, automationSlots(sendOperation(), 45, false)('喝水', daily, false),
    automationSlots(op, 46, false)('喝水', daily, false), automationSlots(op, 45, true)('喝水', daily, false)]
  assert.equal(new Set(ids).size, ids.length)
  for (const id of ids) assert.match(id, /^[A-Za-z0-9_-]{1,128}$/)
})

test('重试先收到未知动作 C 再收到原动作 A，不能挤占 A/B 的历史位置或追加写入', () => {
  const op = sendOperation()
  const actions = []
  const first = automationSlots(op, 42, false, actions)
  const a = first('喝水', daily, false)
  const b = first('运动', daily, false)
  const saved = [...actions]
  const retry = automationSlots(op, 42, false, saved)
  assert.equal(retry('读书', daily, false), undefined)
  assert.equal(retry('喝水', daily, false), a)
  assert.equal(retry('运动', daily, false), b)
  assert.deepEqual(saved, actions)
})

test('刷新后已删除任务不复活，即使未生成卡片，多项任务中另一项仍可认领', () => {
  const op = sendOperation()
  const actions = []
  const first = automationSlots(op, 42, false, actions)
  const id = first('喝水', daily, false)
  const other = first('运动', daily, false)
  const history = [{ id: 42, messages: [{ role: 'user', ...op, automationActions: actions,
    automationReceipts: { [id]: 'applied', [other]: 'applied' } }] }]
  const updated = JSON.parse(JSON.stringify(recordAutomationDeletion(history, id)))
  const message = updated[0].messages[0]
  const replay = automationSlots(sendOperation(message), 42, false, message.automationActions)
  const result = insertAutomation([], { id: replay('喝水', daily, false) }, message.automationReceipts, true)
  assert.equal(result.outcome, 'deleted')
  assert.equal(result.card, undefined)
  assert.deepEqual(result.tasks, [])
  assert.equal(history[0].messages[0].automationReceipts[id], 'applied')
  const restored = insertAutomation([{ id: other, title: '已编辑' }], { id: other }, message.automationReceipts, true)
  assert.equal(restored.card.title, '已编辑')
})

test('已应用但缺少云端确认和旧版仅有动作记录时禁止重放，首次尚未执行仍允许创建', () => {
  const candidate = { id: 'automation-test' }
  for (const receipts of [{}, { [candidate.id]: 'applied' }]) {
    const replay = insertAutomation([], candidate, receipts, true)
    assert.equal(replay.outcome, 'unknown')
    assert.deepEqual(replay.tasks, [])
    assert.equal(replay.card, undefined)
  }
  assert.deepEqual(insertAutomation([], candidate).tasks, [candidate])
})

test('未保存操作标识时普通问答仍可完成，自动化、文件、审批和工作台写入不能透传', () => {
  const events = []
  const request = { reportExport: { conversationId: 42, key: randomUUID() }, conversationKey: 'authorized',
    messages: [{ role: 'user', content: '云端保存失败验收' }], onEvent: event => events.push(event.type) }
  const readonly = readOnlyChat(request)
  assert.equal(readonly.operationUnconfirmed, true)
  assert.equal(readonly.reportExport, undefined)
  assert.equal(readonly.conversationKey, undefined)
  assert.ok(request.reportExport.key)
  for (const type of ['answer.start', 'message.delta', 'answer.end', 'run.end']) readonly.onEvent({ type, data: {} })
  for (const type of ['report.file', 'workbench.build', 'approval.required', 'tool.result']) {
    assert.throws(() => readonly.onEvent({ type, data: { name: 'create_automation' } }))
  }
  assert.deepEqual(events, ['answer.start', 'message.delta', 'answer.end', 'run.end'])
  for (const extra of [{ automationSeed: {} }, { workbench: true }, { automationRun: true }, { continuation: {} }]) {
    assert.throws(() => readOnlyChat({ ...request, ...extra }))
  }
})

test('仅显式确认的自动化删除携带删除回执，列表替换或清缓存不推断为用户删除', () => {
  const history = [{ id: 1, messages: [{ role: 'user', automationReceipts: { A: 'applied', B: 'applied' } }] }]
  const tasks = [{ id: 'A' }, { id: 'B' }]
  const remove = automationDeletion('A')
  assert.deepEqual(remove(tasks), [{ id: 'B' }])
  assert.equal(remove.deletedTaskId, 'A')
  const updated = recordAutomationDeletion(history, remove.deletedTaskId)
  assert.deepEqual(updated[0].messages[0].automationReceipts, { A: 'deleted', B: 'applied' })
  const clear = () => []
  assert.equal(clear.deletedTaskId, undefined)
  assert.deepEqual(history[0].messages[0].automationReceipts, { A: 'applied', B: 'applied' })
})
