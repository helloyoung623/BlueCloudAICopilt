import test from 'node:test'
import assert from 'node:assert/strict'
import { signContinuationToken, readContinuationToken, verifyContinuationSubmission } from './continuation-token.mjs'
import { AUTOMATION_QUESTION_INTRO } from './clarification.mjs'

const token = signContinuationToken({
  id: 'q-1', source: 'automation', fields: ['time'],
  known: { title: '汇总未读邮件', goal: '汇总未读邮件', cycle: '每天' },
})

const history = [
  { role: 'user', content: '创建一个自动化任务，每天早上汇总未读邮件' },
  { role: 'assistant', content: AUTOMATION_QUESTION_INTRO },
  { role: 'user', content: '希望每天几点执行？\n09:00' },
]

test('签发与验签：篡改、截断和非法 token 一律拒绝', () => {
  const payload = readContinuationToken(token)
  assert.equal(payload.id, 'q-1')
  assert.equal(payload.source, 'automation')
  assert.deepEqual(payload.known.cycle, '每天')
  assert.equal(readContinuationToken(`${token}x`), null)
  assert.equal(readContinuationToken('a.b'), null)
  assert.equal(readContinuationToken(''), null)
})

test('结构化提交与会话状态吻合才放行', () => {
  const verified = verifyContinuationSubmission({ continuation: {
    token,
    answers: { '0': { values: ['09:00'], other: '', otherSelected: false, text: '', skipped: false } },
  } }, history)
  assert.equal(verified.source, 'automation')
  assert.deepEqual(verified.fields, ['time'])
  assert.equal(verified.known.title, '汇总未读邮件')
})

test('跳过提交在有跳过文案时通过，不补默认值', () => {
  const skipped = verifyContinuationSubmission({ continuation: {
    token, answers: {}, skipped: true,
  } }, [
    history[0], history[1], { role: 'user', content: '已跳过' },
  ])
  assert.equal(skipped.skipped, true)
})

test('伪造会话、错位回答和缺少原始请求都不放行', () => {
  const validAnswers = { '0': { values: ['09:00'], text: '', skipped: false } }
  // 上一条助手不是追问
  assert.equal(verifyContinuationSubmission({ continuation: { token, answers: validAnswers } }, [
    history[0], { role: 'assistant', content: '<p>已创建任务。</p>' }, history[2],
  ]), null)
  // 用户消息与结构化回答不符
  assert.equal(verifyContinuationSubmission({ continuation: { token, answers: validAnswers } }, [
    history[0], history[1], { role: 'user', content: '随便聊点别的' },
  ]), null)
  // 会话里没有真实创建请求
  assert.equal(verifyContinuationSubmission({ continuation: { token, answers: validAnswers } }, [
    { role: 'user', content: '你好' }, history[1], history[2],
  ]), null)
  // 没有 token
  assert.equal(verifyContinuationSubmission({}, history), null)
})
