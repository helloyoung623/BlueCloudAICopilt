import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_TEXTAREA, cloudTestToken, clickSidebarTask, sendMessage, sleep, waitForIdle, waitForPause, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";
import { scrollToBottom, scrollUpBy } from "./support/chat-scroll-helpers.mjs";
let app,browser;
setupBrowserFixture(f=>{({app,browser}=f);});
const button='button[aria-label="回到底部"]';
const history=Array.from({length:18},(_,i)=>[
 {role:"user",text:"历史问题"+i},
 {role:"ai",text:"<p>历史回答"+i+"，保留聊天内容。</p>",instant:true},
]).flat();
const visible=async(page,selector)=>page.waitForFunction(s=>{const e=document.querySelector(s);return e&&getComputedStyle(e).display!=="none"&&getComputedStyle(e).opacity!=="0"&&e.getBoundingClientRect().width>0;},{timeout:8000},selector);
const up=async page=>{await scrollToBottom(page);await sleep(250);await scrollUpBy(page,650);await visible(page,button);await page.waitForFunction(s=>{const e=document.querySelector(s);return e&&getComputedStyle(e).opacity==="1"&&Math.abs(e.getBoundingClientRect().width-40)<0.1;},{timeout:8000},button);};

test("当前任务执行时回底按钮复用点阵；悬停箭头、点击回底、结束及其他任务均保持箭头", {timeout:40000}, async()=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  const owner="eeeeeeee-eeee-4eee-aeee-eeeeeeeeeeef";
  mock.cloudRows.set(owner,{revision:1,conversations:[{id:123,title:"回底运行验收",messages:history},{id:124,title:"其他历史任务",messages:history}]});
  await page.evaluate(({owner,token})=>{localStorage.clear();localStorage.setItem("wb:login-session","google:"+owner);localStorage.setItem("wb:demo-mode","off");localStorage.setItem("wb:model-access",JSON.stringify({token,expiresAt:Date.now()+3600000}));},{owner,token:cloudTestToken(owner)});
  await page.reload({waitUntil:"domcontentloaded"});
  await page.waitForSelector(CHAT_TEXTAREA,{timeout:15000});
  await clickSidebarTask(page,"回底运行验收");
  await page.waitForSelector('[data-message-index="35"]');
  await page.mouse.move(100,100); await up(page);
  await visible(page,button+' img[src="/assets/back-to-bottom.svg"]');
  const geometry=await page.$eval(button,e=>({width:e.offsetWidth,height:e.offsetHeight}));
  assert.deepEqual(geometry,{width:40,height:40});
  mock.hold({summary:"等待真实工具或模型",title:"正在查询"});
  assert.ok(await sendMessage(page,"新的任务执行中"));
  const session=await mock.waitForSession();
  await waitForPause(page);
  await page.mouse.move(100,100);await up(page);
  await visible(page,button+" svg.dotm-c2");
  assert.equal(await page.$eval(button+" img",e=>getComputedStyle(e).display),"none");
  await page.hover(button);
  await visible(page,button+' img[src="/assets/back-to-bottom.svg"]');
  assert.equal(await page.$eval(button+" svg",e=>e.getBoundingClientRect().width),0);
  await page.click(button);
  await page.waitForFunction(()=>{const el=document.querySelector("[data-chat-scroll]");return el.scrollHeight-el.scrollTop-el.clientHeight<=2;},{timeout:8000});
  await page.mouse.move(100,100);await up(page);
  await visible(page,button+" svg.dotm-c2");
  await page.emulateMediaFeatures([{name:"prefers-reduced-motion",value:"reduce"}]);
  assert.equal(await page.$eval(button+" .dotm-c2-ring",e=>getComputedStyle(e).animationName),"none");
  await clickSidebarTask(page,"其他历史任务");await up(page);
  await visible(page,button+' img[src="/assets/back-to-bottom.svg"]');
  assert.equal(await page.$(button+" svg.dotm-c2"),null);
  await clickSidebarTask(page,"回底运行验收");await page.mouse.move(100,100);await up(page);
  await visible(page,button+" svg.dotm-c2");
  session.beginAnswer("<p>任务完成。</p>");session.write("event: answer.end\ndata: {}\n\n");session.finish();
  await waitForIdle(page);await page.mouse.move(100,100);await up(page);
  await visible(page,button+' img[src="/assets/back-to-bottom.svg"]');
  assert.equal(await page.$(button+" svg.dotm-c2"),null);
  assert.deepEqual(await page.$eval(button,e=>({width:e.offsetWidth,height:e.offsetHeight})),geometry);
  assert.deepEqual(errors,[]);
 },{isolated:true,skipSplash:true,login:false,modelAutostart:false,ready:async()=>{}});
});
