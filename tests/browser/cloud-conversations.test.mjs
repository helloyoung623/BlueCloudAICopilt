import assert from "node:assert/strict";
import { test } from "node:test";
import { withPage, sendMessage, waitForText, clickSidebarTask, clickText, cloudTestToken, sleep } from "./harness.mjs";
import { createAutomation, openAutomationCardPage, TITLE } from "./support/regression-helpers.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app, browser;
setupBrowserFixture(fixture => { ({ app, browser } = fixture); }, { extraArgs: ["--enable-unsafe-swiftshader"] });
const A = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
const legacyKey = "bluecloud.app.conversations";
async function login(page, owner, clear = false) {
  await page.emulateMediaFeatures([{name:"prefers-reduced-motion",value:"reduce"}]);
  await page.evaluate(({ owner, token, clear }) => {
    if (clear) localStorage.clear();
    localStorage.setItem("wb:login-session", "google:" + owner);
    localStorage.setItem("wb:demo-mode", "off");
    localStorage.setItem("wb:model-access", JSON.stringify({ token, expiresAt: Date.now() + 3600000 }));
  }, { owner, token: cloudTestToken(owner), clear });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 15000 });
}

test("Google 会话仅写云端，模拟新设备可读取，同浏览器换账号不串历史", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    const calls = [];
    page.on("response", async r => {
      if (r.url().includes("/api/conversations")) {
        const req = r.request();
        calls.push({ method: req.method(), status: r.status(), result: (await r.text().catch(() => "")).slice(0, 200) });
      }
    });
    await login(page, A, true);
    await page.evaluate(key => localStorage.setItem(key, JSON.stringify([{ id: 99, title: "旧浏览器数据", messages: [] }])), legacyKey);
    await sendMessage(page, "云端记录验收");
    await waitForText(page, "已收到：云端记录验收");
    for (let i = 0; i < 50 && !(mock.cloudRows.get(A)?.conversations.some(c => c.messages.some(m => m.text.includes("已收到：云端记录验收")))); i++) await sleep(200);
    const result = mock.cloudRows.get(A)?.conversations;
    assert.ok(result?.some(c => c.messages.some(m => m.text.includes("已收到：云端记录验收"))), JSON.stringify({ calls, result, body: await page.evaluate(() => document.body.innerText.slice(-1000)) }));
    assert.match(await page.evaluate(key => localStorage.getItem(key), legacyKey), /旧浏览器数据/);
    assert.doesNotMatch(await page.evaluate(key => localStorage.getItem(key), legacyKey), /云端记录验收/);
    await login(page, A, true);
    await waitForText(page, "云端记录验收");
    await clickSidebarTask(page, "云端记录验收");
    await waitForText(page, "已收到：云端记录验收");
    await login(page, B, true);
    assert.equal(await page.evaluate(() => document.body.innerText.includes("云端记录验收")), false);
    assert.equal(mock.cloudRows.has(B), false);
    await login(page, A, true);
    await waitForText(page, "云端记录验收");
  }, { isolated: true, skipSplash: true, login: false, modelAutostart: false, ready: async () => {} });
});


test("云端写失败不回落浏览器，阻止无提示离开并允许重试", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await login(page, A, true);
    mock.cloudFailWrite = true;
    await sendMessage(page, "云端保存失败验收");
    await waitForText(page, "已收到：云端保存失败验收");
    await waitForText(page, "聊天记录未保存到云端，请重试。");
    assert.equal(await page.evaluate(key => localStorage.getItem(key), legacyKey), null);
    assert.equal(await page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true }))), false);
    mock.cloudFailWrite = false;
    assert.ok(await clickText(page, "重试保存"));
    await page.waitForFunction(()=>!document.body.innerText.includes("聊天记录未保存到云端，请重试。"));
    assert.equal(await page.evaluate(()=>document.body.innerText.includes("聊天记录已保存到云端")),false);
    assert.ok(mock.cloudRows.get(A)?.conversations.some(c => c.messages.some(m => m.text.includes("已收到：云端保存失败验收"))));
    assert.equal(await page.evaluate(key => localStorage.getItem(key), legacyKey), null);
  }, { isolated: true, skipSplash: true, login: false, modelAutostart: false, ready: async () => {} });
});

