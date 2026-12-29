import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_TEXTAREA, clickSidebarTask, withPage, startInRealMode, waitForText } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app, browser;
setupBrowserFixture(fixture => { ({app,browser}=fixture); });
const card='[data-testid="connector-request-card"]';
const record='[data-testid="connector-request-record"]';
const successTask="连接器模拟连接演示";
const failureTask=successTask;
const isPending = (page,title) => page.evaluate(title => {
  const node=[...document.querySelectorAll(".sidebar-scroll *")].find(n=>n.children.length===0&&n.textContent.trim()===title);
  return Boolean(node?.closest('[data-sidebar-drag-row]')?.textContent.includes("待确认"));
}, title);
async function openPopup(page){
  const newTarget = browser.waitForTarget(t=>t.opener()===page.target() && t.type()==="page",{timeout:10000});
  await page.click(card+' button[aria-busy]');
  const popup = await (await newTarget).page();
  await popup.waitForSelector('main button');
  await page.waitForSelector(card+'[data-status="connecting"]');
  return popup;
}
async function finishPopup(popup, outcome){
  assert.deepEqual(await popup.$$eval('main button',nodes=>nodes.map(e=>e.textContent)),["模拟连接成功","模拟连接失败"]);
  assert.deepEqual(await popup.$$eval('main button',nodes=>nodes.map(e=>getComputedStyle(e).backgroundColor)),["rgb(30, 99, 245)","rgb(229, 62, 62)"]);
  await popup.bringToFront();
  await popup.click('main button[data-outcome="'+outcome+'"]').catch(e=>{if(!popup.isClosed()) throw e});
}

test("演示连接卡取代输入框：原五条顺序不变、实际模拟跳出、成功返回后同一过程更新", {timeout:90000}, async()=>{
  await withPage(browser,app,async({page,mock,errors})=>{
    assert.deepEqual(await page.$$eval('[data-sidebar-drop-zone="tasks"] [data-sidebar-task-row] p', rows=>rows.slice(0,6).map(row=>row.textContent.trim())),
      ["意图确认演示（单个问题）","意图确认演示（多个问题）","删除审批演示","找出最近一周的邮件","找文件",successTask]);
    assert.ok(await clickSidebarTask(page,successTask));
    await page.waitForSelector(card);
    await page.waitForSelector(record);
    assert.deepEqual(await page.$$eval('[data-testid="process-connector-request"] button[aria-expanded]', nodes=>nodes.map(e=>e.getAttribute("aria-expanded"))),["false"]);
    assert.equal(await page.$eval(record,e=>!!e.offsetHeight),true);
    assert.equal(await isPending(page,successTask),true);
    assert.equal(await page.$(CHAT_TEXTAREA),null);
    assert.match(await page.$eval(record,e=>e.textContent),/正在等你连接 M365/);
    const metrics=await page.$eval(card,e=>({width:e.getBoundingClientRect().width, radius:getComputedStyle(e).borderRadius, icons:[...e.querySelectorAll('img')].map(i=>[i.getBoundingClientRect().width,i.getBoundingClientRect().height,i.naturalWidth])}));
    assert.equal(metrics.radius,"16px");
    assert.ok(metrics.width>=768 && metrics.width<=800);
    assert.deepEqual(metrics.icons.map(a=>a.slice(0,2)),[[16,16],[32,32],[16,16]]);
    assert.ok(metrics.icons.every(a=>a[2]>0));
    const popup = await openPopup(page);
    assert.match(await popup.$eval('main p',e=>e.textContent),/仅用于演示/);
    assert.equal(await isPending(page,successTask),true);
    assert.equal(await page.$eval(card+' button[aria-busy]', e=>e.disabled),true);
    assert.equal(await page.$eval(card+' button[aria-busy]', e=>getComputedStyle(e).backgroundColor),"rgb(153, 195, 255)");
    assert.ok(await clickSidebarTask(page,"意图确认演示（单个问题）"));
    assert.ok(await clickSidebarTask(page,successTask));
    assert.equal(await page.$eval(card,e=>e.dataset.status),"connecting");
    await finishPopup(popup,"success");
    await page.waitForSelector(record+'[data-status="connected"]');
    assert.equal(await page.$(card),null);
    assert.equal(await isPending(page,successTask),false);
    assert.match(await page.$eval(record,e=>e.textContent),/连接 M365 成功/);
    assert.equal(await page.$eval(record+' img',e=>e.getAttribute("src")),"/assets/connector-logo-m365.svg");
    await page.waitForSelector('[data-testid="connector-demo-continuation"][data-progress="0"]');
    assert.equal(await page.$('.ai-locate-body'),null);
    await page.waitForSelector('[data-testid="connector-demo-continuation"][data-progress="1"]');
    await page.waitForSelector('[data-testid="connector-demo-continuation"][data-progress="2"]');
    const closed='[data-testid="process-connector-request"] [data-process-phase="closed"]';
    await page.waitForSelector(closed);
    assert.match(await page.$eval(closed,e=>e.textContent),/用时 \d+ 秒/);
    assert.equal(await page.$(record),null);
    await page.waitForSelector('.ai-locate-body');
    const initial=await page.$eval('.ai-locate-body',e=>e.textContent.length);
    assert.ok(initial<45,"正文没有整段出现");
    await page.click(closed+' button[aria-expanded="false"]');
    await page.waitForSelector(record+'[data-status="connected"]');
    assert.deepEqual(await page.$$eval('[data-testid="process-connector-request"] button[aria-expanded]', nodes=>nodes.map(e=>e.getAttribute("aria-expanded"))),["true","false","false"]);
    assert.equal(await page.$eval(record,e=>!!e.offsetHeight),true);
    await waitForText(page,"感谢您的邮件，我已收到，会尽快确认相关事项并回复您。");
    await page.waitForFunction(()=>[...document.querySelectorAll(".ac-actions span")].some(e=>/^\d{2}:\d{2}$/.test(e.textContent)));
    await page.waitForSelector(CHAT_TEXTAREA);
    assert.equal(mock.calls.length,0);
    assert.deepEqual(errors,[]);
  },{isolated:true,skipSplash:true});
});

