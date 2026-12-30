import test from 'node:test'
import assert from 'node:assert/strict'
import {researchRounds} from './research-rounds.mjs'

const size='青岚2025年市场规模为50亿元。'
const share='青岚2025年市场份额为20%。'
const page=(host,body,title='青岚市场数据',snippet=size+share)=>({url:'https://'+host+'.example/page',title,snippet,body})
async function run(initial,extra=[],{report=false,cross=false,limit=12,cancel=false,question}={}){
  const reads=[],queries=[],controller=new AbortController()
  let reviews=0
  const input={intentMode:'research',lastUserContent:question??((cross?'交叉验证':'调研')+'青岚2025年的市场规模和市场份额'),activeToolNames:['web_search'],reportFormats:report?['md']:[]}
  const entry=items=>({name:'web_search',ok:true,output:{query:'青岚 行业资料',results:items.map(({body,...s})=>s)}})
  const r=await researchRounds({isClosed:()=>false,signal:controller.signal,reportRemainingMs:()=>50000,reportReserveMs:22000,
    executionLimits:{calls:limit},emit(){},buildPlanRound:()=>({}),describeToolAction:()=>'',reviewResearch:async()=>{reviews++;return '{"sufficient":true}'}},
    {input,toolLog:[entry(initial)],step:1},{
      reader:async url=>{reads.push(url);if(cancel)controller.abort();return {text:[...initial,...extra].find(s=>s.url===url).body}},
      search:async(_,args)=>{queries.push(args.query);return entry(extra)}
    })
  return {...r,reads,queries,reviews}
}
for (const report of [false,true]){
  const name=report?'report':'chat'
  test(name+' read the likely original before a repost, stop without review or search',async()=>{
    const r=await run([page('copy','摘要占位'),page('filing',size+share,'青岚2025年年度报告')],[],{report})
    assert.deepEqual(r.reads,['https://filing.example/page'])
    assert.equal(r.queries.length+r.reviews,0)
    assert.ok(r.market.complete)
    assert.match(r.market.text,/50亿元/)
    assert.match(r.market.text,/20%/)
  })
  test(name+' only search for the missing metric after reading a stale source',async()=>{
    const r=await run([page('a',size+share.replace('2025','2024'))],[page('b',share)],{report})
    assert.equal(r.queries.length,1)
    assert.match(r.queries[0],/青岚.*2025.*市场份额/)
    assert.doesNotMatch(r.queries[0],/市场规模/)
    assert.equal(r.market.complete,true)
  })
  test(name+' no answers from titles, snippets or unrelated entities',async()=>{
    const r=await run([page('a','松岳2025年市场规模为50亿元。',size+share)],[],{report})
    assert.equal(r.market.complete,false)
    assert.doesNotMatch(r.market.text,/50亿元|20%/)
    assert.match(r.market.text,/正文/)
  })
  test(name+' duplicate passages do not count as cross-checks',async()=>{
    const r=await run([page('a',size+share),page('b',size+share)],[],{report,cross:true})
    assert.equal(r.market.complete,false)
    assert.match(r.market.text,/交叉/)
  })
  test(name+' disagreeing pages cannot deliver a single value',async()=>{
    const r=await run([page('a',size+share),page('b',size.replace('50','80')+share,'青岚市场规模','青岚2025年市场规模为80亿元。')],[],{report})
    assert.equal(r.market.complete,false)
    assert.match(r.market.text,/冲突/)
    assert.doesNotMatch(r.market.text,/50亿元|80亿元/)
    assert.match(r.market.text,/20%/)
  })
}
test('cancel and restricted sources never trigger a follow-up',async()=>{
  for(const opts of [{cancel:true},{limit:2},{question:'仅根据附件调研青岚2025年的市场规模和市场份额'}]){
    const r=await run([page('a',size)],[],opts)
    assert.equal(r.queries.length,0)
  }
})
test('open research does not accept an empty customer heading or pricing teaser',async()=>{
  const r=await run([page('a','典型客户有哪些？','青岚定价每月30元','典型客户案例')],[],
    {question:'调研青岚的定价、典型客户和风险'})
  assert.match(r.limitation,/定价/)
  assert.match(r.limitation,/典型客户/)
  assert.equal(r.insufficient,true)
})
test('open research reads a retained pricing page before any additional search',async()=>{
  const r=await run([page('a','行业背景','行业背景','产品概述'),page('b','青岚企业版定价每月30元。','青岚定价公告','每月30元')],
    [],{question:'调研青岚的定价'})
  assert.equal(r.queries.length,0)
  assert.ok(r.reads.includes('https://b.example/page'))
  assert.ok(!r.insufficient)
})
test('two distinct same-period passages permit a requested cross-check without search',async()=>{
  const r=await run([page('a',size+share),page('b',(size+share).replaceAll('为','达到'))],[],{cross:true})
  assert.equal(r.queries.length,0)
  assert.equal(r.market.complete,true)
  assert.match(r.market.text,/\[1\]\[2\]/)
})
test('forecast and unsourced title cannot substitute for observed period values',async()=>{
  const r=await run([page('a','青岚2025年市场规模预计为50亿元。青岚2025年市场份额为120%。')])
  assert.equal(r.market.complete,false)
  assert.doesNotMatch(r.market.text,/50亿元|120%/)
})
test('stop when targeted search produces no new pages',async()=>{
  const r=await run([page('a',size+share),page('b',size+share)],[],{cross:true})
  assert.equal(r.queries.length,1)
  assert.equal(r.market.complete,false)
})

