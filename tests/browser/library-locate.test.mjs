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

/**
 * hover 产物面板的某一行，直到行内操作项真的显形。
 *
 * 「hover 即展开」是这条用例要验的产品行为，所以这里坚持用真实鼠标移动，不用 JS 强制显形。
 * 两点必要的前置：
 * ・切换定位后聊天区会滚动/高亮，CI 比本地慢，算一次坐标就 mouse.move 可能停在空处，
 *   因此每一轮重新取当前行，用 ElementHandle.hover()（会先滚进视口再移到中心）；
 * ・指针若已经停在同一坐标，再 move 过去不会派发 mousemove，hover 态不会被触发，
 *   所以先挪到无关处再 hover。
 */
async function hoverArtifactRow(page, fileName, labels, timeout = 10000) {
  const visibleLabels = () => page.evaluate(({ needle, expected }) => {
    const panel = document.querySelector('[role="dialog"][aria-label="产物"]');
    const row = [...(panel?.querySelectorAll("[data-artifact-id]") ?? [])]
      .find(node => (node.textContent || "").includes(needle));
    if (!row) return [];
    return [...row.querySelectorAll("button")]
      .filter(node => (node.closest("span")?.getClientRects().length ?? 0) > 0)
      .map(node => node.getAttribute("aria-label"))
      .filter(label => expected.includes(label));
  }, { needle: fileName, expected: labels });

  await page.bringToFront();
  await page.mouse.move(4, 4);

  const deadline = Date.now() + timeout;
  let rowFound = false;
  while (Date.now() < deadline) {
    const handle = await page.evaluateHandle((needle) => {
      const panel = document.querySelector('[role="dialog"][aria-label="产物"]');
      return [...(panel?.querySelectorAll("[data-artifact-id]") ?? [])]
        .find(node => (node.textContent || "").includes(needle)) ?? null;
    }, fileName);
    const row = handle.asElement();
    if (row) {
      rowFound = true;
      await row.hover().catch(() => {});
      const shown = await visibleLabels();
      if (shown.length === labels.length) return;
    }
    await sleep(200);
  }
  const shown = await visibleLabels();
  // 失败时把现场带出来：行在不在、指针命中了谁、环境有没有 hover 能力，避免下一轮只能猜。
  const diagnostic = await page.evaluate((needle) => {
    const panel = document.querySelector('[role="dialog"][aria-label="产物"]');
    const row = [...(panel?.querySelectorAll("[data-artifact-id]") ?? [])]
      .find(node => (node.textContent || "").includes(needle));
    return {
      row: Boolean(row),
      hoverCapable: matchMedia("(hover: hover)").matches,
      hovered: [...document.querySelectorAll(":hover")]
        .map(node => node.getAttribute("aria-label") || node.getAttribute("data-artifact-id") || node.tagName)
        .slice(-4),
    };
  }, fileName);
  assert.deepEqual(
    shown,
    labels,
    `hover「${fileName}」后行内操作项应显形（找到行=${rowFound}/${diagnostic.row}，`
      + `hover 可用=${diagnostic.hoverCapable}，hover 链=${JSON.stringify(diagnostic.hovered)}）`,
  );
}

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
    const probe = document.createElement("span");
    probe.style.backgroundColor = "var(--bc-bg-gray-default)";
    card.append(probe);
    const restColor = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return {
      index: Number(row.dataset.messageIndex),
      artifactId: card.dataset.artifactId ?? null,
      inViewport: rect.top >= 0 && rect.bottom <= window.innerHeight,
      animating: Boolean(animation),
      // 浅蓝 → 灰 → 浅蓝 → 灰：两次闪烁，只作用在卡片上
      blink: colors.filter(color => /235, 244, 255|#EBF4FF/i.test(color ?? "")).length >= 2
        && colors.filter(color => color === restColor || color === "var(--bc-bg-gray-default)").length >= 2,
      rowAnimating: row.getAnimations().length > 0,
    };
  }, fileName);
}

