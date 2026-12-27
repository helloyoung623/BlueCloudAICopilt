import assert from "node:assert/strict";
import { test } from "node:test";
import { withPage, sendMessage, waitForText, waitForIdle, waitForPause, cloudTestToken, sleep } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";
let app, browser;
setupBrowserFixture(fixture => ({ app, browser } = fixture));
const OWNER = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const options = { isolated: true, skipSplash: true, login: false, modelAutostart: false, ready: async () => {} };
async function login(page) {
  page.on("dialog", dialog => { if (dialog.type() === "beforeunload") void dialog.accept(); });
  await page.emulateMediaFeatures([{ name:"prefers-reduced-motion", value:"reduce" }]);
  await page.evaluate(({owner,token}) => {
    localStorage.clear();
    localStorage.setItem("wb:login-session","google:"+owner);
    localStorage.setItem("wb:demo-mode","off");
    localStorage.setItem("wb:model-access",JSON.stringify({token,expiresAt:Date.now()+3600000}));
  },{owner:OWNER,token:cloudTestToken(OWNER)});
  await page.reload({waitUntil:"domcontentloaded"});
  await page.waitForSelector('textarea[placeholder="描述任务"]',{timeout:15000});
}
async function until(predicate,label) {
  for (let n=0;n<80&&!predicate();n++) await sleep(100);
  assert.ok(predicate(),label);
}
const messages = mock => (mock.cloudRows.get(OWNER)?.conversations??[]).flatMap(c=>c.messages);
const savedAnswer = (mock,title) => messages(mock).find(m=>m.role==="ai"&&m.text.includes(title));
const doc = title=>({name:title,purpose:"隔离测试",modules:[{title:"概览",items:["资料"],source:"项目资料"}]});
async function workbench(page,mock,title) {
  mock.hold();
  assert.ok(await sendMessage(page,"帮我搭建"+title));
  const run=await mock.waitForSession();
  await waitForPause(page);
  assert.ok(run.write('event: intent.mode\ndata: {"mode":"workbench"}\n\n'));
  assert.ok(run.workbenchBuild(doc(title)));
  run.beginAnswer("已搭建"+title);
  run.finish();
  await waitForIdle(page);
}
function response(res,code,body) {
  res.writeHead(code,{"Content-Type":"application/json"});res.end(JSON.stringify(body));
}
test("工作台 HTTP200 假回执且只读不可用：保留临时预览，真实正文未确认，不自动重放", {timeout:90000}, async()=>{
  await withPage(browser,app,async({page,mock})=>{
    await login(page);
    let puts=0,reads=0;
    const original=mock.handleCloudWorkbenches;
    mock.handleCloudWorkbenches=(req,res)=>{
      if(req.method==="PUT"){puts++;return response(res,200,{ok:true});}
      if(req.method==="GET"&&new URL(req.url,"http://localhost").searchParams.has("id")){reads++;return response(res,503,{ok:false});}
      return original(req,res);
    };
    await workbench(page,mock,"未确认工作台");
    await waitForText(page,"尚未确认保存",15000);
    await until(()=>savedAnswer(mock,"未确认工作台")?.text.includes("尚未确认保存"),"未确认事实真实写回原对话");
    await page.waitForSelector("[data-workbench-card]",{timeout:12000});
    assert.ok(savedAnswer(mock,"未确认工作台")?.workbench?.doc,"临时doc保留在原回答");
    assert.equal(mock.cloudWorkbenches.size,0);
    assert.equal(puts,1);
    assert.equal(reads,1);
  },options);
});
test("工作台迟到保存：不阻塞正文和新任务，回执到达后撤掉原轮未确认说明", {timeout:90000}, async()=>{
  await withPage(browser,app,async({page,mock})=>{
    await login(page);
    let release;
    const gate=new Promise(resolve=>{release=resolve;});
    const original=mock.handleCloudWorkbenches;
    let puts=0;
    mock.handleCloudWorkbenches=async(req,res)=>{
      if(req.method==="PUT"){puts++;await gate;}
      return original(req,res);
    };
    try {
      await workbench(page,mock,"迟到工作台");
      await waitForText(page,"尚未确认保存",15000);
      assert.equal(mock.cloudWorkbenches.size,0);
      release();
      await until(()=>savedAnswer(mock,"迟到工作台")?.workbench?.artifactId&&!savedAnswer(mock,"迟到工作台").text.includes("尚未确认保存"),"真实已保存且原有说明撤除");
      assert.equal(puts,1);
      assert.equal(mock.cloudWorkbenches.size,1);
    } finally {release();}
  },options);
});
test("自动化创建存储失败且无法读回：不伪造云端成功、不重新执行工具", {timeout:90000}, async()=>{
  await withPage(browser,app,async({page,mock})=>{
    await login(page);
    const original=mock.handleCloudAutomation;
    let puts=0,reads=0;
    mock.handleCloudAutomation=(req,res)=>{
      if(req.method==="PUT"){puts++;return response(res,503,{ok:false});}
      if(puts&&req.method==="GET"){reads++;return response(res,503,{ok:false});}
      return original(req,res);
    };
    mock.hold();
    assert.ok(await sendMessage(page,"新建每天提醒隔离任务"));
    const run=await mock.waitForSession();
    await waitForPause(page);
    assert.ok(run.createAutomationTask({title:"隔离任务"}));
    run.beginAnswer("已创建隔离任务");
    run.finish();
    await waitForIdle(page);
    await waitForText(page,"尚未确认保存",15000);
    await until(()=>savedAnswer(mock,"隔离任务")?.text.includes("尚未确认保存"),"保存失败事实写入原回答");
    assert.equal(mock.automationRows.get(OWNER)?.tasks.length??0,0);
    assert.equal(mock.calls.length,1);
    assert.ok(reads>=1);
    assert.equal(puts,1);
    const receipt=messages(mock).find(m=>m.role==="user"&&m.automationReceipts);
    assert.ok(Object.values(receipt.automationReceipts).includes("applied"),"原操作去重回执保留");
    await page.waitForSelector("[data-automation-card]",{timeout:12000});
    assert.ok(savedAnswer(mock,"隔离任务")?.automation?.taskId,"真实内存插入卡片仍保留");
  },options);
});
test("演示工作台、自动化创建只使用现有浏览器演示会话，绝不写Google云端", {timeout:90000}, async()=>{
  await withPage(browser,app,async({page,mock})=>{
    await page.emulateMediaFeatures([{name:"prefers-reduced-motion",value:"reduce"}]);
    await workbench(page,mock,"演示工作台");
    await page.waitForSelector("[data-workbench-card]",{timeout:12000});
    assert.equal(mock.cloudWorkbenches.size,0);
    assert.doesNotMatch(await page.$eval("body",el=>el.innerText),/尚未确认保存/);
    mock.hold();
    assert.ok(await sendMessage(page,"新建每天演示提醒"));
    const run=await mock.waitForSession();
    await waitForPause(page);
    assert.ok(run.createAutomationTask({title:"演示提醒任务"}));
    run.beginAnswer("已创建演示提醒任务");
    run.finish();
    await waitForIdle(page);
    await page.waitForSelector("[data-automation-card]",{timeout:12000});
    assert.equal(mock.automationRows.size,0);
    assert.doesNotMatch(await page.$eval("body",el=>el.innerText),/尚未确认保存/);
  },{isolated:true,skipSplash:true});
});
test("Google自动化迟到同revision回执确认后只清原回答说明，任务只保存一份", {timeout:90000}, async()=>{
  await withPage(browser,app,async({page,mock})=>{
    await login(page);
    let release;
    const gate=new Promise(resolve=>{release=resolve;});
    const original=mock.handleCloudAutomation;
    let puts=0;
    mock.handleCloudAutomation=async(req,res)=>{
      if(req.method==="PUT"){puts++;await gate;}
      return original(req,res);
    };
    try {
      mock.hold();
      assert.ok(await sendMessage(page,"新建每天迟到确认任务"));
      const run=await mock.waitForSession();
      await waitForPause(page);
      assert.ok(run.createAutomationTask({title:"迟到确认任务"}));
      run.beginAnswer("已创建迟到确认任务");
      run.finish();
      await waitForIdle(page);
      await waitForText(page,"尚未确认保存",15000);
      assert.equal(mock.automationRows.get(OWNER)?.tasks.length??0,0);
      release();
      await until(()=>mock.automationRows.get(OWNER)?.tasks.length===1&&!savedAnswer(mock,"迟到确认任务")?.text.includes("尚未确认保存"),"只在实际持久化后撤除提示");
      await sleep(1250); // React 后续原保存 effect 不得重复写。
      assert.equal(puts,1);
      assert.equal(mock.automationRows.get(OWNER)?.tasks.length,1);
    } finally {release();}
  },options);
});
