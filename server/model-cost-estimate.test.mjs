// Synthetic rates ONLY, invented to test arithmetic. Never provider prices or real credentials.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { estimateModelRequestCost } from './model-cost-estimate.mjs'
const model={baseUrl:'https://private-gateway.invalid/v1',model:'private-model'}
const rate=(extra={})=>({
  ...model,effectiveFromMs:1000,effectiveUntilMs:2000,
  inputMode:'uniform',tokenBillingOnly:true,outputBilling:'completion_tokens_all',
  uncachedInputPerMillion:'2.5',outputPerMillion:'10',...extra,
})
const config=(tariffs=[rate()],extra={})=>({version:1,currency:'CNY',tariffs,...extra})
const usage=(prompt_tokens=1000,completion_tokens=200,total_tokens=prompt_tokens+completion_tokens)=>({prompt_tokens,completion_tokens,total_tokens})
const attempt=(extra={})=>({...model,startedAtMs:1100,endedAtMs:1200,settled:true,finalUsageObserved:true,transportAttempts:1,usage:usage(),...extra})
const run=(cfg=config(),attempts=[attempt()],coverage=true)=>estimateModelRequestCost({config:cfg,attempts,requestCoverageComplete:coverage})

test('exact per-model decimal and known multi-attempt cumulative request estimate, no model identity in result',()=>{
  const other={baseUrl:'https://private-second.invalid',model:'private-second'}
  const result=run(config([rate(),rate({...other,uncachedInputPerMillion:'0.5',outputPerMillion:'2'})]),[
    attempt(),attempt({...other,usage:usage(300,40)}),
  ])
  assert.deepEqual(result,{
    configuration:'configured',currency:'CNY',coverageComplete:true,observedAttempts:2,
    attemptsWithEstimatedUsage:2,fullyEstimatedAttempts:2,unknownAttempts:0,
    unknownReasons:{configuration:0,price:0,usage:0,unsettled:0,transport:0},
    estimatedKnownSubtotal:'0.00473',estimatedTotal:'0.00473',
  })
  assert.doesNotMatch(JSON.stringify(result),/private|gateway|model|tokenBillingOnly|perMillion/)
  const exact=run(config([rate({uncachedInputPerMillion:'0.000001',outputPerMillion:'0.000001'})],{currency:'USD'}),
    [attempt({usage:usage(1,1)})])
  assert.equal(exact.estimatedTotal,'0.000000000002')
  assert.equal(exact.currency,'USD')
  const large=run(config([rate({uncachedInputPerMillion:'1',outputPerMillion:'0'})]),[attempt({usage:usage(Number.MAX_SAFE_INTEGER,0)})])
  assert.equal(large.estimatedTotal,'9007199254.740991')
})

test('cached input uses only the explicitly selected complete breakdown; reasoning is already part of output',()=>{
  const openai=rate({inputMode:'openai_cached',cachedInputPerMillion:'0.25'})
  const deepseek=rate({inputMode:'deepseek_cached',cachedInputPerMillion:'0.25'})
  const a=attempt({usage:{...usage(),prompt_tokens_details:{cached_tokens:400},completion_tokens_details:{reasoning_tokens:100}}})
  const b=attempt({usage:{...usage(),prompt_cache_hit_tokens:400,prompt_cache_miss_tokens:600}})
  assert.equal(run(config([openai]),[a]).estimatedTotal,'0.0036')
  assert.equal(run(config([deepseek]),[b]).estimatedTotal,'0.0036')
  assert.equal(run(config([openai]),[attempt({usage:{...usage(),prompt_tokens_details:{cached_tokens:0}}})]).estimatedTotal,'0.0045')
  for(const u of [
    usage(),
    {...usage(),prompt_tokens_details:{cached_tokens:1001}},
    {...usage(),prompt_tokens_details:{cached_tokens:'400'}},
    {...usage(),prompt_tokens_details:{cached_tokens:400},prompt_cache_hit_tokens:300,prompt_cache_miss_tokens:700},
    {...usage(),prompt_tokens_details:{cached_tokens:400},completion_tokens_details:{reasoning_tokens:201}},
  ]) {
    const r=run(config([openai]),[attempt({usage:u})])
    assert.equal(r.estimatedTotal,null)
    assert.equal(r.unknownReasons.usage,1)
  }
  for(const u of [
    {...usage(),prompt_cache_hit_tokens:400},
    {...usage(),prompt_cache_hit_tokens:400,prompt_cache_miss_tokens:601},
    {...usage(),prompt_cache_hit_tokens:400,prompt_cache_miss_tokens:600,prompt_tokens_details:{cached_tokens:399}},
  ]) assert.equal(run(config([deepseek]),[attempt({usage:u})]).estimatedTotal,null)
  // Uniform is explicit contract, not guessing a cache discount.
  assert.equal(run(config(),[b]).estimatedTotal,'0.0045')
})

