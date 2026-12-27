import { startInRealMode } from "./harness.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { sleep, waitForText, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";
// 真实历史数据快照：老数据用例直接注入这些落盘数据，不用待测构造器生成输入。
import {
  intermediateQuarterMessages,
  legacyQuarterMessages,
  withTypewriterFlags,
} from "../../src/app/components/library-locate.legacy-snapshots.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const CONVERSATIONS_KEY = "bluecloud.demo.bluecloud.app.conversations";
const LINKS_KEY = "bluecloud.demo.bluecloud.library.source-links.v1";

async function libraryStillVisible(page) {
  return page.evaluate(() => {
    const view = document.querySelector(".library-view");
    return Boolean(view && view.getClientRects().length > 0);
  });
}
const opts = { modelAutostart: false, skipSplash: true };

async function openLibrary(page) {
  const clicked = await page.evaluate(() => {
    const target = document.querySelector('[data-sidebar-nav-item="library"]');
    if (!(target instanceof HTMLElement)) return false;
    target.click();
    return true;
  });
  assert.equal(clicked, true, "侧栏应存在资料库入口");
  await page.waitForSelector(".library-view", { timeout: 8000 });
}

/** 打开某文件的行菜单并点「定位到消息位置」。 */
async function clickLocate(page, fileName) {
  const opened = await page.evaluate((name) => {
    const rows = [...document.querySelectorAll(".library-table tbody tr")];
    const row = rows.find(node => (node.textContent || "").includes(name));
    const button = row?.querySelector(".library-row-action");
    if (!button) return false;
    button.click();
    return true;
  }, fileName);
  assert.equal(opened, true, `资料库里找不到文件：${fileName}`);
  await page.waitForSelector('[role="menuitem"]', { timeout: 5000 });
  const picked = await page.evaluate(() => {
    const item = [...document.querySelectorAll('[role="menuitem"]')]
      .find(node => (node.textContent || "").trim() === "定位到消息位置");
    if (!item) return false;
    item.click();
    return true;
  });
  assert.equal(picked, true, "行菜单里找不到「定位到消息位置」");
}

/** 按来源文本找到演示任务，返回它的 id（找不到返回 null）。 */
async function taskIdBySource(page, source) {
  return page.evaluate(({ key, source }) => {
    const links = JSON.parse(localStorage.getItem("bluecloud.demo.bluecloud.library.source-links.v1") ?? "{}");
    const id = Object.values(links).find(link => link.conversationKey === source)?.conversationId;
    if (!id) return null;
    const conversations = JSON.parse(localStorage.getItem(key) ?? "[]");
    return conversations.some(item => item.id === id) ? id : null;
  }, { key: CONVERSATIONS_KEY, source });
}

/** 把某个来源任务的消息换成给定的真实历史快照，其余任务保持不动。 */
async function setTaskMessages(page, source, messages) {
  const id = await page.evaluate(({ key, source, messages }) => {
    const links = JSON.parse(localStorage.getItem("bluecloud.demo.bluecloud.library.source-links.v1") ?? "{}");
    const id = Object.values(links).find(link => link.conversationKey === source)?.conversationId;
    const conversations = JSON.parse(localStorage.getItem(key) ?? "[]");
    const task = conversations.find(item => item.id === id);
    if (!task) return null;
    task.messages = messages;
    localStorage.setItem(key, JSON.stringify(conversations));
    return id;
  }, { key: CONVERSATIONS_KEY, source, messages });
  assert.ok(id, `找不到来源任务：${source}`);
  return id;
}

/** 读取某个来源任务当前落盘的消息。 */
async function readTaskMessages(page, source) {
  return page.evaluate(({ key, source }) => {
    const links = JSON.parse(localStorage.getItem("bluecloud.demo.bluecloud.library.source-links.v1") ?? "{}");
    const id = Object.values(links).find(link => link.conversationKey === source)?.conversationId;
    const conversations = JSON.parse(localStorage.getItem(key) ?? "[]");
    return conversations.find(item => item.id === id)?.messages ?? null;
  }, { key: CONVERSATIONS_KEY, source });
}

