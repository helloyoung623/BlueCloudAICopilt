import JSZip from 'jszip'
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {Readable} from 'node:stream'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID,createHash} from 'node:crypto'
import PDFDocument from 'pdfkit'
import {Document,Packer,Paragraph,TextRun,Table,TableRow,TableCell} from 'docx'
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
function fixtures(t){const dir=mkdtempSync(join(tmpdir(),'bc-docx-reading-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return(name,bytes)=>{const file=join(dir,name);writeFileSync(file,bytes);return file}}
async function login(page,owner=A){
 await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);await page.evaluate(({owner,token})=>{localStorage.clear();localStorage.setItem('wb:login-session','google:'+owner);localStorage.setItem('wb:demo-mode','off');localStorage.setItem('wb:model-access',JSON.stringify({token,expiresAt:Date.now()+3600000}))},{owner,token:cloudTestToken(owner)});await page.reload({waitUntil:'domcontentloaded'});await page.waitForSelector('textarea[placeholder="描述任务"]',{timeout:15000})
}
async function forceExistingDemo403(page){
 await page.evaluate(()=>localStorage.setItem('wb:demo-model-access',JSON.stringify({token:'synthetic-invalid-demo-token',expiresAt:Date.now()+3600000})))
 await page.reload({waitUntil:'domcontentloaded'});await page.waitForSelector('textarea[placeholder="描述任务"]',{timeout:10000})
}
async function realChat(t,mock,{invalidQuote=false}={}){
 const env={MODEL_SWITCH_SECRET:secret,MODEL_SWITCH_PASSWORD:'483927',ZHIPU_API_KEY:'offline-docx-material-test-key',ZHIPU_BASE_URL:'https://zhipu.test',DEEPSEEK_API_KEY:'',AGENT_APPROVAL_PERSISTENCE:'0',UPSTASH_REDIS_REST_URL:'',UPSTASH_REDIS_REST_TOKEN:'',AGENT_METRICS:'0'}
 const before=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));Object.assign(process.env,env);t.after(()=>{for(const [key,value] of Object.entries(before))value===undefined?delete process.env[key]:process.env[key]=value})
 const requests=[],input=[],responses=[]
 t.mock.method(globalThis,'fetch',async(url,init)=>{
   assert.equal(new URL(url).hostname,'zhipu.test','no live network or model');const body=JSON.parse(init.body);requests.push(body);assert.equal(body.tools,undefined);assert.equal(body.messages.length,2)
   const docs=JSON.parse(body.messages[1].content).documents;
   assert.ok(docs.some(d=>d.docx))
   const evidence=docs.map(d=>d.docx?{documentIndex:d.documentIndex,anchor:d.docx.blocks.at(-1).anchor,page:null,quote:d.docx.blocks.at(-1).text}:d.pdf?{documentIndex:d.documentIndex,anchor:null,page:d.pdf.pages.find(p=>p.status==='text').page,quote:d.pdf.pages.find(p=>p.status==='text').text}:{documentIndex:d.documentIndex,anchor:null,page:null,quote:d.text})
   if(invalidQuote)evidence[0].anchor='P9999'
   const delta={content:JSON.stringify({answer:invalidQuote?'UNVERIFIED ANALYSIS MUST NOT APPEAR':'合成分析结果',evidence})}
   return new Response('data: '+JSON.stringify({choices:[{delta,finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n')
 })
 const {handleChat}=await import('../../server/index.mjs')
 mock.handleChat=async(req,res)=>{try{const chunks=[];for await(const c of req)chunks.push(c);const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));input.push(structuredClone(body));if(body.modelToken==='browser-demo-token')body.modelToken=issueModelToken({secret,scope:'demo'});await handleChat(Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{headers:req.headers,method:req.method,socket:req.socket}),res);responses.push(res.statusCode)}catch(error){mock.recordError(String(error));if(!res.headersSent)res.writeHead(500);res.end()}}
 return {requests,input,responses}
}
async function attach(page,files,names){const picker=await page.$('input[type="file"]:not([aria-label])');assert.ok(picker);await picker.uploadFile(...files);for(const name of names){await page.waitForFunction(name=>[...document.querySelectorAll('button[aria-label="移除附件 '+name+'"]')].some(button=>button.closest('.attachment-file')?.title===name),{},name)}}
function trackWorkers(page){const created=[],destroyed=[];page.on('workercreated',w=>{if(w.url().includes('docx-material-worker'))created.push(w.url())});page.on('workerdestroyed',w=>{if(w.url().includes('docx-material-worker'))destroyed.push(w.url())});return {created,destroyed}}


const p=text=>new Paragraph(text)
const pack=children=>Packer.toBuffer(new Document({sections:[{children}]}))
const sample=()=>pack([p('合成正文'),new Table({rows:[new TableRow({children:[new TableCell({children:[p('第一段'),p('第二段')]})]})]})])
test('演示模式真实上传Word，只有发送才启动专用worker，段落及表格锚点实际进入问答，原文件不上传',{timeout:90000},async t=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);await forceExistingDemo403(page);const worker=trackWorkers(page),{input,requests,responses}=await realChat(t,mock),file=fixtures(t);
  assert.equal(await page.evaluate(()=>performance.getEntriesByType('resource').some(r=>r.name.includes('docx-material-worker'))),false)
  const zip=await JSZip.loadAsync(await sample());
  zip.file('word/media/synthetic.bin',Buffer.alloc(256*1024),{compression:'STORE'});
  const bytes=await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});assert.ok(bytes.length>65536);
  await attach(page,[file('合成.docx',bytes)],['合成.docx'])
  assert.equal(worker.created.length,0);assert.equal(input.length,0);assert.equal(requests.length,0)
  assert.ok(await sendMessage(page,'总结附件'));await waitForText(page,'合成分析结果',15000);await waitForText(page,'第二段',15000);await waitForIdle(page);await sleep(100)
  assert.deepEqual(responses,[403,200]);assert.equal(requests.length,1);assert.deepEqual(input[0].materials,input[1].materials)
  const mat=input.at(-1).materials;assert.equal(mat.owner,null);assert.equal(mat.demo,true)
  assert.deepEqual(mat.entries,[{name:'合成.docx',source:'attachment',docx:{coverage:'body_text_only',blocks:[{anchor:'P1',text:'合成正文'},{anchor:'T1R1C1P1',text:'第一段'},{anchor:'T1R1C1P2',text:'第二段'}]}}])
  assert.equal(worker.created.length,1);assert.equal(worker.destroyed.length,1);assert.deepEqual(errors,[])
 },demoOpts)
})
test('Google真实混合Word/PDF/TXT：隐藏Word不发送正文，无效引用不展示分析，模式/账号隔离',{timeout:90000},async t=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  await login(page);const {input,requests}=await realChat(t,mock,{invalidQuote:true}),file=fixtures(t)
  const hidden=await pack([new Paragraph({children:[new TextRun({text:'Hidden DOCX text',vanish:true})]})])
  const bytes=await sample(), pdfBytes=await pdf(['PDF evidence'])
  await attach(page,[file('合成.docx',bytes),file('隐藏.docx',hidden),file('真实.pdf',pdfBytes),file('文字.txt','Plain evidence')],['合成.docx','隐藏.docx','真实.pdf','文字.txt'])
  assert.ok(await sendMessage(page,'总结附件'));await waitForText(page,'暂无法确认其分析结果',15000);await waitForText(page,'未读取「隐藏.docx」',15000);await waitForIdle(page)
  assert.equal(input.length,1);assert.equal(requests.length,1);assert.equal(input[0].materials.owner,A);assert.equal(input[0].materials.demo,false)
  const e=input[0].materials.entries;assert.equal(e[0].docx.blocks.length,3);assert.equal(e[1].error,'docx_unsupported');assert.equal(e[2].pdf.pages[0].text,'PDF evidence');assert.equal(e[3].text,'Plain evidence')
  assert.doesNotMatch(JSON.stringify(input),/Hidden DOCX text/);assert.doesNotMatch(await page.$eval('[data-chat-scroll]',el=>el.innerText),/UNVERIFIED ANALYSIS MUST NOT APPEAR/)
  await login(page,B);assert.equal(await page.evaluate(()=>document.body.innerText.includes('第二段')),false);assert.deepEqual(errors,[])
 },googleOpts)
})
test('Google项目Word真实下载仅当前project/id，另一同名文件不读',{timeout:90000},async t=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  const bytes=await sample(),other=await pack([p('Unrelated project text')]),id=randomUUID(),otherId=randomUUID(),projectId=7001,otherProject=7002,filename='方案.docx',projectName='合成Word项目'
  const metadata=(id,bytes)=>({id,name:filename,owner:'测试',status:'enabled',size:bytes.length,kind:'cloud',createdAt:Date.now()})
  const record=(p,name,id,bytes)=>({id:p,name,instruction:'',owner:'测试',files:{sources:[metadata(id,bytes)],artifacts:[]}})
  mock.cloudProjects.set(A,{revision:1,projects:[record(projectId,projectName,id,bytes),record(otherProject,'另一合成项目',otherId,other)]})
  const mime='application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  mock.cloudProjectFiles.set(A+'/'+id,{id,projectId,bytes,mime,digest:createHash('sha256').update(bytes).digest('hex')});mock.cloudProjectFiles.set(A+'/'+otherId,{id:otherId,projectId:otherProject,bytes:other,mime,digest:createHash('sha256').update(other).digest('hex')})
  await login(page);const {input,requests}=await realChat(t,mock),downloads=[];page.on('request',r=>{const u=new URL(r.url());if(u.pathname==='/api/project-files'&&r.method()==='GET')downloads.push(Object.fromEntries(u.searchParams))})
  assert.ok(await clickText(page,'项目'));await waitForText(page,projectName,10000)
  assert.ok(await page.evaluate(name=>{const card=[...document.querySelectorAll('[role="button"]')].find(e=>!e.closest('[data-sidebar-drop-zone]')&&(e.textContent||'').includes(name));if(!card)return false;card.click();return true},projectName))
  const selector='textarea[placeholder="在“'+projectName+'”中开始对话"]';await page.waitForSelector(selector,{timeout:10000});assert.deepEqual(downloads,[]);assert.equal(requests.length,0);await page.type(selector,'请阅读项目资料“方案.docx”');assert.ok(await clickAria(page,'发送消息'))
  await waitForText(page,'合成分析结果',15000);await waitForText(page,'第二段',15000);await waitForIdle(page)
  assert.deepEqual(downloads,[{id,projectId:String(projectId),group:'sources'}]);assert.equal(input.length,1);assert.equal(requests.length,1);assert.equal(input[0].materials.owner,A);assert.equal(input[0].materials.entries[0].source,'project');assert.equal(input[0].materials.entries.length,1)
  assert.doesNotMatch(JSON.stringify(input),/Unrelated project text/);assert.deepEqual(errors,[])
 },googleOpts)
})
test('Word读取中暂停或切换账号模式，不发旧正文/调用模型且销毁worker',{timeout:90000},async t=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);const {input,requests}=await realChat(t,mock),file=fixtures(t),workers=trackWorkers(page)
  const bytes=await pack(Array.from({length:350},(_,i)=>p('合成测试段落'+i)));assert.ok(bytes.length<65536)
  await attach(page,[file('取消.docx',bytes)],['取消.docx'])
  const stopped=new Promise((ok,fail)=>page.once('workercreated',w=>{if(!w.url().includes('docx-material-worker'))return fail(Error('unexpected worker'));void clickAria(page,'暂停生成').then(ok,fail)}))
  assert.ok(await sendMessage(page,'总结附件'));assert.ok(await stopped);await waitForIdle(page);await sleep(350)
  assert.equal(workers.created.length,1);assert.equal(workers.destroyed.length,1);assert.equal(input.length,0);assert.equal(requests.length,0)
  await attach(page,[file('模式切换.docx',bytes)],['模式切换.docx'])
  const switched=new Promise((ok,fail)=>page.once('workercreated',w=>{if(!w.url().includes('docx-material-worker'))return fail(Error('unexpected worker'));void switchFixtureMode(page,false).then(ok,fail)}))
  assert.ok(await sendMessage(page,'总结附件'));await switched;await sleep(350)
  assert.equal(workers.created.length,2);assert.equal(workers.destroyed.length,2);assert.equal(input.length,0);assert.equal(requests.length,0);assert.deepEqual(errors,[])
 },demoOpts)
})

test('大 Word 真实读取到预算边界，模型只看到已读段落且用户得到未读范围',{timeout:90000},async t=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  await login(page);const {input,requests}=await realChat(t,mock),file=fixtures(t)
  const zip=await JSZip.loadAsync(await pack(Array.from({length:501},(_,i)=>p('段落'+(i+1)))));
  zip.file('word/media/synthetic.bin',Buffer.alloc(128*1024),{compression:'STORE'});
  const bytes=await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});assert.ok(bytes.length>65536);
  await attach(page,[file('大文件.docx',bytes)],['大文件.docx']);assert.ok(await sendMessage(page,'总结附件'))
  await waitForText(page,'未完成读取',15000);await waitForText(page,'合成分析结果',15000);await waitForIdle(page)
  const result=input.at(-1).materials.entries[0].docx
  assert.equal(result.truncated,true);assert.equal(result.reason,'blocks');assert.equal(result.unreadFrom,'P501')
  assert.equal(result.blocks.length,500);assert.equal(result.blocks.at(-1).anchor,'P500')
  assert.equal(requests.length,1);assert.doesNotMatch(JSON.stringify(requests),/段落501/);assert.deepEqual(errors,[])
 },googleOpts)
})