test("Google 自动化云端保存，保留源对话与真实设置，换账号不串，失败可重试", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    const key = "bluecloud.app.automation";
    await login(page, A, true);
    await page.evaluate(key => localStorage.setItem(key, JSON.stringify([{id: "old", title: "旧本地自动化"}])), key);
    await createAutomation(page, mock);
    for (let i = 0; i < 50 && !mock.automationRows.get(A)?.tasks.length; i++) await sleep(200);
    const first = mock.automationRows.get(A)?.tasks[0];
    assert.ok(first, "新建应写到云端");
    assert.equal(await page.evaluate(()=>/自动化任务(?:正在同步到云端|已保存到云端)/.test(document.body.innerText)),false,"正常同步不弹出状态 Toast");
    assert.equal(first.records.length, 0);
    assert.ok(mock.cloudRows.get(A)?.conversations.some(c => c.id === first.sourceConversationId));
    assert.match(await page.evaluate(key => localStorage.getItem(key), key), /旧本地自动化/);
    // 模拟已持久化的真实执行回执，完整恢复 records 和源会话图钉。
    mock.automationRows.get(A).tasks[0].records = [{ id: "run-test", time: "09:30", status: "成功", text: "云端已保存回执", conversationId: first.sourceConversationId, messageIndex: 0 }];
    await login(page, A, true);
    await openAutomationCardPage(page);
    await waitForText(page, TITLE);
    assert.ok(await page.evaluate(title => {
      const card = [...document.querySelectorAll('div[role="button"][data-kubai-trigger]')].find(n => n.textContent.includes(title));
      if (!card) return false; card.click(); return true;
    }, TITLE));
    await waitForText(page, "执行记录");
    assert.ok(await clickText(page, "执行记录"));
    await waitForText(page, "云端已保存回执");
    // 暂停改动失败时不可冒充已保存，也不可写到浏览器。
    mock.automationFailWrite = true;
    assert.ok(await page.evaluate(() => {
      const button = document.querySelector('button[aria-label="关闭详情"]');
      if (!button) return false; button.click(); return true;
    }));
    await page.waitForSelector('button[aria-label^="暂停 "]');
    await page.click('button[aria-label^="暂停 "]');
    await waitForText(page, "自动化任务未保存到云端，请重试。", 8000);
    assert.equal(await page.evaluate(key => localStorage.getItem(key), key), null);
    assert.equal(await page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true }))), false);
    mock.automationFailWrite = false;
    assert.ok(await clickText(page, "重试保存"));
    await page.waitForFunction(()=>!document.body.innerText.includes("自动化任务未保存到云端，请重试。"));
    assert.equal(await page.evaluate(()=>document.body.innerText.includes("自动化任务已保存到云端")),false);
    assert.equal(mock.automationRows.get(A).tasks[0].status, "已暂停");
    assert.equal(mock.automationRows.get(A).tasks[0].records[0].text, "云端已保存回执");
    await login(page, B, true);
    assert.ok(await clickText(page, "自动化任务"));
    assert.equal(await page.evaluate(() => document.body.innerText.includes("汇总未读邮件")), false);
    assert.equal(mock.automationRows.has(B), false);
  }, { isolated: true, skipSplash: true, login: false, modelAutostart: false, ready: async () => {} });
});


