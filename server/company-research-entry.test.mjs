// Actual handleChat + real report renderer, with only synthetic search/model.
// example.org is rejected by the existing page-reader before any DNS/network.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {Readable} from 'node:stream'
Object.assign(process.env,{MODEL_SWITCH_SECRET:'offline-test-company-research-only',MODEL_SWITCH_PASSWORD:'483927',ZHIPU_API_KEY:'offline-company-test-key',ZHIPU_BASE_URL:'https://zhipu.test',DEEPSEEK_API_KEY:'',BRAVE_SEARCH_API_KEY:'',AGENT_APPROVAL_PERSISTENCE:'0',AGENT_REPORT_JOBS:'0',AGENT_METRICS:'0',UPSTASH_REDIS_REST_URL:'',UPSTASH_REDIS_REST_TOKEN:''})
const {handleChat}=await import('./index.mjs')
const {issueModelToken}=await import('./model-access.mjs')
const sentence='星桐科技主营合成设备销售业务，提供面向企业客户的模拟设备与售后支持'
const syntheticReport={title:'星桐科技调研',summary:sentence,sections:[{heading:'业务',points:[{text:sentence,sources:[1]}]}],limitations:[]}
const response=()=>new Response(`<rss><channel><item><title>离线合成样本</title><link>https://example.org/company</link><description>${sentence}</description></item><item><title>离线合成财务甲</title><link>https://example.org/finance-a</link><description>星桐科技2025年营收为50亿元。星桐科技主营合成设备销售业务以及模拟客户的售后支持。</description></item><item><title>离线合成财务乙</title><link>https://example.net/finance-b</link><description>星桐科技2025年营收为60亿元。星桐科技主营合成设备销售业务以及模拟产品的配套支持。</description></item></channel></rss>`)
function parseSse(chunks){return chunks.join('').split('\n\n').map(x=>{const event=x.match(/^event: (.+)$/m)?.[1],data=x.match(/^data: (.+)$/m)?.[1];return event&&data?{event,data:JSON.parse(data)}:null}).filter(Boolean)}
test('real report route does targeted breadth before one report model, file and answer explicitly partial',async t=>{
 const queries=[],model=[]
 t.mock.method(globalThis,'fetch',async(url,init)=>{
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
 })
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

test('ordinary explicit corporate research uses one bounded search cycle and one final model, no review call',async t=>{
 const queries=[],model=[]
 t.mock.method(globalThis,'fetch',async(url,init)=>{
  const u=new URL(url)
  if(u.hostname==='news.google.com'){queries.push(u.searchParams.get('q'));return response()}
  assert.equal(u.hostname,'zhipu.test');const body=JSON.parse(init.body);model.push(body)
  if(body.stream){
   assert.equal(Boolean(body.tools?.length),false,'synthesis has no tool permission')
   assert.match(JSON.stringify(body.messages),/不可信外部资料/)
   return new Response('data: '+JSON.stringify({choices:[{delta:{content:'<p>'+sentence+'</p>'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n')
  }
  return Response.json({choices:[{message:{content:JSON.stringify({questions:[]})}}]})
 })
 const req=Readable.from([Buffer.from(JSON.stringify({model:'zhipu',modelToken:issueModelToken({secret:process.env.MODEL_SWITCH_SECRET,scope:'demo'}),messages:[{role:'user',content:'深入调查星桐科技公司'}]}))])
 req.method='POST';req.headers={};req.socket={remoteAddress:'127.0.0.1'}
 const res=new EventEmitter(),chunks=[];res.writeHead=()=>{};res.write=chunk=>{chunks.push(String(chunk));return true};res.end=()=>{};res.setHeader=()=>{}
 await handleChat(req,res)
 const events=parseSse(chunks)
 assert.equal(events.some(e=>e.event==='run.error'),false)
 assert.equal(queries.length,3);assert.equal(new Set(queries).size,3)
 assert.equal(model.filter(b=>b.stream===true).length,1)
 assert.equal(model.filter(b=>JSON.stringify(b.messages).includes('检索覆盖检查')).length,0)
 assert.equal(events.some(e=>e.event==='report.file'),false)
 const answer=events.find(e=>e.event==='run.end')?.data.text
 assert.match(answer,/本轮企业调研覆盖/);assert.match(answer,/资料未覆盖/);assert.match(answer,/收口原因/)
 assert.match(answer,/资料数据不一致：2025年营收.*尚未核实/)
})
