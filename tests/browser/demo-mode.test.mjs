import { switchFixtureMode } from "./harness.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { clickText, sendMessage, waitForIdle, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const DIALOG = '[role="dialog"]';
const opts = { modelAutostart: false, skipSplash: true };

test("演示模式有完整凭证时仍使用独立智谱凭证", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await page.evaluate(() => {
      localStorage.setItem("wb:demo-mode", "on");
      localStorage.setItem("wb:model-access", JSON.stringify({ token: "full-token", expiresAt: Date.now() + 3600000 }));
      localStorage.removeItem("wb:demo-model-access");
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]');
    await page.type('textarea[placeholder="描述任务"]', "你好");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.body.innerText.includes("已收到：你好"), { timeout: 10000 });
    assert.equal(mock.calls.length, 1);
    assert.equal(mock.calls[0].body.model, "zhipu");
    assert.equal(mock.calls[0].body.modelToken, "browser-demo-token");
  }, opts);
});

test("演示与非演示会话分开保存，切换和刷新后保留各自数据", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => document.body.innerText.includes("独立任务：竞品分析"), { timeout: 10000 });

    await switchFixtureMode(page, false);
    await page.waitForFunction(() => localStorage.getItem("wb:demo-mode") === "off", { timeout: 8000 });
    await page.waitForFunction(() => !document.body.innerText.includes("独立任务：竞品分析"), { timeout: 8000 });
    await page.waitForSelector(DIALOG, { hidden: true });
    await page.waitForFunction(() => document.querySelector(".demo-mode-page")?.getAnimations().length === 0);
    await sendMessage(page, "真实模式测试消息");
    await page.waitForFunction(() => document.body.innerText.includes("已收到：真实模式测试消息"), { timeout: 10000 });
    await waitForIdle(page);

    await switchFixtureMode(page, true);
    await page.waitForFunction(() => document.body.innerText.includes("独立任务：竞品分析"), { timeout: 8000 });
    await page.waitForFunction(() => document.querySelector(".demo-mode-page")?.getAnimations().length === 0);
    assert.ok(!(await page.evaluate(() => document.body.innerText.includes("真实模式测试消息"))));
    await sendMessage(page, "样本模式测试消息");
    await page.waitForFunction(() => document.body.innerText.includes("已收到：样本模式测试消息"), { timeout: 10000 });
    await waitForIdle(page);
    // 演示模式的用户操作只写内存、不落盘；真实模式照常落 localStorage。
    // 所以这里只断言真实数据落盘，演示消息在页面内可见即可。
    await page.waitForFunction(() => {
      const real = localStorage.getItem("bluecloud.app.conversations") || "";
      const demo = localStorage.getItem("bluecloud.demo.bluecloud.app.conversations") || "";
      return real.includes("真实模式测试消息") && !demo.includes("样本模式测试消息");
    }, { timeout: 8000 });
    assert.ok(await page.evaluate(() => document.body.innerText.includes("样本模式测试消息")));
    await page.reload({ waitUntil: "domcontentloaded" });
    // 刷新回到演示模式的初始 mock：演示消息消失，真实数据仍与演示隔离。
    await page.waitForFunction(() => !document.body.innerText.includes("样本模式测试消息"), { timeout: 10000 });
    assert.ok(!(await page.evaluate(() => document.body.innerText.includes("真实模式测试消息"))));
  }, opts);
});

test("旧版遗留的演示缓存自动清掉，回到初始 mock；真实模式数据保留", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => {
      localStorage.clear();
      localStorage.setItem(
        "bluecloud.demo.bluecloud.app.conversations",
        JSON.stringify([{ id: 999, title: "旧版演示缓存任务", messages: [] }]),
      );
      localStorage.setItem("bluecloud.demo.bluecloud.app.demoSeedVersion", "10");
      localStorage.setItem(
        "bluecloud.app.conversations",
        JSON.stringify([{ id: 1000, title: "真实模式保留任务", messages: [] }]),
      );
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => document.body.innerText.includes("独立任务：竞品分析"), { timeout: 10000 });

    assert.ok(!(await page.evaluate(() => document.body.innerText.includes("旧版演示缓存任务"))));
    const after = await page.evaluate(() => ({
      demo: localStorage.getItem("bluecloud.demo.bluecloud.app.conversations") || "",
      real: localStorage.getItem("bluecloud.app.conversations") || "",
      epoch: localStorage.getItem("wb:demo-storage-epoch"),
    }));
    assert.ok(!after.demo.includes("旧版演示缓存任务"), "旧演示数据已从基线清掉");
    assert.ok(after.demo.includes("独立任务：竞品分析") || after.demo.includes("竞品分析"), "演示基线已重新注入");
    assert.ok(after.real.includes("真实模式保留任务"), "真实模式数据不被清理");
    assert.equal(after.epoch, "memory-v1");
  }, opts);
});