import {marketGoals} from './market-evidence.mjs'
import {detectIntent} from './intent.mjs'
import {needsPlan} from './task-plan.mjs'
const years='青岚2025年比2024年市场规模和市场份额变了多少？'
const oldData='按全国零售额口径，青岚2024年市场规模为10亿元。按全国零售额口径，青岚2024年市场份额为20.2%。'
const newData='2025年青岚市场规模达到12亿元（全国零售额口径）。青岚2025年市占率为18.1%（全国零售额口径）。'
const yearly=(body,year)=>page(String(year),body,'青岚'+year+'年市场数据','')
test('implicit two-year comparison owns each period and its dependent deltas',()=>{
  for(const q of [years,'比较青岚2024年和2025年的市场规模和市场份额','青岚的市场规模和市场份额从2024年到2025年有何变化？']){
    assert.equal(detectIntent(q).mode,'research')
    assert.equal(needsPlan(q),true)
    assert.equal(marketGoals(q)?.tasks.length,6)
  }
  for(const q of ['翻译：'+years,'仅根据附件回答'+years,'禁止联网'+years,'预测'+years,years+'并分析原因',years.replace('2025','2024'),'你好']) assert.equal(marketGoals(q),null)
})
for(const report of [false,true]){
  test('two years with compatible bases and separate citations '+report,async()=>{
    const r=await run([yearly(oldData,2024),yearly(newData,2025)],[],{question:years,report})
    assert.equal(r.market?.complete,true)
    assert.equal(r.queries.length+r.reviews,0)
    assert.match(r.market.text,/增加2亿元/)
    assert.match(r.market.text,/下降2.1个百分点/)
    assert.deepEqual(r.market.report.sections[0].points.slice(-2).map(p=>p.sources),[[1,2],[1,2]])
  })
  test('only investigate the missing period and metric '+report,async()=>{
    const r=await run([yearly(oldData+newData.split('。')[0]+'。',2024)],[yearly(newData,2025)],{question:years,report})
    assert.equal(r.market?.complete,true)
    assert.equal(r.queries.length,1)
    assert.match(r.queries[0],/2025年.*市场份额/)
    assert.doesNotMatch(r.queries[0],/2024|市场规模/)
  })
}
test('missing, conflicting, stale or incomparable evidence blocks only affected changes',async()=>{
  for(const bad of ['','青岚2025年市场份额为18.1%。',newData.split('。')[1].replace('全国','华东'),newData.split('。')[1].replace('2025年','2025年上半年'),newData.split('。')[1].replace('零售额','销量'),newData.split('。')[1]+'。'+newData.split('。')[1].replace('18.1','19')]){
    const r=await run([yearly(oldData+newData.split('。')[0]+'。'+bad,2024)],[],{question:years})
    assert.equal(r.market?.complete,false)
    assert.match(r.market.text,/增加2亿元/)
    assert.match(r.market.text,/市场份额.*无法比较/)
    assert.doesNotMatch(r.market.text,/个百分点/)
    assert.equal(r.market.tasks.at(-1).status,'missing')
  }
})
test('recover a missing basis from a targeted body and cite only that body',async()=>{
  const r=await run([yearly(oldData+newData.replace('18.1%（全国零售额口径）','18.1%'),2024)],[yearly(newData,2025)],{question:years})
  assert.equal(r.market.complete,true)
  assert.match(r.queries[0],/2025年 市场份额 全国零售额口径/)
  assert.match(r.market.text,/下降2.1个百分点.*\[1\]\[2\]/)
})
test('select the only shared scope without mixing in a regional figure',async()=>{
  const r=await run([yearly(oldData+newData.replace('18.1%（全国','3%（华东'),2024)],[yearly(newData,2025)],{question:years})
  assert.equal(r.market.complete,true)
  assert.doesNotMatch(r.market.text,/华东|3%/)
  assert.match(r.market.text,/下降2.1个百分点/)
})
test('reverse question, absent basis, mixed currency and cancellation',async()=>{
  const r=await run([yearly(oldData+newData.replace('12亿元','12亿美元'),2025)],[],{question:years.replace('2025年比2024年','2024年比2025年')})
  assert.match(r.market.text,/币种不一致/)
  assert.match(r.market.text,/增加2.1个百分点/)
  assert.equal(r.market.complete,false)
  for(const opts of [{cancel:true},{limit:2}]){
    const partial=await run([yearly(oldData,2024)],[yearly(newData,2025)],{question:years,...opts})
    assert.equal(partial.market.complete,false)
    assert.equal(partial.queries.length,0)
  }
  const missing=await run([yearly((oldData+newData).replaceAll('全国零售额','不明'),2025)],[],{question:years})
  assert.equal(missing.market.complete,false)
})
test('pair values in stated order only with explicit respectively, years and units',async()=>{
  const line='按全国零售额口径，青岚2025年和2024年市场份额分别为18.1%和20.2%。'
  const question='青岚2025年比2024年市场份额变了多少？'
  const good=await run([yearly(line,2025)],[],{question})
  assert.equal(good.market.complete,true)
  assert.match(good.market.text,/下降2.1个百分点/)
  assert.deepEqual(good.market.report.sections[0].points.at(-1).sources,[1])
  assert.equal(good.queries.length,0)
  for(const bad of [line.replace('分别',''),line.replace('2024','2023'),line.replace('18.1%','18.1'),line.replace('青岚','松岳')]){
    const r=await run([yearly(bad,2025)],[],{question})
    assert.equal(r.market.complete,false)
    assert.doesNotMatch(r.market.text,/个百分点/)
  }
})
test('missing year inherits only the peer metric basis in the search, never as evidence',async()=>{
  const r=await run([yearly(oldData.replace('全国零售额','全渠道销售额')+newData.split('。')[0].replace('全国零售额','全渠道销售额')+'。',2024)],[],{question:years})
  assert.match(r.queries[0],/2025年 市场份额 全国零售额口径/)
  assert.equal(r.market.complete,false)
  assert.doesNotMatch(r.market.text,/个百分点/)
})