/** 当前聊天区里真正带产物卡片的那条 AI 消息行（不是提到文件名的用户需求行）。 */
async function messageRowFor(page, fileName) {
  return page.evaluate((name) => {
    const rows = [...document.querySelectorAll("[data-message-index]")];
    const row = rows.find(node => (node.innerText || "").includes(name) && node.querySelector("[data-artifact-id]"));
    if (!row) return null;
    const card = row.querySelector("[data-artifact-id]");
    const rect = card.getBoundingClientRect();
    const animation = card.getAnimations()[0];
    const keyframes = animation?.effect?.getKeyframes?.() ?? [];
    const colors = keyframes.map(frame => frame.backgroundColor);
    return {
      index: Number(row.dataset.messageIndex),
      artifactId: card.dataset.artifactId ?? null,
      inViewport: rect.top >= 0 && rect.bottom <= window.innerHeight,
      animating: Boolean(animation),
      // 浅蓝 → 灰 → 浅蓝 → 灰：两次闪烁，只作用在卡片上
      blink: colors.filter(color => /235, 244, 255|#EBF4FF/i.test(color ?? "")).length >= 2
        && colors.some(color => /247, 247, 247|#f7f7f7/i.test(color ?? "")),
      rowAnimating: row.getAnimations().length > 0,
    };
  }, fileName);
}

test("旧任务被删过部分消息：残留用户附件关联不跳用户消息，也不复活已删内容", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });
    await openLibrary(page);

    // 造一份老种子数据，再把其中一条用户上传消息删掉：任务被用户改过，链接仍指向那条附件。
    const prepared = await page.evaluate((key) => {
      const conversations = JSON.parse(localStorage.getItem(key));
      const links = JSON.parse(localStorage.getItem("bluecloud.demo.bluecloud.library.source-links.v1"));
      const parity = (text) => {
        let hash = 0;
        for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
        return hash % 2;
      };
      const id = Object.keys(links).find(fileId => parity(fileId) === 1);
      const link = links[id];
      const task = conversations.find(item => item.id === link.conversationId);
      const name = id.replace(/^example-file:/, "");
      task.messages = [
        { role: "user", text: "用户自己写的需求" },
        { role: "user", text: `上传文件：${name}`, instant: true, attachments: [{ id: link.fileRef, name }] },
      ];
      // 用户删掉了原来的第二条消息，只留两条：不能靠升级把它补回来。
      localStorage.setItem(key, JSON.stringify(conversations));
      return { id, name, conversationId: task.id };
    }, CONVERSATIONS_KEY);

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });

    const after = await page.evaluate(({ key, id }) => {
      const conversations = JSON.parse(localStorage.getItem(key));
      const task = conversations.find(item => item.id === id);
      return { count: task.messages.length, text: task.messages.map(message => message.text) };
    }, { key: CONVERSATIONS_KEY, id: prepared.conversationId });
    assert.equal(after.count, 2, "用户删过的消息不应被复活");
    assert.deepEqual(after.text, ["用户自己写的需求", `上传文件：${prepared.name}`],
      "用户改过的老任务消息应原样保留，不伪造 AI 回复");

    await openLibrary(page);
    await clickLocate(page, prepared.name);
    await waitForText(page, "来源仍是旧版用户上传记录", 8000);
    assert.equal(await libraryStillVisible(page), true, "旧关联指向用户附件时不应跳转");
  }, opts);
});

