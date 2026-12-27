// Production call modules with mocked upstreams ONLY. All endpoint/model/rates are
// synthetic. No real env files, credentials, network, provider billing or DB.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { observeAgentRun, observeRun, observeEvent, startModelAttempt } from './agent-metrics.mjs'
import { createModelClient } from './model-client.mjs'
import { generateFollowUps } from './follow-ups.mjs'
import { createClarificationJudge } from './clarification-judge.mjs'
import { generateWorkbenchClarifyPlan } from './workbench-clarify.mjs'
import { generatePageSpec } from './page-generator.mjs'
import { createReportTurnHandlers } from './report-turn.mjs'
import { initialChatState } from './agent-graph.mjs'

const cfg={baseUrl:'https://private-gateway.invalid/v1',model:'PRIVATE-model',apiKey:'PRIVATE-key'}
const other={...cfg,model:'PRIVATE-fallback'}
const tariff=c=>({baseUrl:c.baseUrl,model:c.model,effectiveFromMs:1,effectiveUntilMs:5000,
  inputMode:'openai_cached',tokenBillingOnly:true,outputBilling:'completion_tokens_all',
  uncachedInputPerMillion:'2',cachedInputPerMillion:'1',outputPerMillion:'3'})
const tariffJson=JSON.stringify({version:1,currency:'CNY',tariffs:[tariff(cfg),tariff(other)]})
const usage={prompt_tokens:10,completion_tokens:5,total_tokens:15,prompt_tokens_details:{cached_tokens:2},completion_tokens_details:{reasoning_tokens:1},private:'PRIVATE-usage'}
const sse=data=>'data: '+JSON.stringify(data)+'\n\n'
const stream=(parts=[sse({choices:[{delta:{content:'answer'}}]}),sse({choices:[],usage}),'data: [DONE]\n\n'])=>
  new Response(parts.join(''),{headers:{'content-type':'text/event-stream'}})
const json=(content,u=usage)=>Response.json({choices:[{message:{content}}],...(u?{usage:u}:{})})
async function collect(fn,options={}) {
  const res={},logs=[]
  const result=await (options.business===false?observeRun:observeAgentRun)('chat',res,async()=>{
    observeEvent(res,'run.start')
    const result=await fn(res)
    observeEvent(res,'run.end',{text:'SYNTHETIC',plainText:'SYNTHETIC'})
    return result
  },{enabled:true,costEnabled:true,costTariffJson:tariffJson,wallNow:()=>1000,now:()=>0,emit:line=>logs.push(JSON.parse(line)),...options})
  assert.ok(logs.length<=1)
  return {result,row:logs[0]}
}
function client(res,controller=new AbortController(),modelConfigs=[cfg],ctx={}) {
  return createModelClient({res,controller,modelConfigs,modelIds:modelConfigs.map((_,i)=>String(i)),state:{closed:false},sse:observeEvent,MODEL_CALL_TIMEOUT_MS:1000,ctx})
}
const call=(res,controller,models,ctx)=>client(res,controller,models,ctx).callModel({messages:[{role:'user',content:'PRIVATE-user text'}]})
const withoutId=row=>{const {id,...rest}=row;return rest}

test('real main model route opt-in, no price logs when disabled/invalid/unconfigured, request body unchanged',async t=>{
  const bodies=[]
  t.mock.method(globalThis,'fetch',async(_url,init)=>{bodies.push(JSON.parse(init.body));return stream()})
  const original=await collect(res=>call(res),{costEnabled:false})
  const enabled=await collect(res=>call(res))
  const invalid=await collect(res=>call(res),{costTariffJson:'not json'})
  const absent=await collect(res=>call(res),{costTariffJson:''})
  const invalidTariff=await collect(res=>call(res),{costTariffJson:JSON.stringify({version:1,currency:'USD',tariffs:[{...tariff(cfg),outputPerMillion:'invalid'}]})})
  const disabled=await collect(res=>call(res),{enabled:false})
  const legacy=await collect(res=>call(res),{business:false})
  assert.equal(disabled.row,undefined)
  assert.equal('modelCostEstimate' in legacy.row,false)
  assert.equal(bodies.length,7)
  assert.ok(bodies.every(body=>JSON.stringify(body)===JSON.stringify(bodies[0])))
  assert.deepEqual(withoutId(original.row),withoutId(invalid.row))
  assert.deepEqual(withoutId(original.row),withoutId(absent.row))
  assert.deepEqual(withoutId(original.row),withoutId(invalidTariff.row))
  const {modelCostEstimate:cost,...rest}=enabled.row
  assert.deepEqual(withoutId(rest),withoutId(original.row))
  assert.equal(cost.estimatedTotal,'0.000033')
  assert.equal(cost.unknownAttempts,0)
  assert.equal(cost.observedAttempts,1)
  assert.doesNotMatch(JSON.stringify(enabled.row),/PRIVATE|private-gateway|COST_TARIFF/)
})