test("Google 静态品牌兜底不强制等待动画，仍等待数据，失败可重试", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    // 让 WebGL 不可用，确认品牌静态 fallback。重启模拟冷启动，云端门控独立于旧 splash。
    await page.evaluateOnNewDocument(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function(type, ...args) {
        return /webgl/.test(type) ? null : original.call(this, type, ...args);
      };
    });
    await page.evaluate(({ owner, token }) => {
      localStorage.clear();
      sessionStorage.removeItem("wb:logo-splash-done");
      localStorage.setItem("wb:login-session", "google:" + owner);
      localStorage.setItem("wb:demo-mode", "off");
      localStorage.setItem("wb:model-access", JSON.stringify({ token, expiresAt: Date.now() + 3600000 }));
    }, { owner: A, token: cloudTestToken(A) });
    mock.automationReadDelay = 650;
    mock.automationFailRead = true;
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForSelector("[data-logo-splash]");
    await page.waitForSelector("[data-logo-splash-fallback]");
    assert.ok(await page.evaluate(() => document.querySelector('[data-logo-splash] [class="sr-only"]')?.textContent.includes("正在加载")));
    // 屏幕阅读器仍可读加载说明；肉眼看不到文字。
    assert.ok(await page.evaluate(() => {
      const r = document.querySelector('[data-logo-splash] [class="sr-only"]').getBoundingClientRect();
      return r.width <= 1 && r.height <= 1;
    }));
    assert.equal(await page.$('textarea[placeholder="描述任务"]'), null);
    await waitForText(page, "暂时无法读取云端聊天记录、自动化任务或项目，请重试。");
    assert.equal(await page.$("[data-logo-splash]"), null);
    assert.ok(await page.evaluate(() => document.body.innerText.includes("退出登录")));
    mock.automationFailRead = false;
    mock.automationReadDelay = 1100;
    assert.ok(await clickText(page, "重试"));
    await page.waitForSelector("[data-logo-splash]");
    // 即使静态 fallback/动画已经完成，仍等云端读取完成。
    await sleep(250);
    assert.equal(await page.$('textarea[placeholder="描述任务"]'), null);
    await page.waitForSelector('textarea[placeholder="描述任务"]', {timeout: 5000});
    assert.equal(await page.$("[data-logo-splash]"), null);
  }, { isolated: true, skipSplash: true, login: false, modelAutostart: false, ready: async () => {} });
});


test("Google 快速加载仍播完一轮品牌翻转，慢请求播完后继续等待数据", {timeout:30000}, async () => {
  await withPage(browser, app, async ({page,mock}) => {
    await page.emulateMediaFeatures([{name:"prefers-reduced-motion",value:"no-preference"}]);
    const start = async (owner, delay) => {
      mock.automationReadDelay = 50;
      mock.cloudProjectsReadDelay = delay;
      await page.evaluate(({ owner, token }) => {
        localStorage.clear();
        localStorage.setItem("wb:login-session", "google:" + owner);
        localStorage.setItem("wb:demo-mode", "off");
        localStorage.setItem("wb:model-access", JSON.stringify({ token, expiresAt: Date.now() + 3600000 }));
      }, {owner,token:cloudTestToken(owner)});
      await page.reload({waitUntil:"domcontentloaded"});
      await page.waitForFunction(() => {
        const canvas = document.querySelector("[data-logo-splash] canvas");
        return canvas && getComputedStyle(canvas).visibility === "visible";
      }, {timeout:5000});
      return Date.now();
    };
    const fast = await start(A, 50);
    await sleep(300);
    assert.equal(await page.$('textarea[placeholder="描述任务"]'), null, "云端很快返回也不提前卸载动画");
    await page.waitForSelector('textarea[placeholder="描述任务"]', {timeout:7000});
    assert.ok(Date.now() - fast >= 3450, "真实 0.7s 停留与 3s 翻转需完整播放");
    assert.equal(await page.$("[data-logo-splash]"), null);
    const slow = await start(B, 5300);
    await sleep(3900);
    assert.ok(Date.now() - slow >= 3700);
    assert.ok(await page.$("[data-logo-splash]"), "翻转播完而云端仍未就绪，保持品牌标志");
    assert.equal(await page.$('textarea[placeholder="描述任务"]'), null);
    await page.waitForSelector('textarea[placeholder="描述任务"]', {timeout:5000});
    assert.equal(await page.$("[data-logo-splash]"), null);
  }, {isolated:true,skipSplash:true,login:false,modelAutostart:false,ready:async()=>{}});
});

