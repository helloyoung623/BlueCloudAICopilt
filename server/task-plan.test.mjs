import test from 'node:test'
import assert from 'node:assert/strict'
import { needsPlan, planTasks, reviewTasks } from './task-plan.mjs'

test('简单请求跳过规划，模型不可用时保留原始目标，不能误报完成', async () => {
  const question = '计算净利润，然后分析风险'
  assert.equal(needsPlan('你好'), false)
  assert.equal(needsPlan(question), true)
  const ctx = { isClosed: () => false, taskJson: async () => 'invalid' }
  const tasks = await planTasks(ctx, question)
  assert.deepEqual(tasks.map(t => t.goal), ['计算净利润', '分析风险'])
  const reviewed = await reviewTasks(ctx, { tasks, toolLog: [], input: { lastUserContent: question } }, '回答')
  assert.ok(reviewed.every(t => t.status === 'unchecked'))
})
