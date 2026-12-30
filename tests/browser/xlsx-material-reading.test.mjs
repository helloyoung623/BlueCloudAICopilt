import JSZip from 'jszip'
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {Readable} from 'node:stream'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID,createHash} from 'node:crypto'
import PDFDocument from 'pdfkit'
import {Document,Packer,Paragraph} from 'docx'
import {valid,expected,negatives,unknownOnly,otherProject,busy} from './support/xlsx-material-fixtures.mjs'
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
function fixtures(t){const dir=mkdtempSync(join(tmpdir(),'bc-xlsx-reading-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return(name,bytes)=>{const file=join(dir,name);writeFileSync(file,bytes);return file}}
async function login(page,owner=A){
 await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);await page.evaluate(({owner,token})=>{localStorage.clear();localStorage.setItem('wb:login-session','google:'+owner);localStorage.setItem('wb:demo-mode','off');localStorage.setItem('wb:model-access',JSON.stringify({token,expiresAt:Date.now()+3600000}))},{owner,token:cloudTestToken(owner)});await page.reload({waitUntil:'domcontentloaded'});await page.waitForSelector('textarea[placeholder="描述任务"]',{timeout:15000})
}
async function forceExistingDemo403(page){
 await page.evaluate(()=>localStorage.setItem('wb:demo-model-access',JSON.stringify({token:'synthetic-invalid-demo-token',expiresAt:Date.now()+3600000})))
 await page.reload({waitUntil:'domcontentloaded'});await page.waitForSelector('textarea[placeholder="描述任务"]',{timeout:10000})
}
async function realChat(t,mock,{invalidQuote=false}={}){
 const env={MODEL_SWITCH_SECRET:secret,MODEL_SWITCH_PASSWORD:'483927',ZHIPU_API_KEY:'offline-xlsx-material-test-key',ZHIPU_BASE_URL:'https://zhipu.test',DEEPSEEK_API_KEY:'',AGENT_APPROVAL_PERSISTENCE:'0',UPSTASH_REDIS_REST_URL:'',UPSTASH_REDIS_REST_TOKEN:'',AGENT_METRICS:'0'}
 const before=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));Object.assign(process.env,env);t.after(()=>{for(const [key,value] of Object.entries(before))value===undefined?delete process.env[key]:process.env[key]=value})
 const requests=[],input=[],responses=[]
 t.mock.method(globalThis,'fetch',async(url,init)=>{
   assert.equal(new URL(url).hostname,'zhipu.test','no live network or model');const body=JSON.parse(init.body);requests.push(body);assert.equal(body.tools,undefined);assert.equal(body.messages.length,2)
   const docs=JSON.parse(body.messages[1].content).documents;
   assert.ok(docs.some(d=>d.xlsx))
   const evidence=docs.map(d=>{
     const e={documentIndex:d.documentIndex,sheet:null,cell:null,anchor:null,page:null}
     if(d.xlsx){const s=d.xlsx.sheets[0],c=s.cells.find(c=>c.address==='C1')??s.cells.find(c=>c.kind!=='unknown');return {...e,sheet:s.name,cell:c.address,quote:c.value}}
     if(d.docx)return {...e,anchor:d.docx.blocks[0].anchor,quote:d.docx.blocks[0].text}
     if(d.pdf)return {...e,page:d.pdf.pages.find(p=>p.status==='text').page,quote:d.pdf.pages.find(p=>p.status==='text').text}
     return {...e,quote:d.text}
   })
   if(invalidQuote)evidence[0].quote='99'
   const delta={content:JSON.stringify({answer:invalidQuote?'UNVERIFIED ANALYSIS MUST NOT APPEAR':'合成分析结果',evidence})}
   return new Response('data: '+JSON.stringify({choices:[{delta,finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n')
 })
 const {handleChat}=await import('../../server/index.mjs')
 mock.handleChat=async(req,res)=>{try{const chunks=[];for await(const c of req)chunks.push(c);const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));input.push(structuredClone(body));if(body.modelToken==='browser-demo-token')body.modelToken=issueModelToken({secret,scope:'demo'});await handleChat(Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{headers:req.headers,method:req.method,socket:req.socket}),res);responses.push(res.statusCode)}catch(error){mock.recordError(String(error));if(!res.headersSent)res.writeHead(500);res.end()}}
 return {requests,input,responses}
}
async function attach(page,files,names){
 const picker=await page.$('input[type="file"]:not([aria-label])');assert.ok(picker);await picker.uploadFile(...files)
 await page.waitForFunction(name=>[...document.querySelectorAll('button')].some(b=>b.getAttribute('aria-label')==='移除附件 '+name),{},names[0])
 // The existing tray folds additional files into an actual +N menu. Open
 // it to verify every selected name, then close it before sending.
 const overflow=await page.evaluate(()=>[...document.querySelectorAll('button[aria-expanded]')].map(b=>b.getAttribute('aria-label')).find(x=>/^查看另外 \d+ 个附件$/.test(x??''))??null)
 if(overflow)assert.ok(await clickAria(page,overflow))
 for(const name of names)await page.waitForFunction(name=>[...document.querySelectorAll('button[aria-label="移除附件 '+name+'"]')].some(button=>button.closest('.attachment-file')?.title===name),{},name)
 if(overflow)assert.ok(await clickAria(page,overflow))
}
function trackWorkers(page){const created=[],destroyed=[];page.on('workercreated',w=>{if(w.url().includes('xlsx-material-worker'))created.push(w.url())});page.on('workerdestroyed',w=>{if(w.url().includes('xlsx-material-worker'))destroyed.push(w.url())});return {created,destroyed}}



test('演示真实上传Excel只在发送时启动独立worker，真实sheet/A1、缓存999不重算、无缓存未知、隐藏数据排除',{timeout:90000},async t=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);await forceExistingDemo403(page);const worker=trackWorkers(page),{input,requests,responses}=await realChat(t,mock),file=fixtures(t);
  const allWorkers=[];page.on('workercreated',w=>allWorkers.push(w.url()))
  assert.equal(await page.evaluate(()=>performance.getEntriesByType('resource').some(r=>/xlsx-material-worker|docx-material-worker|pdf-material-worker/.test(r.name))),false)
  const zip=await JSZip.loadAsync(valid);
  zip.file('xl/media/synthetic.bin',Buffer.alloc(256*1024),{compression:'STORE'});
  const bytes=await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});assert.ok(bytes.length>65536);
  await attach(page,[file('合成.xlsx',bytes)],['合成.xlsx'])
  assert.equal(worker.created.length,0);assert.equal(input.length,0);assert.equal(requests.length,0)
  assert.ok(await sendMessage(page,'总结附件'));await waitForText(page,'合成分析结果',15000);await waitForText(page,'999',15000);await waitForText(page,'结果未知',15000);await waitForIdle(page);await sleep(100)
  assert.deepEqual(responses,[403,200]);assert.equal(requests.length,1);assert.deepEqual(input[0].materials,input[1].materials)
  const mat=input.at(-1).materials;assert.equal(mat.owner,null);assert.equal(mat.demo,true)
  assert.deepEqual(mat.entries,[{name:'合成.xlsx',source:'attachment',xlsx:expected}])
  assert.doesNotMatch(JSON.stringify(input),/SECRET|10\+20/)
  assert.equal(worker.created.length,1);assert.equal(worker.destroyed.length,1);assert.equal(allWorkers.length,1);assert.match(allWorkers[0],/xlsx-material-worker/);assert.deepEqual(errors,[])
 },demoOpts)
})
test('Google真实混合Excel/Word/PDF/TXT：宏文件拒绝、错误原值引用不展示分析、账号隔离',{timeout:90000},async t=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  await login(page);const {input,requests}=await realChat(t,mock,{invalidQuote:true}),file=fixtures(t)
  const bad=negatives.find(([name])=>name==='macro content type')[1]
  const word=await Packer.toBuffer(new Document({sections:[{children:[new Paragraph('Word evidence')]}]})),pdfBytes=await pdf(['PDF evidence'])
  await attach(page,[file('合成.xlsx',valid),file('宏.xlsx',bad),file('真实.docx',word),file('真实.pdf',pdfBytes),file('文字.txt','Plain evidence')],['合成.xlsx','宏.xlsx','真实.docx','真实.pdf','文字.txt'])
  assert.ok(await sendMessage(page,'总结附件'));await waitForText(page,'暂无法确认其分析结果',15000);await waitForText(page,'未读取「宏.xlsx」',15000);await waitForText(page,'Word evidence',15000);await waitForText(page,'PDF evidence',15000);await waitForText(page,'Plain evidence',15000);await waitForIdle(page)
  assert.equal(input.length,1);assert.equal(requests.length,1);assert.equal(input[0].materials.owner,A);assert.equal(input[0].materials.demo,false)
  const e=input[0].materials.entries;assert.deepEqual(e[0].xlsx,expected);assert.equal(e[1].error,'xlsx_unsupported');assert.equal(e[2].docx.blocks[0].text,'Word evidence');assert.equal(e[3].pdf.pages[0].text,'PDF evidence');assert.equal(e[4].text,'Plain evidence')
  assert.doesNotMatch(JSON.stringify(input),/HIDDEN SHEET SECRET|HIDDEN COLUMN SECRET|10\+20/);assert.doesNotMatch(await page.$eval('[data-chat-scroll]',el=>el.innerText),/UNVERIFIED ANALYSIS MUST NOT APPEAR/)
  await login(page,B);assert.equal(await page.evaluate(()=>document.body.innerText.includes('合成分析结果')),false);assert.deepEqual(errors,[])
 },googleOpts)
})
test('Google项目Excel真实下载仅当前project/id，另一同名文件不读',{timeout:90000},async t=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  const bytes=valid,other=otherProject,id=randomUUID(),otherId=randomUUID(),projectId=7001,otherProjectId=7002,filename='方案.xlsx',projectName='合成Excel项目'
  const metadata=(id,bytes)=>({id,name:filename,owner:'测试',status:'enabled',size:bytes.length,kind:'cloud',createdAt:Date.now()})
  const record=(p,name,id,bytes)=>({id:p,name,instruction:'',owner:'测试',files:{sources:[metadata(id,bytes)],artifacts:[]}})
  mock.cloudProjects.set(A,{revision:1,projects:[record(projectId,projectName,id,bytes),record(otherProjectId,'另一合成项目',otherId,other)]})
  const mime='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  mock.cloudProjectFiles.set(A+'/'+id,{id,projectId,bytes,mime,digest:createHash('sha256').update(bytes).digest('hex')});mock.cloudProjectFiles.set(A+'/'+otherId,{id:otherId,projectId:otherProjectId,bytes:other,mime,digest:createHash('sha256').update(other).digest('hex')})
  await login(page);const {input,requests}=await realChat(t,mock),downloads=[];page.on('request',r=>{const u=new URL(r.url());if(u.pathname==='/api/project-files'&&r.method()==='GET')downloads.push(Object.fromEntries(u.searchParams))})
  assert.ok(await clickText(page,'项目'));await waitForText(page,projectName,10000)
  assert.ok(await page.evaluate(name=>{const card=[...document.querySelectorAll('[role="button"]')].find(e=>!e.closest('[data-sidebar-drop-zone]')&&(e.textContent||'').includes(name));if(!card)return false;card.click();return true},projectName))
  const selector='textarea[placeholder="在“'+projectName+'”中开始对话"]';await page.waitForSelector(selector,{timeout:10000});assert.deepEqual(downloads,[]);assert.equal(requests.length,0);await page.type(selector,'请阅读项目资料“方案.xlsx”');assert.ok(await clickAria(page,'发送消息'))
  await waitForText(page,'合成分析结果',15000);await waitForText(page,'999',15000);await waitForIdle(page)
  assert.deepEqual(downloads,[{id,projectId:String(projectId),group:'sources'}]);assert.equal(input.length,1);assert.equal(requests.length,1);assert.equal(input[0].materials.owner,A);assert.equal(input[0].materials.entries[0].source,'project');assert.equal(input[0].materials.entries.length,1)
  assert.doesNotMatch(JSON.stringify(input),/OTHER PROJECT SECRET/);assert.deepEqual(errors,[])
 },googleOpts)
})
test('Excel读取中暂停或切换模式，不发旧正文，0模型调用并销毁worker',{timeout:90000},async t=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);const {input,requests}=await realChat(t,mock),file=fixtures(t),workers=trackWorkers(page)
  assert.ok(busy.length<65536)
  await attach(page,[file('取消.xlsx',busy)],['取消.xlsx'])
  const stopped=new Promise((ok,fail)=>page.once('workercreated',w=>{if(!w.url().includes('xlsx-material-worker'))return fail(Error('unexpected worker'));void clickAria(page,'暂停生成').then(ok,fail)}))
  assert.ok(await sendMessage(page,'总结附件'));assert.ok(await stopped);await waitForIdle(page);await sleep(350)
  assert.equal(workers.created.length,1);assert.equal(workers.destroyed.length,1);assert.equal(input.length,0);assert.equal(requests.length,0)
  await attach(page,[file('模式切换.xlsx',busy)],['模式切换.xlsx'])
  const switched=new Promise((ok,fail)=>page.once('workercreated',w=>{if(!w.url().includes('xlsx-material-worker'))return fail(Error('unexpected worker'));void switchFixtureMode(page,false).then(ok,fail)}))
  assert.ok(await sendMessage(page,'总结附件'));await switched;await sleep(350)
  assert.equal(workers.created.length,2);assert.equal(workers.destroyed.length,2);assert.equal(input.length,0);assert.equal(requests.length,0);assert.deepEqual(errors,[])
 },demoOpts)
})
test('只有未保存缓存的Excel公式：真实Google入口不调用模型、不猜结果，明确未知',{timeout:90000},async t=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  await login(page);const {input,requests}=await realChat(t,mock),file=fixtures(t)
  await attach(page,[file('缓存缺失.xlsx',unknownOnly)],['缓存缺失.xlsx']);assert.ok(await sendMessage(page,'总结附件'))
  await waitForText(page,'没有可核对的实际单元格值，未推断公式结果',15000);await waitForIdle(page)
  assert.equal(input.length,1);assert.equal(requests.length,0);assert.ok(input[0].materials.entries[0].xlsx.sheets.every(s=>s.cells.every(c=>c.kind==='unknown'&&c.formulaCache==='missing'&&!Object.hasOwn(c,'value'))));assert.deepEqual(errors,[])
 },googleOpts)
})

