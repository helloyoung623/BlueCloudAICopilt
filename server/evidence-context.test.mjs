import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { syncBuiltinESMExports } from 'node:module'
import dns from 'node:dns/promises'
import https from 'node:https'
import { archivePublicText, recoverArchivedEvidence, publicToolProjection, relevantPassages, restorePublicText, fitEvidenceSources } from './evidence-context.mjs'
import { modelContext, MODEL_LIMIT } from './turn-context.mjs'

const urls=Array.from({length:10},(_,i)=>'https://fixture'+i+'.research-source.org/article')
const exact=i=>'关键验证字段ALPHA：第'+i+'篇资料确认项目进度。'
const body=i=>'普通背景资料。'.repeat(6500)+'\n'+exact(i)+'\n尾部记录。'
const query='请深度研究十篇网页中的关键验证字段ALPHA，并分别列出来源。'
const response=html=>Object.assign(Readable.from([Buffer.from(html)]),{statusCode:200,headers:{'content-type':'text/html; charset=utf-8'}})

test('摘录保留相关原句及精确偏移；完整压缩回执可恢复，指纹损坏/跨来源/失败均拒绝',()=>{
  const original=body(0),selected=relevantPassages(original,query,2000)
  assert.ok(selected.text.includes(exact(0)))
  assert.ok(selected.text.length<=2000)
  assert.equal(selected.text,selected.ranges.map(([a,b])=>original.slice(a,b)).join('\n…\n'))
  const archive=archivePublicText(original)
  assert.equal(restorePublicText(archive),original)
  assert.equal(restorePublicText({...archive,sha256:'wrong'}),null)
  const receipt={name:'read_url',ok:true,output:{url:urls[0],archive}}
  assert.equal(recoverArchivedEvidence([receipt],{url:urls[0],sha256:archive.sha256}),original)
  assert.equal(recoverArchivedEvidence([receipt],{url:urls[1],sha256:archive.sha256}),null)
  assert.equal(recoverArchivedEvidence([{...receipt,ok:false}],{url:urls[0],sha256:archive.sha256}),null)
})

test('十篇真实读取的长网页模型投影不过96k，完整回执按任务证据ID恢复，不改变原始消息和调用配对',async()=>{
  const {readPage}=await import('./web-reader.mjs')
  const question={role:'user',content:query+' 禁止删除；严格保留原始要求。'}
  const system={role:'system',content:'权限必须以本轮申请为准。'}
  const calls=[],receipts=[],messages=[system,question]
  const sources=[]
  for(const [i,url] of urls.entries()){
    const page=await readPage(url,{question:query,retainText:true,maxChars:18000,transport:async()=>response('<article>'+body(i)+'</article>')})
    assert.ok(page.text.includes(exact(i)),i)
    const output={...page,sources:[{url,title:'公开资料'+i,kind:'web'}]}
    const id='page-'+i
    receipts.push({name:'read_url',ok:true,callId:id,output})
    sources.push({index:i+1,title:'公开资料'+i,url,body:page.text,archive:page.archive})
    calls.push({id,type:'function',function:{name:'read_url',arguments:JSON.stringify({url})}})
  }
  messages.push({role:'assistant',content:'',tool_calls:calls})
  for(const r of receipts)messages.push({role:'tool',tool_call_id:r.callId,content:JSON.stringify(publicToolProjection(r.output))})
  // Non-read result and explicit failure cannot be trimmed.
  const tail=[{role:'assistant',content:'',tool_calls:[{id:'deny',type:'function',function:{name:'debug_delete_note',arguments:'{"noteId":"sentinel"}'}}]},
    {role:'tool',tool_call_id:'deny',content:JSON.stringify({rejected:true,message:'用户拒绝了这个操作。不要重试。'})}]
  messages.push(...tail)
  const snapshot=JSON.stringify(messages),raw=JSON.stringify({messages}).length
  assert.ok(raw>MODEL_LIMIT,raw)
  const projected=modelContext(messages,undefined,0,undefined,query)
  assert.ok(JSON.stringify({messages:projected}).length<=MODEL_LIMIT)
  assert.equal(JSON.stringify(messages),snapshot)
  assert.deepEqual(projected.slice(0,3),messages.slice(0,3))
  assert.deepEqual(projected.slice(-2),tail)
  for(const [i,r] of receipts.entries()){
    const item=projected.find(m=>m.tool_call_id===r.callId)
    assert.ok(item.content.includes(exact(i)),i)
    assert.equal(JSON.parse(item.content).url,urls[i])
    const full=recoverArchivedEvidence(receipts,{url:urls[i],sha256:r.output.archive.sha256})
    assert.ok(full?.includes('尾部记录。'))
    assert.ok(full.length>18000)
    assert.equal(restorePublicText(r.output.archive),full)
  }
  assert.doesNotMatch(JSON.stringify(projected),/gzip-base64/)
  const fitted=fitEvidenceSources(sources,query,48000)
  assert.ok(JSON.stringify(fitted).length<=48000)
  for(const [i,s] of fitted.entries())assert.ok(s.body.includes(exact(i)))
  assert.doesNotMatch(JSON.stringify(fitted),/gzip-base64/)
})

