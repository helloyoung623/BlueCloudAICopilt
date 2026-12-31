import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { observeRun, observeEvent, startModelAttempt } from './agent-metrics.mjs'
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

// Synthetic clocks and mocked upstream only; existing v1 assertions above stay unchanged.
async function collect(fn, { enabled = true, now = () => 0 } = {}) {
  const res = new EventEmitter(), lines = []
  const result = await observeRun('chat', res, async () => {
    observeEvent(res, 'run.start')
    const result = await fn(res)
    observeEvent(res, 'run.end')
    return result
  }, { enabled, now, emit: line => lines.push(line) })
  return { result, row: lines.length ? JSON.parse(lines[0]) : null }
}
const usage = (prompt_tokens, completion_tokens, total_tokens) => ({ prompt_tokens, completion_tokens, total_tokens })
const reportUsage = (attempt, ...counts) => { attempt.usage(usage(...counts)); attempt.finish() }
const token = (row, field) => row.tokens[field]

test('model metrics add distinct attempts, last usage only, partial/zero/malformed explicitly unknown', async () => {
  let clock = 0
  const { row } = await collect(async res => {
    const primary = startModelAttempt('chat')
    primary.usage({ ...usage(2, 3, 5), secret: 'PRIVATE' })
    primary.usage(usage(4, 6, 10)) // cumulative usage snapshot; not two billings
    clock += 12; primary.finish(); primary.finish()
    primary.usage(usage(900, 900, 1800))
    const failed = startModelAttempt('chat')
    clock += 3; failed.finish()
    const partial = startModelAttempt('followup')
    partial.usage({ prompt_tokens: 0, completion_tokens: -1, total_tokens: 'PRIVATE', apiKey: 'PRIVATE' })
    clock += 5; partial.finish()
    const bogus = startModelAttempt('PRIVATE')
    reportUsage(bogus, 100, 100, 200)
    res.emit('close')
    const late = startModelAttempt('draft')
    clock += 4; late.finish()
  }, { now: () => clock })
  const m = row.modelCalls
  assert.equal(m.attempts, 4)
  assert.equal(m.settled, 4)
  assert.equal(m.usageComplete, 1)
  assert.equal(m.usageUnknown, 3)
  assert.equal(m.durationMs, 24)
  assert.deepEqual(token(m, 'prompt_tokens'), { knownAttempts: 2, knownSum: 4 })
  assert.deepEqual(token(m, 'completion_tokens'), { knownAttempts: 1, knownSum: 6 })
  assert.deepEqual(token(m, 'total_tokens'), { knownAttempts: 1, knownSum: 10 })
  assert.equal(m.stages.chat.attempts, 2)
  assert.equal(m.stages.chat.durationMs, 15)
  assert.deepEqual(token(m.stages.followup, 'total_tokens'), { knownAttempts: 0, knownSum: null })
  assert.doesNotMatch(JSON.stringify(row), /PRIVATE/)
})

test('parallel runs, nested disabled observation, late async callbacks and unfinished accounting stay isolated', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  let late
  const first = collect(async () => {
    const meter = startModelAttempt('chat')
    await gate
    reportUsage(meter, 2, 3, 5)
    const unfinished = startModelAttempt('report')
    late = () => {
      unfinished.usage(usage(500, 500, 1000)); unfinished.finish()
      reportUsage(startModelAttempt('report'), 500, 500, 1000)
    }
    await collect(async () => reportUsage(startModelAttempt('chat'), 100, 100, 200), { enabled: false })
  })
  const second = await collect(async () => {
    reportUsage(startModelAttempt('workbench'), 10, 20, 30)
    release()
  })
  const a = await first
  late()
  const outside = startModelAttempt('chat'); reportUsage(outside, 200, 200, 400)
  assert.equal(a.row.modelCalls.attempts, 2)
  assert.equal(a.row.modelCalls.unsettled, 1)
  assert.equal(a.row.modelCalls.usageUnknown, 1)
  assert.equal(token(a.row.modelCalls, 'total_tokens').knownSum, 5)
  assert.equal(second.row.modelCalls.attempts, 1)
  assert.equal(token(second.row.modelCalls, 'total_tokens').knownSum, 30)
  const disabled = await collect(() => reportUsage(startModelAttempt('chat'), 1, 1, 2), { enabled: false })
  assert.equal(disabled.row, null)
  const third = await collect(() => {})
  assert.equal('modelCalls' in third.row, false)
})