const loginOptions = {
  ...opts, isolated: true, login: false,
  ready: page => page.waitForSelector(".login-alternatives"),
};
async function openGoogle(page) {
  await page.hover(".login-alternatives > button");
  await page.click(".login-alternatives__items button");
  await page.waitForSelector(".mpd-input");
}
test("首次打开先登录，微软提示开发中，演示直达且没有顶部切换入口", async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.click(".login-submit");
    await page.waitForFunction(() => document.body.innerText.includes("该登录方式在开发中"));
    await page.hover(".login-alternatives > button");
    await page.waitForSelector(".login-alternatives__items");
    await page.keyboard.press("Escape");
    await page.waitForSelector(".login-alternatives__items", { hidden: true });
    await page.setViewport({ width: 390, height: 844, hasTouch: true });
    await page.tap(".login-alternatives > button");
    await page.tap(".login-alternatives__items button:last-child");
    await page.waitForSelector("[data-home-view]");
    assert.equal(await page.evaluate(() => localStorage.getItem("wb:demo-mode")), "on");
    assert.equal(await page.$(".demo-mode-bar"), null);
    await page.reload();
    await page.waitForSelector("[data-home-view]");
  }, loginOptions);
});

test("密码输错、验证中取消、授权失败均不进入真实模式", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await openGoogle(page);
    await page.keyboard.type("aB3dE9", { delay: 40 });
    await page.waitForFunction(() => document.body.innerText.includes("密码错误"));
    assert.equal(await page.$$eval(".mpd-dot", dots => dots.length), 6);
    await page.keyboard.press("Escape");
    await page.waitForSelector(DIALOG, { hidden: true });
    mock.modelDelayMs = 900;
    await openGoogle(page);
    await page.keyboard.type("123456");
    await page.keyboard.press("Escape");
    await page.waitForSelector(DIALOG, { hidden: true });
    await openGoogle(page);
    await new Promise(resolve => setTimeout(resolve, 1800));
    assert.equal(await page.$$eval(".mpd-dot", dots => dots.length), 0);
    await page.goto(app.url + "login.html?error=access_denied");
    await page.waitForFunction(() => document.body.innerText.includes("谷歌授权未完成"));
    assert.equal(await page.evaluate(() => localStorage.getItem("wb:model-access")), null);
  }, loginOptions);
});

test("仅桌面登录密码使用原生密码字段，手机保持原输入类型", async () => {
  await withPage(browser, app, async ({ page }) => {
    await openGoogle(page);
    assert.deepEqual(await page.$$eval(".mpd-input", nodes => nodes.map(node => node.type)), Array(6).fill("password"));
    await page.keyboard.press("Escape");
    await page.waitForSelector(DIALOG, { hidden: true });
    await page.emulate({
      viewport: { width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".login-alternatives");
    await page.tap(".login-alternatives > button");
    await page.tap(".login-alternatives__items button");
    await page.waitForSelector(".mpd-input");
    assert.deepEqual(await page.$$eval(".mpd-input", nodes => nodes.map(node => node.type)), Array(6).fill("text"));
  }, loginOptions);
});

test("密码输入：IME 组字不抢焦点、不重复填入，普通字母数字、退格和粘贴照常", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await openGoogle(page);
    const cdp = await page.createCDPSession();
    const read = () => page.evaluate(() => {
      const inputs = [...document.querySelectorAll(".mpd-input")];
      return {
        focus: inputs.indexOf(document.activeElement),
        digits: inputs.map(input => input.value),
        dots: document.querySelectorAll(".mpd-dot").length,
      };
    });
    const compose = text => cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
    await compose("n");
    assert.equal((await read()).focus, 0, "未提交的拼音不能切换焦点");
    assert.equal((await read()).dots, 0, "组字中间值不能计入密码");
    await compose("ni");
    await cdp.send("Input.insertText", { text: "你" });
    assert.deepEqual(await read(), { focus: 0, digits: ["", "", "", "", "", ""], dots: 0 }, "确认非 ASCII 不填格");
    await compose("a");
    assert.equal((await read()).focus, 0);
    assert.equal((await read()).dots, 0);
    assert.equal(mock.modelPasswords.length, 0);
    await cdp.send("Input.insertText", { text: "a" });
    assert.deepEqual(await read(), { focus: 1, digits: ["a", "", "", "", "", ""], dots: 1 }, "确认 ASCII 恰好一次、焦点前进一格");
    await page.keyboard.type("B3");
    assert.deepEqual(await read(), { focus: 3, digits: ["a", "B", "3", "", "", ""], dots: 3 });
    await page.keyboard.press("Backspace");
    assert.deepEqual(await read(), { focus: 2, digits: ["a", "B", "", "", "", ""], dots: 2 });
    await page.keyboard.type("3");
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.setData("text/plain", "dE9");
      document.activeElement.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
    });
    await page.waitForSelector(".mpd-row.is-busy");
    await page.waitForFunction(() => document.body.innerText.includes("密码错误"));
    assert.deepEqual(mock.modelPasswords, ["aB3dE9"], "六格填满只请求一次，内容正确（模拟密码）");
  }, loginOptions);
});

