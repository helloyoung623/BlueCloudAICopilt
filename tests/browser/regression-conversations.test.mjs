import assert from "node:assert/strict";
import { test } from "node:test";
import { cloudTestToken, CHAT_TEXTAREA, chatText, clickAria, clickSidebarTask, clickText, sendMessage, sleep, waitForIdle, waitForPause, waitForText, waitForActions, waitForCalls, withPage, waitForHome } from "./harness.mjs";
import { OTHER_TITLE, STREAM_PROMPT, CHUNK_1, RUNNING_SUMMARY, LATE_CHUNK, armTimerCapture, disarmTimerCapture, fireCapturedTimers, openRetryTip, clickRetryButton, clickRetryButtonDirect, makeFailedMessage } from "./support/regression-helpers.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

test("后台会话完成后侧栏显示未读，打开该会话即清除", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold();
    assert.ok(await sendMessage(page, STREAM_PROMPT));
    const session = await mock.waitForSession();
    await waitForPause(page);
    const pause='button[aria-label="暂停生成"]';
    const fill=()=>page.$eval(pause+' > div',n=>getComputedStyle(n).backgroundColor);
    await page.mouse.move(5,5);
    assert.equal(await fill(),"rgba(30, 99, 245, 0.08)");
    await page.hover(pause);
    assert.equal(await fill(),"rgba(30, 99, 245, 0.12)");
    await page.mouse.down();
    assert.equal(await fill(),"rgba(30, 99, 245, 0.25)");
    await page.mouse.move(5,5);await page.mouse.up();
    assert.equal(mock.calls.length,1,"颜色验证不能触发暂停或新请求");

    assert.ok(await clickText(page, "新任务"), "生成中切到新任务");
    await waitForHome(page);

    // 切走期间让原会话正常完成：正文落到后台会话，侧栏应从未读图标提示。
    assert.equal(session.beginAnswer(CHUNK_1), true);
    assert.equal(session.finish(), true);
    await page.waitForFunction(
      () => [...document.querySelectorAll('img[aria-label="未查看"]')].length > 0,
      { timeout: 10000 },
    );

    // A row's translucent Hover must be painted only once; the trailing slot must
    // not inherit it. A hidden unread icon is replaced, not painted over.
    const rowSelector = await page.evaluate(needle => {
      const row = [...document.querySelectorAll("[data-sidebar-task-row]")].find(r => r.querySelector("p")?.textContent.trim() === needle);
      return `[data-sidebar-task-row="${row.dataset.sidebarTaskRow}"]`;
    }, STREAM_PROMPT);
    const row = await page.$(rowSelector);
    const rect = await row.boundingBox();
    await page.mouse.move(rect.x + 30, rect.y + rect.height / 2);
    const more = `${rowSelector} [aria-label="任务更多操作"]`;
    await page.waitForSelector(more, { visible: true });
    assert.deepEqual(await page.$eval(more, button => ({
      bg: getComputedStyle(button).backgroundColor,
      slot: getComputedStyle(button.parentElement).backgroundColor,
      corner: getComputedStyle(button).borderRadius,
      unread: !!button.parentElement.querySelector('[aria-label="未查看"]'),
    })), { bg:"rgba(0, 0, 0, 0)", slot:"rgba(0, 0, 0, 0)", corner:"4px", unread:false });
    await page.hover(more);
    await page.waitForFunction(sel => getComputedStyle(document.querySelector(sel)).backgroundColor === "rgba(24, 24, 24, 0.06)", {}, more);
    await page.mouse.move(5, 5);
    await page.waitForSelector(`${rowSelector} [aria-label="未查看"]`, { visible: true });
    assert.ok(await clickSidebarTask(page, STREAM_PROMPT), "从侧栏打开后台会话");
    await waitForText(page, CHUNK_1, 8000);
    await page.waitForFunction(
      () => [...document.querySelectorAll('img[aria-label="未查看"]')].length === 0,
      { timeout: 10000 },
    );
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("删除项目：项目内正在生成的会话请求被中断，迟到正文不落地", { timeout: 90000 }, async () => {
  const PROJECT = "生成中被删项目";
  await withPage(browser, app, async ({ page, mock, errors }) => {
    const hoverByText = async (text) => {
      const row = await page.evaluateHandle(needle => {
        const leaf = [...document.querySelectorAll("*")].find(
          node => node.children.length === 0 && (node.textContent || "").trim() === needle,
        );
        return (leaf?.closest('[role="button"]') || leaf) ?? null;
      }, text);
      assert.ok(row.asElement(), `应能在侧栏定位「${text}」`);
      await row.asElement().hover();
      await sleep(200);
    };

    // 建项目
    assert.ok(await clickText(page, "项目"), "应能进入项目页");
    assert.ok(await clickText(page, "新建项目"), "应能打开新建项目弹窗");
    await page.waitForSelector('input[placeholder="请输入项目名称"]', { timeout: 8000 });
    await page.type('input[placeholder="请输入项目名称"]', PROJECT);
    assert.ok(await clickText(page, "确定"), "应能创建项目");
    await waitForText(page, PROJECT, 8000);

    // 从侧栏项目行的「+」在该项目里新建任务
    await hoverByText(PROJECT);
    assert.ok(await clickAria(page, `在${PROJECT}中新建任务`), "应能在项目内新建任务");

    // 这个会话开始生成并保持连接
    mock.hold();
    assert.ok(await sendMessage(page, STREAM_PROMPT));
    const session = await mock.waitForSession();
    await waitForPause(page);
    assert.equal(session.beginAnswer(CHUNK_1), true);
    await waitForText(page, CHUNK_1, 10000);

    // 生成中删除整个项目
    await hoverByText(PROJECT);
    assert.ok(await clickAria(page, "项目更多操作"), "应能打开项目操作菜单");
    assert.ok(await clickText(page, "删除"), "应能点删除项目");
    await waitForText(page, "确定要删除此项目吗？", 8000);
    assert.ok(await clickText(page, "确定"), "应能确认删除项目");

    assert.equal(await session.waitForClientClose(10000), true, "删除项目后，项目内会话的生成请求应被中断");
    assert.equal(session.open, false);
    assert.equal(
      session.write(`data: ${JSON.stringify({ type: "message.delta", data: { text: LATE_CHUNK } })}\n\n`),
      false,
      "连接已关闭，迟到的正文写不进来",
    );

    await sleep(500);
    const body = await page.$eval("body", el => el.textContent || "");
    assert.ok(!body.includes(LATE_CHUNK), "迟到的正文不应出现在页面上");
    assert.ok(!body.includes(CHUNK_1), "项目删除后，项目内会话的内容不应还留在页面上");
    assert.ok(!body.includes(PROJECT), "被删除的项目应从侧栏和项目页消失");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("消息重试：点击提示里的重试后仍在同一会话跑原任务，且不追加重复提问", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await makeFailedMessage(page, mock, STREAM_PROMPT);
    mock.hold();
    // 点错误图标本身不会重试
    await page.click('button[aria-label="发送失败"]');
    await sleep(400);
    assert.equal(mock.calls.length, 1, "点击错误图标本身不应发出重试请求");
    const retryButton = await openRetryTip(page);
    assert.ok(retryButton, "应能打开提示并显示重试按钮");
    assert.equal(
      await retryButton.evaluate(button => button.getAttribute("data-slot")),
      "button",
      "重试应复用通用 Button 组件",
    );
    assert.equal(
      await page.$eval('[data-radix-popper-content-wrapper] > div', element => element.getAttribute("data-side")),
      "bottom",
      "失败提示应显示在错误图标下方",
    );
    const defaultStyle = await retryButton.evaluate(button => {
      const style = getComputedStyle(button);
      return { height: style.height, padding: style.padding, fontWeight: style.fontWeight, color: style.color };
    });
    assert.deepEqual(defaultStyle, { height: "24px", padding: "2px 4px", fontWeight: "400", color: "rgb(30, 99, 245)" }, "重试按钮默认态应符合 Figma");
    await retryButton.hover();
    // hover 底色有 transition-colors，CI 取色会落在过渡中间态（rgba 带 alpha，如 0.92/0.992），
    // 固定 sleep + alpha 阈值仍会 flaky。沿用项目里 waitForFunction 轮询的写法：等过渡完成、
    // 底色精确到新版 Low Full/Hover 才继续；颜色真错了会超时失败。
    await page.waitForFunction(
      () => {
        const button = document.querySelector('button[aria-label="重试"]');
        return button && getComputedStyle(button).backgroundColor === "rgba(30, 99, 245, 0.12)";
      },
      { timeout: 5000 },
    );
    await page.mouse.move(700, 100);
    await sleep(300);
    assert.equal(await page.$('button[aria-label="重试"]'), null, "鼠标离开图标和提示后提示应关闭");
    const retryButtonAgain = await openRetryTip(page);
    assert.ok(retryButtonAgain, "离开后应能重新 hover 打开提示");
    await retryButtonAgain.click();
    const retrySession = await mock.waitForSession();
    assert.equal(mock.calls.length, 2, "重试应新增一次请求");
    assert.equal(retrySession.body.messages.at(-1)?.content, STREAM_PROMPT, "重试应带上原提问");
    await waitForPause(page);
    assert.equal(
      await page.$$eval('button[aria-label="发送失败"]', nodes => nodes.length),
      0,
      "重试后旧的失败标记应清除",
    );
    assert.deepEqual(
      await page.$$eval(".user-message", nodes => nodes.map(node => (node.textContent || "").trim())),
      [STREAM_PROMPT],
      "重试沿用原用户消息，不追加一条重复提问",
    );
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("消息重试：用户自己再发新对话后，旧失败消息的提示里不再出现重试", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await makeFailedMessage(page, mock, STREAM_PROMPT);
    mock.normal();
    assert.ok(await sendMessage(page, OTHER_TITLE));
    await waitForText(page, `已收到：${OTHER_TITLE}`, 10000);
    assert.equal(mock.calls.length, 2, "新对话已发出");

    // 旧消息在本轮锚点上方：像用户一样向上滚回旧消息，再 hover 错误图标
    await page.mouse.move(700, 400);
    await page.mouse.wheel({ deltaY: -600 });
    await sleep(500);
    const oldIcon = await page.$('button[aria-label="发送失败"]');
    assert.ok(oldIcon, "旧失败消息的错误图标仍在");
    await oldIcon.hover();
    await sleep(500);
    assert.equal(await page.$('button[aria-label="重试"]'), null, "旧消息提示里不再出现重试按钮");
    const tipText = await page.evaluate(() => [...document.querySelectorAll("div")]
      .filter(el => getComputedStyle(el).backgroundColor === "rgb(24, 24, 24)")
      .map(el => (el.textContent || "").trim())
      .find(text => text.includes("发送失败")) ?? "");
    assert.ok(tipText.includes("发送失败") && !tipText.includes("重试"), `提示仍在，只显示发送失败（实际：${tipText}）`);
    await oldIcon.click();
    await sleep(400);
    assert.equal(mock.calls.length, 2, "旧失败消息不能再触发重试请求");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("消息重试：0ms 内切换会话，写入与请求都留在原会话", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await makeFailedMessage(page, mock, STREAM_PROMPT);
    assert.ok(await clickText(page, "新任务"), "应能回到新任务");
    mock.normal();
    assert.ok(await sendMessage(page, OTHER_TITLE));
    await waitForText(page, `已收到：${OTHER_TITLE}`, 10000);
    assert.ok(await clickSidebarTask(page, STREAM_PROMPT), "应能回到失败的会话");
    await page.waitForSelector('button[aria-label="发送失败"]', { timeout: 8000 });

    mock.hold();
    const retryButton = await openRetryTip(page);
    assert.ok(retryButton, "应能打开提示并点击失败重试");
    await armTimerCapture(page, 0);
    assert.equal(await clickRetryButtonDirect(page), true, "应能点击重试按钮");
    await disarmTimerCapture(page);
    assert.ok(await clickSidebarTask(page, OTHER_TITLE), "定时器触发前切到另一个会话");
    await fireCapturedTimers(page);

    await waitForCalls(mock, 3);
    const retrySession = mock.sessions[2];
    assert.equal(retrySession.body.messages.at(-1)?.content, STREAM_PROMPT, "重试请求应仍发给原会话");
    assert.ok(!retrySession.body.messages.some((message) => message.content === OTHER_TITLE), "请求不应混入当前会话内容");
    assert.ok(await clickSidebarTask(page, STREAM_PROMPT), "应能回到原会话核对失败标记");
    assert.equal(
      await page.$$eval('button[aria-label="发送失败"]', nodes => nodes.length),
      0,
      "失败标记应在原会话清除，而不是被写到当前会话",
    );
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("消息重试：0ms 内删除原会话则不补发也不复活", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await makeFailedMessage(page, mock, STREAM_PROMPT);
    const retryButton = await openRetryTip(page);
    assert.ok(retryButton, "应能打开提示并点击失败重试");
    await armTimerCapture(page, 0);
    assert.equal(await clickRetryButtonDirect(page), true, "应能点击重试按钮");
    await disarmTimerCapture(page);

    const row = await page.evaluateHandle((needle) => {
      const leaf = [...document.querySelectorAll("*")].find(
        (node) => node.children.length === 0 && (node.textContent || "").trim() === needle,
      );
      return (leaf?.closest('[role="button"]') || leaf) ?? null;
    }, STREAM_PROMPT);
    assert.ok(row.asElement(), "应能找到原会话");
    await row.asElement().hover();
    await sleep(200);
    assert.ok(await clickAria(page, "任务更多操作"));
    assert.ok(await clickText(page, "删除"));
    await waitForText(page, "确定删除此任务？", 8000);
    assert.ok(await clickText(page, "确定"));

    await fireCapturedTimers(page);
    await waitForText(page, "会话已删除，重试已取消", 8000);
    await sleep(400);
    assert.equal(mock.calls.length, 1, "原会话已删除时不应发出重试请求");
    assert.ok(!(await chatText(page)).includes(STREAM_PROMPT), "已删除会话不应被重试内容复活");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("AI 回答操作项不含重新生成入口，仅保留复制、来源与时间", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold({ summary: RUNNING_SUMMARY, title: "读取未读邮件" });
    assert.ok(await sendMessage(page, STREAM_PROMPT));
    const first = await mock.waitForSession();
    await waitForPause(page);
    assert.equal(first.beginAnswer(CHUNK_1), true);
    await waitForText(page, CHUNK_1, 10000);
    assert.equal(first.finish(), true);
    await waitForIdle(page);
    await waitForActions(page);

    const actions = await page.$eval(".conversation-messages .ac-actions", element => ({
      labels: [...element.querySelectorAll("button")].map(button => button.getAttribute("aria-label")),
      time: element.querySelector(".tabular-nums")?.textContent ?? null,
    }));
    assert.ok(!actions.labels.includes("重新生成"), "AI 回答不应提供重新生成入口");
    assert.ok(actions.labels.includes("复制"), "复制按钮应保留");
    assert.match(actions.time ?? "", /^\d{2}:\d{2}$/);
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});


for (const demo of [true, false]) {
  test(`${demo ? "演示" : "Google"}：三种顶栏标题旁的 More、右侧原操作、窄屏和项目导航`, { timeout: 90000 }, async () => {
    await withPage(browser, app, async ({ page, mock }) => {
      const title = "独立任务：竞品分析";
      const project = "品牌升级专项";
      const child = "品牌视觉稿整理";
      const owner = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
      const longTitle = "这是一个用于验证长标题截断和更多按钮位置的独立任务名称";
      await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
      if (!demo) {
        const messages = text => [{ role: "user", text }, { role: "ai", text: "已收到：" + text, instant: true }];
        mock.cloudRows.set(owner, { revision: 1, conversations: [
          { id: 1, title, messages: messages(title) },
          { id: 2, title: child, projectId: 10, messages: messages(child) },
        ] });
        mock.cloudProjects.set(owner, { revision: 1, projects: [{ id: 10, name: project, description: "", owner: "我", pinned: true, files: { sources: [], artifacts: [] } }] });
        await page.evaluate(({ owner, token }) => {
          localStorage.clear();
          localStorage.setItem("wb:login-session", "google:" + owner);
          localStorage.setItem("wb:demo-mode", "off");
          localStorage.setItem("wb:model-access", JSON.stringify({ token, expiresAt: Date.now() + 3600000 }));
        }, { owner, token: cloudTestToken(owner) });
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector(CHAT_TEXTAREA, { timeout: 15000 });
      }
      const root = "[data-chat-header]";
      const readLayout = () => page.$eval(root, header => {
        const rect = el => el ? { left: el.getBoundingClientRect().left, right: el.getBoundingClientRect().right, top: el.getBoundingClientRect().top, width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height } : null;
        const group = header.querySelector("[data-header-title-group]");
        const name = header.querySelector("[data-header-title]");
        const breadcrumb = header.querySelector("[data-header-breadcrumb]");
        const more = group.querySelector('button[aria-label="任务操作"],button[aria-label="项目操作"]');
        const right = header.querySelector('button[aria-label="产物"],button[aria-controls="project-configuration"]');
        const style = getComputedStyle(name);
        return { header: rect(header), group: rect(group), name: rect(name), crumb: rect(breadcrumb), more: rect(more), right: rect(right),
          label: name.textContent.trim(), fontWeight: style.fontWeight, lineHeight: style.lineHeight, fontSize: style.fontSize,
          clipped: name.scrollWidth > name.clientWidth, moreCount: header.querySelectorAll('button[aria-label="任务操作"],button[aria-label="项目操作"]').length,
          controls: [...header.querySelectorAll('button[data-sidebar-expand-trigger],button[aria-label="新建对话"]')].map(rect),
          rightLabel: right?.getAttribute("aria-label"),
        };
      });
      const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) <= 1, `${label}: ${actual} != ${expected}`);
      const check = async (label, kind, collapsed = false) => {
        await page.waitForFunction(({ root, label }) => document.querySelector(root + " [data-header-title]")?.textContent.trim() === label, { timeout: 10000 }, { root, label });
        const layout = await readLayout();
        assert.equal(layout.label, label);
        assert.equal(layout.moreCount, 1, "仅一个 More");
        assert.equal(layout.header.height, 48); assert.equal(layout.more.width, 24); assert.equal(layout.more.height, 24);
        assert.equal(layout.fontSize, "14px"); assert.equal(layout.lineHeight, "22px");
        assert.equal(layout.fontWeight, kind === "independent" ? "500" : "400");
        near(layout.group.left, collapsed ? layout.controls.at(-1).right + (kind === "project" ? 8 : 12) : layout.header.left + 16, "左侧标题组位置");
        near(layout.more.left, (layout.crumb ?? layout.name).right + 8, "More 与标题组固定间距");
        assert.ok(layout.more.right <= layout.header.right - 16, "More 不得越界");
        if (kind !== "project" || layout.right) {
          assert.ok(layout.right); near(layout.right.right, layout.header.right - 16, "右侧按钮位置");
          assert.ok(layout.more.right < layout.right.left);
          if (kind !== "project") assert.equal(layout.rightLabel, "产物");
        }
        if (collapsed) {
          assert.equal(layout.controls.length, 2); near(layout.controls[1].left, layout.controls[0].right + 8, "导航按钮间距");
        } else assert.equal(layout.controls.length, 0);
        return layout;
      };
      const openMenu = async kind => {
        const label = kind === "project" ? "项目操作" : "任务操作";
        const trigger = root + ` button[aria-label="${label}"]`;
        // 视口切换及弹窗退场中，真实点击目标还可能暂时被上层覆盖。
        await page.waitForFunction(trigger => {
          const button = document.querySelector(trigger);
          if (!button) return false;
          const rect = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        }, { timeout: 10000 }, trigger);
        await page.click(trigger);
        const selector = `[data-operation-menu][role="menu"][aria-label="${label}"]`;
        await page.waitForSelector(selector, { visible: true });
        const menu = await page.$eval(selector, el => ({
          left: el.getBoundingClientRect().left,
          labels: [...el.querySelectorAll('[role="menuitem"]')].map(node => node.textContent.trim()),
          right: el.getBoundingClientRect().right
        }));
        const layout = await readLayout();
        const viewportWidth = await page.evaluate(() => window.innerWidth);
        near(menu.left, Math.min(layout.more.left, viewportWidth - 192 - 8), "More 菜单左对齐或视口内收");
        assert.ok(menu.left >= 8 && menu.right <= viewportWidth - 8);
        for (const item of kind === "project" ? ["编辑项目信息", "移交项目", "归档", "删除"] : ["重命名", "归档", "删除"]) assert.ok(menu.labels.includes(item));
        return selector;
      };
      const closeMenu = async selector => {
        await page.click(root + ' [aria-expanded="true"][aria-haspopup="menu"]');
        await page.waitForFunction(selector => !document.querySelector(selector), {}, selector);
      };
      await waitForText(page, title);
      assert.ok(await clickSidebarTask(page, title));
      await check(title, "independent");
      const menu = await openMenu("independent");
      await page.$eval(menu, el => [...el.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.trim() === "重命名").click());
      await page.waitForSelector('input[aria-label="任务名称"]');
      await page.$eval('input[aria-label="任务名称"]', el => { el.select(); });
      await page.type('input[aria-label="任务名称"]', longTitle);
      await page.$eval('[role="dialog"] button[type="submit"]', el => el.click());
      await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
      await check(longTitle, "independent");
      assert.ok(await clickAria(page, "收起侧边栏"));
      await page.waitForSelector(root + ' button[data-sidebar-expand-trigger]');
      await check(longTitle, "independent", true);
      assert.ok(await clickAria(page, "展开侧边栏"));
      await page.waitForFunction(() => !document.querySelector('[data-chat-header] button[data-sidebar-expand-trigger]'));
      await page.setViewport({ width: 375, height: 900, deviceScaleFactor: 1 });
      await page.waitForSelector(root + ' button[data-sidebar-expand-trigger]');
      const narrow = await check(longTitle, "independent", true);
      assert.ok(narrow.clipped, "窄屏长标题截断，不遮 More");
      await closeMenu(await openMenu("independent"));
      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
      await page.waitForFunction(() => !document.querySelector('[data-chat-header] button[data-sidebar-expand-trigger]'));
      if (!await clickSidebarTask(page, child)) {
        assert.ok(await clickText(page, project)); assert.ok(await clickSidebarTask(page, child));
      }
      await check(child, "project-task");
      const childMenu = await openMenu("project-task");
      await page.$eval(childMenu, el => [...el.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.trim() === "重命名").click());
      await page.waitForSelector('input[aria-label="任务名称"]');
      await page.$eval('input[aria-label="任务名称"]', el => { el.select(); });
      const longChild = "这是一个很长的项目内任务名称用来验证小屏幕下保留操作入口";
      await page.type('input[aria-label="任务名称"]', longChild);
      await page.$eval('[role="dialog"] button[type="submit"]', el => el.click());
      await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
      await check(longChild, "project-task");
      await page.setViewport({ width: 375, height: 900, deviceScaleFactor: 1 });
      await page.waitForSelector(root + ' button[data-sidebar-expand-trigger]');
      assert.ok((await check(longChild, "project-task", true)).clipped);
      await closeMenu(await openMenu("project-task"));
      await page.$eval(root + ' [data-header-breadcrumb] button', el => el.click());
      await check(project, "project", true);
      await closeMenu(await openMenu("project"));
      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
      await page.waitForFunction(() => !document.querySelector('[data-chat-header] button[data-sidebar-expand-trigger]'));
      await check(project, "project");
      const projectMenu = await openMenu("project");
      await closeMenu(projectMenu);
      const toggleSelector = root + ' button[aria-controls="project-configuration"]';
      const wasOpen = await page.$eval(toggleSelector, el => el.getAttribute("aria-expanded"));
      await page.click(toggleSelector);
      assert.notEqual(await page.$eval(toggleSelector, el => el.getAttribute("aria-expanded")), wasOpen, "配置开关仍生效");
      await page.click(toggleSelector);
      await page.$eval(root + ' [data-header-breadcrumb] button', el => el.click());
      await waitForText(page, "新建项目");
      assert.equal(await page.$(root + ' button[aria-label="项目操作"]'), null, "点击上级返回项目列表");
    }, demo ? { isolated: true, skipSplash: true } : { isolated: true, skipSplash: true, login: false, modelAutostart: false, ready: async () => {} });
  });
}

test("后台流正文未完不提前未读，其他会话并行、失败及真正完成各自独立", {timeout:90000}, async () => {
  await withPage(browser, app, async ({page,mock}) => {
    const A = "后台流状态甲", B = "后台流状态乙";
    const status = title => page.evaluate(needle => {
      const row = [...document.querySelectorAll("[data-sidebar-task-row]")].find(r => r.querySelector("p")?.textContent.trim() === needle);
      return {running:!!row?.querySelector('span[aria-label="AI 执行中"]'),unread:!!row?.querySelector('img[aria-label="未查看"]')};
    },title);
    const expect = async (title,running,unread) => {
      await sleep(400);
      assert.deepEqual(await status(title),{running,unread});
    };
    mock.hold(); assert.ok(await sendMessage(page,A));
    const first=await mock.waitForSession(); await waitForPause(page);
    assert.ok(await clickText(page,"新任务")); await waitForHome(page);
    mock.hold(); assert.ok(await sendMessage(page,B));
    await waitForCalls(mock,2);
    const second=await mock.waitForSession(); await waitForPause(page);
    assert.notEqual(second,first,"并行任务必须有独立连接");
    assert.equal(first.beginAnswer("甲正文仍在流"),true);
    assert.equal(second.beginAnswer("乙正文仍在流"),true);
    await waitForText(page,"乙正文仍在流");
    assert.ok(await clickText(page,"新任务")); await waitForHome(page);
    await expect(A,true,false); await expect(B,true,false);
    assert.equal(first.answerEnd(),true);
    await expect(A,true,false);
    assert.equal(first.runEnd(),true);
    await expect(A,false,true); await expect(B,true,false);
    assert.equal(second.endStream(),true);
    await expect(B,false,false); await expect(A,false,true);
    assert.ok(await clickSidebarTask(page,A));
    await expect(A,false,false);
    await waitForText(page,"甲正文仍在流");
  });
});

test("无工具正文主动停止及刷新旧流均不残留执行中或未读", {timeout:90000}, async () => {
  await withPage(browser, app, async ({page,mock}) => {
    await page.evaluate(() => {
      localStorage.setItem("wb:login-session","demo");
      localStorage.setItem("wb:demo-mode","on");
    });
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForSelector(CHAT_TEXTAREA);
    const prompt="主动停止正文状态";
    mock.hold(); assert.ok(await sendMessage(page,prompt));
    const session=await mock.waitForSession(); await waitForPause(page);
    assert.equal(session.beginAnswer("这段正文不完整"),true);
    await waitForText(page,"这段正文不完整");
    assert.ok(await clickAria(page,"暂停生成"));
    await waitForIdle(page);
    assert.equal(await session.waitForClientClose(10000),true);
    assert.ok(await clickText(page,"新任务")); await waitForHome(page);
    const status = title => page.evaluate(needle=>{
      const row=[...document.querySelectorAll("[data-sidebar-task-row]")].find(r=>r.querySelector("p")?.textContent.trim()===needle);
      return {running:!!row?.querySelector('span[aria-label="AI 执行中"]'),unread:!!row?.querySelector('img[aria-label="未查看"]')};
    },title);
    assert.deepEqual(await status(prompt),{running:false,unread:false});
    const owner="aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
    mock.cloudRows.set(owner,{revision:1,conversations:[{id:501,title:"刷新前残留旧流",messages:[{role:"user",text:"旧提问"},{role:"ai",text:"未完成旧正文",streaming:true,runId:1}]}]});
    await page.evaluate(({owner,token})=>{
      localStorage.setItem("wb:login-session","google:"+owner);
      localStorage.setItem("wb:demo-mode","off");
      localStorage.setItem("wb:model-access",JSON.stringify({token,expiresAt:Date.now()+3600000}));
    },{owner,token:cloudTestToken(owner)});
    await page.reload({waitUntil:"domcontentloaded"});
    await waitForText(page,"刷新前残留旧流");
    assert.deepEqual(await status("刷新前残留旧流"),{running:false,unread:false});
    assert.ok(await clickSidebarTask(page,"刷新前残留旧流"));
    await waitForText(page,"未完成旧正文");
    assert.deepEqual(await status("刷新前残留旧流"),{running:false,unread:false});
  },{isolated:true,skipSplash:true,login:false,modelAutostart:false,ready:async()=>{}});
});