test('后台长任务十篇原文跨独立检查点序列化可按证据ID恢复，报告模型不携带档案',async()=>{
  const {advanceResearch}=await import('./durable-research.mjs')
  const {readPage}=await import('./web-reader.mjs')
  const sources=urls.map((url,i)=>({url,title:'公开资料'+i,snippet:'关键验证字段ALPHA',query:'关键验证字段'}))
  let payload={type:'public-research-v1',question:query,conversationId:1,runId:2,modelIds:['zhipu'],
    queries:['关键验证字段'],subjects:['关键验证字段'],facets:[],focus:[],maxSearches:1,maxReads:10,receipts:[{kind:'search',query:'关键验证字段',ok:true,count:10}],sources,stage:'read',formats:['md']}
  for(let i=0;i<10;i++){
    const result=await advanceResearch({payload,attempts:1},{reader:(url,options)=>readPage(url,{...options,transport:async()=>response('<article>'+body(urls.indexOf(url))+'</article>')})})
    payload=JSON.parse(JSON.stringify(result.payload))
    const r=payload.receipts.at(-1)
    assert.equal(r.fullRetained,true)
    const doc=recoverArchivedEvidence(payload.sources,{url:r.url,sha256:r.evidence.sha256})
    assert.ok(doc.includes(exact(i)))
    assert.ok(doc.length>18000)
    assert.ok(Buffer.byteLength(JSON.stringify(payload))<=240*1024)
  }
  assert.equal(payload.stage,'synthesize')
  const {buildReportPrompt}=await import('./report-build.mjs')
  const before=JSON.stringify(payload)
  const next=await advanceResearch({payload,attempts:1},{answer:async(q,sources)=>{
    const prompt=buildReportPrompt({question:q,sources})
    assert.ok(JSON.stringify({messages:prompt}).length<=MODEL_LIMIT)
    assert.doesNotMatch(JSON.stringify(prompt),/gzip-base64/)
    for(const [i,source] of sources.entries()){
      assert.ok(JSON.stringify(prompt).includes(exact(i)))
      assert.ok(recoverArchivedEvidence(sources,{url:source.url,sha256:source.archive.sha256}).length>18000)
    }
    return JSON.stringify({title:'研究报告',summary:'公开资料包含关键验证字段ALPHA。',sections:[{heading:'关键验证字段',points:[{text:'公开资料包含关键验证字段ALPHA。',sources:[1,2,3,4,5,6,7,8,9,10]}]}]})
  }})
  assert.equal(JSON.stringify(payload),before)
  assert.equal(next.progress.stage,'export')
  assert.equal(next.payload.sources.length,10)
  assert.doesNotMatch(JSON.stringify(next.payload),/gzip-base64/)
  const controller=new AbortController();controller.abort()
  await assert.rejects(advanceResearch({payload:{...payload,stage:'read'},attempts:1},{signal:controller.signal,reader:async()=>assert.fail('cancelled read must not begin')}))
})