const loadingToast = '[data-sonner-toast][data-type="loading"]';

async function assertStandardToastPosition(page,selector,expectedTop) {
  await page.waitForSelector(selector,{visible:true});
  await page.waitForFunction(selector=>{
    const toast=document.querySelector(selector),host=toast?.closest("[data-sonner-toaster]");
    if(!toast||!host||host.dataset.yPosition!=="top"||host.dataset.xPosition!=="center")return false;
    const r=toast.getBoundingClientRect(),h=host.getBoundingClientRect(),style=getComputedStyle(toast);
    return Math.abs(r.top-h.top)<1&&Math.abs((r.left+r.right)/2-innerWidth/2)<1&&style.opacity==="1";
  },{},selector);
  const actual=await page.$eval(selector,toast=>({top:toast.getBoundingClientRect().top,id:toast.dataset.id,
    visible:[...document.querySelectorAll("[data-sonner-toast]")].filter(e=>getComputedStyle(e).opacity!=="0"&&e.getClientRects().length).length}));
  if(expectedTop!==undefined)assert.ok(Math.abs(actual.top-expectedTop)<1,`同一标准位置: ${actual.top} vs ${expectedTop}`);
  assert.equal(actual.visible,1,"当前页面只展示一个状态Toast");
  return actual.top;
}

async function assertLoginLoadingToast(page,expectedTop) {
  await page.waitForSelector(loadingToast,{visible:true});
  await page.waitForSelector(DIALOG,{hidden:true});
  const top=await assertStandardToastPosition(page,loadingToast,expectedTop);
  assert.deepEqual(await page.$eval(".login-submit",button=>({
    disabled:button.disabled,state:button.dataset.state,label:button.textContent.trim(),
    msIcon:!!button.querySelector(".login-submit__icon"),spinner:!!button.querySelector(".login-submit__spinner"),
  })),{disabled:true,state:"locked",label:"使用微软账号登录",msIcon:true,spinner:false});
  assert.equal(await page.$eval(loadingToast,toast=>toast.textContent.trim()),"登录中");
  assert.ok(await page.$(loadingToast+" .toast-loading-icon"));
  return top;
}

test("小屏Google校验后关闭密码卡片，Loading Toast与普通提示同位，回调失败清掉Loading",async()=>{
  await withPage(browser,app,async({page,mock})=>{
    await page.setViewport({width:390,height:844,deviceScaleFactor:1,isMobile:true,hasTouch:true});
    mock.modelDelayMs=1000;
    mock.googleRedirectDelayMs=2500;
    mock.googleCallback=app.url+"login.html?code=invalid-synthetic-code";
    await page.click(".login-submit");
    const normalTop=await assertStandardToastPosition(page,'[data-sonner-toast][data-type="info"]');
    await openGoogle(page);
    const verified=page.waitForResponse(r=>r.url().endsWith("/api/model")&&r.status()===200);
    await page.keyboard.type("123456");
    await page.waitForSelector(".mpd-row.is-busy");
    assert.ok(await page.$(DIALOG));
    assert.equal(await page.$(loadingToast),null,"校验未通过不能出现登录Loading");
    await verified;const verifiedAt=Date.now();
    await page.waitForFunction(()=>{const d=document.querySelector('[role="dialog"]');return !d||d.dataset.state==="closed";});
    const closeMs=Date.now()-verifiedAt;
    assert.ok(closeMs<850,"无需额外等待勾动画，实际关闭="+closeMs+"ms");
    await assertLoginLoadingToast(page,normalTop);
    assert.equal(await page.evaluate(()=>location.search),"");
    if(process.env.LOGIN_TOAST_PREVIEW_DIR)await page.screenshot({path:process.env.LOGIN_TOAST_PREVIEW_DIR+"/small.png"});
    await page.waitForFunction(()=>document.body.innerText.includes("谷歌授权失败或已过期"));
    await page.waitForSelector(loadingToast,{hidden:true});
    await assertStandardToastPosition(page,'[data-sonner-toast][data-type="error"]',normalTop);
    assert.equal(await page.$eval(".login-submit",button=>button.disabled),false);
    assert.equal(await page.evaluate(()=>localStorage.getItem("wb:model-access")),null);
  },loginOptions);
});

