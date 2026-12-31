import test from 'node:test'
import assert from 'node:assert/strict'
import { makeResearchPayload, researchQuestion, advanceResearch, researchProgress, durableResearchEnabled, researchStepTimeout } from './durable-research.mjs'
import { submitDurableResearch } from './durable-research-entry.mjs'
const context={owner:'owner',key:'key',conversationId:123,runId:1}
test('explicit prefix, feature disabled by default, only authorized logical model IDs and public request',()=>{
  assert.equal(durableResearchEnabled({}),false)
  assert.equal(researchQuestion('调研三个产品'),null)
  assert.equal(researchQuestion('后台深度调研：办公软件'), '办公软件')
  for(const question of ['分析附件','本地文件','不要联网','https://private.org'])assert.equal(makeResearchPayload(question,context,['zhipu']),null)
  assert.equal(makeResearchPayload('办公软件',context,['unknown']),null)
  assert.ok(makeResearchPayload('对比 A、B 和 C 的功能',context,['zhipu']).queries.length>=3)
})
test('each stage uses real returned evidence; no write tools, no repeated completed receipts; export normalizes citations',async()=>{
  let payload=makeResearchPayload('对比 A、B 和 C 的功能',context,['zhipu'])
  const searches=[],reads=[]
  const deps={
    async search(name,args,ctx){
      assert.equal(name,'web_search')
      assert.equal(ctx.access.allows('delete_file'),false)
      searches.push(args.query)
      return {ok:true,output:{results:[{title:'产品公开功能',url:'https://site'+searches.length+'.org/a',snippet:'提供文档编辑功能。'}]}}
    },
    async reader(url){
      assert.ok(!reads.includes(url))
      reads.push(url)
      return {text:'产品提供文档编辑功能以及多人协作。',truncated:false}
    },
    async answer(question,sources){
      assert.ok(sources.length>=6)
      assert.ok(sources.some(s=>s.body?.includes('文档编辑')))
      return JSON.stringify({title:'办公软件',summary:'提供文档编辑功能。',sections:[{heading:'功能',points:[{text:'提供文档编辑功能。',sources:[1]}]}]})
    },
  }
  const stages=[]
  while(payload.type){
    const next=await advanceResearch({payload,attempts:1},deps)
    stages.push(next.progress.stage)
    payload=JSON.parse(JSON.stringify(next.payload))
    assert.ok(stages.length<40)
  }
  assert.equal(searches.length,new Set(searches).size)
  assert.ok(stages.length>8)
  assert.equal(stages.at(-1),'export')
  assert.equal(payload.report.sections[0].points[0].text,'提供文档编辑功能。')
  assert.equal(payload.sources[0].body,true)
})
test('failed query has bounded attempt; failed read records receipt and synthesis resumes without re-search',async()=>{
  const payload=makeResearchPayload('办公软件',context,['zhipu'])
  const deps={search:async()=>({ok:false,output:{}})}
  await assert.rejects(advanceResearch({payload,attempts:1},deps))
  assert.equal(payload.receipts.length,0)
  const next=await advanceResearch({payload,attempts:3},deps)
  assert.equal(researchProgress(next.payload).searches[0].ok,false)
})
test('submission uses committed owner scoped key and no duplicate enqueue after retry',async()=>{
  const payload=makeResearchPayload('办公软件',context,['zhipu'])
  const input={context,payload};let job,creates=0
  const jobs={findResearchByKey(owner,key,id){assert.deepEqual([owner,key,id],[context.owner,context.key,context.conversationId]);return job},
    enqueue(owner,key,value,product){assert.equal(value,payload);assert.ok(product.researchProgress);creates++;return {job:job={id:'id',state:'queued'}}}}
  const notify=async()=>{throw Error('ack lost')}
  assert.equal((await submitDurableResearch(input,{jobs,notify})).delivery,'pending')
  assert.equal((await submitDurableResearch(input,{jobs,notify})).job.id,'id')
  assert.equal(creates,1)
})

test('independent body evidence stops expansion; missing bodies trigger only targeted additional searches',async()=>{
  async function execute(complete){
    let payload=makeResearchPayload('办公软件',context,['zhipu'])
    const initial=payload.queries.length
    const calls=[]
    const deps={
      async search(_,args){calls.push(args.query);return {ok:true,output:{results:[{title:'办公软件公开资料',url:'https://source'+calls.length+'.org/a',snippet:'提供文档编辑功能。'}]}}},
      async reader(){if(!complete)throw Error('unavailable');return {text:'办公软件提供文档编辑功能，支持多人协作。'}},
    }
    while(payload.stage!=='synthesize'){
      const next=await advanceResearch({payload,attempts:1},deps)
      payload=next.payload
    }
    return {initial,calls}
  }
  const full=await execute(true),gaps=await execute(false)
  assert.equal(full.calls.length,full.initial)
  assert.ok(gaps.calls.length>gaps.initial)
  assert.equal(gaps.calls.length,new Set(gaps.calls).size)
  assert.ok(gaps.calls.every(q=>q.startsWith('办公软件')))
})