test("演示模式：定位到来源任务，目标消息进入视口并高亮", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });

    await openLibrary(page);
    await waitForText(page, "项目方案.pdf", 8000);
    await clickLocate(page, "项目方案.pdf");

    // 会话切换后资料库隐藏，聊天区出现来源任务的那条消息
    await page.waitForSelector('[data-chat-scroll]', { timeout: 8000 });
    await waitForText(page, "项目方案.pdf", 8000);
    await sleep(500);
    const row = await messageRowFor(page, "项目方案.pdf");
    assert.ok(row, "目标消息行应挂载");
    assert.equal(row.inViewport, true, "目标文件卡片应滚动进入视口");
    assert.equal(row.animating, true, "目标文件卡片应有高亮动画");
    assert.equal(row.blink, true, "文件卡片应浅蓝闪烁两次");
    assert.equal(row.rowAnimating, false, "不应把整条消息背景刷成蓝色");
    const body = await page.evaluate(() => document.body.innerText);
    assert.match(body, /季度经营复盘/, "应切到来源任务");

    // 每条 AI 回复前必须有它对应的用户需求；顶部标题与侧栏任务名一致。
    const chatRows = await page.evaluate(() => [...document.querySelectorAll("[data-message-index]")]
      .map(node => ({ index: Number(node.dataset.messageIndex), text: node.innerText || "" })));
    const aiRows = await page.evaluate(() => [...document.querySelectorAll("[data-message-index]")]
      .filter(node => node.querySelector("[data-artifact-id]")).map(node => Number(node.dataset.messageIndex)));
    for (const index of aiRows) {
      const user = chatRows.find(item => item.index === index - 2);
      assert.equal(user?.text.includes("请"), true, `AI 回复 ${index} 前应有对应的用户需求`);
      const processText = chatRows.find(item => item.index === index - 1)?.text ?? "";
      assert.match(processText, /用时 \d+ 秒/, "用户需求与回复之间应有 AI 执行过程");
    }
    assert.doesNotMatch(chatRows.find(item => item.index === row.index).text, /上传文件/, "产物消息不能是用户上传");
    const headerTitle = await page.evaluate(() => {
      const node = [...document.querySelectorAll("[data-chat-header] [data-header-title]")]
        .find(item => item.getClientRects().length > 0);
      return node?.textContent.trim() ?? null;
    });
    assert.equal(headerTitle, "季度经营复盘", "顶部标题应与侧栏任务名一致");
    const link = await page.evaluate(() => JSON.parse(localStorage.getItem("bluecloud.demo.bluecloud.library.source-links.v1"))["example-file:项目方案.pdf"]);
    assert.equal(row.artifactId, link.fileRef, "产物卡片应是关联里的那个锚点");
  }, opts);
});

test("演示模式：两个不同文件分别定位到不同任务与消息", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });

    await openLibrary(page);
    await waitForText(page, "调研报告.docx", 8000);
    await clickLocate(page, "调研报告.docx");
    await waitForText(page, "过去对话摘要", 8000);
    await sleep(400);
    const first = await messageRowFor(page, "调研报告.docx");
    assert.ok(first && first.animating, "第一条文件应高亮");

    await openLibrary(page);
    await clickLocate(page, "合同.pdf");
    await waitForText(page, "合同审阅记录", 8000);
    await sleep(400);
    const second = await messageRowFor(page, "合同.pdf");
    assert.ok(second && second.animating, "第二条文件应高亮");
    const chat = await page.$eval("[data-chat-scroll]", node => node.innerText);
    assert.doesNotMatch(chat, /调研报告\.docx/, "聊天区不应停留在上一个文件所在任务");
    assert.match(chat, /合同\.pdf/, "聊天区应显示第二个文件所在消息");
  }, opts);
});

