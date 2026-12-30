import test from 'node:test'
import assert from 'node:assert/strict'
import { initialChatState, buildChatGraph } from './agent-graph.mjs'
import { companyCoverage, companyResearchPlan } from './company-research-coverage.mjs'
import { researchRounds } from './research-rounds.mjs'
import { createTaskOutcome } from './task-outcome.mjs'
import { htmlToPlain } from './chat-text.mjs'
import { companyFacts, reviewNamedFinance } from './company-facts.mjs'
import { normalizeReportDetailed } from './report-build.mjs'

const input = { intentMode:'research', lastUserContent:'调研青岚公司', activeToolNames:['web_search'] }
const plan = companyResearchPlan(input)
const body = '青岚主营工业自动化设备。青岚2025年营收为10亿元。青岚市场份额达到15%。青岚风险来自原材料价格上涨。'
const second = '青岚销售工业控制系统。青岚2025年营收达到10亿元。青岚市占率已经达到15%。青岚风险涉及原料成本波动。'
const sources = [body,second].map((body,i)=>({index:i+1,url:'https://'+['alpha','beta'][i]+'.example/a',title:'合成资料',body,snippet:body}))

// Replay from the evidence boundary through real synthesis, verification, SSE and outcome.
async function deliver(text, rows=sources) {
  const task=createTaskOutcome(), events=[]
  let calls=0
  const ctx={isClosed:()=>false,activeTools:[],htmlToPlain,plainToHtml:s=>s,stripPlanJson:s=>s,
    generateFollowUps:async()=>[],callModel:async()=>{calls++;return {text,textChunks:[text],toolCalls:[]}},
    emit(type,data){events.push({type,data});task.event(type,data)},taskSignal:value=>task.event('task.signal',value)}
  const state=initialChatState(input,[])
  state.flags={researchChecked:true,repair:true}
  state.capped=true
  state.step=1
  state.toolLog=[{name:'web_search',ok:true,output:{results:rows}}]
  state.collectedSources=rows.map(({title,url})=>({title,url,kind:'web'}))
  state.researchSources=rows
  state.companyResearchCoverage={coverage:companyCoverage(plan,rows),note:'合成测试'}
  await buildChatGraph(ctx).invoke(state)
  const end=events.find(e=>e.type==='run.end')?.data
  assert.ok(end)
  assert.equal(calls,1)
  assert.equal(events.filter(e=>e.type==='tool.call').length,0)
  assert.equal(events.filter(e=>e.type==='message.delta').map(e=>e.data.text).join(''),end.text)
  return {answer:end.plainText,status:task.finish().status}
}
test('matched financial evidence is delivered without extra calls',async()=>{
  const r=await deliver(body)
  assert.equal(r.status,'completed')
  assert.match(r.answer,/2025年营收为10亿元/)
})
for(const [name,wrong] of Object.entries({amount:'青岚2025年营收为99亿元',period:'青岚2024年营收为10亿元',
  subject:'松岳2025年营收为10亿元',metric:'青岚2025年净利润为10亿元',unit:'青岚2025年营收为10万美元',
  citation:'青岚2025年营收为10亿元[9]',share:'青岚市场份额达到95%'})){
  test('do not deliver unsupported '+name,async()=>{
    const r=await deliver(body.replace(name==='share'?'青岚市场份额达到15%':'青岚2025年营收为10亿元',wrong))
    assert.ok(!r.answer.includes(wrong),r.answer)
    assert.equal(r.status,'partial')
    assert.match(r.answer,/主营工业自动化设备/)
    assert.match(r.answer,/未能|不足|无法/)
  })
}
for(const [name,rows] of Object.entries({
  snippets:sources.map(s=>({...s,body:''})),
  conflict:[sources[0],{...sources[1],body:second.replace('10亿','11亿')}],
  copy:[sources[0],{...sources[1],body,snippet:body}],
  unread:[sources[0],{...sources[1],body:''}]
})){
  test(name+' cannot establish verified coverage',async()=>{
    const r=await deliver(body,rows)
    assert.equal(r.status,'partial')
    if(name==='snippets'||name==='conflict')assert.doesNotMatch(r.answer,/营收为10亿元/)
  })
}

