import test from 'node:test'
import assert from 'node:assert/strict'
import {
  looksLikeClarification,
  parseClarificationVerdict,
  buildClarificationJudgeMessages,
  CLARIFICATION_JUDGE_SYSTEM,
} from './clarification.mjs'

test('宽松初筛覆盖问号与请求补充信息的常见措辞', () => {
  for (const text of [
    '希望每天几点执行？给我一个具体时刻，比如 09:00。',
    '请问您想查询哪个城市的天气呢？',
    '请告诉我收件人的邮箱地址。',
    '请提供具体的会议时间',
    '请确认一下用哪种格式',
    '请选择要删除的任务',
    '给我一个具体时刻',
    '<p>这个任务到点具体要做什么？</p>',
  ]) assert.equal(looksLikeClarification(text), true, text)
  for (const text of [
    '<p>已为您查询到北京今天晴，25℃。</p>',
    '<p>任务已创建：每天 09:00 汇总未读邮件。</p>',
    '',
    'a'.repeat(2000) + '？',
  ]) assert.equal(looksLikeClarification(text), false, text)
})

test('结构化判定解析合法题目并拒绝非法结构', () => {
  const valid = {
    needsInput: true,
    questions: [{ title: '希望每天几点执行？', type: 'single', options: ['08:00', '09:00', '10:00'], allowOther: true }],
  }
  assert.deepEqual(parseClarificationVerdict(`\`\`\`json\n${JSON.stringify(valid)}\n\`\`\``, '每天汇总邮件'), {
    needsInput: true,
    questions: [{ id: '0', title: '希望每天几点执行？', type: 'single', options: ['08:00', '09:00', '10:00'], allowOther: true }],
  })
  assert.deepEqual(parseClarificationVerdict(JSON.stringify({ needsInput: false, questions: [] })), {
    needsInput: false, questions: [],
  })
  for (const bad of [
    '不是 JSON',
    '{}',
    JSON.stringify({ needsInput: true, questions: [] }),
    JSON.stringify({ needsInput: true, questions: Array.from({ length: 5 }, () => ({ title: 'q', type: 'text' })) }),
  ]) assert.equal(parseClarificationVerdict(bad), null)
})

test('判定器输出格式瑕疵做无损归一化，不因空选项丢掉整张卡', () => {
  const emptyOptions = {
    needsInput: true,
    questions: [{ title: '请问您要查询哪个城市的天气呢？', type: 'single', options: [], allowOther: false }],
  }
  // single 没给候选 → 降级为 text，再由天气地点规则补上城市选项
  assert.deepEqual(parseClarificationVerdict(JSON.stringify(emptyOptions), '查一下天气'), {
    needsInput: true,
    questions: [{
      id: '0', title: '请问您要查询哪个城市的天气呢？', type: 'single',
      options: ['北京', '上海', '广州', '深圳'], allowOther: true,
    }],
  })
  const emptyOptionsEmail = {
    needsInput: true,
    questions: [{ title: '请问邮件正文要写什么内容？', type: 'single', options: [], allowOther: false }],
  }
  assert.deepEqual(parseClarificationVerdict(JSON.stringify(emptyOptionsEmail), '帮我写一封邮件'), {
    needsInput: true,
    questions: [{ id: '0', title: '请问邮件正文要写什么内容？', type: 'text', options: [], allowOther: false }],
  })
  const withOther = {
    needsInput: true,
    questions: [{ title: '希望几点执行？', type: 'single', options: ['08:00', '09:00', '其他'], allowOther: true }],
  }
  assert.deepEqual(parseClarificationVerdict(JSON.stringify(withOther), '创建自动化任务'), {
    needsInput: true,
    questions: [{ id: '0', title: '希望几点执行？', type: 'single', options: ['08:00', '09:00'], allowOther: true }],
  })
})

test('判定提示词明确排除顺带追问、反问句和引用里的问句', () => {
  assert.match(CLARIFICATION_JUDGE_SYSTEM, /还需要别的吗/)
  assert.match(CLARIFICATION_JUDGE_SYSTEM, /反问句/)
  assert.match(CLARIFICATION_JUDGE_SYSTEM, /引用/)
  assert.match(CLARIFICATION_JUDGE_SYSTEM, /征求评价/)
  assert.match(CLARIFICATION_JUDGE_SYSTEM, /可选的继续协助提议/)
  const messages = buildClarificationJudgeMessages({
    userText: '每天汇总未读邮件',
    answerHtml: '<p>希望每天几点执行？</p>',
    toolLog: [{ name: 'create_automation', ok: true, output: { created: false } }],
  })
  assert.equal(messages.length, 2)
  assert.equal(messages[0].role, 'system')
  assert.match(messages[1].content, /希望每天几点执行/)
  assert.match(messages[1].content, /create_automation/)
})
