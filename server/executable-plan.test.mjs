import test from 'node:test'
import assert from 'node:assert/strict'
import { Command, MemorySaver } from '@langchain/langgraph'
import { buildChatGraph, initialChatState } from './agent-graph.mjs'
import { buildPlanRound, describeToolAction } from './chat-plan-labels.mjs'
import { stripPlanJson, htmlToPlain, plainToHtml } from './chat-text.mjs'
import { createTaskOutcome } from './task-outcome.mjs'
import { executablePlan, matchesStep } from './executable-plan.mjs'
import { planTasks, reviewTasks } from './task-plan.mjs'

const reply = (text, toolCalls = []) => ({ text, textChunks: [text], toolCalls })
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } })
function scenario(question, overrides = {}, onEvent = () => {}) {
  const events = []
  const outcome = createTaskOutcome()
  const names = ['calculate', 'get_current_time', 'debug_delete_note', 'create_automation']
  const ctx = {
    isClosed: () => false, stripPlanJson, htmlToPlain, plainToHtml, describeToolAction, buildPlanRound,
    activeTools: names.map(name => ({ function: { name } })),
    taskSignal: signal => outcome.event('task.signal', signal),
    emit(type, data) { events.push({ type, data }); outcome.event(type, data); onEvent(type) },
    callModel: async () => reply('第一步结果为 4，最后一步结果为 9。'),
    taskJson: async messages => JSON.stringify({ checks: JSON.parse(messages[1].content).tasks.map(({ id }) => ({ id, done: true })) }),
    generateFollowUps: async () => [], ...overrides,
  }
  const input = initialChatState({ lastUserContent: question, activeToolNames: names, demoMode: overrides.demoMode === true },
    [{ role: 'system', content: '' }, { role: 'user', content: question }])
  const graph = buildChatGraph(ctx, { checkpointer: new MemorySaver() })
  const config = { configurable: { thread_id: 'offline' } }
  return { events, outcome, run: (value = input) => graph.invoke(value, config) }
}

test('无效计划、重复验收、错目标和无回执均不能证明成功', async () => {
  const question = '先查北京天气，然后查上海天气'
  const ctx = { isClosed: () => false, taskJson: async () => '{"tasks":["删除","删除"],"checks":[{"id":1,"done":true},{"id":2,"done":true},{"id":2,"done":false}]}' }
  const tasks = await planTasks(ctx, question)
  assert.deepEqual(tasks.map(t => t.goal), ['先查北京天气', '查上海天气'])
  const { steps } = executablePlan(question)
  assert.equal(matchesStep(steps[1], tasks[1].goal, 'get_weather', { location: '北京' }), false)
  const reviewed = await reviewTasks(ctx, { tasks, planSteps: [steps[0]], toolLog: [], input: { lastUserContent: question } }, '全部完成')
  assert.deepEqual(reviewed.map(t => t.status), ['missing', 'unchecked'])
})

test('先执行明确算式，再根据实际结果调用下一步，最后验收正文', async () => {
  let attempts = 0
  const { run, events, outcome } = scenario('先计算2+2，然后计算上一步加5，最后总结', {
    callModel: async ({ messages, tools }) => {
      const results = messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content).result)
      if (tools) {
        assert.deepEqual(results, [4])
        assert.deepEqual(tools.map(t => t.function.name), ['calculate'])
        if (++attempts === 1) return reply('', [call('wrong', 'calculate', { expression: '400+5' })])
        return reply('', [call('second', 'calculate', { expression: '4+5' })])
      }
      assert.deepEqual(results, [4, 9])
      return reply('第一步得到 4，第二步得到 9。')
    },
  })
  const state = await run()
  assert.equal(attempts, 2)
  assert.deepEqual(state.planSteps.map(s => s.callId), events.filter(e => e.type === 'tool.result').map(e => e.data.callId))
  assert.deepEqual(state.planSteps.map(s => state.toolLog[s.logIndex].output.result), [4, 9])
  assert.deepEqual(events.filter(e => e.type === 'task.progress').map(e => e.data.tasks.map(t => t.status).join(',')),
    ['pending,pending,pending', 'done,pending,pending', 'done,done,pending', 'done,done,done'])
  assert.equal(outcome.finish().status, 'completed')
})

