import test from 'node:test'
import assert from 'node:assert/strict'
import { researchRounds } from './research-rounds.mjs'
import { detectIntent } from './intent.mjs'
import { needsPlan } from './task-plan.mjs'
import { classifyTask } from './model-router.mjs'

const question='核实青岚和松岳2025年营收差异及原因'
const a='青岚2025年营收为10亿元。'
const b='松岳2025年营收为7亿元。'
const why='青岚与松岳2025年营收差异主要来自渠道覆盖范围不同。'

async function compare(bodies, {text=question,snippet=a+b+why,report=false,limit=12,abort=false,denied=false}={}) {
  const queries=[], reads=[], ctl=new AbortController()
  const input={lastUserContent:text+(report?'，生成 Markdown 报告':''),intentMode:detectIntent(text).mode,
    activeToolNames:denied?[]:['web_search'],reportFormats:report?['md']:[]}
  const ctx={signal:ctl.signal,isClosed:()=>false,reportRemainingMs:()=>50000,reportReserveMs:22000,
    executionLimits:{calls:limit},emit(){},describeToolAction:()=>'',buildPlanRound:()=>({})}
  const result=await researchRounds(ctx,{input,toolLog:[],step:0,flags:{}},{
    search:async(_,args)=>{
      const n=queries.push(args.query)
      if(abort)ctl.abort()
      return {ok:true,output:{results:[{url:'https://source.example/'+n,title:'合成披露',snippet}]}}
    },
    reader:async url=>{reads.push(url);return {text:bodies[Number(url.split('/').at(-1))-1]??''}}
  })
  return {...result,queries,reads}
}
test('short explicit comparison is research and needs a plan, greeting stays fast',()=>{
  assert.equal(detectIntent(question).mode,'research')
  assert.equal(needsPlan(question),true)
  assert.equal(classifyTask({intentMode:detectIntent('你好').mode,userText:'你好'}).tier,'fast')
  assert.equal(needsPlan('你好'),false)
})
for (const report of [false,true]) {
  const route=report?'report':'chat'
  test(route+' complete combined evidence stops after one query and one page',async()=>{
    const {comparison,queries,reads}=await compare([a+b+why],{report})
    assert.equal(queries.length,1)
    assert.equal(reads.length,1)
    assert.equal(comparison.complete,true)
    assert.match(comparison.text,/高出3亿元/)
    assert.match(comparison.text,/渠道覆盖范围不同/)
    assert.equal(comparison.tasks.length,4)
  })
  test(route+' single object cannot establish a gap or its cause',async()=>{
    const {comparison,queries}=await compare([a,a,a],{report})
    assert.equal(comparison.complete,false)
    assert.match(comparison.text,/青岚2025年营收为10亿元/)
    assert.match(comparison.text,/松岳.*未能/)
    assert.doesNotMatch(comparison.text,/高出|低于|渠道覆盖/)
    assert.ok(queries.length<=3)
    assert.ok(queries.slice(1).every(q=>q.startsWith('松岳 ')))
  })
  test(route+' numbers cannot explain causes',async()=>{
    const {comparison,queries}=await compare([a,b],{report})
    assert.equal(comparison.complete,false)
    assert.match(comparison.text,/高出3亿元/)
    assert.match(comparison.text,/原因.*未能/)
    assert.doesNotMatch(comparison.text,/渠道覆盖/)
    assert.equal(queries.length,3)
    assert.match(queries[2],/原因/)
  })
}
test('do not mix years, metrics, currencies or conflicting values',async()=>{
  for(const row of [b.replace('2025','2024'),b.replace('营收','净利润'),b.replace('亿元','亿美元'),b+b.replace('7','5')]){
    const {comparison}=await compare([a,row])
    assert.equal(comparison.complete,false)
    assert.doesNotMatch(comparison.text,/高出|低于|渠道覆盖/)
  }
})
test('same currency supports exact scale conversion; no reason query unless requested',async()=>{
  const {comparison,queries}=await compare([a,b.replace('7亿元','70000万元')],{text:'对比青岚与松岳2025年营收差额'})
  assert.equal(comparison.complete,true)
  assert.match(comparison.text,/高出300000000元/)
  assert.equal(queries.length,2)
})
test('stop on cancellation, missing permission and exhausted budget',async()=>{
  assert.equal((await compare([a,b],{abort:true})).reads.length,0)
  assert.equal((await compare([a,b],{denied:true})).queries.length,0)
  const r=await compare([a,b],{limit:2})
  assert.equal(r.execution.used,2)
  assert.equal(r.comparison.complete,false)
})

test('multiple metrics stay independent, including omitted repeated subject within the same clause',async()=>{
  const {comparison}=await compare(['青岚2025年营收为10亿元，净利润为2亿元。',b],{text:'对比青岚和松岳2025年营收和净利润'})
  assert.equal(comparison.complete,false)
  assert.match(comparison.text,/青岚2025年净利润为2亿元/)
  assert.match(comparison.text,/高出3亿元/)
  assert.match(comparison.text,/净利润缺少可比数据/)
})
test('specific year and three distinct subjects use exact decimals without precision loss',async()=>{
  const {comparison}=await compare(['青岚2025年营收为9007199254740993.01元。','松岳2025年营收为9007199254740993元。','霜林2025年营收为9007199254740994元。'],
    {text:'比较2025年青岚、松岳、霜林的营收',snippet:''})
  assert.equal(comparison.complete,true)
  assert.match(comparison.text,/比松岳高出0.01元/)
  assert.match(comparison.text,/比霜林低于0.99元/)
})
test('no duplicate query when another result in the same batch can satisfy a goal',async()=>{
  const queries=[]
  const result=await researchRounds({signal:new AbortController().signal,isClosed:()=>false,reportRemainingMs:()=>50000,
    emit(){},describeToolAction:()=>'',buildPlanRound:()=>({})},
    {input:{lastUserContent:question,intentMode:'research',activeToolNames:['web_search']},toolLog:[],step:0,flags:{}},{
    search:async(_,args)=>{queries.push(args.query);return {ok:true,output:{results:[a,b+why].map((snippet,i)=>({title:'财务资料',snippet,url:'https://source.example/'+i}))}}},
    reader:async url=>({text:url.endsWith('0')?a:b+why})})
  assert.equal(queries.length,1)
  assert.ok(result.comparison.complete)
})
test('no comparison expansion for writing or restricted sources',async()=>{
  for(const text of ['润色这句话：'+question,'不要联网，'+question,'仅根据附件'+question,'核实青岚与青岚2025年营收差额']){
    assert.equal((await compare([],{text})).queries.length,0)
  }
})
test('two different explanations are not silently reduced to the first one',async()=>{
  const {comparison}=await compare([a+why,b+why.replace('渠道覆盖范围不同','生产成本不同')])
  assert.equal(comparison.complete,false)
  assert.match(comparison.text,/高出3亿元/)
  assert.match(comparison.text,/解释不一致/)
  assert.doesNotMatch(comparison.text,/渠道覆盖|生产成本/)
})
