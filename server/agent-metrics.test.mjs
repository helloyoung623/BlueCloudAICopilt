import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { observeRun, observeEvent } from './agent-metrics.mjs'
import { evaluateOfficeCases } from '../scripts/office-cases.mjs'

test('offline office checks use production rules and tools', async () => {
  const rows = await evaluateOfficeCases()
  assert.ok(new Set(rows.map(r => r.id)).size >= 50)
  assert.deepEqual(rows.filter(r => !r.ok), [])
})

async function replay(events) {
  const res = new EventEmitter()
  const lines = []
  let time = 0
  await observeRun('chat', res, async () => {
    for (const [name, data] of events) {
      time += 5
      if (name === 'close') res.emit('close')
      else observeEvent(res, name, data)
    }
  }, { enabled: true, now: () => time, emit: line => lines.push(line) })
  assert.equal(res.listenerCount('close'), 0)
  return lines.map(line => JSON.parse(line))
}

test('one summary per SSE stream, allowlisted fields only', async () => {
  const [row, ...extra] = await replay([
    ['run.start', { runId: 'secret' }], ['tool.call', { input: 'secret' }],
    ['tool.result', { ok: false, message: 'secret' }], ['model.fallback'],
    ['tool.result', { name: 'report', ok: true, output: { failed: ['secret'] } }],
    ['report.file', { base64: 'secret' }], ['message.delta', { text: 'secret' }],
    ['run.end', { plainText: 'secret [1]', sources: [{ url: 'secret' }, { url: 'secret', demo: true }] }],
  ])
  assert.equal(extra.length, 0)
  assert.doesNotMatch(JSON.stringify(row), /secret/)
  assert.deepEqual(row, {
    id: row.id, route: 'chat', event: 'agent.run.v1', durationMs: 40, firstDeltaMs: 35,
    toolCalls: 1, toolOk: 1, toolFailed: 1, fallbacks: 1, reportFiles: 1,
    reportFormatsFailed: 1, sources: 1, citationMarkers: 1, outcome: 'completed',
  })
})

test('distinguish interrupted streams, approval pauses, questions and failures', async () => {
  assert.deepEqual(await replay([]), [])
  for (const [event, outcome] of [['close','interrupted'],['run.paused','paused'],['run.end','question'],['run.error','error']]) {
    const [row] = await replay([['run.resume'], [event, { questionRequired: {} }], ['close'], ['run.end']])
    assert.equal(row.outcome, outcome)
    assert.equal(row.firstDeltaMs, null)
  }
})

test('resume synthetic end preserves the real terminal outcome; errors take precedence', async () => {
  const question = ['run.end', { questionRequired: { id: 'private' } }]
  const emptyEnd = ['run.end', { text: '', followUps: [] }]
  const error = ['run.error', { message: 'private failure' }]
  for (const [events, outcome] of [
    [[question, emptyEnd], 'question'],
    [[['run.paused'], emptyEnd], 'paused'],
    [[question, error, emptyEnd], 'error'],
    [[error, question, emptyEnd], 'error'],
    [[error, ['run.paused']], 'error'],
    [[emptyEnd, error], 'error'],
  ]) {
    const [row] = await replay([['run.resume'], ...events])
    assert.equal(row.outcome, outcome)
    assert.doesNotMatch(JSON.stringify(row), /private/)
  }
})

test('a failing log sink cannot change response or swallow a thrown error', async () => {
  const res = {}
  const error = Error('upstream')
  await assert.rejects(observeRun('resume', res, () => {
    observeEvent(res, 'run.resume')
    throw error
  }, { enabled: true, emit() { throw Error('log') } }), e => e === error)
})