test('worker stage deadline preserves lease and invocation checkpoint reserves',()=>{
  const now=Date.now();
  assert.equal(researchStepTimeout({available_at:new Date(now+120000)},now,now),90000)
  assert.equal(researchStepTimeout({available_at:new Date(now+32000)},now,now),12000)
  assert.equal(researchStepTimeout({available_at:new Date(now+120000)},now-95000,now),5000)
  assert.equal(researchStepTimeout({available_at:new Date(now+19000)},now,now),0)
})

test('durable route inherits broader news queries, freshness, strict no-web contract and competitor dimensions from merged research profiles',async()=>{
  assert.equal(makeResearchPayload('办公软件；不要搜索网络',context,['zhipu']),null)
  const payload=makeResearchPayload('今天发生了什么大事',context,['zhipu'])
  assert.equal(payload.today,true)
  assert.equal(payload.queries.length,5)
  await advanceResearch({payload,attempts:1},{search:async(_,args,ctx)=>{
    assert.equal(args.freshness,'today')
    assert.match(args.query,/今日 国内/)
    assert.equal(ctx.userText,'今天发生了什么大事')
    return {ok:true,output:{results:[]}}
  }})
  const vendor=makeResearchPayload('调研 A、B 和 C 的功能、权限审批、产物交付',context,['zhipu'])
  assert.ok(vendor.facets.includes('权限审批'))
})

test('后台替代来源保留失败类别且不重读同URL，后续正文进入检查点',async()=>{
 const payload=makeResearchPayload('办公软件',context,['zhipu'])
 payload.stage='read';payload.sources=[{url:'https://first.org/a',title:'第一来源',query:payload.queries[0]},{url:'https://second.org/a',title:'第二来源',query:payload.queries[0]}]
 const calls=[]
 const reader=async url=>{calls.push(url);if(calls.length===1)throw Object.assign(Error('private'),{code:'READ_DENIED'});return {text:'第二来源提供办公软件文档编辑与多人协作的官方公开资料。'}}
 const first=await advanceResearch({payload,attempts:1},{reader})
 const second=await advanceResearch({payload:first.payload,attempts:1},{reader})
 assert.deepEqual(calls,payload.sources.map(x=>x.url))
 assert.equal(second.payload.receipts[0].code,'READ_DENIED')
 assert.equal(second.payload.receipts[0].ok,false)
 assert.equal(second.payload.receipts[1].ok,true)
 assert.ok(second.payload.sources[1].body)
 assert.doesNotMatch(JSON.stringify(second.payload.receipts),/private/)
})

test('durable default executor uses Exa Lite, persists actual provider receipt, and stops further queries at prepaid cap',async t=>{
 const prev=process.env.EXA_API_KEY;process.env.EXA_API_KEY='offline-exa-durable-fixture'
 t.after(()=>prev===undefined?delete process.env.EXA_API_KEY:process.env.EXA_API_KEY=prev)
 const calls=[]
 t.mock.method(globalThis,'fetch',async(url,opts)=>{
   assert.equal(String(url),'https://api.exa.ai/search');assert.equal(opts.redirect,'error')
   const args=JSON.parse(opts.body);assert.equal(args.type,'lite');assert.equal(args.numResults,8)
   calls.push(args.query)
   if(calls.length===2)return new Response('private provider response',{status:402})
   return Response.json({results:[{title:'公共产品文档',url:'https://publisher-one.org/doc',highlights:['办公软件支持文档编辑']}]})
 })
 const payload=makeResearchPayload('办公软件',context,['zhipu'])
 const first=await advanceResearch({payload,attempts:1})
 assert.equal(first.payload.receipts[0].searchProvider,'exa_lite')
 assert.equal(first.payload.sources[0].url,'https://publisher-one.org/doc')
 assert.equal(first.payload.sources[0].body,undefined)
 const second=await advanceResearch({payload:first.payload,attempts:1})
 assert.equal(second.payload.stage,'read');assert.equal(second.payload.searchStopped,'SEARCH_PROVIDER_LIMIT')
 assert.equal(second.progress.searches[1].code,'SEARCH_PROVIDER_LIMIT')
 assert.equal(second.payload.sources.length,1)
 const third=await advanceResearch({payload:second.payload,attempts:1},{reader:async()=>({text:'办公软件支持文档编辑与协作。'})})
 assert.equal(third.payload.stage,'synthesize');assert.equal(calls.length,2)
 assert.doesNotMatch(JSON.stringify(second.progress),/private provider response/)
})
