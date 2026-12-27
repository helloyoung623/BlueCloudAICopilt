import assert from 'node:assert/strict'
import {test} from 'node:test'
import {withPage,sendMessage,waitForPause,waitForIdle,sleep,waitForText,startInRealMode,clickText,clickAria} from './harness.mjs'
import {setupBrowserFixture} from './support/browser-fixture.mjs'
let app,browser
setupBrowserFixture(f=>({app,browser}=f))
const summary='根据你刚刚确认的详细工作台要求，我会先整理项目管理、交付任务和风险信息，再确定需要绘制的页面模块结构。'
const sample={title:'确认后项目管理台',root:'page',nodes:[
{id:'page',component:'Page',slots:{children:['section']}},
{id:'section',component:'Section',props:{title:'交付情况'},slots:{children:['list']}},
{id:'list',component:'FieldsBlock',props:{items:['验收时间','项目负责人']}}
]}
const send=(session,event,data)=>session.write('event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n')
const snap=page=>page.evaluate(()=>{
 const root=document.querySelector('[data-chat-scroll]')??document.body
 const wrap=document.querySelector('[data-workbench-panel-wrap]')
 const rows=[...root.querySelectorAll('p,span,button')].filter(e=>e.children.length===0&&/页面结构|绘制|设置模块|重新编排|生成中/.test(e.textContent??'')).map(e=>({text:e.textContent,color:getComputedStyle(e).color,klass:e.className}))
 return {chat:root.innerText,panel:wrap?.getAttribute('aria-hidden'),width:Math.round(wrap?.getBoundingClientRect().width??0),card:!!root.querySelector('[data-workbench-card]'),pending:!!root.querySelector('[data-workbench-card][data-workbench-pending]'),renderer:!!document.querySelector('[data-workbench-renderer]'),loadingCanvas:!!document.querySelector('[data-workbench-loading] canvas'),pageText:document.querySelector('aside')?.innerText??'',rows}
})
async function resume(page,mock){
 mock.hold()
 assert.ok(await sendMessage(page,'帮我搭建一个工作台'))
 const first=await mock.waitForSession()
 send(first,'intent.mode',{mode:'chat',reason:'workbench:clarify'})
 send(first,'run.end',{text:'我先确认一下工作台的用途。',questionRequired:{id:'wb-confirm-fixture',questions:[{id:'0',title:'用途是什么？',type:'single',options:['项目管理','库存管理'],allowOther:false}],continuation:{source:'workbench',token:'synthetic-test-only'}}})
 first.endStream()
 await page.waitForSelector('[data-testid="intent-confirmation"]')
 mock.hold()
 await page.click('[data-question-option="0"]')
 const second=await mock.waitForSession()
 await waitForPause(page)
 send(second,'intent.mode',{mode:'workbench',reason:'workbench:clarified'})
 return second
}
for(const mode of ['demo','google'])test('confirmed workbench keeps presentation order and retry draft then closes on final failure '+mode,{timeout:120000},async()=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  if(mode==='google')await startInRealMode(page)
  const second=await resume(page,mock)
  console.log('before',mode,JSON.stringify(await snap(page)))
  send(second,'plan.summary',{text:summary,title:'工作台构建',round:0,intents:[{type:'generate',text:'编排页面结构',status:'running'}],slots:[0]})
  second.startWorkbench()
  second.workbenchPreview({title:sample.title,intent:'这一段流式设计思考不应覆盖确认后已经开始呈现的引导。'})
  // raw trigger before stage introduction has finished typing
  await sleep(300)
  const early=await snap(page)
  assert.equal(early.card,false);assert.equal(early.panel,'true');assert.equal(early.chat.includes(summary),false)
  // Sample at animation frames, proving the actual card mount precedes panel opening.
  await page.evaluate((summary)=>{window.__wbFrames=[]; const tick=()=>{const root=document.querySelector('[data-chat-scroll]')??document.body;const wrap=document.querySelector('[data-workbench-panel-wrap]');window.__wbFrames.push({summary:root.innerText.includes(summary),tool:/编排页面结构|正在编排页面结构/.test(root.innerText),card:!!root.querySelector('[data-workbench-card]'),open:wrap?.getAttribute('aria-hidden')==='false'});if(window.__wbFrames.length<600)requestAnimationFrame(tick)};requestAnimationFrame(tick)},summary)
  await page.waitForFunction(()=>document.querySelector('[data-workbench-panel-wrap]')?.getAttribute('aria-hidden')==='false',{timeout:10000})
  const frames=await page.evaluate(()=>window.__wbFrames)
  const text=frames.findIndex(f=>f.summary),tool=frames.findIndex(f=>f.tool),card=frames.findIndex(f=>f.card),open=frames.findIndex(f=>f.open)
  assert.ok(text>=0&&tool>text&&card>tool&&open>card,JSON.stringify({text,tool,card,open,frames:frames.slice(-6)}))
  second.workbenchPreview({title:sample.title,intent:summary,spec:sample})
  await page.waitForFunction(()=>document.querySelector('[data-workbench-loading]')?.innerText.includes('项目负责人'),{timeout:8000})
  await sleep(1600)
  const drawn=await snap(page);console.log('drawn',mode,JSON.stringify(drawn))
  second.workbenchPreview({retry:true})
  await sleep(400)
  const retry=await snap(page)
  assert.equal(retry.loadingCanvas,false);assert.equal(retry.renderer,true);assert.equal(retry.pageText.includes('项目负责人'),true)
  // second attempt repopulates then final failure closes the panel.
  second.workbenchPreview({title:sample.title,spec:sample})
  await page.waitForFunction(()=>document.querySelector('[data-workbench-loading]')?.innerText.includes('项目负责人'))
  send(second,'tool.result',{callId:'workbench-0',name:'create_workbench',label:'页面结构未生成',ok:false,round:0,output:{errors:['synthetic failure']}})
  second.workbenchBuild({name:'生成失败',modules:[]},{...sample,title:'生成失败'},{debug:{failed:true,errors:['synthetic failure'],attempts:2}})
  second.beginAnswer('<p>工作台生成失败，请稍后重试。</p>');second.finish()
  await waitForIdle(page);await waitForText(page,'工作台生成失败，请稍后重试。');await sleep(400)
  const failed=await snap(page);console.log('failed',mode,JSON.stringify(failed))
  assert.equal(failed.panel,'true');assert.equal(failed.card,false);assert.equal(failed.loadingCanvas,false);assert.equal(failed.renderer,false);
  assert.equal(await page.$('aside [data-workbench-more]'),null);
  assert.deepEqual(errors,[])
 },{skipSplash:true})
})
test('confirmed workbench drawing process row color', {timeout:120000},async()=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  const second=await resume(page,mock)
  send(second,'plan.summary',{text:'先按照已确认的要求绘制交付模块。',title:'工作台构建',round:0,intents:[{type:'generate',text:'编排页面结构',status:'running'}],slots:[0]})
  second.startWorkbench()
  second.workbenchPreview({title:sample.title,spec:sample})
  await page.waitForFunction(()=>document.querySelector('[data-workbench-loading]')?.innerText.includes('项目负责人'))
  await page.waitForFunction(()=>[...document.querySelectorAll('[data-chat-scroll] span')].some(e=>/填入模块内容/.test(e.textContent??'')&&!e.children.length),{timeout:12000})
  console.log('live drawing',JSON.stringify(await snap(page)))
  second.finishWorkbench(sample.title)
  second.workbenchBuild({name:sample.title,modules:[]},sample)
  second.beginAnswer('<p>工作台已生成。</p>');second.finish()
  await page.waitForSelector('[data-process-phase="closed"]')
  await page.click('[data-process-phase="closed"] button')
  await waitForText(page,'生成页面结构')
  const data=await page.evaluate(()=>[...document.querySelectorAll('[data-process-phase="closed"] span,[data-process-phase="closed"] button')].filter(e=>e.children.length===0&&/页面结构|绘制|设置|交付/.test(e.textContent??'')).map(e=>({text:e.textContent,color:getComputedStyle(e).color,klass:e.className})))
  console.log('closed color',JSON.stringify(data))
  assert.equal(data.find(d=>/生成页面结构/.test(d.text))?.color,data.find(d=>/绘制/.test(d.text))?.color)
  assert.deepEqual(errors,[])
 },{skipSplash:true})
})