test("产物面板的「定位到消息位置」与资料库定位用同一套卡片闪烁", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });

    // 先进到季度经营复盘任务（定位一次），等这次高亮播完再验证面板里的定位。
    await openLibrary(page);
    await clickLocate(page, "项目方案.pdf");
    await page.waitForSelector("[data-chat-scroll]", { timeout: 8000 });
    await sleep(3600);

    const opened = await page.evaluate(() => {
      const button = document.querySelector('button[aria-label="产物"]');
      if (!(button instanceof HTMLElement)) return false;
      button.click();
      return true;
    });
    assert.equal(opened, true, "顶部应有产物面板入口");
    await page.waitForSelector('[role="dialog"][aria-label="产物"]', { timeout: 5000 });

    const clicked = await page.evaluate(() => {
      const panel = document.querySelector('[role="dialog"][aria-label="产物"]');
      const row = [...(panel?.querySelectorAll("div") ?? [])]
        .find(node => (node.textContent || "").includes("项目方案.pdf"));
      const button = row?.querySelector('button[aria-label="定位到消息位置"]');
      if (!(button instanceof HTMLElement)) return false;
      button.click();
      return true;
    });
    assert.equal(clicked, true, "产物面板里应有「定位到消息位置」");
    await sleep(400);

    const blink = await page.evaluate(() => {
      const card = document.querySelector('[data-artifact-id="demo-lib-file-example-file:项目方案.pdf"]');
      if (!card) return null;
      const animation = card.getAnimations().find(item => (item.effect?.getKeyframes?.() ?? []).length > 0);
      const colors = (animation?.effect?.getKeyframes?.() ?? []).map(frame => frame.backgroundColor);
      const rect = card.getBoundingClientRect();
      return {
        animating: Boolean(animation),
        lightBlueFrames: colors.filter(color => /235, 244, 255|#EBF4FF/i.test(color ?? "")).length,
        inViewport: rect.top >= 0 && rect.bottom <= window.innerHeight,
      };
    });
    assert.ok(blink, "应能找到目标产物卡片");
    assert.equal(blink.animating, true, "面板定位后卡片应播放高亮动画");
    assert.ok(blink.lightBlueFrames >= 2, "应与资料库定位一致：浅蓝闪烁两次，而不是蓝色描边");
    assert.equal(blink.inViewport, true, "目标卡片应滚入视口");
  }, opts);
});

test("产物面板每行的「更多」：hover 即展开，六项与资料库一致，菜单里的定位也能高亮卡片", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });

    // 进到有产物的任务，并等资料库那次定位高亮播完
    await openLibrary(page);
    await clickLocate(page, "项目方案.pdf");
    await page.waitForSelector("[data-chat-scroll]", { timeout: 8000 });
    await sleep(3600);

    await page.evaluate(() => {
      const button = document.querySelector('button[aria-label="产物"]');
      if (button instanceof HTMLElement) button.click();
    });
    await page.waitForSelector('[role="dialog"][aria-label="产物"]', { timeout: 5000 });

    // 真正的鼠标 hover：行内操作项才显形
    const rowBox = await page.evaluate(() => {
      const panel = document.querySelector('[role="dialog"][aria-label="产物"]');
      const row = [...(panel?.querySelectorAll("[data-artifact-id]") ?? [])]
        .find(node => (node.textContent || "").includes("项目方案.pdf"));
      if (!row) return null;
      const rect = row.getBoundingClientRect();
      return { x: rect.x + 40, y: rect.y + rect.height / 2 };
    });
    assert.ok(rowBox, "产物面板里应有「项目方案.pdf」这一行");
    // hover 才显形的操作项：每一轮重新量位置，确认显形再断言。
    await hoverArtifactRow(page, "项目方案.pdf", ["定位到消息位置", "更多"]);

    // 设计稿：hover 只给「定位到消息位置」+「更多」，不再有单独的下载图标
    const rowButtons = await page.evaluate(() => {
      const panel = document.querySelector('[role="dialog"][aria-label="产物"]');
      const row = [...(panel?.querySelectorAll("[data-artifact-id]") ?? [])]
        .find(node => (node.textContent || "").includes("项目方案.pdf"));
      return [...(row?.querySelectorAll("button") ?? [])]
        .filter(node => (node.closest("span")?.getClientRects().length ?? 0) > 0)
        .map(node => node.getAttribute("aria-label"));
    });
    assert.deepEqual(rowButtons, ["定位到消息位置", "更多"], "行内操作项应是定位 + 更多");

    const moreBox = await page.evaluate(() => {
      const panel = document.querySelector('[role="dialog"][aria-label="产物"]');
      const row = [...(panel?.querySelectorAll("[data-artifact-id]") ?? [])]
        .find(node => (node.textContent || "").includes("项目方案.pdf"));
      const button = row?.querySelector('button[aria-label="更多"]');
      if (!(button instanceof HTMLElement) || button.getClientRects().length === 0) return null;
      const rect = button.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    assert.ok(moreBox, "hover 后应能看到「更多」按钮");
    // hover 即展开：不点击，直接把指针停在「更多」上
    await page.mouse.move(moreBox.x, moreBox.y);
    await page.waitForSelector('[role="menu"][aria-label="文件操作"]', { timeout: 5000 });

    const menu = await page.evaluate(() => {
      const menu = document.querySelector('[role="menu"][aria-label="文件操作"]');
      const panel = document.querySelector('[role="dialog"][aria-label="产物"]');
      const upload = [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])]
        .find(node => (node.textContent || "").trim() === "上传到项目");
      return {
        items: [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])].map(node => (node.textContent || "").trim()),
        panelOpen: Boolean(panel),
        uploadHasChevron: Boolean(upload?.querySelector("img[aria-hidden]")),
      };
    });
    assert.deepEqual(menu.items, ["重命名", "定位到消息位置", "添加到任务", "下载", "上传到项目", "删除"],
      "更多菜单的项与顺序应与资料库行菜单一致");
    assert.equal(menu.panelOpen, true, "打开行菜单不应把产物面板关掉");
    assert.equal(menu.uploadHasChevron, true, "「上传到项目」应有二级菜单箭头");

    // 「上传到项目」悬停出项目列表：与资料库同一份项目数据 + 新建项目
    const uploadBox = await page.evaluate(() => {
      const item = [...document.querySelectorAll('[role="menuitem"]')]
        .find(node => (node.textContent || "").trim() === "上传到项目");
      if (!(item instanceof HTMLElement)) return null;
      const rect = item.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    assert.ok(uploadBox, "菜单里应有「上传到项目」");
    await page.mouse.move(uploadBox.x, uploadBox.y);
    await page.waitForSelector('[role="menu"][aria-label="选择项目"]', { timeout: 5000 });
    const projectMenu = await page.evaluate(() => {
      const submenu = document.querySelector('[role="menu"][aria-label="选择项目"]');
      return [...(submenu?.querySelectorAll('[role="menuitem"]') ?? [])].map(node => (node.textContent || "").trim());
    });
    assert.ok(projectMenu.includes("新建项目"), "项目列表底部应有「新建项目」");

    const locateBox = await page.evaluate(() => {
      const item = [...document.querySelectorAll('[role="menuitem"]')]
        .find(node => (node.textContent || "").trim() === "定位到消息位置");
      if (!(item instanceof HTMLElement)) return null;
      const rect = item.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    assert.ok(locateBox, "菜单里应有「定位到消息位置」");
    await page.mouse.move(locateBox.x, locateBox.y);
    await sleep(80);
    await page.mouse.click(locateBox.x, locateBox.y);
    await sleep(400);

    const result = await page.evaluate(() => {
      const panel = document.querySelector('[role="dialog"][aria-label="产物"]');
      const card = document.querySelector('[data-artifact-id="demo-lib-file-example-file:项目方案.pdf"]');
      if (!card) return null;
      const animations = card.getAnimations();
      const rect = card.getBoundingClientRect();
      return {
        panelClosed: !panel,
        menuClosed: !document.querySelector('[role="menu"][aria-label="文件操作"]'),
        animating: animations.length > 0,
        inViewport: rect.top >= 0 && rect.bottom <= window.innerHeight,
      };
    });
    assert.ok(result, "应能找到目标产物卡片");
    assert.equal(result.panelClosed, true, "定位后应收起产物面板");
    assert.equal(result.menuClosed, true, "定位后应收起行菜单");
    assert.equal(result.animating, true, "菜单里的定位也应让卡片播放高亮动画");
    assert.equal(result.inViewport, true, "目标卡片应滚入视口");
  }, opts);
});

