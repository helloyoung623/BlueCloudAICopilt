import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHAT_TEXTAREA, cloudTestToken, clickSidebarTask, sendMessage, waitForIdle, waitForCalls, waitForText, withPage } from './harness.mjs';
import { setupBrowserFixture } from './support/browser-fixture.mjs';
let app, browser;
setupBrowserFixture(fixture => { ({app,browser}=fixture); });
test('AI摘录：选区、复制、自适应、删除、任务隔离、发送真实请求', {timeout:55000}, async()=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  const owner='eeeeeeee-eeee-4eee-aeee-eeeeeeeeeeee';
  const title='摘录来源任务';
  const answer='之前内容。摘录甲。摘录乙。摘录丙。摘录丁。之后内容。';
  mock.cloudRows.set(owner,{revision:1,conversations:[
    {id:123,title,messages:[{role:'user',text:'原始用户问题'},{role:'ai',text:'<p>'+answer+'</p>',plainText:answer,instant:true}]},
    {id:124,title:'另外的任务',messages:[{role:'user',text:'其他问题'},{role:'ai',text:'<p>其他答案</p>',instant:true}]}
  ]});
  await page.evaluate(({owner,token})=>{
   localStorage.clear();localStorage.setItem('wb:login-session','google:'+owner);localStorage.setItem('wb:demo-mode','off');
   localStorage.setItem('wb:model-access',JSON.stringify({token,expiresAt:Date.now()+3600000}));
  },{owner,token:cloudTestToken(owner)});
  await page.setViewport({width:1500,height:900});
  await page.reload({waitUntil:'domcontentloaded'});
  await page.waitForSelector(CHAT_TEXTAREA,{timeout:15000});
  await clickSidebarTask(page,title);
  await waitForText(page,answer);
  await page.waitForSelector('[data-answer-quote-source] .acrt p');
  // Native user-message range, collapsed AI range, and cross-role ranges must not produce the toolbar.
  for (const kind of ['user','collapsed','cross']){
   await page.evaluate(kind=>{
    const source = document.querySelector('[data-answer-quote-source] .acrt p').firstChild;
    const user = [...document.querySelectorAll('[data-message-index] *')].find(e=>e.childNodes.length===1&&e.firstChild?.nodeType===3&&e.textContent==='原始用户问题').firstChild;
    const r=document.createRange();
    if(kind==='user'){r.setStart(user,0);r.setEnd(user,2)}else if(kind==='collapsed'){r.setStart(source,0);r.collapse(true)}else{r.setStart(user,0);r.setEnd(source,2)}
    const sel=getSelection();sel.removeAllRanges();sel.addRange(r);
   },kind);
   await new Promise(r=>setTimeout(r,100));
   assert.equal(await page.$$eval('[data-answer-selection-menu]',els=>els.length),0,kind);
  }
  const select=async(str)=>{
   await page.$eval('[data-answer-quote-source] .acrt p',p=>p.scrollIntoView({block:'center',behavior:'instant'}));
   await new Promise(r=>setTimeout(r,100));
   await page.evaluate(str=>{
    const p=document.querySelector('[data-answer-quote-source] .acrt p');
    const n=p.firstChild;const a=n.textContent.indexOf(str);const r=document.createRange();r.setStart(n,a);r.setEnd(n,a+str.length);
    const s=getSelection();s.removeAllRanges();s.addRange(r);
   },str);
   await page.waitForSelector('[data-answer-selection-menu]',{visible:true});
  };
  const choose=async(i)=>{const buttons=await page.$$('[data-answer-selection-menu] button'); await buttons[i].click();};
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async(t)=>{window.__copied=t}}}));
  const drag=await page.evaluate(()=>{
   const n=document.querySelector('[data-answer-quote-source] .acrt p').firstChild;
   const a=n.textContent.indexOf('摘录甲'),r=document.createRange();
   r.setStart(n,a);r.setEnd(n,a+3);const rect=r.getBoundingClientRect();
   return {left:rect.left+1,right:rect.right-1,y:rect.top+rect.height/2}
  });
  await page.mouse.move(drag.left,drag.y);await page.mouse.down();
  await page.mouse.move(drag.right,drag.y,{steps:5});await page.mouse.up();
  await page.waitForSelector('[data-answer-selection-menu]',{visible:true});
  assert.equal(await page.evaluate(()=>getSelection().toString()),'摘录甲');
  assert.deepEqual(await page.$eval('[data-answer-selection-menu]',e=>{const s=getComputedStyle(e);return [s.paddingTop,s.paddingBottom,s.paddingLeft,s.paddingRight]}),['8px','8px','12px','12px']);
  await choose(1);
  await page.waitForFunction(()=>window.__copied==='摘录甲' && !document.querySelector('[data-answer-selection-menu]'));
  assert.equal(await page.$$eval('[data-answer-quote-tray]',els=>els.length),0);
  for(const phrase of ['摘录甲','摘录乙','摘录丙','摘录丁']){
   await select(phrase);await choose(0);
   await page.waitForFunction(()=>!document.querySelector('[data-answer-selection-menu]'));
  }
  await page.waitForSelector('[data-answer-quote-overflow]');
  const metrics=await page.$eval('[data-answer-quote-tray]',e=>({w:e.clientWidth,cards:[...e.querySelectorAll(':scope > [data-answer-quote-card]')].map(c=>c.getBoundingClientRect().width),overflow:e.querySelector('[data-answer-quote-overflow]').textContent}));
  assert.equal(metrics.cards.length+Number(metrics.overflow.slice(1)),4);
  assert.equal(metrics.cards.length,3);
  assert.equal(metrics.overflow,"+1");
  await page.hover('[data-answer-quote-overflow]');
  await page.waitForSelector('[data-answer-quote-panel]',{visible:true});
  assert.ok(await page.evaluate(()=>document.querySelector('[data-answer-quote-panel]').getBoundingClientRect().bottom<=document.querySelector('[data-answer-quote-overflow]').getBoundingClientRect().top-7));
  await page.mouse.move(100,100);
  assert.ok(metrics.cards.length===1||metrics.cards.every(w=>w>=236));
  await clickSidebarTask(page,'另外的任务');await page.waitForFunction(()=>!document.querySelector('[data-answer-quote-tray]'));
  await clickSidebarTask(page,title);await page.waitForSelector('[data-answer-quote-overflow]');
  await page.setViewport({width:650,height:900});
  await page.waitForFunction(()=>document.querySelector('[data-answer-quote-overflow]')?.textContent==='+2');
  await page.setViewport({width:480,height:900});
  await page.waitForFunction(()=>document.querySelector('[data-answer-quote-overflow]')?.textContent==='+3');
  await page.hover('[data-answer-quote-overflow]');
  await page.waitForSelector('[data-answer-quote-panel]',{visible:true});
  assert.ok(await page.evaluate(()=>document.querySelector('[data-answer-quote-panel]').getBoundingClientRect().bottom<=document.querySelector('[data-answer-quote-overflow]').getBoundingClientRect().top-7));
  assert.equal(await page.$$eval('[data-answer-quote-panel] [data-answer-quote-card]',els=>els.length),3);
  await page.hover('[data-answer-quote-panel] [data-answer-quote-card]');
  await page.click('[data-answer-quote-panel] [data-answer-quote-card] button');
  await page.waitForFunction(()=>document.querySelector('[data-answer-quote-overflow]')?.textContent==='+2');
  await page.mouse.move(100,100);
  await page.setViewport({width:1500,height:900});
  await page.waitForFunction(()=>document.querySelector('[data-answer-quote-tray]')?.clientWidth>550);
  await select('之前内容');await choose(0);await page.waitForFunction(()=>!document.querySelector('[data-answer-selection-menu]'));
  assert.ok(await sendMessage(page,'只解释这些引用'));
  try { await waitForCalls(mock,1); } catch(e) { console.log(await page.evaluate(()=>({text:document.body.innerText.slice(-1600),inputs:[...document.querySelectorAll('textarea')].map(e=>({v:e.value,w:e.clientWidth})),quotes:[...document.querySelectorAll('[data-answer-quote-card]')].map(e=>e.textContent)}))); throw e; }
  await page.waitForFunction(()=>document.querySelectorAll('[data-message-index]').length>2);
  assert.ok(mock.calls.length);
  const call=mock.calls.at(-1);
  assert.equal(call.userText,'只解释这些引用');
  assert.deepEqual(call.body.answerQuotes.map(q=>q.text),['摘录甲','摘录丙','摘录丁','之前内容']);
  assert.ok(call.body.answerQuotes.every(q=>q.sourceMessageId.startsWith('ai:')));
  assert.ok(call.body.turnContext);
  await waitForIdle(page,15000);
  await page.waitForSelector('[data-message-index] [data-answer-quote-tray]');
  // Sent quotes have no close controls and share the 236px threshold.
  assert.equal(await page.$$eval('[data-message-index] [data-answer-quote-card] button',els=>els.length),0);
  const sentSelector='[data-message-index] [data-answer-quote-tray]';
  const sent=await page.$$eval(sentSelector,es=>es.map(e=>({w:e.clientWidth,cards:e.querySelectorAll(':scope > [data-answer-quote-card]').length,overflow:e.querySelector('[data-answer-quote-overflow]')?.textContent,remove:e.querySelectorAll('[data-answer-quote-card] button').length})).at(-1));
  assert.equal(sent.w,768);
  assert.equal(sent.cards,3);assert.equal(sent.overflow,'+1');assert.equal(sent.remove,0);
  await page.setViewport({width:650,height:900});
  await page.waitForFunction(sel=>[...document.querySelectorAll(sel)].at(-1)?.querySelector('[data-answer-quote-overflow]')?.textContent==='+2',{},sentSelector);
  await page.setViewport({width:480,height:900});
  await page.waitForFunction(sel=>[...document.querySelectorAll(sel)].at(-1)?.querySelector('[data-answer-quote-overflow]')?.textContent==='+3',{},sentSelector);
  assert.deepEqual(errors,[]);
 },{isolated:true,skipSplash:true,login:false,modelAutostart:false,ready:async()=>{}});
});