test("打开的 Google 页面空闲时接收后台执行和新会话；有未保存修改时保护本地内容", async () => {
  await withPage(browser,app,async({page,mock})=>{
    const task = {id:"scheduled",title:"后台验证",cycle:"每天",description:"每天 09:00",status:"已启用",schedule:{cycle:"每天",weekdays:[],monthDays:[],yearMonth:1,yearDay:"1号",time:"09:00",customInterval:1,customUnit:"天",customMonthDays:[]},prompt:"后台验证",icon:"clock",records:[]};
    mock.automationRows.set(A,{revision:1,tasks:[task]});
    mock.cloudRows.set(A,{revision:1,conversations:[]});
    await login(page,A,true);
    await openAutomationCardPage(page);
    await waitForText(page,"后台验证");
    const id=Date.now();
    const record={id:"scheduled-run",time:"09:00",status:"成功",text:"真实后台结果",conversationId:id,messageIndex:0};
    mock.automationRows.set(A,{revision:2,tasks:[{...task,records:[record]}]});
    mock.cloudRows.set(A,{revision:2,conversations:[{id,title:"后台执行新会话",messages:[{role:"user",text:"后台验证"},{role:"ai",text:"<p>真实后台结果</p>",plainText:"真实后台结果",instant:true}]}]});
    await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
    await waitForText(page,"后台执行新会话");
    assert.ok(await page.evaluate(()=>{const card=[...document.querySelectorAll('div[role="button"][data-kubai-trigger]')].find(n=>n.textContent.includes("后台验证"));if(!card)return false;card.click();return true;}));
    await waitForText(page,"执行记录");
    assert.ok(await clickText(page,"执行记录"));
    await waitForText(page,"真实后台结果");
    // An unsaved detail edit has not reached the cloud-session queue yet.
    assert.ok(await clickText(page,"详情"));
    const titleInput='aside[aria-label="自动化任务详情"] input';
    await page.waitForSelector(titleInput);
    await page.click(titleInput);
    await page.type(titleInput,"未保存草稿");
    await page.waitForSelector('[data-automation-dirty="true"]');
    mock.automationRows.set(A,{revision:3,tasks:[{...task,records:[{...record,text:"新云端结果"}]}]});
    await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
    await waitForText(page,"云端自动化执行记录有更新；请先保存当前编辑，再刷新查看。");
    assert.match(await page.$eval(titleInput,input=>input.value),/未保存草稿/);
    // A failed local save must never be discarded by the scheduler refresh.
    assert.ok(await page.evaluate(()=>{const button=document.querySelector('button[aria-label="关闭详情"]');if(!button)return false;button.click();return true;}));
    mock.automationRows.set(A,{revision:2,tasks:[{...task,records:[record]}]});
    mock.automationFailWrite=true;
    await page.click('button[aria-label^="暂停 "]');
    await waitForText(page,"自动化任务未保存到云端，请重试。",8000);
    mock.automationRows.set(A,{revision:3,tasks:[{...task,records:[{...record,text:"更新后的云端记录"}]}]});
    await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
    await waitForText(page,"云端自动化执行记录有更新；请先保存当前编辑，再刷新查看。");
    assert.ok(await clickText(page,"已暂停"));
    await page.waitForSelector('button[aria-label^="启用 "]');
    assert.equal(mock.automationRows.get(A).revision,3);
  },{isolated:true,skipSplash:true,login:false,modelAutostart:false,ready:async()=>{}});
});

test("Google 材料轮次在请求构造后标记，云端回答关联原操作，后续普通问答不回放材料", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await login(page, A, true);
    const question = "请阅读隔离样本.md";
    await sendMessage(page, question);
    await waitForText(page, "已收到：" + question);
    assert.equal(mock.calls.at(-1).body.materials.entries[0].error, "missing");
    const saved = () => mock.cloudRows.get(A)?.conversations.find(c =>
      c.messages.some(m => m.role === "ai" && m.plainText === "已收到：" + question));
    for (let i = 0; i < 50 && !saved(); i++) await sleep(200);
    const conversation = saved();
    assert.ok(conversation);
    const prompt = conversation.messages.find(m => m.role === "user" && m.text === question);
    const answer = conversation.messages.find(m => m.role === "ai" && m.plainText === "已收到：" + question);
    assert.ok(prompt.operationId);
    assert.equal(answer.replyToOperationId, prompt.operationId);
    assert.deepEqual(answer.contextScope, { owner: A, demo: false, conversationId: conversation.id, projectId: null });
    assert.equal(prompt.materialTurn, true);
    assert.equal(answer.materialTurn, true);

    await sendMessage(page, "普通提问");
    await waitForText(page, "已收到：普通提问");
    const next = mock.calls.at(-1).body;
    assert.deepEqual(next.messages, [{ role: "user", content: "普通提问" }]);
    assert.equal(next.materials, undefined);
    assert.doesNotMatch(JSON.stringify(next.turnContext ?? {}), /隔离样本/);
  }, { isolated: true, skipSplash: true, login: false, modelAutostart: false, ready: async () => {} });
});