test('actual main-model fallback and SSE usage are counted once without changing output or last ctx.usage', async t => {
  const { createModelClient } = await import('./model-client.mjs')
  const cfgs = ['a', 'b'].map(model => ({ model, baseUrl: 'https://model.invalid', apiKey: 'PRIVATE' }))
  const responses = [new Response('failure', { status: 503 }),
    new Response('data: '+JSON.stringify({ choices: [{delta:{content:'mock reply'}}], usage: usage(1,2,3) })+'\n\n'
      +'data: '+JSON.stringify({ choices: [], usage: usage(4,5,9) })+'\n\ndata: [DONE]\n\n')]
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => { calls.push(JSON.parse(init.body)); return responses.shift() })
  const ctx = {}
  const { row, result } = await collect(async res => {
    const client = createModelClient({ res, ctx, controller: new AbortController(), modelConfigs: cfgs, modelIds:['a','b'], state:{closed:false}, sse:observeEvent, MODEL_CALL_TIMEOUT_MS:5000 })
    return client.callModel({ phase:'draft', messages:[{role:'user',content:'PRIVATE'}] })
  })
  assert.equal(calls.length, 2)
  assert.equal(result.text, 'mock reply')
  assert.deepEqual(ctx.usage, usage(4,5,9))
  assert.equal(row.modelCalls.stages.draft.attempts, 2)
  assert.equal(row.modelCalls.stages.draft.usageUnknown, 1)
  assert.equal(token(row.modelCalls, 'total_tokens').knownSum, 9)
  assert.doesNotMatch(JSON.stringify(row), /PRIVATE|model.invalid|mock reply/)
})

