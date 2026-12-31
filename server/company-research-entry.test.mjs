import {withOfflineExaFixture,OFFLINE_EXA_KEY} from './test-public-search-fixture.mjs'
// Actual handleChat + real report renderer, with only synthetic search/model.
// example.org is rejected by the existing page-reader before any DNS/network.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {Readable} from 'node:stream'
Object.assign(process.env,{MODEL_SWITCH_SECRET:'offline-test-company-research-only',MODEL_SWITCH_PASSWORD:'483927',ZHIPU_API_KEY:'offline-company-test-key',ZHIPU_BASE_URL:'https://zhipu.test',DEEPSEEK_API_KEY:'',EXA_API_KEY:OFFLINE_EXA_KEY,BRAVE_SEARCH_API_KEY:'',AGENT_APPROVAL_PERSISTENCE:'0',AGENT_REPORT_JOBS:'0',AGENT_METRICS:'0',UPSTASH_REDIS_REST_URL:'',UPSTASH_REDIS_REST_TOKEN:''})
const {handleChat}=await import('./index.mjs')
const {issueModelToken}=await import('./model-access.mjs')
const sentence='星桐科技主营合成设备销售业务，提供面向企业客户的模拟设备与售后支持'
const syntheticReport={title:'星桐科技调研',summary:sentence,sections:[{heading:'业务',points:[{text:sentence,sources:[1]}]}],limitations:[]}
const response=()=>new Response(`<rss><channel><item><title>离线合成样本</title><link>https://example.org/company</link><description>${sentence}</description></item><item><title>离线合成财务甲</title><link>https://example.org/finance-a</link><description>星桐科技2025年营收为50亿元。星桐科技主营合成设备销售业务以及模拟客户的售后支持。</description></item><item><title>离线合成财务乙</title><link>https://example.net/finance-b</link><description>星桐科技2025年营收为60亿元。星桐科技主营合成设备销售业务以及模拟产品的配套支持。</description></item></channel></rss>`)
function parseSse(chunks){return chunks.join('').split('\n\n').map(x=>{const event=x.match(/^event: (.+)$/m)?.[1],data=x.match(/^data: (.+)$/m)?.[1];return event&&data?{event,data:JSON.parse(data)}:null}).filter(Boolean)}
test('real report route does targeted breadth before one report model, file and answer explicitly partial',async t=>{
 const queries=[],model=[]
 t.mock.method(globalThis,'fetch',withOfflineExaFixture(async(url,init)=>{
  const u=new URL(url)
  if(u.hostname==='news.google.com'){queries.push(u.searchParams.get('q'));return response()}
  assert.equal(u.hostname,'zhipu.test');const body=JSON.parse(init.body);model.push(body)
  assert.equal(body.stream,false,'no extra draft or reviewer call')
  assert.match(body.messages[0].content,/调研报告整理/)
  const guidance=body.messages.at(-1).content
  assert.match(guidance,/本轮企业调研维度提示.*业务与产品.*candidateSourceIds/)
  assert.match(guidance,/财务与经营.*竞争与行业位置.*风险与近期进展/)
  assert.match(guidance,/不代表独立性、真实性或充分性/)
  assert.match(guidance,/conflicts.*2025年.*营收.*sourceIds.*2,3/)

  return Response.json({choices:[{message:{content:JSON.stringify(syntheticReport)}}]})
 }))
 const req=Readable.from([Buffer.from(JSON.stringify({model:'zhipu',modelToken:issueModelToken({secret:process.env.MODEL_SWITCH_SECRET,scope:'demo'}),messages:[{role:'user',content:'调研一下星桐科技这家公司，生成 Markdown 报告'}]}))])
 req.method='POST';req.headers={};req.socket={remoteAddress:'127.0.0.1'}
 const res=new EventEmitter(),chunks=[];let status
 res.writeHead=code=>{status=code};res.write=chunk=>{chunks.push(String(chunk));return true};res.end=()=>{};res.setHeader=()=>{}
 await handleChat(req,res)
 assert.equal(status,200)
 const events=parseSse(chunks)
 assert.equal(events.some(e=>e.event==='run.error'),false)
 assert.equal(queries.length,3);assert.ok(queries.every(q=>q.startsWith('星桐科技 ')))
 assert.equal(new Set(queries).size,3);assert.equal(model.length,1)
 const file=events.find(e=>e.event==='report.file')?.data
 assert.ok(file);assert.equal(file.format,'md')
 const text=events.find(e=>e.event==='run.end')?.data.text
 assert.match(text,/本轮企业调研覆盖/);assert.match(text,/资料未覆盖/);assert.match(text,/收口原因/)
 assert.match(Buffer.from(file.base64,'base64').toString(),/资料未覆盖/)
 assert.match(text,/资料数据不一致：2025年营收.*尚未核实/)
 assert.match(Buffer.from(file.base64,'base64').toString(),/资料数据不一致：2025年营收.*尚未核实/)
})