test('real fallback and opaque connection retry or redirect preserve exact request behavior and unknown total',async t=>{
  let calls=0
  t.mock.method(globalThis,'fetch',async()=>{
    calls++
    if(calls===1)throw Object.assign(Error('mock reset'),{code:'ECONNRESET'})
    return stream()
  })
  const retried=await collect(res=>call(res))
  assert.equal(calls,2)
  assert.equal(retried.row.modelCalls.attempts,1)
  assert.equal(retried.row.modelCostEstimate.estimatedKnownSubtotal,'0.000033')
  assert.equal(retried.row.modelCostEstimate.estimatedTotal,null)
  assert.equal(retried.row.modelCostEstimate.unknownReasons.transport,1)
  t.mock.restoreAll()
  calls=0
  t.mock.method(globalThis,'fetch',async()=>{calls++;return calls===1?new Response('failure',{status:503}):stream()})
  const fallback=await collect(res=>call(res,undefined,[cfg,other]))
  assert.equal(calls,2)
  assert.equal(fallback.row.fallbacks,1)
  assert.equal(fallback.row.modelCalls.attempts,2)
  assert.equal(fallback.row.modelCostEstimate.estimatedKnownSubtotal,'0.000033')
  assert.equal(fallback.row.modelCostEstimate.estimatedTotal,null)
  assert.equal(fallback.row.modelCostEstimate.unknownReasons.usage,1)
  t.mock.restoreAll()
  t.mock.method(globalThis,'fetch',async()=>{const r=stream();Object.defineProperty(r,'redirected',{value:true});return r})
  const redirected=await collect(res=>call(res))
  assert.equal(redirected.row.modelCostEstimate.estimatedKnownSubtotal,'0.000033')
  assert.equal(redirected.row.modelCostEstimate.estimatedTotal,null)
  assert.equal(redirected.row.modelCostEstimate.unknownReasons.transport,1)
})

test('ordinary usage frames, early finish, malformed tail or abort never masquerade as trusted final usage',async t=>{
  const early=sse({choices:[{delta:{content:'answer'}}],usage})
  const final=sse({choices:[],usage})
  const done='data: [DONE]\n\n'
  for(const frames of [
    [early,done],
    [sse({choices:[{delta:{content:'answer'},finish_reason:'stop'}],usage})], // old behavior: accepts EOF
    [early,final,'data: {invalid\n\n',done],
    [early,final,sse({choices:[{delta:{content:' more'}}]}),done],
    [early,final,sse({choices:[],usage:null}),done],
    [early,sse({choices:[{finish_reason:''}],usage}),done],
  ]) {
    t.mock.method(globalThis,'fetch',async()=>stream(frames))
    const c=await collect(res=>call(res))
    assert.ok(c.result.text.startsWith('answer'))
    assert.equal(c.row.modelCostEstimate.estimatedTotal,null)
    assert.equal(c.row.modelCostEstimate.unknownReasons.usage,1)
    t.mock.restoreAll()
  }
  let calls=0
  const controller=new AbortController()
  t.mock.method(globalThis,'fetch',async()=>{calls++;controller.abort();throw Error('mock abort')})
  const cancelled=await collect(async res=>{await assert.rejects(call(res,controller,[cfg,other]))})
  assert.equal(calls,1)
  assert.equal(cancelled.row.modelCostEstimate.estimatedTotal,null)
  assert.equal(cancelled.row.modelCostEstimate.unknownReasons.usage,1)
})

test('all remaining real cost paths count settled JSON and final SSE once without new requests',async t=>{
  const responses=[
    json('invalid'),json('{"questions":["一？","二？","三？"]}'),
    json('{"needsInput":false}'),json('{"needsClarify":false}'),
    stream([sse({choices:[{delta:{content:'not valid JSON'}}]}),sse({choices:[],usage}),'data: [DONE]\n\n']),
    json('invalid report'),
  ]
  let calls=0
  t.mock.method(globalThis,'fetch',async()=>{calls++;assert.ok(responses.length);return responses.shift()})
  const {row}=await collect(async res=>{
    const controller=new AbortController(),state={closed:false}
    await generateFollowUps(cfg,{userText:'PRIVATE',answerHtml:'<p>Answer</p>'})
    await createClarificationJudge({controller,modelConfigs:[cfg],state})({userText:'PRIVATE',answerHtml:'请告诉我几点？'})
    await generateWorkbenchClarifyPlan({userText:'PRIVATE',configs:[cfg]})
    await generatePageSpec({userText:'客户工作台',config:cfg,onPreview(){}})
    const ctx={isClosed:()=>false,reportRemainingMs:()=>0,reportReserveMs:0}
    const {runReportTurn}=createReportTurnHandlers({res,ctx,controller,modelConfigs:[cfg],state,sse:observeEvent,
      turnStartedAt:Date.now(),REPORT_MIN_MODEL_MS:1,REPORT_MODEL_MAX_MS:5000})
    const runState=initialChatState({activeToolNames:[],lastUserContent:'调研市场',reportFormats:['md']},[])
    runState.toolLog=[{name:'web_search',ok:true,output:{results:[{title:'行业资料',url:'https://example.invalid/market'}]}}]
    await runReportTurn(runState)
  })
  assert.equal(calls,6)
  assert.equal(responses.length,0)
  assert.equal(row.modelCalls.attempts,6)
  assert.equal(row.modelCostEstimate.fullyEstimatedAttempts,6)
  assert.equal(row.modelCostEstimate.estimatedKnownSubtotal,'0.000198')
  assert.equal(row.modelCostEstimate.estimatedTotal,'0.000198')
  assert.doesNotMatch(JSON.stringify(row),/PRIVATE|example.invalid|private-gateway/)
})