test('actual other model paths include nonstream success, format retry, missing usage and stream snapshot', async t => {
  const { generateFollowUps } = await import('./follow-ups.mjs')
  const { createClarificationJudge } = await import('./clarification-judge.mjs')
  const { generateWorkbenchClarifyPlan } = await import('./workbench-clarify.mjs')
  const { generatePageSpec } = await import('./page-generator.mjs')
  const { createReportTurnHandlers } = await import('./report-turn.mjs')
  const { initialChatState } = await import('./agent-graph.mjs')
  const cfg = { model:'m', apiKey:'PRIVATE', baseUrl:'https://model.invalid' }
  const reply = (content, u) => Response.json({ choices:[{message:{content}}], ...(u ? {usage:u}: {}) })
  const responses = [
    reply('invalid',usage(2,3,5)), reply('{"questions":["一？","二？","三？"]}',usage(3,4,7)),
    reply('{"needsInput":false}',undefined),
    reply('{"needsClarify":false}',usage(4,5,9)),
    new Response('data: '+JSON.stringify({choices:[{delta:{content:'not valid JSON'},finish_reason:'stop'}],usage:usage(2,3,5)})+'\n\n'
      +'data: '+JSON.stringify({choices:[],usage:usage(3,4,7)})+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}}),
    reply('invalid report',usage(5,6,11)),
  ]
  let calls = 0
  t.mock.method(globalThis,'fetch',async () => { calls++; assert.ok(responses.length,'unexpected upstream call'); return responses.shift() })
  const { row } = await collect(async res => {
    const controller = new AbortController(), state={closed:false}
    assert.equal((await generateFollowUps(cfg,{userText:'PRIVATE',answerHtml:'<p>Answer</p>'})).length,3)
    const judge = createClarificationJudge({controller,modelConfigs:[cfg],state})
    assert.deepEqual(await judge({userText:'PRIVATE',answerHtml:'请告诉我几点？'}),{needsInput:false,questions:[]})
    assert.equal((await generateWorkbenchClarifyPlan({userText:'PRIVATE',configs:[cfg]})).needsClarify,false)
    assert.equal((await generatePageSpec({userText:'客户工作台',config:cfg,onPreview(){}})).reason,'invalid_json')
    const ctx={isClosed:()=>false,reportRemainingMs:()=>0,reportReserveMs:0}
    const {runReportTurn}=createReportTurnHandlers({res,ctx,controller,modelConfigs:[cfg],state,sse:observeEvent,
      turnStartedAt:Date.now(),REPORT_MIN_MODEL_MS:1,REPORT_MODEL_MAX_MS:5000})
    const runState=initialChatState({activeToolNames:[],lastUserContent:'调研市场',reportFormats:['md']},[])
    runState.toolLog=[{name:'web_search',ok:true,output:{results:[{title:'行业资料',url:'https://example.org/market'}]}}]
    await runReportTurn(runState)
  })
  assert.equal(calls,6)
  assert.equal(responses.length,0)
  assert.equal(row.modelCalls.attempts,6)
  assert.equal(row.modelCalls.usageUnknown,1)
  assert.equal(token(row.modelCalls,'total_tokens').knownSum,39)
  assert.equal(row.modelCalls.stages.followup.attempts,2)
  assert.equal(row.modelCalls.stages.clarification.usageUnknown,1)
  assert.equal(token(row.modelCalls.stages.workbench,'total_tokens').knownSum,7)
  assert.equal(token(row.modelCalls.stages.report,'total_tokens').knownSum,11)
  assert.doesNotMatch(JSON.stringify(row), /PRIVATE|example.org|invalid report/)
})

test('async work released after the enclosing run is sealed cannot mutate or start observations', async () => {
  let release, work
  const gate = new Promise(resolve => { release = resolve })
  const { row } = await collect(async () => {
    const pending = startModelAttempt('chat')
    work = (async () => {
      await gate // retains original ALS context, even after the observed function has returned
      reportUsage(pending, 1000,1000,2000)
      reportUsage(startModelAttempt('followup'), 1000,1000,2000)
    })()
  })
  assert.equal(row.modelCalls.attempts,1)
  assert.equal(row.modelCalls.unsettled,1)
  assert.equal(row.modelCalls.usageUnknown,1)
  assert.equal(token(row.modelCalls,'total_tokens').knownSum,null)
  release()
  await work
  const next = await collect(() => reportUsage(startModelAttempt('chat'), 1,2,3))
  assert.equal(next.row.modelCalls.attempts,1)
  assert.equal(token(next.row.modelCalls,'total_tokens').knownSum,3)
})

test('abort actual model request keeps single unknown attempt and no fallback, disabled logging preserves request', async t => {
  const { createModelClient } = await import('./model-client.mjs')
  const cfgs = ['a','b'].map(model=>({model,baseUrl:'https://model.invalid',apiKey:'PRIVATE'}))
  const bodies = []
  let controller
  t.mock.method(globalThis,'fetch',async (_url,init) => {
    bodies.push(init.body)
    controller.abort(new Error('synthetic cancellation'))
    throw Error('synthetic cancellation')
  })
  const execute = async res => {
    controller = new AbortController()
    const client = createModelClient({res,ctx:{},controller,modelConfigs:cfgs,modelIds:['a','b'],state:{closed:false},sse:observeEvent,MODEL_CALL_TIMEOUT_MS:1000})
    await assert.rejects(client.callModel({messages:[{role:'user',content:'PRIVATE'}]}), /synthetic cancellation/)
  }
  const { row } = await collect(execute)
  const disabled = await collect(execute,{enabled:false})
  assert.equal(disabled.row,null)
  assert.equal(bodies.length,2,'one attempt per observed or disabled run')
  assert.equal(bodies[0],bodies[1])
  const stats=row.modelCalls
  assert.equal(stats.attempts,1)
  assert.equal(stats.settled,1)
  assert.equal(stats.usageUnknown,1)
  assert.equal(token(stats,'total_tokens').knownSum,null)
  assert.equal(row.fallbacks,0)
  assert.doesNotMatch(JSON.stringify(row), /PRIVATE|synthetic cancellation/)
})