test('纯连算逐步使用真实结果，支持省略主语、乘除号、百分比和负数，不调用模型', async () => {
  for (const [question, expressions, results] of [
    ['先计算1200×3，然后把结果乘以80%', ['1200*3', '3600*80%'], [3600, 2880]],
    ['先计算 1200×3，再乘以0.8，再减去100', ['1200*3', '3600*0.8', '2880-100'], [3600, 2880, 2780]],
    ['先计算100÷4，再把上一步的结果加上5', ['100/4', '25+5'], [25, 30]],
    ['先计算10÷-2再乘以-3再取结果的20％', ['10/-2', '(-5)*(-3)', '15*20%'], [-5, 15, 3]],
  ]) {
    const noModel = () => assert.fail('明确连算无需模型猜测参数或结果')
    const { run, events, outcome } = scenario(question, { callModel: noModel, taskJson: noModel })
    const state = await run()
    assert.deepEqual(state.toolLog.map(t => t.output.expression), expressions)
    assert.deepEqual(state.toolLog.map(t => t.output.result), results)
    const answer = events.find(e => e.type === 'run.end').data.plainText
    expressions.forEach((expression, i) => assert.ok(answer.includes(expression + ' = ' + results[i]), answer))
    assert.equal(outcome.finish().status, 'completed')
  }
})

test('百分比加减含义不明、前一步失败或额度不足时不继续连算', async () => {
  for (const [question, calls, expected] of [
    ['先计算1200×3，再加上20%，再除以2', 12, 'partial'],
    ['先计算1200×3，然后把结果减去10%', 12, 'partial'],
    ['先计算100÷0，再乘以80%', 12, 'failed'],
    ['先计算100÷4，再乘以80%', 1, 'partial'],
  ]) {
    const { run, outcome } = scenario(question, {
      executionLimits: { calls }, callModel: () => assert.fail('不能交给模型补算'),
    })
    const state = await run()
    assert.equal(state.toolLog.length, 1)
    assert.equal(outcome.finish().status, expected)
  }
})

test('引用、否定、未知条件和混合写入不走纯连算，省略式不能解锁后续写入', () => {
  for (const question of [
    '请改写“先计算1200×3，再乘以0.8”',
    '不要先计算1200×3，再乘以0.8',
    '先计算1200×3，如果满足条件再乘以0.8',
    '先计算1200×3，再乘以0.8，然后给出建议',
  ]) assert.ok(!executablePlan(question)?.steps.some(step => step.direct), question)
  for (const write of ['创建自动化任务每天9点提醒喝水', '删除测试笔记 A']) {
    const plan = executablePlan('先计算1200*3，再乘以0.8，然后' + write)
    assert.ok(!plan.steps.some(step => step.direct))
    assert.equal(plan.steps.at(-1).blocked, true)
  }
})

test('只列计划或跨步调用不能越过当前步骤', async () => {
  let calls = 0
  const { run, outcome, events } = scenario('查询当前时间，然后计算2+2', {
    callModel: async () => ++calls === 1 ? reply('{"steps":["已经完成"]}') : reply('', [call('skip', 'calculate', { expression: '2+2' })]),
  })
  const state = await run()
  assert.equal(state.toolLog.length, 0)
  assert.ok(calls <= 3)
  assert.equal(outcome.finish().status, 'failed')
  assert.doesNotMatch(events.at(-1).data.text, /已经完成/)
})