test("产物面板「上传到项目」：与资料库同一条导入链路，进到目标项目并出现导入面板", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });

    await openLibrary(page);
    await clickLocate(page, "项目方案.pdf");
    await page.waitForSelector("[data-chat-scroll]", { timeout: 8000 });
    await sleep(700);

    await page.evaluate(() => {
      const button = document.querySelector('button[aria-label="产物"]');
      if (button instanceof HTMLElement) button.click();
    });
    await page.waitForSelector('[role="dialog"][aria-label="产物"]', { timeout: 5000 });

    // hover 行 → hover「更多」→ hover「上传到项目」→ 项目列表
    const boxes = await page.evaluate(() => {
      const panel = document.querySelector('[role="dialog"][aria-label="产物"]');
      const row = [...(panel?.querySelectorAll("[data-artifact-id]") ?? [])]
        .find(node => (node.textContent || "").includes("项目方案.pdf"));
      const r = row.getBoundingClientRect();
      return { x: r.x + 40, y: r.y + r.height / 2 };
    });
    await page.mouse.move(boxes.x, boxes.y);
    await hoverArtifactRow(page, "项目方案.pdf", ["更多"], 8000);
    const moreBox = await page.evaluate(() => {
      const panel = document.querySelector('[role="dialog"][aria-label="产物"]');
      const row = [...(panel?.querySelectorAll("[data-artifact-id]") ?? [])]
        .find(node => (node.textContent || "").includes("项目方案.pdf"));
      const rect = row.querySelector('button[aria-label="更多"]').getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    await page.mouse.move(moreBox.x, moreBox.y);
    await page.waitForSelector('[role="menu"][aria-label="文件操作"]', { timeout: 5000 });
    const uploadBox = await page.evaluate(() => {
      const item = [...document.querySelectorAll('[role="menuitem"]')].find(node => (node.textContent || "").trim() === "上传到项目");
      const rect = item.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    await page.mouse.move(uploadBox.x, uploadBox.y);
    await page.waitForSelector('[role="menu"][aria-label="选择项目"]', { timeout: 5000 });

    const target = await page.evaluate(() => {
      const items = [...document.querySelectorAll('[role="menu"][aria-label="选择项目"] [role="menuitem"]')];
      const project = items.find(node => (node.textContent || "").trim() !== "新建项目");
      if (!(project instanceof HTMLElement)) return null;
      const rect = project.getBoundingClientRect();
      return { name: (project.textContent || "").trim(), x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    assert.ok(target, "演示数据里应有可上传的项目");

    await page.mouse.click(target.x, target.y);
    await page.waitForSelector('section[aria-label="文件导入面板"]', { timeout: 8000 });
    await sleep(400);

    const after = await page.evaluate(() => ({
      panel: document.body.innerText.includes("文件导入"),
      breadcrumb: document.body.innerText,
    }));
    assert.equal(after.panel, true, "上传后应出现文件导入面板");
    assert.match(after.breadcrumb, new RegExp(target.name), "应进到选中的项目，而不是留在对话里");
    assert.doesNotMatch(after.breadcrumb, /项目方案\.pdf》\./, "不应还停在原来的任务对话");
  }, opts);
});

test("演示模式：刷新页面后再定位，仍到同一条消息", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });

    await openLibrary(page);
    await waitForText(page, "项目方案.pdf", 8000);
    await clickLocate(page, "项目方案.pdf");
    await waitForText(page, "项目方案.pdf", 8000);
    const before = await messageRowFor(page, "项目方案.pdf");
    assert.ok(before, "首次定位应有目标行");

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });
    await openLibrary(page);
    await waitForText(page, "项目方案.pdf", 8000);
    await clickLocate(page, "项目方案.pdf");
    await waitForText(page, "项目方案.pdf", 8000);
    await sleep(500);
    const after = await messageRowFor(page, "项目方案.pdf");
    assert.ok(after, "刷新后定位应有目标行");
    assert.equal(after.index, before.index, "刷新后应定位到同一条消息");
  }, opts);
});