test('model timeout diagnostics are allowlisted and never include error bodies or user data', async () => {
  const [row] = await replay([
    ['run.start'],
    ['run.error',{message:'PRIVATE',diagnostic:{reason:'MODEL_CALL_TIMEOUT',phase:'chat',elapsedMs:60_104,firstByteMs:null,receivedBytes:0,baseUrl:'PRIVATE',raw:'PRIVATE'}}],
  ])
  assert.deepEqual(row.modelFailure, {reason:'MODEL_CALL_TIMEOUT',phase:'chat',elapsedMs:60_104,firstByteMs:null,receivedBytes:0})
  assert.doesNotMatch(JSON.stringify(row),/PRIVATE/)
})

test('fixed HTTP/network/empty model classifications are recorded with no raw provider details', async()=>{
  for(const reason of ['HTTP_429','HTTP_AUTH','HTTP_404','HTTP_4XX','HTTP_5XX','NETWORK','EMPTY_MODEL_RESPONSE','STREAM_ENDED_EARLY','MODEL_OTHER']){
    const [row]=await replay([['run.start'],['run.error',{message:'PRIVATE',diagnostic:{reason,phase:'chat',elapsedMs:12,receivedBytes:0,raw:'PRIVATE'}}]])
    assert.equal(row.modelFailure.reason,reason)
    assert.doesNotMatch(JSON.stringify(row),/PRIVATE/)
  }
  const [row]=await replay([['run.start'],['run.error',{diagnostic:{reason:'PRIVATE'}}]])
  assert.equal(row.modelFailure,undefined)
  assert.doesNotMatch(JSON.stringify(row),/PRIVATE/)
})

test('正文读取失败只记录固定类别计数，不记录URL、正文或原始错误',async()=>{
 const [row]=await replay([['run.start'],['tool.result',{name:'read_url',ok:false,output:{readStatus:'failed',code:'READ_DENIED',error:'private'} }],['tool.result',{name:'read_url',ok:false,output:{readStatus:'failed',code:'private-secret'}}],['tool.result',{name:'read_url',ok:true,output:{readStatus:'article',url:'private'}}],['run.end']])
 assert.deepEqual(row.readPages,{article:1,aggregate:0,failed:2})
 assert.deepEqual(row.readFailures,{READ_DENIED:1,READ_UNKNOWN:1})
 assert.doesNotMatch(JSON.stringify(row),/private/)
})

test('search provider and candidate or aggregate counts are anonymous allowlisted observations',async()=>{
 const [row]=await replay([['run.start'],['tool.result',{name:'web_search',ok:true,output:{searchProvider:'exa_lite',query:'PRIVATE',results:[{sourceType:'candidate',url:'PRIVATE'},{sourceType:'PRIVATE'}]}}],['tool.result',{name:'web_search',ok:false,output:{searches:[{searchProvider:'exa_lite',code:'SEARCH_PROVIDER_LIMIT',query:'PRIVATE'},{searchProvider:'news_rss',sourceTypes:['aggregate']} ]}}],['run.end']])
 assert.deepEqual(row.searchProviders,{exa_lite:2,news_rss:1})
 assert.deepEqual(row.searchSourceTypes,{candidate:1,aggregate:1})
 assert.deepEqual(row.searchFailures,{SEARCH_PROVIDER_LIMIT:1})
 assert.doesNotMatch(JSON.stringify(row),/PRIVATE/)
})