// 快速完成时后台定稿不必等展示，但右侧不能先于真实卡片展开。
// 无可用草稿的明确失败不会创建页面、产物或假成功卡片。
for(const mode of ['demo','google'])test('confirmed workbench fast completion '+mode,{timeout:120000},async()=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  if(mode==='google')await startInRealMode(page)
  const second=await resume(page,mock)
  await page.evaluate(()=>{window.__wbFrames=[];const tick=()=>{const root=document.querySelector('[data-chat-scroll]')??document.body;const wrap=document.querySelector('[data-workbench-panel-wrap]');window.__wbFrames.push({card:!!root.querySelector('[data-workbench-card]'),open:wrap?.getAttribute('aria-hidden')==='false',canvas:!!document.querySelector('[data-workbench-loading] canvas')});if(window.__wbFrames.length<600)requestAnimationFrame(tick)};requestAnimationFrame(tick)})
  send(second,'plan.summary',{text:summary,title:'工作台构建',round:0,intents:[{type:'generate',text:'编排页面结构',status:'running'}],slots:[0]})
  second.startWorkbench();second.finishWorkbench(sample.title);second.workbenchBuild({name:sample.title,modules:[]},sample)
  second.beginAnswer('<p>工作台已生成。</p>');second.finish()
  await page.waitForFunction(()=>document.querySelector('[data-workbench-panel-wrap]')?.getAttribute('aria-hidden')==='false',{timeout:12000})
  await page.waitForSelector('[data-workbench-card]:not([data-workbench-pending])')
  const frames=await page.evaluate(()=>window.__wbFrames)
  const card=frames.findIndex(f=>f.card),open=frames.findIndex(f=>f.open)
  assert.ok(card>=0&&open>card,JSON.stringify({card,open,tail:frames.slice(-6)}))
  assert.equal(frames.some(f=>f.canvas),false)
  assert.equal(await page.$$eval('[data-workbench-card]',a=>a.length),1)
  assert.equal((await snap(page)).renderer,true)
  await waitForIdle(page);assert.deepEqual(errors,[])
 },{skipSplash:true})
});
for(const action of ['stop','switch','close'])test('confirmed workbench presentation cancelled by '+action,{timeout:120000},async()=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  const second=await resume(page,mock)
  send(second,'plan.summary',{text:summary,title:'工作台构建',round:0,intents:[{type:'generate',text:'编排页面结构',status:'running'}],slots:[0]})
  second.startWorkbench()
  if(action==='close'){
    await page.waitForFunction(()=>document.querySelector('[data-workbench-panel-wrap]')?.getAttribute('aria-hidden')==='false')
    await page.waitForSelector('aside button[aria-label="关闭"]')
    // Click only after the animated panel's actual button is visible and receives pointer input.
    await page.waitForFunction(()=>{
      const panel=document.querySelector('[data-workbench-panel-wrap]');
      const button=panel?.querySelector('aside button[aria-label="关闭"]');
      if(!button)return false;const rect=button.getBoundingClientRect();
      return Number(getComputedStyle(panel).opacity)===1&&button.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
    })
    await page.click('aside button[aria-label="关闭"]')
    // Confirm the real click closed the panel before delivering a late result.
    await page.waitForFunction(()=>document.querySelector('[data-workbench-panel-wrap]')?.getAttribute('aria-hidden')==='true')
  } else {
    await sleep(150)
    assert.ok(await (action==='stop'?clickAria(page,'暂停生成'):clickText(page,'新任务')))
  }
  if(action!=='stop'){
    second.workbenchPreview({title:sample.title,spec:sample})
    second.finishWorkbench(sample.title);second.workbenchBuild({name:sample.title,modules:[]},sample)
    second.beginAnswer('<p>工作台已生成。</p>');second.finish()
  }
  await sleep(2600)
  assert.equal((await snap(page)).panel,'true')
  assert.equal(await page.$('[data-workbench-card][data-workbench-pending]'),null)
  assert.deepEqual(errors,[])
 },{skipSplash:true})
});
test('confirmed workbench failure before any draft stays closed',{timeout:120000},async()=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  const second=await resume(page,mock)
  send(second,'plan.summary',{text:summary,title:'工作台构建',round:0,intents:[{type:'generate',text:'编排页面结构',status:'running'}],slots:[0]})
  second.startWorkbench()
  send(second,'tool.result',{callId:'workbench-0',name:'create_workbench',label:'页面结构未生成',ok:false,round:0,output:{errors:['synthetic failure']}})
  second.workbenchBuild({name:'失败',modules:[]},{...sample,title:'失败'},{debug:{failed:true,errors:['synthetic failure'],attempts:1}})
  second.beginAnswer('<p>工作台生成失败，请稍后重试。</p>');second.finish()
  await waitForIdle(page);await waitForText(page,'工作台生成失败，请稍后重试。')
  const failed=await snap(page)
  assert.equal(failed.panel,'true');assert.equal(failed.card,false);assert.equal(failed.renderer,false);assert.deepEqual(errors,[])
 },{skipSplash:true})
});