test("模拟 PPT 生成流程不写真实模式来源关联", { timeout: 180000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    // 真实模式需要有效凭证；走正常入口解锁后再触发 PPT 模拟流程。
    await page.evaluate(() => {
      localStorage.clear();
      localStorage.removeItem("wb:demo-mode");
      localStorage.removeItem("wb:model-access");
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await startInRealMode(page);
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });

    await page.evaluate(() => {
      window.__realLinkWrites = [];
      const nativeSet = Storage.prototype.setItem;
      Storage.prototype.setItem = function patched(key, value) {
        if (this === window.localStorage && key === "bluecloud.library.source-links.v1") {
          window.__realLinkWrites.push(value);
        }
        return nativeSet.call(this, key, value);
      };
    });

    // 走产品自带的模拟 PPT 链路：消息 → 需求确认 → 内部大纲 → 自动生成 PPT（取消人工大纲确认）。
    const { sendMessage } = await import("./harness.mjs");
    await sendMessage(page, "帮我生成一份PPT");
    await page.waitForFunction(() => document.body.innerText.includes("确认制作需求"), { timeout: 45000 });
    const clickPanelButton = async (title, text) => {
      const clicked = await page.evaluate((panelTitle, label) => {
        const panel = [...document.querySelectorAll("div.fixed")].find(el => el.textContent.includes(panelTitle));
        const button = [...(panel?.querySelectorAll("button") ?? [])].find(el => el.textContent.trim() === label);
        if (!button) return false;
        button.click();
        return true;
      }, title, text);
      assert.equal(clicked, true, `应能点击「${title}」里的「${text}」`);
    };
    await page.evaluate(() => {
      window.__unexpectedPptOutline = false;
      window.__pptTypingSamples = [];
      new MutationObserver(() => {
        if ([...document.querySelectorAll("div.fixed")].some(node => node.innerText.includes("PPT大纲"))) window.__unexpectedPptOutline = true;
        const answer = document.querySelector('[data-testid="ppt-result-answer"]');
        if (answer) window.__pptTypingSamples.push({ text: answer.innerText, file: document.querySelector('[data-testid="ppt-result-file"]') !== null });
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await clickPanelButton("确认制作需求", "确认");
    // 旧人工大纲确认已明确取消；保持等待内部大纲及最终三阶段流程的实测。
    await page.waitForFunction(() => document.body.innerText.includes("PPT 已经为您制作完成"), { timeout: 70000 });
    await page.waitForSelector('[data-testid="ppt-result-file"]');
    const typing = await page.evaluate(() => window.__pptTypingSamples);
    const complete = typing.find(sample => sample.file);
    assert.ok(complete?.text.endsWith("核心权益"), "完整正文打完才显示文件");
    assert.ok(new Set(typing.filter(sample => sample.text.length > 0 && sample.text.length < complete.text.length && !sample.file).map(sample => sample.text.length)).size >= 2, "真实新回复必须有逐字增长的中间帧");
    assert.equal(await page.evaluate(() => window.__unexpectedPptOutline), false, "整个生成期间不应出现人工大纲确认");
    assert.equal(await page.evaluate(() => document.body.innerText.includes("PPT大纲") || document.body.innerText.includes("后自动确认")), false);
    // 三个阶段仍完整执行，最终合并成一个用时入口，展开后仍有三组操作。
    const timeline = '[data-chat-scroll] [data-process-phase="closed"]';
    await page.waitForFunction(selector => {
      const rows = document.querySelectorAll(selector);
      return rows.length === 1 && rows[0].innerText.startsWith("用时 ") && document.body.innerText.includes("PPT 已经为您制作完成");
    }, { timeout: 45000 }, timeline);
    await page.waitForFunction(selector => {
      const process = document.querySelector(selector);
      const answer = [...document.querySelectorAll("[data-chat-scroll] p")].find(p => p.textContent.includes("PPT 已经为您制作完成"));
      return process && answer && Math.abs(answer.getBoundingClientRect().top - process.getBoundingClientRect().bottom - 12) < 0.5;
    }, { timeout: 4000 }, timeline);
    await page.$eval(timeline + " button", button => button.click());
    await page.waitForFunction(selector => document.querySelectorAll(selector + " button").length === 5, {}, timeline);
    assert.equal(await page.$$(timeline + ' [data-testid="intent-answered"]').then(rows => rows.length), 1, "只保留实际需求确认记录；原三组阶段和新的 Q/A 回显同时存在");
    const stageButtons = await page.$$eval(timeline + " button[aria-expanded]", buttons => buttons.filter(b => /完成(需求梳理|大纲编排|页面生成)/.test(b.innerText)).map(b => b.getAttribute("aria-expanded")));
    assert.deepEqual(stageButtons, ["false", "false", "false"], "最终展开「用时」时三个工具组全部默认收起");
    await page.evaluate(selector => [...document.querySelectorAll(selector + " button[aria-expanded]")].find(b => b.innerText.includes("完成需求梳理")).click(), timeline);
    assert.ok(await page.$eval(timeline, node => ["读取项目背景与参考资料", "拆解受众与表达重点", "拟定页数与风格建议", "汇总待确认的需求清单"].every(l => node.innerText.includes(l))), "手动展开可查看全部原工具记录");
    await page.waitForSelector('[data-testid="ppt-result-actions"]');
    assert.equal(await page.$('[data-testid="ppt-result-actions"] button[aria-label="重新生成"]'), null, "成功PPT回复无重试/重新生成");
    assert.ok(await page.$('[data-testid="ppt-result-actions"] button[aria-label="复制"]'));
    const footer = await page.$eval('[data-testid="ppt-result-actions"]', node => ({ classes: node.className, text: node.innerText.trim(), buttons: node.querySelectorAll("button").length }));
    assert.ok(footer.classes.includes("ac-actions"), "PPT使用全局AI操作栏");
    assert.match(footer.text, /^\d{2}:\d{2}$/, "本轮真实完成时间用全局消息时间格式");
    assert.equal(footer.buttons, 1, "模拟PPT无真实来源，不应增加来源或重试");
    await page.waitForFunction(() => [...document.querySelectorAll("button > span")].filter(n => /^\d+$/.test(n.textContent.trim()) && n.className.includes("w-[16px]")).length === 17);
    await page.evaluate(() => document.fonts.ready);
    const typography = await page.evaluate(() => ({
      numbers: [...document.querySelectorAll("button > span")].filter(n => /^\d+$/.test(n.textContent.trim()) && n.className.includes("w-[16px]")).map(n => getComputedStyle(n).fontFamily),
      header: [...document.querySelectorAll("button > span")].filter(n => ["放映", "下载"].includes(n.textContent.trim())).map(n => getComputedStyle(n).fontWeight),
      loaded: [...document.fonts].some(font => font.family.includes("TCloudNumber:Regular") && font.status === "loaded"),
    }));
    assert.ok(typography.numbers.every(font => font.includes("TCloudNumber:Regular")) && typography.loaded);
    assert.deepEqual(typography.header, ["400", "400"]);

    assert.deepEqual(await page.evaluate(() => window.__realLinkWrites), [],
      "模拟 PPT 是演示流程，不应写真实模式来源关联");
    assert.equal(await page.evaluate(() => localStorage.getItem("bluecloud.library.source-links.v1")), null,
      "真实模式资料库数据源缺失，不应出现模拟产物的关联");
  // 这个资料库用例检验来源归属、真实DOM、阶段顺序和最终产物，不断言模拟等待时长。
  // 复用已有PPT测试夹具，仅加速15/24秒两段固定演示计时，20秒生成及动画/打字仍原速；
  // 完整未加速链路的双模式验收另行覆盖。这里保留所有点击和断言。
  }, { ...opts, fastPptTimers: true });
});

// 用户实测场景：来源任务的最后一轮回答很长（超过一屏），聊天区会进入「贴底跟随」姿态。
// 此时从资料库定位首条产物，定位滚动必须留在目标文件卡片上，不能被贴底逻辑拉回会话底部。
test("最后一轮回答超过一屏时，定位仍停在目标文件卡片上", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });

    await openLibrary(page);
    // 把来源任务最后一条 AI 回复撑到远超一屏：会话随之贴底，这正是用户点定位后
    // 被拽回会话底部的真实条件。
    await page.evaluate((key) => {
      const links = JSON.parse(localStorage.getItem("bluecloud.demo.bluecloud.library.source-links.v1") || "{}");
      const link = Object.values(links).find(item => item.conversationKey === "季度经营复盘");
      const conversations = JSON.parse(localStorage.getItem(key) || "[]");
      const task = conversations.find(item => item.id === link.conversationId);
      task.messages[task.messages.length - 1].text = Array.from(
        { length: 60 },
        (_, index) => `第 ${index + 1} 段补充说明：这一轮回答很长，已经超过一屏。`,
      ).join("\n\n");
      localStorage.setItem(key, JSON.stringify(conversations));
    }, CONVERSATIONS_KEY);

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });

    await openLibrary(page);
    await clickLocate(page, "项目方案.pdf");
    await page.waitForSelector("[data-chat-scroll]", { timeout: 8000 });
    await sleep(1200);
    const row = await messageRowFor(page, "项目方案.pdf");
    assert.ok(row, "目标产物行应挂载");
    assert.equal(row.inViewport, true, "定位后目标文件卡片应留在视口内，不能被贴底逻辑拉回会话底部");
    const scroller = await page.evaluate(() => {
      const el = document.querySelector("[data-chat-scroll]");
      return { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
    });
    assert.ok(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 80,
      "定位后应离开会话底部（贴底位置）");
  }, opts);
});
