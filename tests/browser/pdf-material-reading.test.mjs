import assert from 'node:assert/strict'
import {test} from 'node:test'
import {Readable} from 'node:stream'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID,createHash} from 'node:crypto'
import PDFDocument from 'pdfkit'
import {issueModelToken} from '../../server/model-access.mjs'
import {withPage,sendMessage,waitForText,waitForIdle,clickAria,clickText,cloudTestToken,sleep,switchFixtureMode} from './harness.mjs'
import {setupBrowserFixture} from './support/browser-fixture.mjs'
let app,browser;setupBrowserFixture(f=>({app,browser}=f))
const A='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa', B='bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb'
const secret='test-only-cloud-history-signing-secret'
const googleOpts={isolated:true,skipSplash:true,login:false,modelAutostart:false,ready:async()=>{}}
const demoOpts={isolated:true,skipSplash:true}
async function pdf(pages,options={}){
 const doc=new PDFDocument({autoFirstPage:false,...options}),chunks=[]
 const done=new Promise((ok,fail)=>{doc.on('data',c=>chunks.push(c));doc.on('end',()=>ok(Buffer.concat(chunks)));doc.on('error',fail)})
 for(const body of pages){doc.addPage();if(typeof body==='function')body(doc);else if(body)doc.text(body)}doc.end();return done
}
function fixtures(t){const dir=mkdtempSync(join(tmpdir(),'bc-pdf-reading-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return(name,bytes)=>{const file=join(dir,name);writeFileSync(file,bytes);return file}}
async function login(page,owner=A){
 await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);await page.evaluate(({owner,token})=>{localStorage.clear();localStorage.setItem('wb:login-session','google:'+owner);localStorage.setItem('wb:demo-mode','off');localStorage.setItem('wb:model-access',JSON.stringify({token,expiresAt:Date.now()+3600000}))},{owner,token:cloudTestToken(owner)});await page.reload({waitUntil:'domcontentloaded'});await page.waitForSelector('textarea[placeholder="描述任务"]',{timeout:15000})
}
async function forceExistingDemo403(page){
 await page.evaluate(()=>localStorage.setItem('wb:demo-model-access',JSON.stringify({token:'synthetic-invalid-demo-token',expiresAt:Date.now()+3600000})))
 await page.reload({waitUntil:'domcontentloaded'});await page.waitForSelector('textarea[placeholder="描述任务"]',{timeout:10000})
}
async function realChat(t,mock,{invalidQuote=false,plainText=false}={}){
 const env={MODEL_SWITCH_SECRET:secret,MODEL_SWITCH_PASSWORD:'483927',ZHIPU_API_KEY:'offline-pdf-material-test-key',ZHIPU_BASE_URL:'https://zhipu.test',DEEPSEEK_API_KEY:'',AGENT_APPROVAL_PERSISTENCE:'0',UPSTASH_REDIS_REST_URL:'',UPSTASH_REDIS_REST_TOKEN:'',AGENT_METRICS:'0'}
 const before=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));Object.assign(process.env,env);t.after(()=>{for(const [key,value] of Object.entries(before))value===undefined?delete process.env[key]:process.env[key]=value})
 const requests=[],input=[],responses=[]
 t.mock.method(globalThis,'fetch',async(url,init)=>{
   assert.equal(new URL(url).hostname,'zhipu.test','no live network or model');const body=JSON.parse(init.body);requests.push(body);assert.equal(body.tools,undefined);assert.equal(body.messages.length,2)
   const docs=JSON.parse(body.messages[1].content).documents;
   if(plainText){assert.deepEqual(docs,[{name:'旧格式.txt',source:'attachment',text:'Original TXT evidence'}]);return new Response('data: '+JSON.stringify({choices:[{delta:{content:'旧TXT正常回答'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n')}
   assert.ok(docs.some(d=>d.pdf));const evidence=docs.map(d=>d.pdf?{documentIndex:d.documentIndex,page:d.pdf.pages.findLast(p=>p.status==='text').page,quote:d.pdf.pages.findLast(p=>p.status==='text').text}:{documentIndex:d.documentIndex,page:null,quote:d.text})
   if(invalidQuote)evidence[0].page=99
   const delta={content:JSON.stringify({answer:invalidQuote?'UNVERIFIED ANALYSIS MUST NOT APPEAR':'合成分析结果',evidence})}
   return new Response('data: '+JSON.stringify({choices:[{delta,finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n')
 })
 const {handleChat}=await import('../../server/index.mjs')
 mock.handleChat=async(req,res)=>{try{const chunks=[];for await(const c of req)chunks.push(c);const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));input.push(structuredClone(body));if(body.modelToken==='browser-demo-token')body.modelToken=issueModelToken({secret,scope:'demo'});await handleChat(Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{headers:req.headers,method:req.method,socket:req.socket}),res);responses.push(res.statusCode)}catch(error){mock.recordError(String(error));if(!res.headersSent)res.writeHead(500);res.end()}}
 return {requests,input,responses}
}
async function attach(page,files,names){const picker=await page.$('input[type="file"]:not([aria-label])');assert.ok(picker);await picker.uploadFile(...files);for(const name of names){await page.waitForFunction(name=>[...document.querySelectorAll('button[aria-label="移除附件 '+name+'"]')].some(button=>button.closest('.attachment-file')?.title===name),{},name)}}
function trackWorkers(page){const created=[],destroyed=[];page.on('workercreated',w=>{if(w.url().includes('pdf-material-worker'))created.push(w.url())});page.on('workerdestroyed',w=>{if(w.url().includes('pdf-material-worker'))destroyed.push(w.url())});return {created,destroyed}}

test('演示模式真实上传两份PDF：延迟且专用worker、中文物理页字面证据、无原PDF或Active内容上传',{timeout:90000},async t=>{
 await withPage(browser,app,async({page,mock,errors})=>{
   await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);await forceExistingDemo403(page);const worker=trackWorkers(page),{input,requests,responses}=await realChat(t,mock), file=fixtures(t)
   assert.equal(await page.evaluate(()=>performance.getEntriesByType('resource').some(r=>/pdf-material-worker|\/pdf-[\w-]+\.js/.test(r.name))),false)
   const before=await pdf([doc=>{doc.text('Monday base');doc.link(10,10,20,20,'https://never-read.invalid/link');doc.addNamedJavaScript('probe','globalThis.pdfProbeAction=true;');doc.file(Buffer.from('hidden attachment body'),{name:'hidden.txt'})},doc=>doc.font('server/assets/fonts/NotoSansSC-Regular.ttf').text('交付周一')])
   const after=await pdf(['Friday target',doc=>doc.font('server/assets/fonts/NotoSansSC-Regular.ttf').text('交付周五')])
   await attach(page,[file('前版.pdf',before),file('后版.pdf',after)],['前版.pdf','后版.pdf'])
   assert.equal(worker.created.length,0,'选择文件本身不读取PDF');assert.equal(input.length,0);assert.equal(requests.length,0);assert.ok(await sendMessage(page,'总结这两份附件'))
   await waitForText(page,'合成分析结果',15000);await waitForText(page,'物理第 2 页：',15000);await waitForIdle(page);await sleep(100)
   // The existing demo token refresh may reject the synthetic initial token
   // once (403), then resend the exact same already-read bytes. Verify that
   // real model execution and extraction remain once per operation/file.
   assert.equal(requests.length,1);assert.equal(input.length,2);assert.deepEqual(responses,[403,200]);
   assert.deepEqual(input[0].materials,input[1].materials);
   const entries=input.at(-1).materials.entries
   assert.deepEqual(entries.map(e=>[e.name,e.source,e.pdf.pageCount,e.pdf.coverage]),[['前版.pdf','attachment',2,'complete'],['后版.pdf','attachment',2,'complete']]);assert.equal(input[0].materials.demo,true);assert.equal(input[0].materials.owner,null)
   assert.match(entries[0].pdf.pages[1].text.replace(/\s/g,''),/交付周一/);assert.match(entries[1].pdf.pages[1].text.replace(/\s/g,''),/交付周五/)
   assert.doesNotMatch(JSON.stringify(input),/hidden attachment body|hidden\.txt|never-read|pdfProbeAction|base64/)
   assert.equal(worker.created.length,2);assert.equal(worker.destroyed.length,2);assert.equal(await page.evaluate(()=>globalThis.pdfProbeAction),undefined);assert.deepEqual(errors,[])
 },demoOpts)
})

test('Google真实上传混合PDF/TXT，扫描页、不允许加密、未核实引用不展示分析，真实材料不跨账号',{timeout:90000},async t=>{
 await withPage(browser,app,async({page,mock,errors})=>{
   await login(page);const {input,requests}=await realChat(t,mock,{invalidQuote:true}),file=fixtures(t)
   const mixed=await pdf(['First PDF evidence',doc=>doc.rect(10,10,30,30).fill('#123456'),'Third PDF evidence'])
   const encrypted=await pdf(['Secret must not be sent'],{ownerPassword:'fixture-only',permissions:{copying:false}})
   await attach(page,[file('部分.pdf',mixed),file('加密.pdf',encrypted),file('文字.txt','Plain evidence')],['部分.pdf','加密.pdf','文字.txt'])
   assert.ok(await sendMessage(page,'总结附件'))
   await waitForText(page,'暂无法确认其分析结果',15000);await waitForText(page,'物理页 2 无可读文字',15000);await waitForIdle(page)
   assert.equal(input.length,1);assert.equal(requests.length,1);assert.equal(input[0].materials.owner,A);assert.equal(input[0].materials.demo,false)
   const e=input[0].materials.entries;assert.equal(e[0].pdf.coverage,'partial');assert.deepEqual(e[0].pdf.pages.map(p=>[p.page,p.status]),[[1,'text'],[2,'no_text'],[3,'text']]);assert.equal(e[1].error,'pdf_encrypted');assert.equal(e[2].text,'Plain evidence')
   assert.doesNotMatch(JSON.stringify(input),/Secret must not be sent/);assert.doesNotMatch(await page.$eval('[data-chat-scroll]',el=>el.innerText),/UNVERIFIED ANALYSIS MUST NOT APPEAR/)
   await login(page,B);assert.equal(await page.evaluate(()=>document.body.innerText.includes('Third PDF evidence')),false);assert.deepEqual(errors,[])
 },googleOpts)
})

test('Google真实项目PDF仅下载已授权当前项目当前来源，保留原scope GET、物理页证据及相同名称的另一项目不混入',{timeout:90000},async t=>{
 await withPage(browser,app,async({page,mock,errors})=>{
   const bytes=await pdf([...Array.from({length:23},(_,i)=>doc=>{doc.addContent('%'+' '.repeat(3000));doc.text('Synthetic page '+(i+1));}),'Authorized project evidence'],{compress:false}),other=await pdf(['Unrelated project evidence'])
   assert.ok(bytes.length>65536)
   const id=randomUUID(),otherId=randomUUID(),projectId=7001,otherProject=7002,filename='方案.pdf',projectName='合成PDF项目'
   const metadata=(id,bytes)=>({id,name:filename,owner:'测试',status:'enabled',size:bytes.length,kind:'cloud',createdAt:Date.now()})
   const record=(p,name,id,bytes)=>({id:p,name,instruction:'',owner:'测试',files:{sources:[metadata(id,bytes)],artifacts:[]}})
   mock.cloudProjects.set(A,{revision:1,projects:[record(projectId,projectName,id,bytes),record(otherProject,'另一合成项目',otherId,other)]})
   mock.cloudProjectFiles.set(A+'/'+id,{id,projectId,bytes,mime:'application/pdf',digest:createHash('sha256').update(bytes).digest('hex')});mock.cloudProjectFiles.set(A+'/'+otherId,{id:otherId,projectId:otherProject,bytes:other,mime:'application/pdf',digest:createHash('sha256').update(other).digest('hex')})
   await login(page);const {input,requests}=await realChat(t,mock),downloads=[];page.on('request',r=>{const u=new URL(r.url());if(u.pathname==='/api/project-files'&&r.method()==='GET')downloads.push(Object.fromEntries(u.searchParams))})
   assert.ok(await clickText(page,'项目'));await waitForText(page,projectName,10000)
   assert.ok(await page.evaluate(name=>{const card=[...document.querySelectorAll('[role="button"]')].find(e=>!e.closest('[data-sidebar-drop-zone]')&&(e.textContent||'').includes(name));if(!card)return false;card.click();return true},projectName))
   const selector='textarea[placeholder="在“'+projectName+'”中开始对话"]';await page.waitForSelector(selector,{timeout:10000});assert.deepEqual(downloads,[]);assert.equal(requests.length,0);await page.type(selector,'请阅读项目资料“方案.pdf”');assert.ok(await clickAria(page,'发送消息'))
   await waitForText(page,'合成分析结果',15000);await waitForText(page,'Authorized project evidence',15000);await waitForIdle(page)
   assert.deepEqual(downloads,[{id,projectId:String(projectId),group:'sources'}]);assert.equal(input.length,1);assert.equal(requests.length,1)
   assert.equal(input[0].materials.owner,A);assert.equal(input[0].materials.entries[0].source,'project');assert.equal(input[0].materials.entries.length,1);assert.equal(input[0].materials.entries[0].pdf.pageCount,24);assert.equal(input[0].materials.entries[0].pdf.pages.at(-1).page,24)
   assert.doesNotMatch(JSON.stringify(input),/Unrelated project evidence/);assert.deepEqual(errors,[])
 },googleOpts)
})

test('真实附件 worker 已开始后暂停，旧解析结果不发送或回填',{timeout:90000},async t=>{
 await withPage(browser,app,async({page,mock,errors})=>{
   await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);const {input,requests}=await realChat(t,mock),file=fixtures(t),workers=trackWorkers(page)
   const busy=await pdf([doc=>{doc.fontSize(2);for(let i=0;i<3900;i++)doc.text('x',10+(i%2)*15,5+i*2,{lineBreak:false})}],{size:[200,10000],margin:0});assert.ok(busy.length<65536)
   await attach(page,[file('取消.pdf',busy)],['取消.pdf'])
   const stopped=new Promise((ok,fail)=>{page.once('workercreated',w=>{if(!w.url().includes('pdf-material-worker')){fail(Error('unexpected worker'));return}void w.evaluate(()=>['fetch','XMLHttpRequest','WebSocket'].every(name=>{const d=Object.getOwnPropertyDescriptor(globalThis,name);return d?.writable===false&&d?.configurable===false})).then(guarded=>{assert.equal(guarded,true,'dedicated worker network APIs are disabled');return clickAria(page,'暂停生成')}).then(ok,fail)})})
   assert.ok(await sendMessage(page,'总结附件'));assert.ok(await stopped);await waitForIdle(page);await sleep(350)
   assert.equal(workers.created.length,1);assert.equal(workers.destroyed.length,1);assert.equal(input.length,0);assert.equal(requests.length,0);
   await attach(page,[file('模式切换.pdf',busy)],['模式切换.pdf'])
   const switched=new Promise((ok,fail)=>{page.once('workercreated',w=>{if(!w.url().includes('pdf-material-worker')){fail(Error('unexpected worker'));return}void switchFixtureMode(page,false).then(ok,fail)})})
   assert.ok(await sendMessage(page,'总结附件'));await switched;await sleep(350)
   assert.equal(workers.created.length,2);assert.equal(workers.destroyed.length,2);assert.equal(input.length,0);assert.equal(requests.length,0);assert.deepEqual(errors,[])
 },demoOpts)
})


test('旧TXT演示模式现有403凭证刷新：两HTTP同一材料、一次真实模型、完全不加载PDF worker',{timeout:90000},async t=>{
 await withPage(browser,app,async({page,mock,errors})=>{
   await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);await forceExistingDemo403(page);const worker=trackWorkers(page),{input,requests,responses}=await realChat(t,mock,{plainText:true}),file=fixtures(t)
   await attach(page,[file('旧格式.txt','Original TXT evidence')],['旧格式.txt']);assert.equal(input.length,0);assert.ok(await sendMessage(page,'总结附件'))
   await waitForText(page,'旧TXT正常回答',15000);await waitForIdle(page);assert.deepEqual(responses,[403,200]);assert.equal(requests.length,1);assert.equal(input.length,2);assert.deepEqual(input[0].materials,input[1].materials);assert.equal(worker.created.length,0);assert.deepEqual(errors,[])
 },demoOpts)
})
