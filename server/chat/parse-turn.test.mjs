import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { parseTurn } from './parse-turn.mjs'

const req = text => /** @type {any} */ (Readable.from([Buffer.from(text)]))

test('请求体不是 JSON 时拒绝', async () => {
  assert.deepEqual(await parseTurn(req('{')), { reject: { status: 400, body: { error: 'invalid JSON body' } } })
})

test('没有消息时拒绝', async () => {
  const result = await parseTurn(req(JSON.stringify({ messages: [] })))
  assert.equal(result.reject?.status, 400)
})

test('取最后一条用户消息', async () => {
  const result = await parseTurn(req(JSON.stringify({ messages: [{ role: 'user', content: '你好' }] })))
  assert.equal(result.lastUserMessageIndex, 0)
  assert.equal(result.rawLastUserText, '你好')
})

test('引用经过传输校验、保留原文且不污染原始问题', async () => {
  const answerQuotes = [{id:'1',sourceMessageId:'ai:1',text:'摘录\n原文'}]
  const body = { messages: [{role:'user',content:'解释'}], answerQuotes }
  const result = await parseTurn(req(JSON.stringify(body)))
  assert.equal(result.rawLastUserText,'解释')
  assert.deepEqual(result.body.answerQuotes, answerQuotes)
  assert.equal((await parseTurn(req(JSON.stringify({...body, answerQuotes:[{...answerQuotes[0],text:' '}]})))).reject?.status,413)
})