test('confirmed workbench interrupted by transport failure closes the preview',{timeout:120000},async()=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  const second=await resume(page,mock)
  send(second,'plan.summary',{text:summary,title:'工作台构建',round:0,intents:[{type:'generate',text:'编排页面结构',status:'running'}],slots:[0]})
  second.startWorkbench();second.workbenchPreview({title:sample.title,spec:sample})
  await page.waitForFunction(()=>document.querySelector('[data-workbench-loading]')?.innerText.includes('项目负责人'))
  second.endStream()
  await waitForIdle(page)
  await page.waitForFunction(()=>document.querySelector('[data-workbench-panel-wrap]')?.getAttribute('aria-hidden')==='true' && !document.querySelector('[data-workbench-renderer]'))
  const failed=await snap(page)
  assert.equal(failed.panel,'true');assert.equal(failed.card,false);assert.equal(failed.renderer,false);assert.equal(failed.loadingCanvas,false);
  assert.equal(await page.$('aside [data-workbench-more]'),null)
  assert.deepEqual(errors,[])
 },{skipSplash:true})
});

test('confirmed fast completion with reduced motion still opens after the card',{timeout:120000},async()=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}])
  await page.reload({waitUntil:'domcontentloaded'})
  await page.waitForFunction(()=>document.querySelector('textarea'))
  const second=await resume(page,mock)
  await page.evaluate(()=>{window.__wbFrames=[];const tick=()=>{window.__wbFrames.push({card:!!document.querySelector('[data-workbench-card]'),open:document.querySelector('[data-workbench-panel-wrap]')?.getAttribute('aria-hidden')==='false'});if(window.__wbFrames.length<600)requestAnimationFrame(tick)};requestAnimationFrame(tick)})
  send(second,'plan.summary',{text:summary,title:'工作台构建',round:0,intents:[{type:'generate',text:'编排页面结构',status:'running'}],slots:[0]})
  second.startWorkbench();second.finishWorkbench(sample.title);second.workbenchBuild({name:sample.title,modules:[]},sample)
  second.beginAnswer('<p>工作台已生成。</p>');second.finish()
  await page.waitForFunction(()=>document.querySelector('[data-workbench-panel-wrap]')?.getAttribute('aria-hidden')==='false',{timeout:12000})
  await page.waitForSelector('[data-workbench-card]:not([data-workbench-pending])')
  const frames=await page.evaluate(()=>window.__wbFrames)
  assert.ok(frames.findIndex(f=>f.card)>=0 && frames.findIndex(f=>f.open)>frames.findIndex(f=>f.card))
  assert.equal(await page.$$eval('[data-workbench-card]',a=>a.length),1);assert.deepEqual(errors,[])
 },{skipSplash:true})
});