test('大 Excel 真实读取到预算边界，未读单元格不得冒充完整结果',{timeout:90000},async t=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  await login(page);const {input,requests}=await realChat(t,mock),file=fixtures(t)
  const zip=await JSZip.loadAsync(valid),path='xl/worksheets/sheet1.xml'
  const sheet=await zip.file(path).async('string')
  const rows=Array.from({length:197},(_,i)=>{const r=i+5;return '<row r="'+r+'"><c r="A'+r+'" t="inlineStr"><is><t>'+ (r===201?'UNREAD VALUE':'row '+r) +'</t></is></c></row>'}).join('')
  zip.file(path,sheet.replace('</sheetData>',rows+'</sheetData>'))
  zip.file('xl/media/synthetic.bin',Buffer.alloc(128*1024),{compression:'STORE'});
  const bytes=await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});assert.ok(bytes.length>65536);
  await attach(page,[file('大文件.xlsx',bytes)],['大文件.xlsx']);assert.ok(await sendMessage(page,'总结附件'))
  await waitForText(page,'未完成读取',15000);await waitForText(page,'合成分析结果',15000);await waitForIdle(page)
  const result=input.at(-1).materials.entries[0].xlsx
  assert.equal(result.truncated,true);assert.equal(result.reason,'cells');assert.equal(result.unreadFrom.cell,'A201')
  assert.equal(result.sheets[0].cells.at(-1).address,'A200');assert.equal(requests.length,1)
  assert.doesNotMatch(JSON.stringify(requests),/UNREAD VALUE/);assert.deepEqual(errors,[])
 },googleOpts)
})
