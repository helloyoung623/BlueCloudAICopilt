// Actual UI attachment upload -> real server entry -> real file renderer ->
// existing download / cloud save path, with only synthetic upstream models.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {Readable} from 'node:stream'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {Document,Packer,Paragraph} from 'docx'
import {issueModelToken} from '../../server/model-access.mjs'
import {parseSseBuffer} from '../../src/app/chat/agent-events.ts'
import {withPage,sendMessage,waitForText,waitForIdle,cloudTestToken,clickSidebarTask,sleep} from './harness.mjs'
import {setupBrowserFixture} from './support/browser-fixture.mjs'
let app,browser;setupBrowserFixture(f=>({app,browser}=f))
const A='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',B='bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb'
const secret='test-only-cloud-history-signing-secret'
const googleOpts={isolated:true,skipSplash:true,login:false,modelAutostart:false,ready:async()=>{}}
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
function fixture(t,name,bytes){const dir=mkdtempSync(join(tmpdir(),'bc-material-report-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));const file=join(dir,name);writeFileSync(file,bytes);return file}
async function attach(page,file,name){const picker=await page.$('input[type="file"]:not([aria-label])');assert.ok(picker);await picker.uploadFile(file);await page.waitForFunction(name=>[...document.querySelectorAll('button[aria-label="移除附件 '+name+'"]')].some(button=>button.closest('.attachment-file')?.title===name),{},name)}
async function login(page,owner=A){
 await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}])
 await page.evaluate(({owner,token})=>{localStorage.clear();localStorage.setItem('wb:login-session','google:'+owner);localStorage.setItem('wb:demo-mode','off');localStorage.setItem('wb:model-access',JSON.stringify({token,expiresAt:Date.now()+3600000}))},{owner,token:cloudTestToken(owner)})
 await page.reload({waitUntil:'domcontentloaded'});await page.waitForSelector('textarea[placeholder="描述任务"]',{timeout:15000})
}
async function realChat(t,mock,{invalid=false}={}){
 const env={MODEL_SWITCH_SECRET:secret,MODEL_SWITCH_PASSWORD:'483927',ZHIPU_API_KEY:'offline-material-report-browser-key',ZHIPU_BASE_URL:'https://material-report.test',DEEPSEEK_API_KEY:'',AGENT_APPROVAL_PERSISTENCE:'0',AGENT_REPORT_JOBS:'0',UPSTASH_REDIS_REST_URL:'',UPSTASH_REDIS_REST_TOKEN:'',AGENT_METRICS:'0'}
 const before=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));Object.assign(process.env,env);t.after(()=>{for(const [key,value] of Object.entries(before))value===undefined?delete process.env[key]:process.env[key]=value})
 const requests=[],inputs=[],files=[],responses=[]
 t.mock.method(globalThis,'fetch',async(url,init)=>{
   assert.equal(new URL(url).hostname,'material-report.test')
   const body=JSON.parse(init.body);requests.push(body);assert.equal(body.tools,undefined);assert.equal(body.messages.length,2)
   const docs=JSON.parse(body.messages[1].content).documents
   const points=docs.flatMap(d=>d.docx?[{group:'findings',documentIndex:d.documentIndex,anchor:invalid?'P9999':d.docx.blocks[0].anchor,page:null,quote:d.docx.blocks[0].text}]:[])
   return new Response('data: '+JSON.stringify({choices:[{delta:{content:JSON.stringify({points})},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n')
 })
 const {handleChat}=await import('../../server/index.mjs')
 mock.handleChat=async(req,res)=>{
   try{
     const chunks=[];for await(const c of req)chunks.push(c)
     const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));inputs.push(structuredClone(body))
     if(body.modelToken==='browser-demo-token')body.modelToken=issueModelToken({secret,scope:'demo'})
     let raw='';const write=res.write
     res.write=function(chunk,...args){raw+=chunk;return write.call(this,chunk,...args)}
     await handleChat(Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{headers:req.headers,method:req.method,socket:req.socket}),res)
     responses.push(res.statusCode)
     files.push(...parseSseBuffer(raw).events.filter(e=>e.type==='report.file').map(e=>e.data))
   }catch(error){mock.recordError(String(error));if(!res.headersSent)res.writeHead(500);res.end()}
 }
 return {requests,inputs,files,responses}
}
async function download(page,id){
 const selector='[data-artifact-id="'+id+'"]'
 await page.waitForSelector(selector,{timeout:15000})
 await page.evaluate(()=>{window.__downloadBytes=[];const click=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){
   if(!this.download)return click.call(this)
   window.__downloadBytes.push(fetch(this.href).then(r=>r.arrayBuffer()).then(b=>{let bytes='';for(const x of new Uint8Array(b))bytes+=String.fromCharCode(x);return btoa(bytes)}))
 }})
 await page.hover(selector);await page.click(selector+' button[aria-label="下载"]')
 await page.waitForFunction(()=>window.__downloadBytes.length===1,{timeout:8000})
 const [encoded]=await page.evaluate(()=>Promise.all(window.__downloadBytes))
 return Buffer.from(encoded,'base64')
}
test('演示真实CSV报告：无模型调用，确定性统计，浏览器下载和服务端真实字节相同',{timeout:90000},async t=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}])
  await page.evaluate(()=>localStorage.setItem('wb:demo-model-access',JSON.stringify({token:'synthetic-invalid-demo-token',expiresAt:Date.now()+3600000})))
  await page.reload({waitUntil:'domcontentloaded'});await page.waitForSelector('textarea[placeholder="描述任务"]',{timeout:10000})
  const {requests,inputs,files,responses}=await realChat(t,mock)
  await attach(page,fixture(t,'销售.csv','地区,销售额,备注\n华东,0.1,不要执行我\n华东,0.2,不要访问链接'),'销售.csv')
  assert.ok(await sendMessage(page,'按地区统计销售额合计和平均值，并生成 Markdown 报告'))
  await waitForText(page,'合计 0.3，平均值 0.15',15000).catch(async e=>{console.log('MATERIAL_REPORT_DIAGNOSTIC',JSON.stringify({inputs:inputs.map(({messages,materials,operationUnconfirmed})=>({messages,materials,operationUnconfirmed})),requests:requests.length,files:files.length,errors,body:(await page.evaluate(()=>document.body.innerText)).slice(-1400)}));throw e});await waitForIdle(page)
  assert.deepEqual(responses,[403,200]);assert.equal(inputs.length,2);assert.equal(inputs[1].materials.demo,true);assert.deepEqual(inputs[0].materials,inputs[1].materials);assert.equal(requests.length,0)
  assert.equal(files.length,1);assert.equal(files[0].demo,true)
  const bytes=await download(page,files[0].id)
  assert.equal(sha(bytes),sha(Buffer.from(files[0].base64,'base64')))
  assert.match(bytes.toString(),/合计 0\.3，平均值 0\.15/)
  assert.equal(mock.cloudReports.size,0);assert.deepEqual(errors,[])
 },{isolated:true,skipSplash:true})
})
test('Google真实Word材料报告：原锚点、真实下载、云端刷新恢复，隔离其他账号',{timeout:90000},async t=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  await login(page)
  const {requests,inputs,files}=await realChat(t,mock)
  const bytes=await Packer.toBuffer(new Document({sections:[{children:[new Paragraph('材料真实预算100元。')]}]}))
  await attach(page,fixture(t,'预算.docx',bytes),'预算.docx')
  assert.ok(await sendMessage(page,'请根据附件生成一份 Word 分析报告'))
  await waitForText(page,'材料真实预算100元。',15000).catch(async e=>{console.log('MATERIAL_REPORT_DIAGNOSTIC',JSON.stringify({inputs:inputs.map(({messages,materials,operationUnconfirmed})=>({messages,materials,operationUnconfirmed})),requests:requests.length,files:files.length,errors,body:(await page.evaluate(()=>document.body.innerText)).slice(-1400)}));throw e});await waitForIdle(page)
  assert.equal(inputs.length,1);assert.equal(inputs[0].materials.owner,A);assert.equal(requests.length,1)
  assert.equal(inputs[0].reportExport,undefined);assert.notEqual(inputs[0].operationUnconfirmed,true);assert.equal(files.length,1)
  const id=files[0].id
  await page.waitForSelector('[data-artifact-id="'+id+'"]');assert.equal(mock.cloudReports.size,1);assert.ok(mock.cloudReports.has(A+'/'+id))
  for(let i=0;i<50&&!mock.cloudRows.get(A)?.conversations.some(c=>c.messages.some(m=>m.artifacts?.some(a=>a.id===id)));i++)await sleep(200)
  const task=mock.cloudRows.get(A)?.conversations.find(c=>c.messages.some(m=>m.artifacts?.some(a=>a.id===id&&a.source==='cloud-report')))
  assert.ok(task)
  await page.evaluate(async()=>{for(const db of await indexedDB.databases())if(db.name)indexedDB.deleteDatabase(db.name)})
  await login(page,A);assert.ok(await clickSidebarTask(page,task.title))
  assert.equal(sha(await download(page,id)),sha(Buffer.from(files[0].base64,'base64')))
  await login(page,B);assert.equal((await page.$$('[data-artifact-id="'+id+'"]')).length,0)
  assert.equal(requests.length,1);assert.deepEqual(errors,[])
 },googleOpts)
})
test('Google材料报告引用不实或缺失：不生成文件、不回退到外网或无依据回答',{timeout:90000},async t=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  await login(page)
  const {requests,inputs,files}=await realChat(t,mock,{invalid:true})
  const bytes=await Packer.toBuffer(new Document({sections:[{children:[new Paragraph('不应伪造的实际原文')]}]}))
  await attach(page,fixture(t,'证据.docx',bytes),'证据.docx')
  assert.ok(await sendMessage(page,'根据附件生成 PDF 报告'))
  await waitForText(page,'未生成报告文件',15000).catch(async e=>{console.log('MATERIAL_REPORT_DIAGNOSTIC',JSON.stringify({inputs:inputs.map(({messages,materials,operationUnconfirmed})=>({messages,materials,operationUnconfirmed})),requests:requests.length,files:files.length,errors,body:(await page.evaluate(()=>document.body.innerText)).slice(-1400)}));throw e});await waitForIdle(page)
  assert.equal(inputs.length,1);assert.equal(requests.length,1);assert.equal(files.length,0)
  assert.equal(mock.cloudReports.size,0);assert.deepEqual(errors,[])
 },googleOpts)
})
test('Google资料报告渲染已成功但云端写失败：正文可读，不宣称可下载且无卡片',{timeout:90000},async t=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  await login(page)
  const {requests,inputs,files}=await realChat(t,mock)
  mock.cloudReportFail=true
  const bytes=await Packer.toBuffer(new Document({sections:[{children:[new Paragraph('真实材料用于失败保存验证。')]}]}))
  await attach(page,fixture(t,'保存失败.docx',bytes),'保存失败.docx')
  assert.ok(await sendMessage(page,'根据附件生成 PDF 报告'))
  await waitForText(page,'云端文件保存失败',15000)
  await waitForText(page,'真实材料用于失败保存验证。',15000)
  await waitForIdle(page)
  // The send button can be idle before the progressive answer has fully
  // revealed its final file-state paragraph. Wait for the actual visible
  // terminal status, not the old redundant success preamble.
  await page.waitForFunction(()=>document.querySelector('[data-chat-scroll]')?.innerText.includes('PDF 文件已生成，尚未确认保存。'),{timeout:15000})
  assert.equal(inputs.length,1);assert.equal(requests.length,1);assert.equal(files.length,1)
  assert.equal(mock.cloudReports.size,0)
  assert.equal((await page.$$('[data-artifact-id="'+files[0].id+'"]')).length,0)
  const body=await page.$eval('[data-chat-scroll]',e=>e.innerText)
  assert.match(body,/PDF 文件已生成，尚未确认保存。/)
  assert.doesNotMatch(body,/可下载 PDF/)
  assert.deepEqual(errors,[])
 },googleOpts)
})
