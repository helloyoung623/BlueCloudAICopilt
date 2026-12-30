import test from 'node:test'
import assert from 'node:assert/strict'
import {detectIntent} from './intent.mjs'
import {needsPlan} from './task-plan.mjs'
import {researchRounds} from './research-rounds.mjs'

const product='对比星舟基础版和青岚基础版是否支持离线编辑、批量导出，哪个同时满足？'
const policy='核实松岭补贴2025版是否适用于个体商户、合作社'
const choice='比较松港方案与云谷方案是否满足本地部署、免注册，哪个同时满足？'
const good='星舟基础版支持离线编辑。星舟基础版支持批量导出。'
const other='青岚基础版支持离线编辑。青岚基础版不支持批量导出。'
const page=(title,body,snippet='')=>({title,body,snippet,url:'https://'+encodeURIComponent(title).replaceAll('%','').toLowerCase().slice(0,48)+'.example/page'})
async function run(question,initial,extra=[],{report=false,limit=12,cancel=false}={}){
  const queries=[],reads=[],controller=new AbortController()
  let reviews=0
  const input={lastUserContent:question,intentMode:'research',activeToolNames:['web_search'],reportFormats:report?['md']:[]}
  const listing=pages=>({name:'web_search',ok:true,output:{query:'合成测试',results:pages.map(({body,...s})=>s)}})
  const ctx={isClosed:()=>false,signal:controller.signal,reportRemainingMs:()=>50000,reportReserveMs:22000,
    executionLimits:{calls:limit},emit(){},buildPlanRound:()=>({}),describeToolAction:()=>'',reviewResearch:async()=>{reviews++;return '{"sufficient":true}'}}
  const r=await researchRounds(ctx,{input,toolLog:[listing(initial)],step:1},{
    reader:async url=>{reads.push(url);if(cancel)controller.abort();return {text:[...initial,...extra].find(s=>s.url===url).body}},
    search:async(_,args)=>{queries.push(args.query);return listing(extra)}
  })
  return {...r.comparison,queries,reads,reviews}
}
test('explicit requirements are planned without upgrading ordinary chat',()=>{
  for(const q of [policy,choice,product]){
    assert.equal(detectIntent(q).mode,'research')
    assert.equal(needsPlan(q),true)
  }
  for(const q of ['你好','翻译以下内容：'+policy,'仅根据附件回答：'+policy]) assert.equal(needsPlan(q),false)
})
for(const report of [false,true]){
  test('verify every edition and criterion before choosing '+report,async()=>{
    const r=await run(product,[page('星舟基础版手册',good),page('青岚基础版手册',other)],[],{report})
    assert.equal(r.complete,true)
    assert.equal(r.tasks.length,5)
    assert.equal(r.reviews+r.queries.length,0)
    assert.match(r.text,/同时满足.*星舟基础版/)
    assert.match(r.text,/青岚基础版不支持批量导出/)
    assert.deepEqual(r.report.sections[0].points.at(-1).sources,[1,2])
  })
  test('restrict search to the missing edition and criterion '+report,async()=>{
    const r=await run(product,[page('星舟基础版与青岚基础版',good+'青岚基础版支持离线编辑。青岚专业版支持批量导出。')],[page('青岚基础版说明','青岚基础版不支持批量导出。')],{report})
    assert.equal(r.complete,true)
    assert.equal(r.queries.length,1)
    assert.match(r.queries[0],/青岚基础版.*批量导出/)
    assert.doesNotMatch(r.queries[0],/星舟|离线编辑|专业版/)
  })
}
test('policy exclusions survive adjacent sentences and stale versions do not count',async()=>{
  const r=await run(policy,[page('松岭补贴2025版细则','松岭补贴2025版适用于个体商户。但未登记商户除外。松岭补贴2024版适用于合作社。')])
  assert.equal(r.complete,false)
  assert.match(r.text,/未登记商户除外/)
  assert.match(r.text,/合作社.*未确认/)
  assert.doesNotMatch(r.text,/2024版/)
  assert.match(r.queries[0],/2025版.*合作社/)
})
test('vague promotion and snippets cannot qualify a solution',async()=>{
  const r=await run(choice,[page('松港方案与云谷方案','松港方案满足本地部署。松港方案全面覆盖业务需求。云谷方案满足本地部署。云谷方案不满足免注册。','松港方案满足免注册。')])
  assert.equal(r.complete,false)
  assert.match(r.text,/松港方案.*免注册.*未确认/)
  assert.doesNotMatch(r.text,/同时满足.*松港方案/)
})
test('contradiction and conditional support are not unconditional matches',async()=>{
  for(const line of ['星舟基础版不支持批量导出。','星舟基础版支持批量导出，仅限管理员。']){
    const r=await run(product,[page('星舟基础版与青岚基础版',good+other),page('星舟基础版限制',line,line)])
    assert.equal(r.complete,false)
    assert.match(r.text,/冲突|仅限管理员/)
    assert.doesNotMatch(r.text,/同时满足.*星舟基础版/)
  }
})
test('a FAQ question, a future announcement or a title is not proof',async()=>{
  for (const claim of ['星舟基础版支持批量导出？','星舟基础版支持批量导出','星舟基础版支持批量导出。预计明年上线。']){
    const r=await run(product,[page('星舟基础版与青岚基础版',other+'星舟基础版支持离线编辑。'+claim)])
    assert.equal(r.complete,false)
    assert.doesNotMatch(r.text,/同时满足.*星舟基础版/)
  }
})
test('a condition before the verb stays attached to the right requirement',async()=>{
  const r=await run(product,[page('星舟基础版与青岚基础版',other+'星舟基础版支持离线编辑。星舟基础版仅在管理员授权后支持批量导出。')])
  assert.equal(r.complete,false)
  assert.match(r.text,/仅在管理员授权后支持批量导出/)
  assert.equal(r.queries.length,0)
  assert.equal(r.tasks.at(-1).status,'missing')
})
test('read retained restrictions and show both sources without deciding on conflict',async()=>{
  const r=await run(product,[page('星舟基础版与青岚基础版',good+other),page('星舟基础版批量导出限制','星舟基础版不支持批量导出。')])
  assert.equal(r.complete,false)
  assert.match(r.text,/冲突\[1\]\[2\]/)
  assert.equal(r.reads.length,2)
  assert.doesNotMatch(r.text,/同时满足.*星舟基础版/)
})
test('denial is a verified result and both or neither may qualify',async()=>{
  for(const allow of [true,false]){
    const body=allow?good+other.replace('不支持','支持'):good.replace('支持批量','不支持批量')+other
    const r=await run(product,[page('星舟基础版与青岚基础版',body)])
    assert.equal(r.complete,true)
    assert.equal(r.queries.length+r.reviews,0)
    assert.match(r.text,allow?/同时满足.*星舟基础版、青岚基础版/:/没有对象同时满足/)
  }
})
test('cancellation, exhausted budget and writing tasks never add a search',async()=>{
  for(const opts of [{limit:2},{cancel:true}]){
    const r=await run(product,[page('星舟基础版',good)],[page('青岚基础版',other)],opts)
    assert.equal(r.complete,false)
    assert.equal(r.queries.length,0)
  }
})
test('one explicit conjunction covers listed items but an alternative cannot',async()=>{
  for (const join of ['和','或']){
    const r=await run(product,[page('星舟基础版与青岚基础版',other+'星舟基础版支持离线编辑'+join+'批量导出。')])
    assert.equal(r.complete,join==='和')
    if(join==='和') assert.equal(r.queries.length,0)
  }
})
test('adjacent reference to this feature restricts only the preceding claim',async()=>{
  const r=await run(product,[page('星舟基础版与青岚基础版',good+'该功能仅限管理员使用。'+other)])
  assert.equal(r.complete,false)
  assert.match(r.text,/星舟基础版支持批量导出，该功能仅限管理员使用/)
  assert.doesNotMatch(r.text,/离线编辑，该功能|同时满足全部要求的对象/)
})
test('a single condition cannot become a blanket denial or unconditional approval',async()=>{
  const r=await run(policy,[page('松岭补贴2025版细则','松岭补贴2025版适用于个体商户。未登记商户除外。松岭补贴2025版不适用于合作社。')])
  assert.equal(r.complete,true)
  assert.match(r.text,/个体商户，未登记商户除外/)
  assert.match(r.text,/不适用于合作社/)
  assert.equal(r.queries.length+r.reviews,0)
})