const seriesCases=[
  ['冷链行业','运输量','全国公路','万吨'],
  ['星舟产品','活跃用户数','全球去重','万人'],
  ['青岚图书馆','到馆量','主馆入馆','人次']
]
function seriesData([subject,metric,basis,unit]){
  const question=subject+'的'+metric+'从2022年到2025年呈什么趋势？'
  const head=subject+'的'+metric+'。\n统计口径：'+basis+'。\n'
  const row=(year,value)=>year+'年为'+value+unit+'。'
  const source=(name,body)=>page(name,body,subject+metric+'年度统计','2023年为99'+unit+'。')
  return {question,head,row,source}
}
for(const spec of seriesCases){
  const {question,head,row,source}=seriesData(spec)
  test('annual scope and direction '+spec[0],async()=>{
    assert.equal(detectIntent(question).mode,'research')
    assert.ok(needsPlan(question))
    const body=head+[12,10,11,13].map((v,i)=>row(2022+i,v)).join('\n')
    const r=await run([source('a',body)],[],{question})
    assert.equal(r.market?.complete,true)
    assert.equal(r.market.tasks.length,5)
    assert.match(r.market.text,/先下降后上升/)
    assert.equal(r.queries.length+r.reviews,0)
    assert.equal(r.reads.length,1)
  })
  test('only fill a missing interior year '+spec[0],async()=>{
    const r=await run([source('a',head+row(2022,10)+row(2024,12)+row(2025,13))],[source('b',head+row(2023,11))],{question,report:true})
    assert.equal(r.market?.complete,true)
    assert.equal(r.queries.length,1)
    assert.match(r.queries[0],/2023年/)
    assert.doesNotMatch(r.queries[0],/2022|2024|2025/)
    assert.ok(r.queries[0].includes(spec[2]))
    assert.match(r.market.text,/逐年上升/)
    assert.deepEqual(r.market.report.sections[0].points.at(-1).sources,[1,2])
  })
  test('no context leakage '+spec[0],async()=>{
    const known=head+row(2022,10)+row(2024,12)+row(2025,13)
    for(const rest of [row(2023,11),head.replace(spec[0],'其他主体')+row(2023,11),head+'其他项目。'+row(2023,11),head.replace(spec[2],'其他范围')+row(2023,11),head+row(2023,11).replace(spec[3],'箱'),head+row(2023,11)+row(2023,14)]){
      const r=await run([source('a',known),source('b',rest)],[],{question})
      assert.equal(r.market?.complete,false)
      assert.match(r.market.text,/2023年/)
      assert.doesNotMatch(r.market.text,/逐年上升|99|先下降后上升/)
      assert.equal(r.market.tasks.at(-1).status,'missing')
    }
  })
}
test('same scoped paragraphs also support two-period market comparisons',async()=>{
  const body='青岚的市场份额。\n统计口径：全国零售额。\n2024年为21%。\n2025年为22%。'
  const r=await run([yearly(body,2025)],[],{question:'青岚2025年比2024年市场份额变了多少？'})
  assert.equal(r.market.complete,true)
  assert.match(r.market.text,/增加1个百分点/)
  assert.equal(r.queries.length,0)
})
test('annual blocks reject prose tails, vague scopes, and ambiguous transitions',async()=>{
  const {question,head,row,source}=seriesData(seriesCases[1])
  const body=head+[10,11,12,13].map((v,i)=>row(2022+i,v)).join('')
  for(const bad of [body.replaceAll('万人','万人待查'),body.replace('全球去重','同上'),body.replace('2023年','统计口径：新增注册。2023年'),body.replace('2023年','另一产品。2023年'),body.replace('2023年','2023年第一季度')]){
    const r=await run([source('a',bad)],[],{question})
    assert.equal(r.market.complete,false)
    assert.doesNotMatch(r.market.text,/逐年上升/)
  }
  for(const q of ['翻译：'+question,'根据附件'+question,'禁止联网'+question,question+'并分析原因','预测'+question,'你好']) assert.equal(marketGoals(q),null)
})
test('no annual search after cancellation or depleted budget',async()=>{
  const {question,head,row,source}=seriesData(seriesCases[2])
  for(const opts of [{cancel:true},{limit:2}]){
    const r=await run([source('a',head+row(2022,10))],[],{question,...opts})
    assert.equal(r.queries.length,0)
    assert.equal(r.market.complete,false)
  }
})
test('a conflicting scoped extract prompts reading, never silently completing or adopting the extract',async()=>{
  const {question,head,row,source}=seriesData(seriesCases[2])
  const full=head+[10,11,12,13].map((v,i)=>row(2022+i,v)).join('')
  for(const other of [head+row(2023,55),head+row(2023,11),'']){
    const r=await run([source('a',full),{...source('b',other),snippet:head+row(2023,55)}],[],{question})
    assert.equal(r.reads.length,2)
    assert.equal(r.market.complete,other===head+row(2023,11))
    assert.doesNotMatch(r.market.text,/55人次/)
  }
})
test('three and five years use all adjacent steps including ties',async()=>{
  const {question,head,row,source}=seriesData(seriesCases[0])
  for(const values of [[12,12,12],[12,12,10,10,11]]){
    const r=await run([source('a',head+values.map((v,i)=>row(2022+i,v)).join(''))],[],{question:question.replace('2025',String(2021+values.length))})
    assert.equal(r.market.complete,true)
    assert.ok(r.market.text.includes(values.length===3?'各年持平':'先持平后下降后持平后上升'))
    assert.equal(r.queries.length+r.reviews,0)
  }
})
