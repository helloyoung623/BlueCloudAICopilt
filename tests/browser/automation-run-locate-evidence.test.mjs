import assert from "node:assert/strict";
import { test } from "node:test";
import { clickText, sleep, waitForText, withPage, cloudTestToken } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app, browser;
setupBrowserFixture(fixture => { ({ app, browser } = fixture); });
const PIN = 'button[aria-label="定位到消息位置"]';
const ASIDE = 'aside[aria-label="自动化任务详情"]';
const taskId = "locate-evidence-user-task";
const title = "定位证据验收任务";
const prompt = "仅执行本轮统计";
const owner = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const conversationId = 7351;
const records = [
  { id: "failed-no-message", time: "10:01", status: "失败", text: "模型服务不可用（无执行消息）", duration: "3 秒" },
  { id: "missing-index", time: "10:02", status: "失败", text: "只有对话编号（无对应消息）", duration: "3 秒", conversationId },
  { id: "missing-conversation", time: "10:03", status: "失败", text: "已删除会话结果", duration: "3 秒", conversationId: 7359, messageIndex: 1 },
  { id: "no-result", time: "10:04", status: "失败", text: "没有实际回复的执行", duration: "3 秒", conversationId, messageIndex: 6 },
  { id: "wrong-round", time: "10:05", status: "失败", text: "本轮并非创建任务回复", duration: "3 秒", conversationId, messageIndex: 1 },
  { id: "failed-linked", time: "10:06", status: "失败", text: "实际执行失败：读取失败", duration: "3 秒", conversationId, messageIndex: 5 },
  { id: "success-linked", time: "10:07", status: "成功", text: "真实统计完成：42项", duration: "3 秒", conversationId, messageIndex: 2 },
];
const conversations = [{ id: conversationId, title: "实际验收会话", messages: [
  {role:"user", text:"创建任务", instant:true},
  {role:"ai", text:"创建成功", instant:true, automation:{taskId,title,cycle:"仅一次",description:"验收",icon:"clock"}},
  {role:"user", text:prompt, instant:true},
  {role:"ai", text:records[6].text, plainText:records[6].text, instant:true, bodyDone:true},
  {role:"user", text:prompt, instant:true},
  {role:"ai", text:records[5].text, plainText:records[5].text, instant:true, bodyDone:true},
  {role:"user", text:prompt, instant:true, sendState:"failed"},
] }];
const task = {id:taskId,title,cycle:"仅一次",description:"验收",status:"已结束",schedule:{cycle:"仅一次",weekdays:[],monthDays:[],yearMonth:12,yearDay:"26号",time:"10:00",customInterval:1,customUnit:"天",customMonthDays:[]},prompt,icon:"clock",sourceConversationId:conversationId,records};

async function openRecords(page) {
  assert.ok(await clickText(page,"自动化任务"));
  await page.waitForFunction(()=>document.body.innerText.includes("已结束"));
  assert.ok(await clickText(page,"已结束"));
  await waitForText(page,title);
  const card = await page.evaluateHandle(title=>[...document.querySelectorAll('[role="button"][aria-pressed]')].find(el=>el.textContent.includes(title)),title);
  assert.ok(card.asElement()); await card.asElement().click();
  assert.ok(await clickText(page,"执行记录"));
  await waitForText(page,records[0].text);
}