async function run({question=input.lastUserContent,time=55000,cancel=false}={}){
  const controller=new AbortController(),queries=[],reads=[]
  if(cancel)controller.abort()
  const ctx={signal:controller.signal,isClosed:()=>false,reportRemainingMs:()=>time,emit(){},describeToolAction:()=>'',buildPlanRound:()=>({})}
  const state={input:{...input,lastUserContent:question},step:0,toolLog:[]}
  const result=await researchRounds(ctx,state,{reader:async url=>{reads.push(url);return {text:sources.find(s=>s.url===url).body}},
    search:async(_,args)=>{queries.push(args.query);return {ok:true,output:{results:sources}}}})
  return {result,queries,reads}
}
test('read second candidate before searching again; sufficient evidence stops immediately',async()=>{
  const {queries,reads,result}=await run()
  assert.equal(queries.length,1)
  assert.equal(reads.length,2)
  assert.ok(result.companyCoverage.complete)
})
test('no research after cancellation, depleted time or explicit offline constraint',async()=>{
  for(const opts of [{cancel:true},{time:16001},{question:'不要联网，调研青岚公司'}]){
    const {queries,reads}=await run(opts)
    assert.deepEqual([queries,reads],[[],[]])
  }
})


test('only a unique same-period value is offered as a correction',async()=>{
  const r=await deliver(body.replace('10亿元','99亿元'))
  assert.match(r.answer,/青岚2025年营收为10亿元\[1\]/)
  const other=await deliver(body.replace('2025','2024'))
  assert.doesNotMatch(other.answer,/按已读取的正文更正/)
})
test('named finance in general research cannot substitute a different subject, metric or amount',()=>{
  const review=reviewNamedFinance('深入调研青岚的营收与风险',sources)
  assert.ok(review(body).ok)
  for(const text of ['青岚2025年净利润为10亿元','松岳2025年营收为10亿元','青岚2025年营收为99亿元'])assert.equal(review(text).ok,false)
})
test('report summary and points retain supported content without accepting a snippet as a cited page',()=>{
  const rows=[sources[0],{...sources[1],body:''}]
  const parsed={title:'青岚调研',summary:'青岚2024年营收为10亿元',sections:[{heading:'业务',points:[
    {text:'青岚主营工业自动化设备',sources:[1]},{text:'青岚2025年营收为10亿元',sources:[2]}]}]}
  const {report}=normalizeReportDetailed(parsed,{question:input.lastUserContent,sources:rows,reviewFacts:companyFacts(plan,rows).review})
  assert.equal(report.complete,false)
  assert.equal(report.sections[0].points.length,1)
  assert.match(report.summary,/主营工业自动化设备/)
  assert.doesNotMatch(report.summary,/2024/)
})
test('second page missing finance directs just one follow-up to the annual report',async()=>{
  const queries=[],reads=[]
  const extra={...sources[1],url:'https://gamma.example/b'}
  const result=await researchRounds({signal:new AbortController().signal,isClosed:()=>false,reportRemainingMs:()=>50000,
    emit(){},describeToolAction:()=>'',buildPlanRound:()=>({})},{input,toolLog:[],step:0},{
    reader:async url=>{reads.push(url);return {text:url===extra.url?second:url===sources[0].url?body:second.replace('青岚2025年营收达到10亿元。','')}},
    search:async(_,args)=>{queries.push(args.query);return {ok:true,output:{results:queries.length===1?sources:[extra]}}}})
  assert.equal(queries.length,2)
  assert.match(queries[1],/^青岚 财务 年度报告 营收/)
  assert.equal(reads.length,3)
  assert.equal(result.execution.used,5)
  assert.ok(companyFacts(plan,result.sources).breadth.complete)
})
test('same numbers in different rows cannot support a stitched claim',()=>{
  const rows=[{...sources[0],snippet:'',body:'青岚2024年营收为10亿元。青岚2025年净利润为10亿元。'}]
  assert.equal(companyFacts(plan,rows).review('青岚2025年营收为10亿元').ok,false)
})
test('decimal normalization and correct references preserve the original answer',()=>{
  const text='青岚2025年营收为10.00亿元[1][2]。'
  assert.deepEqual(companyFacts(plan,sources).review(text),{ok:true,text})
})
test('title alone cannot establish a claim',()=>{
  const rows=[{...sources[0],title:body,snippet:'',body:''}]
  assert.equal(companyFacts(plan,rows).review('青岚2025年营收为10亿元').ok,false)
})
test('cancel during second page prevents follow-up search',async()=>{
  const controller=new AbortController()
  let searches=0, reads=0
  await researchRounds({signal:controller.signal,isClosed:()=>false,reportRemainingMs:()=>50000,
    emit(){},describeToolAction:()=>'',buildPlanRound:()=>({})},{input,toolLog:[],step:0},{
    reader:async()=>{if(++reads===2)controller.abort();return {text:body}},
    search:async()=>{searches++;return {ok:true,output:{results:sources}}}})
  assert.equal(reads,2)
  assert.equal(searches,1)
})
test('plain greeting skips research, review and extra model calls',async()=>{
  let calls=0
  const ctx={isClosed:()=>false,activeTools:[],htmlToPlain,plainToHtml:s=>s,stripPlanJson:s=>s,
    generateFollowUps:async()=>[],callModel:async()=>{calls++;return {text:'你好',textChunks:['你好'],toolCalls:[]}},
    emit(type){assert.notEqual(type,'tool.call');assert.notEqual(type,'verify.start')}}
  await buildChatGraph(ctx).invoke(initialChatState({lastUserContent:'你好',intentMode:'chat',activeToolNames:[]},[]))
  assert.equal(calls,1)
})

