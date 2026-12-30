import test from 'node:test'
import assert from 'node:assert/strict'
import {detectIntent} from './intent.mjs'
import {needsPlan} from './task-plan.mjs'
import {researchRounds} from './research-rounds.mjs'
import {normalizeReportDetailed} from './report-build.mjs'
import {checkCompanyAnswer} from './company-facts.mjs'

const question='储能行业需求增长背后的原因和风险是什么？'
const trend='储能行业需求增长，同期供应商扩大产能。'
const risk='储能行业面临原材料短缺风险。'
const cause='储能行业需求增长主要源于电网采购增加。'
const invented='储能行业需求增长是由供应商扩大产能导致的'
const source=(body,i)=>({index:i+1,title:'储能行业研究',url:'https://s'+i+'.example/article',snippet:invented,body})
const reportQuestion='调研储能行业需求变化背后的驱动因素和潜在风险'
async function run(pages,{report=false,limit=12,initial=1,cancel=false}={}){
  const input={lastUserContent:report?reportQuestion:question,intentMode:'research',reportFormats:report?['md']:[],activeToolNames:['web_search']}
  const rows=pages.map(source),queries=[],reads=[],controller=new AbortController()
  let reviews=0
  const listing=rows=>({ok:true,name:'web_search',output:{results:rows.map(({body,...s})=>s)}})
  const ctx={signal:controller.signal,isClosed:()=>false,reportRemainingMs:()=>50000,reportReserveMs:22000,
    executionLimits:{calls:limit},emit(){},describeToolAction:()=>'',buildPlanRound:()=>({}),reviewResearch:async()=>{reviews++;return '{"sufficient":true}'}}
  const result=await researchRounds(ctx,{input,step:1,toolLog:[listing(rows.slice(0,initial))]},{
    reader:async url=>{reads.push(url);if(cancel)controller.abort();return {text:rows.find(s=>s.url===url).body}},
    search:async(_,args)=>{queries.push(args.query);return listing(rows.slice(initial,initial+1))}
  })
  return {...result,queries,reads,reviews}
}
test('implicit investigation has distinct goals and ordinary writing stays lightweight',()=>{
  for(const text of [question,reportQuestion,'分析冷链市场价格下跌的原因及影响']){
    assert.equal(needsPlan(text),true)
    assert.equal(detectIntent(text).mode,'research')
  }
  for(const text of ['你好','润色以下内容：'+question,'翻译：'+question,'禁止联网，'+question,'仅根据材料回答：'+question]){
    assert.equal(needsPlan(text),false)
  }
})
test('report does not approve a causal claim on simultaneous observations alone',()=>{
  const result=normalizeReportDetailed({title:'储能行业',summary:invented,sections:[{heading:'分析',points:[
    {text:trend,sources:[1]},{text:invented,sources:[1]}]}]},{question:reportQuestion,sources:[source(trend+risk,0)]})
  assert.ok(result.report)
  assert.equal(result.report.complete,false)
  assert.doesNotMatch(JSON.stringify(result.report),/扩大产能导致/)
})
test('chat preserves observations while removing an unsupported assertion',()=>{
  const result=checkCompanyAnswer(null,[source(trend+risk,0)],trend+invented+'。',question)
  assert.equal(result.complete,false)
  assert.match(result.replacement,/同期/)
  assert.doesNotMatch(result.replacement,/扩大产能导致/)
})
for(const report of [true,false]){
  const route=report?'report':'chat'
  test(route+' targeted gap only, attribute the explanation, no reviewer',async()=>{
    const r=await run([trend+risk,cause],{report})
    assert.equal(r.queries.length,1)
    assert.match(r.queries[0],/储能行业.*需求.*原因/)
    assert.doesNotMatch(r.queries[0],/供应商|风险/)
    assert.equal(r.reviews,0)
    assert.equal(r.industry.complete,true)
    assert.match(r.industry.text,/来源.*电网采购增加/)
    assert.doesNotMatch(r.industry.text,/扩大产能导致/)
    assert.equal(r.industry.tasks.length,3)
  })
  test(route+' partial if the only explanation is speculative or for a different industry',async()=>{
    const r=await run([trend+risk,'储能行业需求增长可能源于扩产。冷链行业需求增长主要源于采购增加。'],{report})
    assert.equal(r.industry.complete,false)
    assert.match(r.industry.text,/不能证明因果/)
    assert.match(r.industry.text,/短缺风险/)
    assert.doesNotMatch(r.industry.text,/源于/)
  })
}
test('read available sources before looking for new ones',async()=>{
  const r=await run([trend+risk,cause],{initial:2})
  assert.equal(r.queries.length,0)
  assert.equal(r.reads.length,2)
  assert.equal(r.industry.complete,true)
})
test('budget and cancellation stop further action',async()=>{
  for(const options of [{limit:2},{cancel:true}]){
    const r=await run([trend+risk,cause],options)
    assert.equal(r.queries.length,0)
    assert.equal(r.industry.complete,false)
  }
})
test('a downstream effect or a different metric does not explain the requested change',async()=>{
  for(const line of ['储能行业需求增长导致供应商扩大产能。','储能行业需求下降主要源于成本上升。','储能行业需求增长，同期价格下降主要源于成本下降。']){
    const r=await run([trend+risk,line])
    assert.equal(r.industry.complete,false)
    assert.doesNotMatch(r.industry.text,/来源给出的解释/)
  }
})
test('a cited explanation must come from the cited body, never the snippet or another URL',()=>{
  const rows=[source(trend,0),source(cause,1)]
  assert.equal(checkCompanyAnswer(null,rows,cause.slice(0,-1)+'[1]。',question).complete,false)
  assert.equal(checkCompanyAnswer(null,rows,cause.slice(0,-1)+'[2]。',question).complete,true)
})
test('contradictory trends prevent choosing a cause',async()=>{
  const r=await run([trend+risk,'储能行业需求下降。'+cause],{initial:2})
  assert.equal(r.industry.complete,false)
  assert.match(r.industry.text,/方向不一致/)
  assert.doesNotMatch(r.industry.text,/电网采购增加/)
})
test('a growth rate change or a denied trend cannot establish the premise',async()=>{
  for(const line of ['储能行业需求增长率下降。','储能行业需求增长的说法并不属实。','储能行业需求增长放缓。']){
    const r=await run([line+risk,cause],{initial:2})
    assert.equal(r.industry.complete,false)
    assert.doesNotMatch(r.industry.text,/观察到的变化/)
  }
})
test('different explanations in read material remain attributed separately',async()=>{
  const r=await run([trend+risk,cause+'储能行业需求增长主要源于补贴增加。'])
  assert.match(r.industry.text,/电网采购增加/)
  assert.match(r.industry.text,/补贴增加/)
  assert.match(r.industry.text,/无法判断/)
  assert.equal(r.industry.completed,3)
})