for(const mode of ["demo","google"]) test(`定位图钉仅显示真实存在且对应本轮的执行消息：${mode}`, {timeout:60000},async()=>{
  await withPage(browser,app,async({page,mock,errors})=>{
    if(mode==="google"){
      mock.cloudRows.set(owner,{revision:1,conversations});
      mock.automationRows.set(owner,{revision:1,tasks:[task]});
      await page.evaluate(({owner,token})=>{
        localStorage.clear();localStorage.setItem("wb:login-session","google:"+owner);localStorage.setItem("wb:demo-mode","off");localStorage.setItem("wb:model-access",JSON.stringify({token,expiresAt:Date.now()+3600000}));
      },{owner,token:cloudTestToken(owner)});
    }else{
      await page.evaluate(({conversations,task})=>{
        localStorage.setItem("wb:demo-mode","on");
        localStorage.setItem("bluecloud.demo.bluecloud.app.conversations",JSON.stringify(conversations));
        localStorage.setItem("bluecloud.demo.bluecloud.app.automation",JSON.stringify([task]));
      },{conversations,task});
    }
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForSelector('textarea[placeholder="描述任务"]',{timeout:15000});
    await openRecords(page);
    const rows=await page.$$eval(ASIDE+" .group", (items,texts)=>items.filter(el=>texts.some(text=>el.textContent.includes(text))).map(el=>({text:texts.find(text=>el.textContent.includes(text)),pin:!!el.querySelector('button[aria-label="定位到消息位置"]')})),records.map(r=>r.text));
    assert.equal(rows.length,records.length);
    assert.deepEqual(rows.filter(r=>r.pin).map(r=>r.text),[records[5].text,records[6].text],"没有真实对应结果的五条不得渲染图钉，已保存失败与成功保留");
    // 真正鼠标 hover 失败记录，既有成功/失败文案仍在且图钉只在有效记录显示。
    const invalid = await page.evaluateHandle(text=>[...document.querySelectorAll('aside .group')].find(el=>el.textContent.includes(text)),records[0].text);
    await invalid.asElement().hover(); await sleep(250);
    assert.equal(await invalid.asElement().$(PIN),null);
    const valid=await page.evaluateHandle(text=>[...document.querySelectorAll('aside .group')].find(el=>el.textContent.includes(text)),records[5].text);
    await valid.asElement().hover(); await sleep(250);
    const pin=await valid.asElement().$(PIN); assert.ok(pin);
    assert.equal(await pin.evaluate(el=>getComputedStyle(el).opacity),"1");
    await pin.click();
    await page.waitForFunction(({conversationId})=>{
      const root=document.querySelector('[data-chat-scroll][data-conversation-id="'+conversationId+'"]');
      return !!root?.querySelector('[data-message-index="5"] .ai-locate-body')?.getAnimations().length;
    },{timeout:8000},{conversationId});
    await openRecords(page);
    const success=await page.evaluateHandle(text=>[...document.querySelectorAll('aside .group')].find(el=>el.textContent.includes(text)),records[6].text);
    await success.asElement().hover();
    await (await success.asElement().$(PIN)).click();
    await page.waitForFunction(({conversationId})=>!!document.querySelector('[data-chat-scroll][data-conversation-id="'+conversationId+'"] [data-message-index="3"] .ai-locate-body')?.getAnimations().length,{timeout:8000},{conversationId});
    // The same condition is used when opening the task card from its source conversation.
    await page.waitForSelector('[data-automation-card="'+taskId+'"]');
    await page.click('[data-automation-card="'+taskId+'"]');
    await page.waitForSelector(ASIDE);
    assert.ok(await clickText(page,"执行记录"));
    await waitForText(page,records[0].text);
    assert.equal(await page.$$eval(ASIDE+" "+PIN,els=>els.length),2,"会话内的详情入口也只显示可定位记录");
    if (mode === "google") {
      const other="bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
      mock.cloudRows.set(other,{revision:1,conversations:[{id:conversationId,title:"另一账号的同编号对话",messages:[
        {role:"user",text:"另一账号问题",instant:true},{role:"ai",text:"另一账号回答",instant:true}
      ]}]});
      mock.automationRows.set(other,{revision:1,tasks:[task]});
      await page.evaluate(({owner,token})=>{
        localStorage.clear();localStorage.setItem("wb:login-session","google:"+owner);
        localStorage.setItem("wb:demo-mode","off");localStorage.setItem("wb:model-access",JSON.stringify({token,expiresAt:Date.now()+3600000}));
      },{owner:other,token:cloudTestToken(other)});
      await page.reload({waitUntil:"domcontentloaded"});
      await page.waitForSelector('textarea[placeholder="描述任务"]',{timeout:15000});
      await openRecords(page);
      assert.equal(await page.$$eval(ASIDE+" "+PIN,els=>els.length),0,"另一账号同编号会话不是原执行结果，不能显示或定位旧链接");
    }
    assert.deepEqual(errors,[]);
  },mode==="google"?{isolated:true,skipSplash:true,login:false,modelAutostart:false,ready:async()=>{}}:{isolated:true,skipSplash:true});
});