test('失败、预算耗尽和取消均阻止后继调用', async () => {
  for (const mode of ['failure', 'budget', 'cancel']) {
    const controller = new AbortController()
    const { run, events, outcome } = scenario('先计算' + (mode === 'failure' ? '1/0' : '2+2') + '，然后计算4+5', {
      signal: controller.signal, executionLimits: { calls: mode === 'budget' ? 1 : 12 },
      callModel: async () => assert.fail('不应再调模型'),
    }, type => { if (mode === 'cancel' && type === 'tool.result') controller.abort() })
    await run()
    assert.equal(events.filter(e => e.type === 'tool.call').length, 1)
    if (mode === 'cancel') {
      outcome.event('close')
      assert.ok(!events.some(e => e.type === 'run.end'))
    }
    assert.equal(outcome.finish().status, { failure: 'failed', budget: 'partial', cancel: 'cancelled' }[mode])
  }
})

test('审批前不执行，恢复只执行一次，拒绝不走下一步', async t => {
  const prior = process.env.AGENT_TEST_TOOLS
  t.after(() => {
    if (prior === undefined) delete process.env.AGENT_TEST_TOOLS
    else process.env.AGENT_TEST_TOOLS = prior
  })
  process.env.AGENT_TEST_TOOLS = '1'
  for (const decision of ['approve', 'reject']) {
    const { run, events } = scenario('先计算2+2，然后删除测试笔记 A，最后计算4+5', {
      callModel: async ({ tools }) => tools ? reply('', [call('write', 'debug_delete_note', { noteId: 'A' })]) : reply('已删除测试笔记，结果分别为 4 和 9。'),
    })
    const paused = await run()
    assert.deepEqual(events.filter(e => e.type === 'tool.call').map(e => e.data.name), ['calculate'])
    const { approvalId } = paused.__interrupt__[0].value
    const state = await run(new Command({ resume: { approvalId, decision } }))
    assert.deepEqual(state.toolLog.map(t => t.name), decision === 'approve'
      ? ['calculate', 'debug_delete_note', 'calculate'] : ['calculate', 'debug_delete_note'])
    assert.equal(state.execution.used, decision === 'approve' ? 3 : 1)
    assert.equal(state.planSteps[1].ok, decision === 'approve')
  }
})

test('平方绑定真实回执，负数保留括号，未知依赖不能用无关算式验收', async () => {
  for (const [first, operation, expected] of [['2*3', '平方', 36], ['2-5', '平方', 9], ['2*3', '对数', null]]) {
    const { run, outcome } = scenario(`先计算${first}，然后计算上一步结果的${operation}`, {
      callModel: async ({ tools }) => tools ? reply('', [call('wrong', 'calculate', { expression: '1+1' })])
        : reply(`根据上一步的结果，平方为 ${expected}。`),
    })
    const state = await run()
    assert.equal(state.toolLog.length, expected === null ? 1 : 2)
    assert.equal(state.toolLog[1]?.output.result ?? null, expected)
    assert.equal(outcome.finish().status, expected === null ? 'partial' : 'completed')
    assert.equal(state.tasks[1].status, expected === null ? 'missing' : 'done')
  }
})

const reminder = { goal: '提醒喝水', cycle: '每天', time: '09:00' }
async function schedule(question, args = reminder, fake = false) {
  // 演示模式执行真实 buildAutomation，同时不联网查询图标。
  const { run, events, outcome } = scenario(question, {
    demoMode: true,
    callModel: async ({ tools }) => {
      if (!tools) return reply('已创建定时任务，按要求提醒喝水。')
      return fake ? reply('create_automation ' + JSON.stringify(args)) : reply('', [call('write', 'create_automation', args)])
    },
  })
  const state = await run()
  const writes = events.filter(e => e.type === 'tool.call' && e.data.name === 'create_automation')
  const receipts = events.filter(e => e.type === 'tool.result' && e.data.output.created)
  assert.equal(writes.length, receipts.length)
  assert.equal(state.execution.used, 1 + writes.length)
  assert.equal(outcome.finish().status, writes.length ? 'completed' : 'partial')
  assert.equal(state.tasks.at(-1).status, writes.length ? 'done' : 'missing')
  return receipts.map(e => e.data.output.automation)
}