test("密码成功跳转授权，模拟 Supabase 回调后才进入真实模式，刷新有效，过期回登录页", async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    mock.googleCallback = app.url + "login.html?code=test-code";
    mock.modelDelayMs=1000;
    mock.googleRedirectDelayMs=2500;
    await page.setViewport({width:1200,height:800});
    await page.waitForFunction(()=>{const card=document.querySelector(".login-card");return card&&getComputedStyle(card).opacity==="1";});
    await page.click(".login-submit");
    const normalTop=await assertStandardToastPosition(page,'[data-sonner-toast][data-type="info"]');
    await openGoogle(page);
    const verified=page.waitForResponse(r=>r.url().endsWith("/api/model")&&r.status()===200);
    await page.keyboard.type("123456", { delay: 40 });
    await page.waitForSelector(".mpd-row.is-busy");
    assert.ok(await page.$(DIALOG));
    assert.equal(await page.$(loadingToast),null);
    await verified;const verifiedAt=Date.now();
    await page.waitForFunction(()=>{const d=document.querySelector('[role="dialog"]');return !d||d.dataset.state==="closed";});
    const closeMs=Date.now()-verifiedAt;
    assert.ok(closeMs<850,"无需额外等待勾动画，实际关闭="+closeMs+"ms");
    await assertLoginLoadingToast(page,normalTop);
    assert.equal(await page.evaluate(()=>location.search),"");
    assert.equal(await page.$(".is-merge"),null);
    assert.equal(await page.evaluate(() => localStorage.getItem("wb:model-access")), null);
    await page.waitForSelector("[data-home-view]", { timeout: 12000 });
    await page.waitForSelector(loadingToast,{hidden:true});
    await assertStandardToastPosition(page,'[data-sonner-toast][data-type="success"]',normalTop);
    assert.equal(await page.evaluate(() => localStorage.getItem("wb:login-session")), "google:test");
    await page.reload();
    await page.waitForSelector("[data-home-view]");
    assert.equal(await page.evaluate(() => localStorage.getItem("wb:demo-mode")), "off");
    await page.evaluate(() => localStorage.setItem("wb:model-access", JSON.stringify({ token: "stale", expiresAt: 1 })));
    await page.reload();
    await page.waitForSelector(".login-alternatives");
    assert.equal(await page.evaluate(() => localStorage.getItem("wb:model-access")), null);
  }, loginOptions);
});

test("大屏Google授权回调等待时原卡片立即可见，Loading Toast不浮在空白页面",async()=>{
  await withPage(browser,app,async({page,mock})=>{
    await page.setViewport({width:1200,height:800});
    mock.modelDelayMs=3000;
    await page.goto(app.url+"login.html?code=test-code",{waitUntil:"domcontentloaded"});
    await assertLoginLoadingToast(page);
    assert.equal(await page.$eval(".login-card",card=>getComputedStyle(card).opacity),"1");
    assert.equal(await page.$eval(".login-card",card=>getComputedStyle(card).animationName),"none");
    if(process.env.LOGIN_TOAST_PREVIEW_DIR)await page.screenshot({path:process.env.LOGIN_TOAST_PREVIEW_DIR+"/large.png"});
    await page.waitForSelector("[data-home-view]",{timeout:12000});
  },loginOptions);
});