test("失败独立演示：返回后完整等待15秒，Toast及原卡片恢复，重试和取消有效", {timeout:90000}, async()=>{
  await withPage(browser,app,async({page,mock,errors})=>{
    assert.ok(await clickSidebarTask(page,failureTask));
    await page.waitForSelector(card);
    const popup=await openPopup(page);
    // Stay in simulated authorization page without starting the return timeout.
    await popup.bringToFront();
    await new Promise(r=>setTimeout(r,1600));
    assert.equal(await page.$eval(card,e=>e.dataset.status),"connecting");
    const returned=Date.now();
    await finishPopup(popup,"timeout");
    await page.bringToFront();
    await new Promise(r=>setTimeout(r,1000));
    assert.equal(await page.$eval(card,e=>e.dataset.status),"connecting");
    assert.equal(await isPending(page,failureTask),true);
    await page.waitForSelector(card+'[data-status="failed"]',{timeout:20000});
    const elapsed=Date.now()-returned;
    assert.ok(elapsed>=14700 && elapsed<19000, `return timeout took ${elapsed} ms`);
    await waitForText(page,"连接失败，请重新连接");
    assert.equal(await page.$eval(card+' h2',e=>e.textContent),"等待你连接 M365");
    assert.equal(await page.$eval(card+' button[aria-busy]', e=>e.textContent.trim()),"连接 M365");
    assert.equal(await page.$eval(card+' button[aria-busy]',e=>e.disabled),false);
    assert.equal(await isPending(page,failureTask),true);
    assert.equal(await page.$(CHAT_TEXTAREA),null);
    const retry=await openPopup(page);
    assert.deepEqual(await retry.$$eval('main button',nodes=>nodes.map(e=>e.textContent)),["模拟连接成功","模拟连接失败"]);
    await page.bringToFront();
    await page.click(card+' button[aria-label="取消连接"]');
    const closed='[data-testid="process-connector-request"] [data-process-phase="closed"]';
    await page.waitForSelector(closed);
    assert.match(await page.$eval(closed,e=>e.textContent),/用时 \d+ 秒/);
    assert.equal(await page.$(record),null);
    await page.click(closed+' button[aria-expanded="false"]');
    await page.waitForSelector(record+'[data-status="cancelled"]');
    assert.match(await page.$eval(record,e=>e.textContent),/用户已取消连接 M365/);
    assert.equal(await page.$eval(record+' [data-tool-icon="react-cancel"] img', img=>img.getAttribute("src")), "/assets/react-cancel.svg");
    assert.deepEqual(await page.$$eval('[data-testid="process-connector-request"] button[aria-expanded]',nodes=>nodes.map(e=>e.getAttribute("aria-expanded"))),["true","false"]);
    // The standalone cancellation action remains visible; expanding the tool group never hides it.
    await page.click(closed+' button[aria-expanded="false"]');
    assert.deepEqual(await page.$$eval('[data-testid="process-connector-request"] button[aria-expanded]',nodes=>nodes.map(e=>e.getAttribute("aria-expanded"))),["true","true"]);
    assert.equal(await page.$eval(record,e=>!!e.offsetHeight),true);
    assert.equal(await isPending(page,failureTask),false);
    assert.equal(await page.$(card),null);
    await page.waitForSelector(CHAT_TEXTAREA);
    assert.equal(mock.calls.length,0);
    await startInRealMode(page);
    assert.equal(await page.evaluate(t=>Array.from(document.querySelectorAll(".sidebar-scroll *")).some(e=>e.children.length===0&&t.includes(e.textContent.trim())),[successTask,failureTask]),false);
    assert.deepEqual(errors,[]);
  },{isolated:true,skipSplash:true});
});