test("来源任务被删除：提示已删除且不跳转", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });

    // 让种子生成关联，再删掉来源任务，只删会话、保留关联。
    await openLibrary(page);
    await waitForText(page, "项目方案.pdf", 8000);
    await page.evaluate((key) => {
      const links = JSON.parse(localStorage.getItem("bluecloud.demo.bluecloud.library.source-links.v1") || "{}");
      const link = links["example-file:项目方案.pdf"];
      const conversations = JSON.parse(localStorage.getItem(key) || "[]");
      localStorage.setItem(key, JSON.stringify(conversations.filter(item => item.id !== link.conversationId)));
    }, CONVERSATIONS_KEY);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });
    await openLibrary(page);
    await clickLocate(page, "项目方案.pdf");

    await waitForText(page, "来源任务已删除，无法定位", 8000);
    assert.equal(await libraryStillVisible(page), true, "失败时不应离开资料库");
  }, opts);
});

test("来源消息被删除：提示已删除且不跳到相邻消息", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });

    await openLibrary(page);
    await waitForText(page, "项目方案.pdf", 8000);
    await page.evaluate((key) => {
      const links = JSON.parse(localStorage.getItem("bluecloud.demo.bluecloud.library.source-links.v1") || "{}");
      const link = links["example-file:项目方案.pdf"];
      const conversations = JSON.parse(localStorage.getItem(key) || "[]");
      const target = conversations.find(item => item.id === link.conversationId);
      if (target) target.messages = target.messages.filter((_m, i) => i !== link.messageIndex);
      localStorage.setItem(key, JSON.stringify(conversations));
    }, CONVERSATIONS_KEY);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });
    await openLibrary(page);
    await clickLocate(page, "项目方案.pdf");

    await waitForText(page, "来源消息已删除，无法定位", 8000);
    assert.equal(await libraryStillVisible(page), true, "失败时不应离开资料库");
  }, opts);
});