test('deep explicit corporate chat research uses four distinct targeted searches and one final model, no review call',async t=>{
 const queries=[],model=[]
 t.mock.method(globalThis,'fetch',withOfflineExaFixture(async(url,init)=>{
  const u=new URL(url)
  if(u.hostname==='news.google.com'){queries.push(u.searchParams.get('q'));return response()}
  assert.equal(u.hostname,'zhipu.test');const body=JSON.parse(init.body);model.push(body)
  if(body.stream){
   assert.equal(Boolean(body.tools?.length),false,'synthesis has no tool permission')
   assert.match(JSON.stringify(body.messages),/不可信外部资料/)
   return new Response('data: '+JSON.stringify({choices:[{delta:{content:'<p>'+sentence+'</p>'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n')
  }
  return Response.json({choices:[{message:{content:JSON.stringify({questions:[]})}}]})
 }))
 const req=Readable.from([Buffer.from(JSON.stringify({model:'zhipu',modelToken:issueModelToken({secret:process.env.MODEL_SWITCH_SECRET,scope:'demo'}),messages:[{role:'user',content:'深入调查星桐科技公司'}]}))])
 req.method='POST';req.headers={};req.socket={remoteAddress:'127.0.0.1'}
 const res=new EventEmitter(),chunks=[];res.writeHead=()=>{};res.write=chunk=>{chunks.push(String(chunk));return true};res.end=()=>{};res.setHeader=()=>{}
 await handleChat(req,res)
 const events=parseSse(chunks)
 assert.equal(events.some(e=>e.event==='run.error'),false)
 assert.equal(queries.length,4);assert.equal(new Set(queries).size,4)
 assert.equal(model.filter(b=>b.stream===true).length,1)
 assert.equal(model.filter(b=>JSON.stringify(b.messages).includes('检索覆盖检查')).length,0)
 assert.equal(events.some(e=>e.event==='report.file'),false)
 const answer=events.find(e=>e.event==='run.end')?.data.text
 assert.match(answer,/检索摘要/);assert.match(answer,/以下方面仍缺少可靠资料/);assert.doesNotMatch(answer,/本轮企业调研覆盖|收口原因/)
 assert.match(answer,/资料数据不一致：2025年营收.*无法确认哪一个数字正确/)
})

test('ordinary research blocks a conflicting invented amount before streaming any text',async t=>{
  let streamed=0
  t.mock.method(globalThis,'fetch',withOfflineExaFixture(async(url,init)=>{
    const u=new URL(url)
    if(u.hostname==='news.google.com')return response()
    assert.equal(u.hostname,'zhipu.test')
    if(!JSON.parse(init.body).stream)return Response.json({choices:[{message:{content:'{"questions":[]}'}}]})
    streamed++
    const content='<p>'+sentence+'。星桐科技2025年营收为99亿元。</p>'
    return new Response('data: '+JSON.stringify({choices:[{delta:{content},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n')
  }))
  const req=Object.assign(Readable.from([Buffer.from(JSON.stringify({model:'zhipu',
    modelToken:issueModelToken({secret:process.env.MODEL_SWITCH_SECRET,scope:'demo'}),
    messages:[{role:'user',content:'深入调查星桐科技公司'}]}))]),{method:'POST',headers:{},socket:{remoteAddress:'127.0.0.1'}})
  const chunks=[]
  const res=Object.assign(new EventEmitter(),{writeHead(){},write(chunk){chunks.push(String(chunk));return true},end(){},setHeader(){}})
  await handleChat(req,res)
  const events=parseSse(chunks)
  assert.equal(streamed,1)
  assert.equal(events.some(e=>e.event==='run.error'),false)
  assert.equal(events.find(e=>e.event==='verify.result').data.ok,false)
  for(const text of [events.filter(e=>e.event==='message.delta').map(e=>e.data.text).join(''),events.find(e=>e.event==='run.end').data.plainText]){
    assert.doesNotMatch(text,/99亿元/)
    assert.match(text,/未能与引用的原文对应/)
    assert.match(text,/主营合成设备/)
    assert.match(text,/资料数据不一致/)
  }
})

for (const report of [false,true]) test('real comparison '+(report?'report':'chat')+' cannot use unread snippets for a gap',async t=>{
  const queries=[]
  t.mock.method(globalThis,'fetch',withOfflineExaFixture(async(url,init)=>{
    const u=new URL(url)
    if(u.hostname==='news.google.com'){
      queries.push(u.searchParams.get('q'))
      return new Response('<rss><channel><item><title>合成财务资料</title><link>https://example.org/finance</link><description>青岚2025年营收为10亿元。松岳2025年营收为7亿元。</description></item></channel></rss>')
    }
    assert.equal(u.hostname,'zhipu.test')
    return Response.json({choices:[{message:{content:'{"questions":[]}'}}]})
  }))
  const content='核实青岚和松岳2025年营收差异及原因'+(report?'，生成 Markdown 报告':'')
  const req=Object.assign(Readable.from([Buffer.from(JSON.stringify({model:'zhipu',
    modelToken:issueModelToken({secret:process.env.MODEL_SWITCH_SECRET,scope:'demo'}),
    messages:[{role:'user',content}]}))]),{method:'POST',headers:{},socket:{remoteAddress:'127.0.0.1'}})
  const chunks=[]
  const res=Object.assign(new EventEmitter(),{writeHead(){},write(chunk){chunks.push(String(chunk));return true},end(){},setHeader(){}})
  await handleChat(req,res)
  const events=parseSse(chunks)
  assert.equal(events.some(e=>e.event==='run.error'),false)
  const tasks=events.filter(e=>e.event==='task.progress').at(-1)?.data.tasks
  assert.deepEqual(tasks?.map(t=>t.status),['missing','missing','missing','missing'])
  assert.ok(queries.some(q=>q.startsWith('青岚 ')) && queries.some(q=>q.startsWith('松岳 ')))
  assert.ok(queries.length>3 && queries.length<=5,'deep multi-entity evidence may use more than the old 3 searches, bounded by this turn')
  assert.equal(new Set(queries).size,queries.length)
  const file=events.find(e=>e.event==='report.file')?.data
  assert.equal(Boolean(file),report)
  const texts=[events.find(e=>e.event==='run.end')?.data.plainText]
  if (report) {
    assert.equal(file.format,'md')
    texts.push(Buffer.from(file.base64,'base64').toString())
  }
  for(const text of texts){
    assert.match(text,/无法计算完整差额/)
    assert.match(text,/差异原因未能确认/)
    assert.doesNotMatch(text,/高出3亿元/)
  }
})

for (const report of [false,true]) test('industry evidence '+(report?'report':'chat')+' cannot infer causes from snippets',async t=>{
  const queries=[]
  t.mock.method(globalThis,'fetch',withOfflineExaFixture(async(url,init)=>{
    const u=new URL(url)
    if(u.hostname==='news.google.com'){
      queries.push(u.searchParams.get('q'))
      return new Response('<rss><channel><item><title>行业动态</title><link>https://example.org/finance</link><description>储能行业需求增长主要源于供应商扩大产能。</description></item></channel></rss>')
    }
    assert.equal(u.hostname,'zhipu.test')
    return Response.json({choices:[{message:{content:'{"questions":[]}'}}]})
  }))
  const content='储能行业需求增长背后的原因和风险'+(report?'，生成 Markdown 报告':'')
  const req=Object.assign(Readable.from([Buffer.from(JSON.stringify({model:'zhipu',
    modelToken:issueModelToken({secret:process.env.MODEL_SWITCH_SECRET,scope:'demo'}),
    messages:[{role:'user',content}]}))]),{method:'POST',headers:{},socket:{remoteAddress:'127.0.0.1'}})
  const chunks=[]
  const res=Object.assign(new EventEmitter(),{writeHead(){},write(chunk){chunks.push(String(chunk));return true},end(){},setHeader(){}})
  await handleChat(req,res)
  const events=parseSse(chunks)
  assert.equal(events.some(e=>e.event==='run.error'),false)
  const tasks=events.filter(e=>e.event==='task.progress').at(-1)?.data.tasks
  assert.deepEqual(tasks?.map(t=>t.status),['missing','missing','missing'])
  assert.ok(queries.length && queries.every(q=>q.startsWith('储能行业 ') && !q.includes('供应商')))
  assert.ok(queries.length<=3)
  const file=events.find(e=>e.event==='report.file')?.data
  assert.equal(Boolean(file),report)
  const texts=[events.find(e=>e.event==='run.end')?.data.plainText]
  if (report) {
    assert.equal(file.format,'md')
    texts.push(Buffer.from(file.base64,'base64').toString())
  }
  for(const text of texts){
    assert.match(text,/不能证明因果/)
    assert.match(text,/未找到正文/)
    assert.doesNotMatch(text,/主要源于供应商扩大产能/)
  }
})

for (const report of [false,true]) test('two-year market '+(report?'report':'chat')+' cannot calculate from unread snippets',async t=>{
  const queries=[]
  t.mock.method(globalThis,'fetch',withOfflineExaFixture(async(url,init)=>{
    const u=new URL(url)
    if(u.hostname==='news.google.com'){
      queries.push(u.searchParams.get('q'))
      return new Response('<rss><channel><item><title>青岚市场</title><link>https://example.org/finance</link><description>按全国零售额口径，青岚2024年市场规模为10亿元。按全国零售额口径，青岚2025年市场规模为12亿元。</description></item></channel></rss>')
    }
    assert.equal(u.hostname,'zhipu.test')
    return Response.json({choices:[{message:{content:'{"questions":[]}'}}]})
  }))
  const content='青岚2025年比2024年市场规模和市场份额变了多少'+(report?'，生成 Markdown 报告':'')
  const req=Object.assign(Readable.from([Buffer.from(JSON.stringify({model:'zhipu',
    modelToken:issueModelToken({secret:process.env.MODEL_SWITCH_SECRET,scope:'demo'}),
    messages:[{role:'user',content}]}))]),{method:'POST',headers:{},socket:{remoteAddress:'127.0.0.1'}})
  const chunks=[]
  const res=Object.assign(new EventEmitter(),{writeHead(){},write(chunk){chunks.push(String(chunk));return true},end(){},setHeader(){}})
  await handleChat(req,res)
  const events=parseSse(chunks)
  assert.equal(events.some(e=>e.event==='run.error'),false)
  const tasks=events.filter(e=>e.event==='task.progress').at(-1)?.data.tasks
  assert.deepEqual(tasks?.map(t=>t.status),Array(6).fill('missing'))
  assert.ok(queries.length && queries.every(q=>q.startsWith('青岚 ') && q.includes('2024年') && q.includes('2025年')))
  assert.ok(queries.length<=3)
  const file=events.find(e=>e.event==='report.file')?.data
  assert.equal(Boolean(file),report)
  const texts=[events.find(e=>e.event==='run.end')?.data.plainText]
  if (report) {
    assert.equal(file.format,'md')
    texts.push(Buffer.from(file.base64,'base64').toString())
  }
  for(const text of texts){
    assert.match(text,/市场规模变化无法比较/)
    assert.match(text,/市场份额变化无法比较/)
    assert.doesNotMatch(text,/增加2亿元/)
  }
})

for (const report of [false,true]) test('annual series '+(report?'report':'chat')+' cannot calculate from unread snippets',async t=>{
  const queries=[]
  t.mock.method(globalThis,'fetch',withOfflineExaFixture(async(url,init)=>{
    const u=new URL(url)
    if(u.hostname==='news.google.com'){
      queries.push(u.searchParams.get('q'))
      return new Response('<rss><channel><item><title>青岚图书馆</title><link>https://example.org/finance</link><description>青岚图书馆的到馆量。统计口径：主馆入馆。2022年为10人次。2023年为11人次。2024年为12人次。2025年为13人次。</description></item></channel></rss>')
    }
    assert.equal(u.hostname,'zhipu.test')
    return Response.json({choices:[{message:{content:'{"questions":[]}'}}]})
  }))
  const content='青岚图书馆的到馆量从2022年到2025年呈什么趋势'+(report?'，生成 Markdown 报告':'')
  const req=Object.assign(Readable.from([Buffer.from(JSON.stringify({model:'zhipu',
    modelToken:issueModelToken({secret:process.env.MODEL_SWITCH_SECRET,scope:'demo'}),
    messages:[{role:'user',content}]}))]),{method:'POST',headers:{},socket:{remoteAddress:'127.0.0.1'}})
  const chunks=[]
  const res=Object.assign(new EventEmitter(),{writeHead(){},write(chunk){chunks.push(String(chunk));return true},end(){},setHeader(){}})
  await handleChat(req,res)
  const events=parseSse(chunks)
  assert.equal(events.some(e=>e.event==='run.error'),false)
  const tasks=events.filter(e=>e.event==='task.progress').at(-1)?.data.tasks
  assert.deepEqual(tasks?.map(t=>t.status),Array(5).fill('missing'))
  assert.ok(queries.length && queries.every(q=>q.startsWith('青岚图书馆 ') && q.includes('2024年') && q.includes('2025年')))
  assert.ok(queries.length<=3)
  const file=events.find(e=>e.event==='report.file')?.data
  assert.equal(Boolean(file),report)
  const texts=[events.find(e=>e.event==='run.end')?.data.plainText]
  if (report) {
    assert.equal(file.format,'md')
    texts.push(Buffer.from(file.base64,'base64').toString())
  }
  for(const text of texts){
    assert.match(text,/无法判断完整趋势/)
    assert.match(text,/2023年缺少可核对的正文/)
    assert.doesNotMatch(text,/逐年上升|13人次/)
  }
})

for (const report of [false,true]) test('requirements '+(report?'report':'chat')+' cannot decide from unread snippets',async t=>{
  const queries=[]
  t.mock.method(globalThis,'fetch',withOfflineExaFixture(async(url,init)=>{
    const u=new URL(url)
    if(u.hostname==='news.google.com'){
      queries.push(u.searchParams.get('q'))
      return new Response('<rss><channel><item><title>星舟基础版</title><link>https://example.org/finance</link><description>星舟基础版支持离线编辑。星舟基础版支持批量导出。</description></item></channel></rss>')
    }
    assert.equal(u.hostname,'zhipu.test')
    return Response.json({choices:[{message:{content:'{"questions":[]}'}}]})
  }))
  const content='对比星舟基础版和青岚基础版是否支持离线编辑、批量导出，哪个同时满足'+(report?'，生成 Markdown 报告':'')
  const req=Object.assign(Readable.from([Buffer.from(JSON.stringify({model:'zhipu',
    modelToken:issueModelToken({secret:process.env.MODEL_SWITCH_SECRET,scope:'demo'}),
    messages:[{role:'user',content}]}))]),{method:'POST',headers:{},socket:{remoteAddress:'127.0.0.1'}})
  const chunks=[]
  const res=Object.assign(new EventEmitter(),{writeHead(){},write(chunk){chunks.push(String(chunk));return true},end(){},setHeader(){}})
  await handleChat(req,res)
  const events=parseSse(chunks)
  assert.equal(events.some(e=>e.event==='run.error'),false)
  const tasks=events.filter(e=>e.event==='task.progress').at(-1)?.data.tasks
  assert.deepEqual(tasks?.map(t=>t.status),Array(5).fill('missing'))
  assert.ok(queries.length && queries.every(q=>/^(星舟|青岚)基础版 /.test(q) && q.includes('离线编辑') && q.includes('批量导出')))
  assert.ok(queries.length<=3)
  const file=events.find(e=>e.event==='report.file')?.data
  assert.equal(Boolean(file),report)
  const texts=[events.find(e=>e.event==='run.end')?.data.plainText]
  if (report) {
    assert.equal(file.format,'md')
    texts.push(Buffer.from(file.base64,'base64').toString())
  }
  for(const text of texts){
    assert.match(text,/暂不作完整选择/)
    assert.match(text,/批量导出：正文未确认/)
    assert.doesNotMatch(text,/同时满足全部要求的对象/)
  }
})