test('写入条件仅以实际计算值为准，假、临界不满足、未知都不派发', async () => {
  for (const [condition, allowed] of [['大于10', false], ['大于4', false], ['足够大', false], ['大于3', true], ['大于等于4', true]]) {
    const results = await schedule(`先计算2+2，然后如果结果${condition}，创建自动化任务每天9点提醒喝水`)
    assert.equal(results.length, Number(allowed), condition)
    if (allowed) assert.equal(results[0].time, '09:00')
  }
})

test('自动化完整目标和实际排期必须一致，结构化与正文补调用都不能偷换参数', async () => {
  const daily = '先计算2+2，然后创建自动化任务每天9点提醒喝水'
  for (const change of [{ time: '22:00' }, { cycle: '每周', weekdays: ['周五'] }, { goal: '喝水' }, { goal: '提醒吃药' }]) {
    assert.deepEqual(await schedule(daily, { ...reminder, ...change }), [])
  }
  assert.deepEqual(await schedule(daily, { ...reminder, time: '22:00' }, true), [])
  assert.equal((await schedule(daily))[0].goal, '提醒喝水')
  const weekly = daily.replace('每天9点', '每周一下午三点半')
  const weekArgs = { ...reminder, cycle: '每周', time: '15:30', weekdays: ['周一'] }
  assert.deepEqual(await schedule(weekly, { ...weekArgs, weekdays: ['周二'] }), [])
  assert.deepEqual((await schedule(weekly, weekArgs))[0].weekdays, ['周一'])
  const monthly = daily.replace('每天9点', '每月15号9点')
  const monthArgs = { ...reminder, cycle: '每月', monthDays: ['15号'] }
  assert.deepEqual(await schedule(monthly, { ...monthArgs, monthDays: ['16号'] }), [])
  assert.deepEqual((await schedule(monthly, monthArgs))[0].monthDays, ['15号'])
})

test('条件与写入同句或清单超限时不能回退到无约束写入', async () => {
  for (const question of [
    '如果天气晴朗就创建自动化任务每天9点提醒喝水',
    '先计算2+2，然后如果结果大于10，分析，比较，总结，给出建议，创建自动化任务每天9点提醒喝水',
  ]) {
    const { run, events, outcome } = scenario(question, {
      demoMode: true,
      callModel: async () => reply('', [call('write', 'create_automation', reminder)]),
    })
    await run()
    assert.ok(!events.some(e => e.type === 'tool.call'))
    assert.equal(outcome.finish().status, 'failed')
  }
})

test('写入前后使用同一份计算回执验证条件，未知、复合或冲突约束阻止写入', async () => {
  const write = '创建自动化任务每天9点提醒喝水'
  for (const [clauses, allowed] of [
    [write + '，只在结果大于10时创建', false],
    [write + '，只在结果大于3时创建', true],
    ['仅在结果小于4时，' + write, false],
    ['仅在结果等于4时，' + write, true],
    [write + '，当结果小于5时才创建', true],
    [write + '，当结果大于5时才创建', false],
    [write + '，前提是结果大于3', true],
    [write + '，前提是已得到批准', false],
    ['假如结果大于4，' + write, false],
    ['倘若结果大于等于4，' + write, true],
    ['倘若结果合适，' + write, false],
    [write + '，须取得主管许可', false],
    ['如果结果大于3，' + write + '，还须主管许可', false],
    [write + '，只在结果大于3时创建，否则等我确认', false],
    [write + '，只在结果大于3且小于4时创建', false],
  ]) {
    const results = await schedule('先计算2+2，然后' + clauses)
    assert.equal(results.length, Number(allowed), clauses)
  }
})