test("登录等待时离开并回到登录页，旧Loading不残留或覆盖正常提示",async()=>{
  await withPage(browser,app,async({page,mock})=>{
    await page.setViewport({width:1200,height:800});
    mock.modelDelayMs=6000;
    await page.goto(app.url+"login.html?code=test-code",{waitUntil:"domcontentloaded"});
    const top=await assertLoginLoadingToast(page);
    await page.goto(app.url+"login.html",{waitUntil:"domcontentloaded"});
    await page.waitForSelector(".login-submit:not(:disabled)");
    assert.equal(await page.$(loadingToast),null);
    assert.equal(await page.evaluate(()=>localStorage.getItem("wb:login-session")),null);
    await page.waitForFunction(()=>getComputedStyle(document.querySelector(".login-card")).opacity==="1");
    await page.click(".login-submit");
    await assertStandardToastPosition(page,'[data-sonner-toast][data-type="info"]',top);
  },loginOptions);
});

test("Google 登录后退出，清除本机凭证并回到登录页", async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.goto(app.url + "login.html?code=test-code");
    await page.waitForSelector("[data-sidebar-profile-trigger]", { timeout: 10000 });
    assert.match(await page.$eval("[data-sidebar-profile-trigger]", el => el.textContent), /Google User/);
    await page.click("[data-sidebar-profile-trigger]");
    await clickText(page, "退出登录");
    await page.waitForSelector(DIALOG);
    await clickText(page, "确定");
    await page.waitForSelector(".login-alternatives", { timeout: 8000 });
    assert.deepEqual(await page.evaluate(() => ["wb:login-session", "wb:model-access", "wb:demo-model-access"]
      .map(key => localStorage.getItem(key))), [null, null, null]);
    await page.goto(app.url);
    await page.waitForSelector(".login-alternatives");
  }, loginOptions);
});