test('missing or inconsistent usage, unsettled attempts and unobserved final usage stay unknown',()=>{
  const cases=[
    {usage:undefined},{usage:{prompt_tokens:10}},{usage:usage(1,2,99)},
    {usage:usage(-1,2,1)},{usage:usage('1',2,3)},{usage:usage(0.5,2,2.5)},
    {finalUsageObserved:false},{usage:usage(1,2),finalUsageObserved:undefined},
    {usage:{...usage(),prompt_tokens_details:{audio_tokens:1}}},
  ]
  for(const c of cases) {
    const r=run(config(),[attempt(c)])
    assert.equal(r.estimatedTotal,null)
    assert.equal(r.estimatedKnownSubtotal,null)
    assert.equal(r.unknownReasons.usage,1)
  }
  const r=run(config(),[attempt(),attempt({settled:false}),attempt({finalUsageObserved:false})])
  assert.equal(r.estimatedKnownSubtotal,'0.0045')
  assert.equal(r.estimatedTotal,null)
  assert.equal(r.unknownAttempts,2)
  assert.equal(r.unknownReasons.unsettled,1)
})

test('transport retry/unknown count never assumes an extra request free; known response subtotal remains explicit',()=>{
  const r=run(config(),[attempt(),attempt({transportAttempts:2}),attempt({transportAttempts:undefined})])
  assert.equal(r.observedAttempts,3)
  assert.equal(r.attemptsWithEstimatedUsage,3)
  assert.equal(r.fullyEstimatedAttempts,1)
  assert.equal(r.unknownReasons.transport,2)
  assert.equal(r.estimatedKnownSubtotal,'0.0135')
  assert.equal(r.estimatedTotal,null)
  assert.equal(run(config(),[attempt()],false).estimatedKnownSubtotal,'0.0045')
  assert.equal(run(config(),[attempt()],false).estimatedTotal,null)
  assert.equal(estimateModelRequestCost({config:config(),requestCoverageComplete:true}).estimatedTotal,null)
})

test('price book exact gateway+model+currency+valid interval; no fallback or overlaps',()=>{
  const c=config([rate(),rate({effectiveFromMs:2000,effectiveUntilMs:3000,uncachedInputPerMillion:'3'})])
  assert.equal(run(c,[attempt(),attempt({startedAtMs:2100,endedAtMs:2200})]).estimatedTotal,'0.0095')
  for(const a of [
    {baseUrl:model.baseUrl+'/'},{model:'another'},{startedAtMs:800,endedAtMs:900},
    {startedAtMs:1900,endedAtMs:2000},{startedAtMs:2000,endedAtMs:1999},{startedAtMs:undefined},
  ]) {
    const r=run(c,[attempt(a)])
    assert.equal(r.estimatedTotal,null)
    assert.equal(r.unknownReasons.price,1)
  }
  const missing=estimateModelRequestCost({attempts:[attempt()],requestCoverageComplete:true})
  assert.equal(missing.configuration,'missing')
  assert.equal(missing.currency,null)
  assert.equal(missing.estimatedTotal,null)
  assert.equal(run(config([rate(),rate({effectiveFromMs:1500,effectiveUntilMs:3000})])).configuration,'invalid')
  assert.equal(run(config([rate()],{currency:'XXX'})).configuration,'invalid')
})

test('malformed rate or unsupported billing schema is invalid, never implicitly zero/float or special charge',()=>{
  for(const row of [
    rate({uncachedInputPerMillion:2.5}),rate({uncachedInputPerMillion:'2e-3'}),rate({outputPerMillion:'-1'}),
    rate({outputPerMillion:'0.0000001'}),rate({cachedInputPerMillion:'0'}),
    rate({inputMode:'openai_cached'}),rate({inputMode:'guess'}),
    rate({tokenBillingOnly:false}),rate({outputBilling:'reasoning_separate'}),
    rate({currency:'USD'}),rate({requestFee:'1'}),rate({apiKey:'PRIVATE'}),
    rate({baseUrl:'https://PRIVATE:SECRET@host.invalid'}),rate({baseUrl:'https://host.invalid?token=SECRET'}),
  ]) {
    const r=run(config([row]))
    assert.equal(r.configuration,'invalid')
    assert.equal(r.estimatedTotal,null)
    assert.equal(r.estimatedKnownSubtotal,null)
    assert.doesNotMatch(JSON.stringify(r),/PRIVATE|SECRET/)
  }
})

test('explicitly covered no model attempts or zero rate is true zero; missing coverage stays null',()=>{
  const zero=run(config([rate({uncachedInputPerMillion:'0',outputPerMillion:'0'})]))
  assert.equal(zero.estimatedTotal,'0')
  assert.equal(zero.estimatedKnownSubtotal,'0')
  assert.equal(zero.fullyEstimatedAttempts,1)
  assert.equal(run(config(),[]).estimatedTotal,'0')
  assert.equal(run(config(),[],false).estimatedTotal,null)
  assert.equal(run(config(),[],false).estimatedKnownSubtotal,null)
  assert.equal(run(config(),[attempt({transportAttempts:2,usage:usage(0,0)})]).estimatedKnownSubtotal,'0')
  assert.equal(run(config(),[attempt({transportAttempts:2,usage:usage(0,0)})]).estimatedTotal,null)
})
