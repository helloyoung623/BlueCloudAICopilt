// Actual browser attachment flow -> authenticated HTTP -> restricted WASM
// runtime -> host table/Markdown bytes -> existing save/download pipeline.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {Readable} from 'node:stream'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {parseSseBuffer} from '../../src/app/chat/agent-events.ts'
import {withPage,waitForText,waitForIdle,cloudTestToken} from './harness.mjs'
import {setupBrowserFixture} from './support/browser-fixture.mjs'
let app,browser;setupBrowserFixture(f=>({app,browser}=f))
const owner='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'
const sha=b=>createHash('sha256').update(b).digest('hex')

for(const mode of ['saved','save-failed','answer-only'])test('自然多表任务真实计算与数据交付：'+mode,{timeout:90000},async t=>{
 const env={AGENT_DATA_TASK_LOCAL:'1',MODEL_SWITCH_SECRET:'test-only-cloud-history-signing-secret',MODEL_SWITCH_PASSWORD:'483927',
   ZHIPU_API_KEY:'offline-data-compute-browser-key',ZHIPU_BASE_URL:'https://data-compute.test',DEEPSEEK_API_KEY:'',
   AGENT_APPROVAL_PERSISTENCE:'0',AGENT_REPORT_JOBS:'0',AGENT_METRICS:'0',SUPABASE_URL:'https://data-task-history.test',SUPABASE_SERVER_SECRET_KEY:'sb_secret_synthetic_data_history',UPSTASH_REDIS_REST_URL:'',UPSTASH_REDIS_REST_TOKEN:''}
 const old=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env);t.after(()=>{for(const [k,v] of Object.entries(old))v===undefined?delete process.env[k]:process.env[k]=v})
 const requests=[],inputs=[],files=[],historyReads=[];let cloudRows
 t.mock.method(globalThis,'fetch',async(url,init)=>{
   const parsed=new URL(url)
   if(parsed.hostname==='data-task-history.test'){
     assert.equal(parsed.pathname,'/rest/v1/bluecloud_conversations')
     assert.equal(parsed.searchParams.get('owner_id'),'eq.'+owner)
     const convId=Number(parsed.searchParams.get('conversation_id')?.slice(3))
     const stored=cloudRows?.get(owner)?.conversations.find(c=>c.id===convId)
     historyReads.push(convId)
     return Response.json(stored?{payload:stored}:null)
   }
   assert.equal(parsed.hostname,'data-compute.test')
   const req=JSON.parse(init.body);requests.push(req)
   assert.deepEqual(req.tools?.map(x=>x.function.name),['data_compute'])
   assert.doesNotMatch(JSON.stringify(req.messages),/LOCAL_PRIVATE_ROW|LOCAL_PRIVATE_FILENAME|K1|K2/)
   const code=`const a=new Map(inputs[0].rows.map(r=>[r[0],Number(r[1])])); const b=new Map(inputs[1].rows.map(r=>[r[0],Number(r[1])])); return {tables:[{headers:['编号','合计'],rows:[...a.keys()].filter(k=>b.has(k)).map(k=>[k,a.get(k)+b.get(k)])}]}`
   const delta={tool_calls:[{index:0,id:'browser-data-1',type:'function',function:{name:'data_compute',arguments:JSON.stringify({code,inputIds:['d1','d2']})}}]}
   return new Response('data: '+JSON.stringify({choices:[{delta,finish_reason:'tool_calls'}]})+'\n\ndata: [DONE]\n\n')
 })
 const {handleChat}=await import('../../server/index.mjs')
 const dir=mkdtempSync(join(tmpdir(),'bc-data-compute-browser-'));t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const names=['LOCAL_PRIVATE_FILENAME-a.csv','LOCAL_PRIVATE_FILENAME-b.csv']
 const paths=names.map(name=>join(dir,name))
 writeFileSync(paths[0],'编号,金额,备注\nK1,2,LOCAL_PRIVATE_ROW\nK1,2,LOCAL_PRIVATE_ROW\nK2,7,LOCAL_PRIVATE_ROW')
 writeFileSync(paths[1],'编号,金额,备注\nK1,3,LOCAL_PRIVATE_ROW')
 await withPage(browser,app,async({page,mock,errors})=>{
   cloudRows=mock.cloudRows
   if(mode==='save-failed')mock.cloudReportFail=true
   await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}])
   await page.evaluate(({owner,token})=>{localStorage.clear();localStorage.setItem('wb:login-session','google:'+owner);localStorage.setItem('wb:demo-mode','off');localStorage.setItem('wb:model-access',JSON.stringify({token,expiresAt:Date.now()+3600000}))},{owner,token:cloudTestToken(owner)})
   await page.reload({waitUntil:'domcontentloaded'});await page.waitForSelector('textarea[placeholder="描述任务"]',{timeout:15000})
   mock.handleChat=async(req,res)=>{
     try {
       const chunks=[];for await(const chunk of req)chunks.push(chunk)
       const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));inputs.push(structuredClone(body))
       let raw='';const write=res.write;res.write=function(chunk,...args){raw+=chunk;return write.call(this,chunk,...args)}
       await handleChat(Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{headers:req.headers,method:req.method,socket:req.socket}),res)
       files.push(...parseSseBuffer(raw).events.filter(e=>e.type==='report.file').map(e=>e.data))
     }catch(error){mock.recordError(String(error));if(!res.headersSent)res.writeHead(500);res.end()}
   }
   const picker=await page.$('input[type="file"]:not([aria-label])');assert.ok(picker)
   await picker.uploadFile(...paths)
   for(const name of names)await page.waitForFunction(name=>!!document.querySelector('button[aria-label="移除附件 '+name+'"]'),{timeout:15000},name)
   await page.click('textarea[placeholder="描述任务"]')
   await page.keyboard.type(mode==='answer-only'?'把这两份数据按编号去重关联并统计，生成可读汇总':'把这两份数据按编号去重关联并统计，输出 Markdown 报告')
   // Two uploads can both display attachment chips before both are ready.
   // Use the real enabled send control, never programmatically bypass it.
   await page.waitForFunction(()=>[...document.querySelectorAll('button[aria-label="发送消息"]')].some(b=>!!b.offsetParent&&!b.disabled),{timeout:15000})
   await page.evaluate(()=>[...document.querySelectorAll('button[aria-label="发送消息"]')].find(b=>!!b.offsetParent&&!b.disabled)?.click())
   await page.waitForFunction(()=>[...document.querySelectorAll('[data-chat-scroll] table')].some(table=>table.innerText.includes('K1')&&table.innerText.includes('5')),{timeout:20000}).catch(async error=>{console.log('DATA_BROWSER_DIAGNOSTIC',JSON.stringify({inputs:inputs.map(b=>({materials:b.materials?.entries?.map(d=>({name:d.name,textLength:d.text?.length,error:d.error})),turnContext:b.turnContext,reportExport:b.reportExport,dataTaskExport:b.dataTaskExport,runId:b.runId,operationUnconfirmed:b.operationUnconfirmed})),requests:requests.map(b=>({tools:b.tools?.map(x=>x.function.name),messages:b.messages?.map(m=>({role:m.role,contentLength:m.content?.length}))})),files:files.length,errors,body:(await page.evaluate(()=>document.body.innerText)).slice(-1600)}));throw error})
   await waitForIdle(page)
   if(mode==='answer-only'){
     await waitForText(page,'以上为本轮受限程序实际返回的数据结果',15000)
     assert.equal(files.length,0);assert.equal(historyReads.length,0)
     assert.ok(inputs[0].dataTaskOperation?.operationId);assert.equal(inputs[0].dataTaskExport,undefined)
     assert.equal(inputs[0].reportExport,undefined);assert.equal(requests.length,1)
     assert.equal(await page.$('[data-artifact-id]'),null);assert.deepEqual(errors,[])
     return
   }
   if(mode==='save-failed'){
     await waitForText(page,'云端文件保存失败',15000)
     await page.waitForFunction(()=>document.querySelector('[data-chat-scroll]')?.innerText.includes('Markdown 文件已生成，尚未确认保存。'),{timeout:15000})
     assert.equal(files.length,1);assert.equal(historyReads.length,3);assert.equal(mock.cloudReports.size,0) // render + both existing HTTP retry attempts
     assert.equal(await page.$('[data-artifact-id]'),null)
     assert.doesNotMatch(await page.$eval('[data-chat-scroll]',e=>e.innerText),/可下载 Markdown/)
     assert.deepEqual(errors,[]);return
   }
   await page.waitForFunction(()=>!!document.querySelector('[data-artifact-id]'),{timeout:15000}).catch(async error=>{
     console.log('DATA_ARTIFACT_DIAGNOSTIC',JSON.stringify({historyReads,files:files.length,inputs:inputs.map(b=>({dataTaskExport:b.dataTaskExport,reportExport:b.reportExport,runId:b.runId})),
       stored:cloudRows?.get(owner)?.conversations.map(c=>({id:c.id,projectId:c.projectId,users:c.messages.filter(m=>m.role==='user').map(m=>({operationId:m.operationId,contextScope:m.contextScope,sendState:m.sendState,text:m.text}))})),
       body:(await page.evaluate(()=>document.body.innerText)).slice(-1000),errors}));throw error})

   assert.equal(files.length,1)
   assert.equal(files[0].id[14],'8');assert.ok(files[0].dataTaskReceipt)
   assert.equal(inputs.length,1);assert.equal(requests.length,1);assert.equal(historyReads.length,2)
   assert.ok(inputs[0].dataTaskExport?.operationId);assert.deepEqual(inputs[0].dataTaskOperation,inputs[0].dataTaskExport);assert.equal(inputs[0].reportExport,undefined)
   const id=files[0].id,selector='[data-artifact-id="'+id+'"]'
   await page.waitForSelector(selector,{timeout:15000})
   assert.ok(mock.cloudReports.has(owner+'/'+id))
   await page.evaluate(()=>{window.__downloadBytes=[];const click=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){
      if(!this.download)return click.call(this)
      window.__downloadBytes.push(fetch(this.href).then(r=>r.arrayBuffer()).then(b=>{let bytes='';for(const x of new Uint8Array(b))bytes+=String.fromCharCode(x);return btoa(bytes)}))
   }})
   await page.hover(selector);await page.click(selector+' button[aria-label="下载"]')
   await page.waitForFunction(()=>window.__downloadBytes.length===1,{timeout:8000})
   const [encoded]=await page.evaluate(()=>Promise.all(window.__downloadBytes)),bytes=Buffer.from(encoded,'base64')
   assert.equal(sha(bytes),sha(Buffer.from(files[0].base64,'base64')))
   assert.match(bytes.toString(),/\| K1 \| 5 \|/)
   assert.doesNotMatch(bytes.toString(),/K2|LOCAL_PRIVATE_ROW/)
   assert.deepEqual(errors,[])
 },{isolated:true,skipSplash:true,login:false,modelAutostart:false,ready:async()=>{}})
})