const compoundRows=[{index:1,url:'https://a.example',body:'青岚2025年营收为10亿元。青岚2025年净利润为2亿元。',snippet:''}]
const checkCompound=reviewNamedFinance('深入调研青岚的营收与风险',compoundRows)
for(const tail of ['青岚2025年净利润为99亿元','同比增长99%','净利润为99亿元','同比增长99%，青岚2025年净利润为2亿元']){
  test('independent finance clause: '+tail,()=>{
    const result=checkCompound('青岚2025年营收为10亿元，'+tail+'。')
    assert.equal(result.ok,false)
    assert.match(result.text,/青岚2025年营收为10亿元/)
    assert.doesNotMatch(result.text,/99/)
  })
}
test('preserve supported clauses, exact source-linked growth, unit conversion and writing',()=>{
  for(const text of ['青岚2025年营收为10亿元，青岚2025年净利润为2亿元。','青岚2025年营收为10亿元，净利润为2亿元。','青岚2025年营收为10亿元，折合100000万元。','将10亿元换算为万元。']){
    assert.deepEqual(checkCompound(text),{ok:true,text})
  }
  const text='青岚2025年营收为10亿元，同比增长12%。'
  assert.ok(reviewNamedFinance('调研青岚的营收',[{...compoundRows[0],body:text}])(text).ok)
  assert.ok(reviewNamedFinance('请改写以下内容',[])(text).ok)
  assert.equal(checkCompound('青岚2025年营收为10亿元，折合900万元。').ok,false)
})
test('a second named entity uses its own source, even within one sentence',()=>{
  const review=reviewNamedFinance('调研青岚和松岳的经营情况',[...compoundRows,{index:2,url:'https://b.example',body:'松岳2025年营收为7亿元。'}])
  const text='青岚2025年营收为10亿元[1]，松岳2025年营收为7亿元[2]。'
  assert.deepEqual(review(text),{ok:true,text})
  assert.deepEqual(review(text.replace('[2]','[1]')),{ok:false,text:'青岚2025年营收为10亿元[1]。'})
})
