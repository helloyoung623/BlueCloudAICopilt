import assert from 'node:assert/strict';
import {test} from 'node:test';
import {sendMessage,waitForCalls,waitForIdle,waitForText,sleep,withPage} from './harness.mjs';
import {setupBrowserFixture} from './support/browser-fixture.mjs';
let app,browser;
setupBrowserFixture(fixture=>{({app,browser}=fixture)});
const selector='[data-thinking-loader]';
test('首次与中间思考使用蓝绿动效，工具开始保留原加载样式，回答后及时停止动画', {timeout:25000}, async()=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  mock.hold();
  assert.ok(await sendMessage(page,'介绍人工智能的基础'));
  const session=await waitForCalls(mock,1);
  await page.waitForSelector(selector,{visible:true});
  const measured=await page.$eval(selector,e=>{
   const r=e.getBoundingClientRect(),p=e.querySelector('path'),g=e.querySelector('linearGradient');
   return {w:r.width,h:r.height,text:e.textContent,role:e.getAttribute('role'),label:e.getAttribute('aria-label'),
    d:p.getAttribute('d'),stroke:p.getAttribute('stroke-width'),fill:p.getAttribute('stroke'),gradient:g.id,stops:[...g.querySelectorAll('stop')].map(s=>getComputedStyle(s).stopColor)};
  });
  assert.ok(Math.abs(measured.w-24)<0.01);assert.ok(Math.abs(measured.h-24)<0.01);
  assert.equal(measured.text,'');assert.equal(measured.role,'status');assert.equal(measured.label,'正在思考');
  assert.deepEqual(measured.stops,['rgb(30, 99, 245)','rgb(19, 194, 194)']);
  assert.equal(measured.stroke,'5.6');assert.equal(measured.fill,'url(#'+measured.gradient+')');
  assert.equal(await page.$$eval('.tool-loading',els=>els.length),0);
  await page.waitForFunction((sel,d)=>document.querySelector(sel+' path')?.getAttribute('d')!==d,{},selector,measured.d);
  // Keep the actual path reference after unmount, prove no animation writes continue.
  await page.evaluate(sel=>{window.__oldThinkingPath=document.querySelector(sel+' path')},selector);
  session.write('event: plan.summary\ndata: '+JSON.stringify({text:'先核对必要信息。',title:'检查资料',round:0})+'\n\n');
  session.write('event: tool.call\ndata: '+JSON.stringify({callId:'think-demo',name:'read_mail',label:'读取邮件',icon:'react-read',running:'正在读取邮件',round:0})+'\n\n');
  await page.waitForSelector(selector,{hidden:true});
  await page.waitForFunction(()=>[...document.querySelectorAll('.tool-loading')].some(e=>e.textContent.includes('正在读取邮件')));
  assert.equal(await page.$eval('.tool-loading',e=>getComputedStyle(e).animationName),'toolScan');
  const frozen=await page.evaluate(()=>window.__oldThinkingPath.getAttribute('d')); await sleep(150);
  assert.equal(await page.evaluate(()=>window.__oldThinkingPath.getAttribute('d')),frozen);
  session.write('event: tool.result\ndata: '+JSON.stringify({callId:'think-demo',name:'read_mail',label:'已读取邮件',ok:true,output:{result:'数据'},round:0})+'\n\n');
  await page.waitForSelector(selector,{visible:true});
  assert.equal(await page.$$eval('.tool-loading',els=>els.length),0);
  const middlePath=await page.$eval(selector+' path',e=>e.getAttribute('d'));
  await page.waitForFunction((sel,d)=>document.querySelector(sel+' path')?.getAttribute('d')!==d,{},selector,middlePath);
  session.beginAnswer();session.delta('信息已整理。');session.finish();
  await waitForText(page,'信息已整理。');await waitForIdle(page,15000);
  assert.equal(await page.$$eval(selector,els=>els.length),0);assert.deepEqual(errors,[]);
 },{isolated:true,skipSplash:true});
});
test('减弱动效偏好：初始形状可见且保持静止、直接首次回答后卸载', {timeout:20000}, async()=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
  mock.hold();
  assert.ok(await sendMessage(page,'请说你好'));
  const session=await waitForCalls(mock,1);
  await page.waitForSelector(selector,{visible:true});
  const d=await page.$eval(selector+' path',e=>e.getAttribute('d'));
  await sleep(180);assert.equal(await page.$eval(selector+' path',e=>e.getAttribute('d')),d);
  session.beginAnswer();session.delta('你好。');session.finish();
  await waitForText(page,'你好。');await page.waitForSelector(selector,{hidden:true});
  assert.deepEqual(errors,[]);
 },{isolated:true,skipSplash:true});
});

test('英文界面同一语义思考状态加载且包含已本地化的辅助文本', {timeout:20000}, async()=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  await page.evaluate(()=>localStorage.setItem('wb:locale','en'));
  await page.reload({waitUntil:'domcontentloaded'});
  const englishEditor = 'textarea[placeholder="Describe your task"]';
  await page.waitForSelector(englishEditor,{visible:true});
  mock.hold();
  await page.click(englishEditor);await page.keyboard.type('Explain a concept');
  await page.click('button[aria-label="Send message"]');
  const session=await waitForCalls(mock,1);
  await page.waitForSelector(selector,{visible:true});
  assert.equal(await page.$eval(selector,e=>e.getAttribute('aria-label')),'Thinking');
  session.beginAnswer();session.delta('A simple response.');session.finish();
  await waitForText(page,'A simple response.');await page.waitForSelector(selector,{hidden:true});
  assert.deepEqual(errors,[]);
 },{isolated:true,skipSplash:true});
});