test('真实聊天入口阅读十篇长网页并完成正文，真实读取与模型入参均离线可控',async t=>{
  const oldLookup=dns.lookup,oldGet=https.get,oldFetch=globalThis.fetch
  const requests=[],read=[]
  const env={MODEL_SWITCH_SECRET:'isolated-context-test-secret-0123456789',MODEL_SWITCH_PASSWORD:'483927',
    ZHIPU_API_KEY:'offline-context-test-no-real-key',ZHIPU_BASE_URL:'https://model-fixture.test',
    DEEPSEEK_API_KEY:'',BRAVE_SEARCH_API_KEY:'',AGENT_APPROVAL_PERSISTENCE:'0',AGENT_REPORT_JOBS:'0',AGENT_LONG_RESEARCH:'0',
    UPSTASH_REDIS_REST_URL:'',UPSTASH_REDIS_REST_TOKEN:'',AGENT_METRICS:'0'}
  const oldEnv=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]))
  Object.assign(process.env,env)
  dns.lookup=async host=>{assert.ok(urls.some(url=>new URL(url).hostname===host));return {address:'8.8.8.8',family:4}}
  https.get=(url,opts,cb)=>{
    assert.ok(urls.includes(url.href));read.push(url.href)
    assert.equal(typeof opts.lookup,'function')
    const event=new EventEmitter()
    queueMicrotask(()=>cb(response('<article>'+body(urls.indexOf(url.href))+'</article>')))
    return event
  }
  syncBuiltinESMExports()
  globalThis.fetch=async(url,init)=>{
    assert.equal(new URL(url).hostname,'model-fixture.test')
    const payload=JSON.parse(init.body);requests.push(payload)
    assert.ok(JSON.stringify({messages:payload.messages,tools:payload.tools}).length<=MODEL_LIMIT)
    assert.doesNotMatch(JSON.stringify(payload.messages),/gzip-base64/)
    if(!payload.stream)return Response.json({choices:[{message:{content:'{"questions":[]}'}}]})
    const toolMessages=payload.messages.filter(m=>m.role==='tool')
    if(toolMessages.length){
      for(const [i,link] of urls.entries())assert.ok(toolMessages.some(m=>m.content.includes(link)&&m.content.includes(exact(i))),i)
    }
    return new Response('data: '+JSON.stringify({choices:[{delta:{content:'<p>十篇公开资料中均包含关键验证字段ALPHA。</p>'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n')
  }
  try{
    // Import after installing the transport fixture so native Node named
    // imports and actual server entry use the same offline transport.
    const {handleChat}=await import('./index.mjs')
    const {issueModelToken}=await import('./model-access.mjs')
    const modelToken=issueModelToken({secret:env.MODEL_SWITCH_SECRET,userId:randomUUID()})
    const content=query+' 阅读以下公开链接：'+urls.join(' ')
    const req=Object.assign(Readable.from([Buffer.from(JSON.stringify({modelToken,model:'zhipu',messages:[{role:'user',content}]}))]),{method:'POST',headers:{},socket:{remoteAddress:'127.0.0.1'}})
    let raw=''
    const res=Object.assign(new EventEmitter(),{writeHead(code){this.statusCode=code},write(s){raw+=s;return true},end(){}})
    await handleChat(req,res)
    assert.equal(res.statusCode,200)
    assert.match(raw,/event: run.end/)
    assert.doesNotMatch(raw,/event: run.error/)
    assert.equal(new Set(read).size,10)
    assert.ok(requests.some(r=>r.messages.filter(m=>m.role==='tool').length===10),'actual model receives all ten evidence receipts')
    const end=raw.split('\n\n').filter(x=>x.startsWith('event: run.end')).map(x=>JSON.parse(x.split('\ndata: ')[1])).at(-1)
    assert.equal(end.sources.length,10)
    assert.ok(end.text.includes('关键验证字段ALPHA'))
  }finally{
    dns.lookup=oldLookup;https.get=oldGet;globalThis.fetch=oldFetch;syncBuiltinESMExports()
    for(const [key,value] of Object.entries(oldEnv)){if(value===undefined)delete process.env[key];else process.env[key]=value}
  }
})

test('无法保留的高熵正文明确标记，用户/权限和未配对的工具不可为了容量被删除',async()=>{
  const {randomBytes}=await import('node:crypto')
  const {readPage}=await import('./web-reader.mjs')
  const full=randomBytes(160000).toString('hex')
  const page=await readPage(urls[0],{retainText:true,question:'无匹配关键字',transport:async()=>response(full)})
  assert.equal(page.fullTextRetained,false)
  assert.equal(page.archive,undefined)
  assert.equal(page.truncated,true)
  const exact=[{role:'system',content:'规则'}, {role:'user',content:'用户原话'+ '字'.repeat(94000)},
    {role:'tool',tool_call_id:'unknown',content:JSON.stringify({url:urls[0],text:'字'.repeat(20000),sources:[{url:urls[0]}]})}]
  assert.throws(()=>modelContext(exact),{code:'CONTEXT_LIMIT'})
})

test('审查任务的独立模型不收到压缩档案，即使网页摘录很短',async()=>{
  const {reviewTasks}=await import('./task-plan.mjs')
  const archive=archivePublicText('真实公开页面短内容。关键验证字段ALPHA。')
  const state={input:{lastUserContent:'整理公开资料'},tasks:[{id:1,goal:'整理公开资料',status:'pending'}],
    toolLog:[{name:'read_url',ok:true,output:{url:urls[0],text:'短正文',archive}}]}
  let inspected=false
  await reviewTasks({isClosed:()=>false,taskJson:async messages=>{
    inspected=true
    assert.doesNotMatch(JSON.stringify(messages),/gzip-base64/)
    assert.equal(JSON.stringify(messages).includes(archive.data),false)
    assert.ok(JSON.stringify(messages).includes('短正文'))
    return '{"checks":[{"id":1,"done":true}]}'
  }},state,'<p>公开资料整理完成。</p>')
  assert.equal(inspected,true)
  assert.equal(recoverArchivedEvidence(state.toolLog,{url:urls[0],sha256:archive.sha256}),'真实公开页面短内容。关键验证字段ALPHA。')
})

test('含访问凭证的网页及跳转目标不额外保留完整档案',async()=>{
  const {readPage}=await import('./web-reader.mjs')
  const protectedPage=await readPage(urls[0]+'?access_token=fixture-only',{retainText:true,transport:async()=>response(body(0))})
  assert.equal(protectedPage.archive,undefined)
  assert.equal(protectedPage.fullTextRetained,false)
  const redirected=await readPage(urls[0],{retainText:true,transport:async target=>{
    if(!target.searchParams.size)return Object.assign(response(''),{statusCode:302,headers:{location:urls[1]+'?session=fixture-only'}})
    return response(body(1))
  }})
  assert.equal(redirected.archive,undefined)
  assert.equal(redirected.fullTextRetained,false)
})