test('cost scopes cannot share usage; unfinished/late attempts unknown and no new log',async()=>{
  let release, lateWork
  const gate=new Promise(resolve=>{release=resolve})
  const a=await collect(async()=>{
    const meter=startModelAttempt('chat',cfg.baseUrl,cfg.model)
    lateWork=(async()=>{
      await gate
      meter.transportOptions.onAttempt();meter.transportOptions.onResponse(new Response())
      meter.jsonUsage(usage);meter.finish()
      const next=startModelAttempt('chat',cfg.baseUrl,cfg.model)
      next.finish()
    })()
  })
  assert.equal(a.row.modelCostEstimate.unknownReasons.unsettled,1)
  assert.equal(a.row.modelCostEstimate.estimatedTotal,null)
  release();await lateWork
  const b=await collect(()=>{})
  assert.equal(b.row.modelCostEstimate.observedAttempts,0)
  assert.equal(b.row.modelCostEstimate.estimatedTotal,'0')
})


test('two active observed runs with different tariffs stay isolated, malformed config and future route cannot claim total',async()=>{
  let release
  const gate=new Promise(resolve=>{release=resolve})
  const one=collect(async()=>{
    const meter=startModelAttempt('chat',cfg.baseUrl,cfg.model)
    meter.transportOptions.onAttempt()
    await gate
    meter.transportOptions.onResponse(new Response());meter.jsonUsage(usage);meter.finish()
  })
  const two=await collect(()=>{
    const meter=startModelAttempt('chat',cfg.baseUrl,cfg.model)
    meter.transportOptions.onAttempt();meter.transportOptions.onResponse(new Response())
    meter.jsonUsage(usage);meter.finish()
    release()
  },{costTariffJson:JSON.stringify({version:1,currency:'USD',tariffs:[{...tariff(cfg),outputPerMillion:'4'}]})})
  const first=await one
  assert.equal(first.row.modelCostEstimate.currency,'CNY')
  assert.equal(first.row.modelCostEstimate.estimatedTotal,'0.000033')
  assert.equal(two.row.modelCostEstimate.currency,'USD')
  assert.equal(two.row.modelCostEstimate.estimatedTotal,'0.000038')
  assert.equal(first.row.modelCostEstimate.observedAttempts,1)
  assert.equal(two.row.modelCostEstimate.observedAttempts,1)
  const rows=[]
  await observeAgentRun('unknown-future-route',{},()=>{}, {enabled:true,costEnabled:true,costTariffJson:tariffJson,emit:row=>rows.push(row)})
  assert.equal(rows.length,0,'unstarted requests do not create log lines')
  const res={}
  await observeAgentRun('unknown-future-route',res,()=>observeEvent(res,'run.start'),{enabled:true,costEnabled:true,costTariffJson:tariffJson,emit:row=>rows.push(JSON.parse(row))})
  assert.equal(rows[0].modelCostEstimate.coverageComplete,false)
  assert.equal(rows[0].modelCostEstimate.estimatedTotal,null)
})

test('workbench JSON output pricing needs full actual usage and cached breakdown; unknown tariff is not zero',async t=>{
  t.mock.method(globalThis,'fetch',async()=>json('invalid page JSON'))
  const good=await collect(()=>generatePageSpec({userText:'客户工作台',config:cfg}))
  assert.equal(good.result.reason,'invalid_json')
  assert.equal(good.row.modelCostEstimate.estimatedTotal,'0.000033')
  t.mock.restoreAll()
  t.mock.method(globalThis,'fetch',async()=>json('invalid page JSON',{prompt_tokens:10,completion_tokens:5,total_tokens:15}))
  const missing=await collect(()=>generatePageSpec({userText:'客户工作台',config:cfg}))
  assert.equal(missing.row.modelCostEstimate.estimatedTotal,null)
  assert.equal(missing.row.modelCostEstimate.unknownReasons.usage,1)
  const unknown=await collect(()=>generatePageSpec({userText:'客户工作台',config:{...cfg,model:'unpriced'}}))
  assert.equal(unknown.row.modelCostEstimate.estimatedTotal,null)
  assert.equal(unknown.row.modelCostEstimate.unknownReasons.price,1)
  t.mock.restoreAll()
  t.mock.method(globalThis,'fetch',async()=>Response.json({error:{message:'synthetic error'},choices:[],usage}))
  const errored=await collect(()=>generatePageSpec({userText:'客户工作台',config:cfg}))
  assert.equal(errored.row.modelCostEstimate.estimatedTotal,null)
  assert.equal(errored.row.modelCostEstimate.unknownReasons.usage,1)
})