test("模式隔离：演示关联只留在演示命名空间，关联损坏时明确报错", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });

    await openLibrary(page);
    await waitForText(page, "项目方案.pdf", 8000);
    const keys = await page.evaluate(() => Object.keys(localStorage).filter(key => key.includes("source-links")));
    assert.deepEqual(keys, [LINKS_KEY], "演示关联只在演示命名空间");
    assert.equal(await page.evaluate(() => localStorage.getItem("bluecloud.library.source-links.v1")), null, "真实模式不应出现演示关联");

    await page.evaluate(() => localStorage.setItem("bluecloud.demo.bluecloud.library.source-links.v1", "{not-json"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });
    await openLibrary(page);
    await clickLocate(page, "项目方案.pdf");
    await waitForText(page, "来源关联数据已损坏，未覆盖原有数据", 8000);
    assert.equal(await libraryStillVisible(page), true, "关联读写失败不应跳转");
  }, opts);
});


test("资料库普通文件删除：取消保留、确认显示统一绿色成功 Toast", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({page}) => {
    // The preceding case deliberately corrupts its localStorage association.
    // This is a fresh verified source, not a request to repair invalid user data.
    await openLibrary(page);
    const source = await page.evaluate(()=>JSON.parse(localStorage.getItem("bluecloud.demo.bluecloud.library.source-links.v1")));
    assert.equal(source["example-file:项目方案.pdf"].conversationId,source["example-file:年度经营分析报告.pdf"].conversationId);
    const name = "项目方案.pdf";
    const row = '.library-table tbody tr';
    await waitForText(page,name,8000);
    const openDelete = async () => {
      const opened=await page.evaluate(({row,name})=>{
        const target=[...document.querySelectorAll(row)].find(el=>el.textContent.includes(name));
        const button=target?.querySelector(".library-row-action");
        if(!button)return false;button.click();return true;
      },{row,name});
      assert.ok(opened);
      await page.waitForSelector('[role="menuitem"]');
      await page.$$eval('[role="menuitem"]',items=>items.find(el=>el.textContent.trim()==="删除").click());
      await page.waitForSelector('[role="dialog"]');
    };
    const clickDialog=label=>page.$$eval('[role="dialog"] button',(buttons,label)=>buttons.find(el=>el.textContent.trim()===label).click(),label);
    await openDelete();
    await clickDialog("取消");
    await page.waitForSelector('[role="dialog"]',{hidden:true});
    assert.equal(await page.evaluate(({row,name})=>[...document.querySelectorAll(row)].some(el=>el.textContent.includes(name)),{row,name}),true);
    assert.equal(await page.evaluate(()=>[...document.querySelectorAll('[data-sonner-toast][data-type="success"]')].some(e=>e.textContent.includes("删除成功"))),false);
    await openDelete();
    await clickDialog("确定");
    await page.waitForFunction(({row,name})=>![...document.querySelectorAll(row)].some(el=>el.textContent.includes(name)),{timeout:8000},{row,name});
    await page.waitForFunction(()=>[...document.querySelectorAll('[data-sonner-toast][data-type="success"]')].some(e=>e.textContent.includes("删除成功")&&getComputedStyle(e).borderColor==="rgb(56, 227, 138)"&&e.querySelector('img[data-icon-source="/assets/3486a.svg"]')),{timeout:8000});
    await clickLocate(page,"年度经营分析报告.pdf");
    const deletedSelector='[data-artifact-id="demo-lib-file-example-file:项目方案.pdf"][data-artifact-deleted]';
    await page.waitForSelector(deletedSelector,{timeout:8000});
    assert.ok(await page.$eval(deletedSelector,el=>el.innerText.includes("项目方案.pdf")&&el.innerText.includes("已删除")&&!el.querySelector("button")&&!el.getAttribute("role")));
    await page.reload({waitUntil:"domcontentloaded"});await page.waitForSelector('textarea[placeholder="描述任务"]',{timeout:10000});await openLibrary(page);await waitForText(page,name,8000);
    await clickLocate(page,name);await page.waitForSelector('[data-artifact-id="demo-lib-file-example-file:项目方案.pdf"]');
    assert.equal(await page.$('[data-artifact-id="demo-lib-file-example-file:项目方案.pdf"][data-artifact-deleted]'),null);
  }, {...opts,isolated:true});
});