test("演示结果任务接在原三个示例之后，打开原始邮件和文件卡片，Google 模式不显示", { timeout: 90000 }, async () => {
  const { clickSidebarTask, cloudTestToken, waitForText, CHAT_TEXTAREA } = await import("./harness.mjs");
  await withPage(browser, app, async ({ page, mock }) => {
    const titles = () => page.$$eval('[data-sidebar-drop-zone="tasks"] [data-sidebar-task-row] p', rows => rows.map(row => row.textContent.trim()));
    const attachments = () => page.$$eval('button[aria-label^="移除附件 "]', buttons => buttons.length);
    const action = async (row, name) => {
      await page.hover(row);
      await page.click(row + ' button[aria-label="' + name + '"]');
    };
    const checkActions = async (rows, unavailable) => {
      assert.equal(await attachments(), 0);
      for (const name of unavailable) {
        await action(rows + ":first-child", name);
        await waitForText(page, "该功能正在开发中");
        assert.equal(await attachments(), 0, name + "不应冒充引用");
      }
      await action(rows + ":first-child", "引用");
      assert.equal(await attachments(), 1, "引用仍正常回填一项");
      for (const name of unavailable) {
        await action(rows + ":nth-child(2)", name);
        await waitForText(page, "该功能正在开发中");
        assert.equal(await attachments(), 1, name + "不得增加第二个引用");
      }
      await page.evaluate(() => document.querySelector('button[aria-label^="移除附件 "]').click());
      assert.equal(await attachments(), 0);
    };
    const firstFive = ["意图确认演示（单个问题）", "意图确认演示（多个问题）", "删除审批演示", "找出最近一周的邮件", "找文件"];
    await page.waitForFunction(() => [...document.querySelectorAll('[data-sidebar-drop-zone="tasks"] [data-sidebar-task-row] p')].some(row => row.textContent.trim() === "找文件"));
    assert.deepEqual((await titles()).slice(0, 5), firstFive);
    assert.ok(await clickSidebarTask(page, firstFive[3]));
    await page.waitForSelector(".ac-outlook-card .ac-mail-row");
    await waitForText(page, "非真实邮箱数据");
    assert.equal(await page.$$(".ac-outlook-card .ac-mail-row").then(rows => rows.length), 3);
    assert.equal(await page.$$eval(".ac-outlook-card img.ac-hl-icon", icons => icons.every(icon => icon.complete && icon.naturalWidth > 0 && Math.abs(icon.getBoundingClientRect().height - 10) < 0.1)), true);
    assert.equal(await page.$$eval(".ac-outlook-card .ac-mail-row", rows => rows.every(row => {
      const avatar = row.querySelector(".ac-avatar").getBoundingClientRect();
      const sender = row.querySelector(".ac-mail-sender").getBoundingClientRect();
      return avatar.width === 48 && avatar.top === sender.top;
    })), true);
    assert.equal(await page.$(".ac-file-row"), null);
    if (process.env.DEMO_RESULT_SCREENSHOT_DIR) await page.screenshot({path: process.env.DEMO_RESULT_SCREENSHOT_DIR + "/outlook.png"});
    await checkActions(".ac-mail-row", ["在 Outlook 中打开", "更多"]);
    assert.ok(await clickSidebarTask(page, firstFive[4]));
    await page.waitForSelector(".ac-file-row");
    await waitForText(page, "非真实文件数据");
    assert.equal(await page.$$(".ac-file-row").then(rows => rows.length), 3);
    assert.equal(await page.$$eval(".ac-file-row", rows => rows.every((row, index) => {
      const slot = row.querySelector(".ac-file-icon-slot").getBoundingClientRect();
      const title = row.querySelector(".ac-file-name").getBoundingClientRect();
      const glyph = row.querySelector("img.ac-hl-icon");
      return slot.width === 32 && slot.height === 32 && slot.top - title.top === 5
        && (index === 2 ? glyph === null && row.querySelector(".ac-hl") === null
          : glyph?.complete && glyph.naturalWidth > 0 && Math.abs(glyph.getBoundingClientRect().height - 10) < 0.1);
    })), true);
    assert.equal(await page.$(".ac-outlook-card"), null);
    if (process.env.DEMO_RESULT_SCREENSHOT_DIR) await page.screenshot({path: process.env.DEMO_RESULT_SCREENSHOT_DIR + "/files.png"});
    await checkActions(".ac-file-row", ["下载", "在 OneDrive 中打开"]);
    assert.equal(mock.calls.length, 0, "打开演示历史、引用和未接入操作不发起任何模型请求");
    // 复现旧版真实浏览器：固定基线已落盘且标记为 true，旧的第3条还带 AI 摘要。
    const originalSeed = await page.evaluate(() => {
      const key = "bluecloud.demo.bluecloud.app.conversations";
      const marker = "bluecloud.demo.bluecloud.app.demoResultSeeded";
      const current = JSON.parse(localStorage.getItem(key));
      const old = JSON.parse(JSON.stringify(current));
      old.find(task => task.title === "找文件").messages[2].oneDriveFiles[2].highlight = "包含新产品定位、发布节奏与关键里程碑";
      localStorage.setItem(key, JSON.stringify(old));
      localStorage.setItem(marker, "true");
      localStorage.setItem("bluecloud.app.conversations", JSON.stringify([{id: 999,title:"真实数据保留探针",messages:[]}]));
      return current;
    });
    const verifySeedUpgrade = async () => {
      assert.deepEqual((await titles()).slice(0, 5), firstFive);
      assert.ok(await clickSidebarTask(page, firstFive[4]));
      await page.waitForSelector(".ac-file-row");
      assert.equal(await page.$$(".ac-file-row .ac-hl").then(rows => rows.length), 2);
      assert.equal(await page.$(".ac-file-row:nth-child(3) .ac-hl"), null);
      assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("bluecloud.demo.bluecloud.app.conversations"))), originalSeed);
      assert.equal(await page.evaluate(() => localStorage.getItem("bluecloud.demo.bluecloud.app.demoResultSeeded")), "2");
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("bluecloud.app.conversations"))[0].title), "真实数据保留探针");
    };
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForSelector('[data-sidebar-drop-zone="tasks"] [data-sidebar-task-row]');
    await verifySeedUpgrade();
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForSelector('[data-sidebar-drop-zone="tasks"] [data-sidebar-task-row]');
    await verifySeedUpgrade();
    await switchFixtureMode(page, false);
    await switchFixtureMode(page, true);
    await page.waitForSelector('[data-sidebar-drop-zone="tasks"] [data-sidebar-task-row]');
    await verifySeedUpgrade();
    const owner = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
    await page.evaluate(({owner,token}) => {
      localStorage.setItem("wb:login-session", "google:" + owner);
      localStorage.setItem("wb:demo-mode", "off");
      localStorage.setItem("wb:model-access", JSON.stringify({token,expiresAt:Date.now()+3600000}));
    }, {owner,token:cloudTestToken(owner)});
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForSelector(CHAT_TEXTAREA);
    assert.ok(!(await titles()).some(title => firstFive.slice(3).includes(title)));
    assert.equal(await page.$(".ac-outlook-card,.ac-file-row"), null);
    assert.ok(!JSON.stringify(mock.cloudRows.get(owner) ?? {}).includes("非真实邮箱数据"));
    assert.ok(!JSON.stringify(mock.cloudRows.get(owner) ?? {}).includes("非真实文件数据"));
  }, {...opts, isolated:true});
});
