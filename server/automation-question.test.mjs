import test from 'node:test'
import assert from 'node:assert/strict'
import { buildAutomationQuestions, automationAnswersToArgs } from './automation-question.mjs'
import { parseQuestionGroup } from './ask-user-question.mjs'

test('缺时间按时段生成单选（候选 + 其他）并把周期带进问句', () => {
  const { fields, questions } = buildAutomationQuestions({ missing: ['time'], known: { cycle: '每天' } })
  assert.deepEqual(fields, ['time'])
  assert.deepEqual(questions, [{
    id: '0', title: '希望每天几点执行？', type: 'single',
    options: ['08:00', '09:00', '10:00'], allowOther: true,
  }])
  assert.deepEqual(parseQuestionGroup({ questions }), questions)
})

test('按固定字段顺序生成，一张卡最多 4 题且选项不超限', () => {
  const { fields, questions } = buildAutomationQuestions({
    missing: ['monthDays', 'weekdays', 'time', 'cycle', 'goal'],
  })
  assert.deepEqual(fields, ['goal', 'cycle', 'time', 'weekdays'])
  assert.equal(questions.length, 4)
  assert.equal(questions[3].type, 'multiple')
  assert.deepEqual(questions[3].options, ['工作日', '周末'])
  assert.equal(questions[3].allowOther, true)
  assert.deepEqual(parseQuestionGroup({ questions }), questions)
  const onlyMonth = buildAutomationQuestions({ missing: ['monthDays'] })
  assert.equal(onlyMonth.questions[0].type, 'text')
})

test('结构化答案解析：预设时刻、自定义时刻、工作日/周末与其他填写', () => {
  const { fields } = buildAutomationQuestions({ missing: ['cycle', 'time'] })
  assert.deepEqual(automationAnswersToArgs(fields, {
    '0': { values: ['每天'], text: '', skipped: false },
    '1': { values: ['09:00'], text: '', skipped: false },
  }), { args: { cycle: '每天', time: '09:00' }, skipped: [] })
  assert.deepEqual(automationAnswersToArgs(fields, {
    '0': { values: ['每周'], skipped: false },
    '1': { values: [], other: '15:30', otherSelected: true, skipped: false },
  }), { args: { cycle: '每周', time: '15:30' }, skipped: [] })

  const weekdays = buildAutomationQuestions({ missing: ['weekdays'] })
  assert.deepEqual(automationAnswersToArgs(weekdays.fields, {
    '0': { values: ['工作日', '周末'], skipped: false },
  }).args.weekdays, ['周一', '周二', '周三', '周四', '周五', '周六', '周日'])
  assert.deepEqual(automationAnswersToArgs(weekdays.fields, {
    '0': { values: [], other: '周一、周三', otherSelected: true, skipped: false },
  }).args.weekdays, ['周一', '周三'])
})

test('跳过或无法解析时绝不补默认值', () => {
  const { fields } = buildAutomationQuestions({ missing: ['time'] })
  assert.deepEqual(automationAnswersToArgs(fields, {
    '0': { values: [], text: '', skipped: true },
  }), { args: {}, skipped: ['time'] })
  assert.deepEqual(automationAnswersToArgs(fields, {
    '0': { values: [], other: '明天早上', otherSelected: true, skipped: false },
  }), { args: {}, skipped: ['time'] })
})
