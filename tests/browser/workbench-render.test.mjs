// 「构建工作台」右侧分栏回归：
//   生成中 → 状态行和流式预览；结构到达 → 按模块画的卡片；关掉面板后点回答下方卡片能整份重开。
// 这三件事之前都是空白占位，任何一处回退用户看到的都是一片白，所以需要浏览器级别兜住。
import assert from "node:assert/strict";
import { test } from "node:test";
import { chatText, clickAria, clickSidebarTask, clickText, sendMessage, sleep, waitForCalls, waitForHome, waitForIdle, waitForPause, waitForText, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

// 服务端 create_workbench 的产出的形状：带真实数值的指标、纯字段模块、带数据来源标签的都要覆盖
const WORKBENCH_DOC = {
  name: "项目管理工作台",
  purpose: "盯住项目进度、待办和风险，一眼看清哪一项要今天动手。",
  modules: [
    { title: "项目概览", items: ["进行中项目数", "本周完成率"], source: "项目资料" },
    {
      title: "进度看板",
      items: ["各阶段任务数", "延期任务数"],
      source: "连接器",
      // 模型自己挑的展示形态：这一块画成表格，而不是一排灰标签
      blocks: [
        { type: "table", columns: ["阶段", "任务数"], rows: [["需求", "12"], ["开发", "8"]] },
      ],
      // 服务端已经用公开数据源取到的真实数值（这里由 mock 直接下发）；
      // 两条指标共用一条备注，面板只该显示一次
      metrics: [
        { label: "上证指数", value: "3320.42", note: "12月03日 15:00" },
        { label: "深证成指", value: "11035.2", note: "12月03日 15:00" },
      ],
    },
    { title: "风险预警", items: ["高风险任务", "阻塞事项"] },
  ],
};

const WORKBENCH_PROMPT = "帮我搭建一个项目管理工作台";

const moduleCards = page =>
  page.$$eval("[data-workbench-module]", nodes =>
    nodes.map(node => ({
      title: node.querySelector("span:nth-of-type(2)")?.textContent?.trim() ?? "",
      items: [...node.querySelectorAll("li")].map(li => (li.textContent || "").trim()),
      // 数据来源是卡片 section 的直接子节点（标题那行的 span 也在 span:last-of-type 范围内，必须限定 scope）
      footer: node.querySelector(":scope > span")?.textContent?.trim() ?? "",
    })),
  );

// 分栏容器常驻但宽度为 0，所以「面板是否展开」看宽度，不看节点是否存在
const panelWidth = page => page.evaluate(() => {
  const panel = document.querySelector("aside");
  return panel ? Math.round(panel.getBoundingClientRect().width) : 0;
});

async function startWorkbenchRound(page, mock, holdOptions = {}) {
  // 先开「构建工作台」再发问：这一步把意图随请求下发（服务端据此摘掉 create_automation）
  assert.ok(await clickAria(page, "启用构建工作台"), "输入框应提供「构建工作台」入口");
  mock.hold({ summary: "正在构建项目管理工作台", title: "构建工作台", ...holdOptions });
  assert.ok(await sendMessage(page, WORKBENCH_PROMPT));
  const session = await mock.waitForSession();
  await waitForPause(page);
  return session;
}

test("构建工作台：动效先出，结构到后渲染模块卡片，关闭后点卡片能重开", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    const session = await startWorkbenchRound(page, mock);
    assert.equal(session.body.workbench, true, "工作台轮次必须带 workbench 标记，服务端才会换系统提示并摘工具");

    // ① 分栏在结构到达前是动效，不能是一片空白
    await page.waitForSelector("[data-workbench-loading]", { timeout: 8000 });
    await waitForText(page, "生成中", 8000);
    assert.equal((await moduleCards(page)).length, 0, "结构还没到就不该画模块");
    // 侧栏一打开，对话下方就挂工作台卡片；生成中还没有可操作的结构，不显示「更多」
    await page.waitForSelector("[data-workbench-card][data-workbench-pending]", { timeout: 4000 });
    const pendingDate = await page.$eval("[data-workbench-card][data-workbench-pending]", node => node.querySelector("div.flex-1")?.children[1]?.textContent?.trim() ?? "");
    assert.equal(pendingDate, "生成中", "生成中卡片时间行应显示「生成中」，不显示日期");
    assert.equal(await page.$("[data-workbench-more]"), null, "生成中不该出现「更多」");
    // 生成中标题栏只留「关闭」：这时「更多」里没有任何能作用的东西
    assert.equal(
      await page.evaluate(() => Boolean(document.querySelector("[data-workbench-more]"))),
      false,
      "生成中不该出现「更多」",
    );

    // ② 结构到达 → 立刻换成模块卡片
    assert.equal(session.workbenchBuild(WORKBENCH_DOC), true, "应能模拟 workbench.build");
    await page.waitForFunction(() => document.querySelectorAll("[data-workbench-module]").length === 3, { timeout: 8000 });
    await page.waitForFunction(() => !document.querySelector("[data-workbench-loading]"), { timeout: 8000 });
    // 生成完才给「更多」，点了能开菜单，Esc 收起来
    await page.waitForSelector("[data-workbench-more]", { timeout: 4000 });
    await page.click("[data-workbench-more]");
    await page.waitForSelector("[data-workbench-more-menu]", { timeout: 4000 });
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector("[data-workbench-more-menu]"), { timeout: 4000 });
    assert.equal(await page.$$eval("[data-workbench-module]", nodes => nodes.length), 3, "开合菜单不影响已经画好的模块");

    // ②′ 全屏（Figma 10482:86325）：标题栏右侧「全屏」→ 预览区铺满整个主区域、把对话区盖住，
    // 对话区宽度不动（回来时不用重排），图标换成朝内的「收起」，再点一次回到分栏。
    const splitState = () => page.evaluate(() => {
      const wrap = document.querySelector("[data-workbench-panel-wrap]");
      const pane = document.querySelector(".chat-pane");
      const layout = document.querySelector(".chat-layout");
      const header = wrap?.querySelector("aside > div");
      const rect = el => (el ? Math.round(el.getBoundingClientRect().width) : 0);
      return {
        wrap: rect(wrap),
        left: wrap ? Math.round(wrap.getBoundingClientRect().left) : 0,
        chat: rect(pane),
        layout: rect(layout),
        header: rect(header),
        headerHeight: header ? Math.round(header.getBoundingClientRect().height) : 0,
        phase: wrap?.getAttribute("data-workbench-panel-fs") ?? "",
        label: document.querySelector("[data-workbench-fullscreen]")?.getAttribute("aria-label") ?? "",
        // 图标按图形语义取：朝外＝全屏（素材名 taskpanel-collapse），朝内＝收起（素材名 taskpanel-expand）
        icon: (document.querySelector("[data-workbench-fullscreen] img")?.getAttribute("src") ?? "").split("/").pop() ?? "",
        hasClose: Boolean(document.querySelector('aside button[aria-label="关闭"]')),
      };
    });
    // 分栏自己的展开动画（360ms）播完再量宽度，否则量到的是中间值
    await sleep(600);
    const split = await splitState();
    assert.equal(split.phase, "off", "默认是分栏");
    assert.equal(split.label, "全屏", "默认给出「全屏」入口");
    assert.equal(split.icon, "taskpanel-collapse.svg", "分栏态是朝外的双箭头（素材名叫 collapse，图形是向外扩）");
    assert.equal(split.hasClose, true, "分栏态应显示关闭按钮");

    await page.click("[data-workbench-fullscreen]");
    await page.waitForFunction(() => {
      const wrap = document.querySelector("[data-workbench-panel-wrap]");
      const layout = document.querySelector(".chat-layout");
      if (!wrap || !layout) return false;
      return Math.round(wrap.getBoundingClientRect().width) === Math.round(layout.getBoundingClientRect().width);
    }, { timeout: 4000 });
    const full = await splitState();
    assert.equal(full.wrap, full.layout, "全屏时预览区铺满整个主区域");
    assert.equal(full.left, split.left - full.chat, "全屏层贴右展开，正好吃掉对话区那块宽度");
    assert.equal(full.chat, split.chat, "对话区宽度不动，退出全屏不用重排");
    assert.equal(full.header, full.layout, "标题栏跟着铺满（48 高 + 底部一条分割线）");
    assert.equal(full.headerHeight, 48, "标题栏高度按设计稿保持 48");
    assert.equal(full.label, "退出全屏", "全屏后同一个按钮变成「收起」");
    assert.equal(full.icon, "taskpanel-expand.svg", "全屏态是朝内的双箭头（素材名叫 expand，图形是向内收）");
    assert.equal(full.hasClose, false, "全屏态不显示关闭按钮");
    assert.equal(await page.$$eval("[data-workbench-module]", nodes => nodes.length), 3, "全屏只改落点，模块不动");

    // Esc 也能退出全屏
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelector("[data-workbench-panel-fs]")?.getAttribute("data-workbench-panel-fs") === "off", { timeout: 4000 });
    const restored = await splitState();
    assert.equal(restored.wrap, split.wrap, "退出全屏回到原分栏宽度");
    assert.equal(restored.label, "全屏", "按钮文案跟着回到「全屏」");
    assert.equal(restored.icon, "taskpanel-collapse.svg", "退出全屏后图标也回到朝外的「全屏」");
    assert.equal(restored.hasClose, true, "退出全屏后关闭按钮恢复显示");

    // ②″ 从导航进入工作台默认全屏：先加入导航，关掉面板，再从侧栏「更多」点回来
    await page.click("[data-workbench-more]");
    await page.waitForSelector("[data-workbench-more-item=\"navigation\"]", { timeout: 4000 });
    await page.click("[data-workbench-more-item=\"navigation\"]");
    await sleep(300);
    assert.ok(await page.evaluate(() => {
      const button = document.querySelector('aside button[aria-label="关闭"]');
      if (!button) return false;
      button.click();
      return true;
    }), "分栏应提供关闭按钮");
    await page.waitForFunction(() => {
      const panel = document.querySelector("[data-workbench-panel-wrap]");
      return !panel || Math.round(panel.getBoundingClientRect().width) === 0;
    }, { timeout: 8000 });
    // 添加到导航的动效期间「更多」行会临时换成工作台名，等它恢复再用稳定选择器点开
    await page.waitForFunction(() => document.querySelector("[data-sidebar-more-trigger] span:last-child")?.textContent?.trim() === "更多", { timeout: 6000 });
    await page.click("[data-sidebar-more-trigger]");
    await page.waitForFunction(name =>
      [...document.querySelectorAll('[role="menuitem"]')].some(node => (node.textContent || "").includes(name)),
    { timeout: 6000 }, WORKBENCH_DOC.name);
    const fromNav = await page.evaluate(name => {
      const item = [...document.querySelectorAll('[role="menuitem"]')].find(node => (node.textContent || "").includes(name));
      if (!item) return null;
      item.click();
      return item.textContent;
    }, WORKBENCH_DOC.name);
    assert.ok(fromNav, "导航里应有刚加入的工作台");
    await page.waitForFunction(() => document.querySelector("[data-workbench-panel-fs]")?.getAttribute("data-workbench-panel-fs") === "on", { timeout: 8000 });
    // 导航进来是「一出现就是全屏」，不播从右边铺开那 320ms 的过场：
    // 动画名必须是 none，且这一刻就已经是满宽（有动画的话这里只会是几十个百分点）
    const navState = await splitState();
    assert.equal(
      await page.evaluate(() => {
        const wrap = document.querySelector("[data-workbench-panel-wrap]");
        return wrap ? getComputedStyle(wrap).animationName : "";
      }),
      "none",
      "从导航进入不播铺开动画",
    );
    assert.equal(navState.wrap, navState.layout, "导航进来的工作台直接铺满主区域");
    assert.equal(navState.label, "退出全屏", "导航进来的工作台处于全屏态");
    assert.equal(navState.icon, "taskpanel-expand.svg", "导航全屏进来的图标同样是朝内");
    assert.equal(navState.hasClose, false, "导航全屏进入时不显示关闭按钮");
    assert.equal(await page.$$eval("[data-workbench-module]", nodes => nodes.length), 3, "导航重开的结构与之前一致");

    // 收起回分栏，后面的断言（关闭 → 点卡片重开）按分栏继续
    await page.click("[data-workbench-fullscreen]");
    await page.waitForFunction(() => document.querySelector("[data-workbench-panel-fs]")?.getAttribute("data-workbench-panel-fs") === "off", { timeout: 4000 });
    await sleep(400);

    const cards = await moduleCards(page);
    assert.deepEqual(cards.map(card => card.title), ["项目概览", "进度看板", "风险预警"], "模块顺序与结构一致");
    assert.deepEqual(cards[0].items, ["进行中项目数", "本周完成率"], "每张卡显示该模块要看的字段");
    assert.match(cards[0].footer, /项目资料/, "有数据来源时要标出来");
    assert.equal(cards[2].footer.includes("数据来源"), false, "没有数据来源的模块不显示这一行");

    // 页面必须由 CopilotKit 的 surface 画出来；退回本地兜底（LegacyDoc）虽然长得一样，
    // 但说明生成式 UI 这一层没生效，框架等于白换 —— 这里守住它
    await page.waitForFunction(() => !document.querySelector("[data-workbench-legacy]"), { timeout: 8000 });
    assert.equal(
      await page.evaluate(() => Boolean(document.querySelector("[data-workbench-legacy]"))),
      false,
      "模块卡片应由生成式 UI 渲染，不走本地兜底",
    );
    // 光看 legacy 不存在还不够（fallback 可能没渲染）：surface 自己挂上来的标记必须出现，
    // 且目录里新加的展示块也要出现在 surface 里 —— 防止白名单漏组件导致静默降级
    assert.equal(
      await page.$eval("[data-generative-ui-surface]", el => el.getAttribute("data-generative-ui-surface")),
      "workbench",
      "CopilotKit surface 应真实挂载",
    );
    assert.ok(await page.$("[data-workbench-table]"), "目录新增的 TableBlock 也要在 surface 里渲染，白名单不能漏");

    // 模型挑了 table 的模块要真的画成表格（表头 + 数据行），不是退成一排字段标签
    const table = await page.$eval("[data-workbench-table]", el => ({
      headers: [...el.querySelectorAll("th")].map(node => node.textContent?.trim() ?? ""),
      rows: [...el.querySelectorAll("tbody tr")].map(row => [...row.querySelectorAll("td")].map(cell => cell.textContent?.trim() ?? "")),
    }));
    assert.deepEqual(table.headers, ["阶段", "任务数"], "表格表头照结构显示");
    assert.deepEqual(table.rows, [["需求", "12"], ["开发", "8"]], "表格数据行照结构显示");
    // 这一块里只剩两条指标行（li），字段不再重复画成灰标签
    assert.equal(cards[1].items.length, 2, "有表格的模块不再把同一批内容重复画成字段标签");

    // 真实数值：指标名在左、数值在右（取不到数值时显示「—」），脚注说明数值来自哪里
    const metric = await page.$eval("[data-workbench-metrics]", el => ({
      label: el.querySelector("li span")?.textContent?.trim() ?? "",
      value: el.querySelector("[data-workbench-metric-value]")?.textContent?.trim() ?? "",
      note: el.querySelector("li > span")?.textContent?.trim() ?? "",
    }));
    assert.equal(metric.label, "上证指数", "指标名照结构显示");
    assert.equal(metric.value, "3320.42", "面板要显示服务端取到的真实数值，而不是只列字段名");
    assert.match(metric.note, /12月03日 15:00/, "数值要带取数时间，用户才知道新不新");
    // 两条指标共用一条备注时只显示一次，别把同一行小字刷两遍
    const rows = await page.$$eval("[data-workbench-metrics] li", nodes =>
      nodes.map(li => ({ value: li.querySelector("[data-workbench-metric-value]")?.textContent?.trim() ?? "", noteLines: li.children.length - 1 })),
    );
    assert.deepEqual(rows.map(row => row.value), ["3320.42", "11035.2"], "同一模块的多条指标都要显示数值");
    assert.equal(rows.filter(row => row.noteLines > 0).length, 1, "重复的备注只保留第一条");
    const asideNow = await page.evaluate(() => document.querySelector("aside")?.innerText ?? "");
    assert.ok(asideNow.includes("公开数据源"), "有实时数值时脚注要说明数值来自公开数据源");
    assert.ok(
      await page.evaluate(() => (document.querySelector("aside")?.innerText ?? "").includes("项目管理工作台")),
      "分栏标题用结构给的工作台名称",
    );
    assert.ok(await page.evaluate(() => (document.querySelector("aside")?.innerText ?? "").includes("一眼看清哪一项要今天动手")), "分栏顶部显示用途句");

    // ③ 正文收尾后回答下方挂工作台卡片
    assert.equal(session.beginAnswer("<p>已按「项目管理工作台」搭好工作台。</p>"), true);
    assert.equal(session.write('event: answer.end\ndata: {}\n\n'), true);
    await page.waitForSelector("[data-workbench-card]:not([data-workbench-pending])", { timeout: 10000 });
    const finishedDate = await page.$eval("[data-workbench-card]:not([data-workbench-pending])", node => node.querySelector("div.flex-1")?.children[1]?.textContent?.trim() ?? "");
    assert.match(finishedDate, /^\d{4}-\d{2}-\d{2}/, "生成完卡片时间行应显示日期时间");
    assert.equal(session.open, true, "推荐问题尚未返回时卡片就应出现");
    session.finish();
    await waitForIdle(page);
    assert.equal(await page.$$eval("[data-workbench-card]", nodes => nodes.length), 1, "整轮结束后不能重复生成卡片");
    const chat = await chatText(page);
    assert.ok(chat.includes("搭好工作台"), "正文要保留");

    // ④ 关掉面板再点卡片：结构跟着消息走，能整份重开
    assert.ok(await page.evaluate(() => {
      const button = document.querySelector('aside button[aria-label="关闭"]');
      if (!button) return false;
      button.click();
      return true;
    }), "分栏应提供关闭按钮");
    await page.waitForFunction(() => {
      const panel = document.querySelector("aside");
      return !panel || panel.getBoundingClientRect().width === 0;
    }, { timeout: 8000 });

    await page.click("[data-workbench-card]");
    await page.waitForFunction(() => document.querySelectorAll("[data-workbench-module]").length === 3, { timeout: 8000 });
    assert.ok((await panelWidth(page)) > 0, "点卡片后分栏应重新展开");
    const reopened = await moduleCards(page);
    assert.deepEqual(reopened.map(card => card.title), ["项目概览", "进度看板", "风险预警"], "重开后模块与关闭前一致");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("普通提问不打开工作台分栏", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    mock.hold();
    assert.ok(await sendMessage(page, "帮我看下今天的日程"));
    const session = await mock.waitForSession();
    await waitForPause(page);
    assert.equal(session.body.workbench, undefined, "普通提问不该带 workbench 标记");

    session.beginAnswer("<p>今天有两场会议。</p>");
    session.finish();
    await waitForIdle(page);
    await sleep(600);

    assert.equal(await page.$("[data-workbench-loading]"), null, "普通提问不该出现工作台动效");
    assert.equal(await panelWidth(page), 0, "普通提问不该把分栏推出来");
    assert.equal(await page.$("[data-workbench-card]"), null, "普通提问的回答下方不该挂工作台卡片");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("结构缺失时给空态，不一直停在生成动效", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    const session = await startWorkbenchRound(page, mock);
    await page.waitForSelector("[data-workbench-loading]", { timeout: 8000 });

    // 服务端这轮没产出结构（模型没调工具、正文里也没有可反推的 h3/li）
    session.beginAnswer("<p>我先了解一下你平时盯哪些数据。</p>");
    session.finish();
    await waitForIdle(page);

    await page.waitForSelector("[data-workbench-empty]", { timeout: 10000 });
    assert.equal(await page.$("[data-workbench-card]"), null, "没有真实结构时不能显示成功卡片");
    assert.equal(await page.$("[data-workbench-loading]"), null, "收尾后不能还停在生成动效上");
    const aside = await page.evaluate(() => document.querySelector("aside")?.innerText ?? "");
    assert.ok(aside.includes("还没有生成工作台"), "空态要说明这里还没有结构");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("工作台生成失败：自动收起右侧渲染区，对话里不挂工作台卡片、不落资料库", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    await page.evaluate(() => localStorage.removeItem("bluecloud.artifacts.v1"));
    const session = await startWorkbenchRound(page, mock);
    await page.waitForSelector("[data-workbench-loading]", { timeout: 8000 });

    // 服务端两次都没拿到合法结构：下发 fallbackSpec 并在 debug.failed 标记失败
    const FAILED_SPEC = {
      title: "生成失败",
      purpose: "页面编排请求失败：fetch failed",
      intent: "没有拿到合法结构，改成一页说明，避免出现空白页面",
      root: "root",
      nodes: [
        { id: "root", component: "Page", props: { title: "生成失败" }, slots: { children: ["sec"] } },
        { id: "sec", component: "Section", props: { title: "这次没有生成出可渲染的页面", description: "页面编排请求失败：fetch failed" }, slots: { children: ["hint"] } },
        { id: "hint", component: "FieldsBlock", props: { items: ["模型没给出合法结构", "原始输出已记录，可在 playground-runs 查看"] }, slots: {} },
      ],
      depth: 3,
    };
    assert.equal(session.workbenchBuild(
      { name: "生成失败", purpose: "页面编排请求失败：fetch failed", modules: [] },
      FAILED_SPEC,
      { debug: { failed: true, errors: ["页面编排请求失败：fetch failed"], attempts: 2 } },
    ), true, "应能模拟失败的 workbench.build");
    session.beginAnswer("<p>工作台生成失败，请稍后重试。</p>");
    session.finish();
    await waitForIdle(page);
    await sleep(600);

    const failureView = await page.evaluate(() => ({
      panelHidden: document.querySelector("[data-workbench-panel-wrap]")?.getAttribute("aria-hidden") ?? null,
      asideText: document.querySelector("aside")?.innerText ?? "",
    }));
    assert.equal(failureView.panelHidden, "true", "生成失败时自动收起右侧工作台渲染区");
    assert.equal(failureView.asideText.includes("这次没有生成出可渲染的页面"), false, "不再展示失败说明页");
    assert.equal(await page.$("[data-workbench-card]"), null, "生成失败时对话里不能挂工作台卡片");
    const artifacts = await page.evaluate(() => {
      const raw = localStorage.getItem("bluecloud.artifacts.v1");
      return raw ? JSON.parse(raw).artifacts : [];
    });
    assert.equal(artifacts.length, 0, "生成失败不落 Artifact 进资料库");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("不同会话的工作台结构和卡片互不覆盖", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    const first = await startWorkbenchRound(page, mock);
    assert.ok(await clickText(page, "新任务"));
    await waitForHome(page);

    assert.ok(await clickAria(page, "启用构建工作台"));
    mock.hold({ summary: "正在构建另一个工作台", title: "构建工作台" });
    assert.ok(await sendMessage(page, "搭建销售工作台"));
    const second = await waitForCalls(mock, 2);
    assert.notEqual(first, second);
    const secondDoc = { ...WORKBENCH_DOC, name: "销售工作台" };
    second.workbenchBuild(secondDoc);
    second.beginAnswer("<p>销售工作台已生成。</p>");
    second.finish();
    await page.waitForSelector("[data-workbench-card]", { timeout: 10000 });

    first.workbenchBuild(WORKBENCH_DOC);
    first.beginAnswer("<p>项目工作台已生成。</p>");
    first.finish();
    await sleep(500);
    assert.ok((await chatText(page)).includes("销售工作台"), "后台工作台不能覆盖当前会话");
    assert.ok(await clickSidebarTask(page, WORKBENCH_PROMPT));
    await page.waitForSelector("[data-workbench-card]", { timeout: 10000 });
    assert.ok((await chatText(page)).includes("项目管理工作台"), "卡片应属于原会话");
    await page.click("[data-workbench-card]");
    await page.waitForFunction(() => (document.querySelector("aside")?.innerText ?? "").includes("项目管理工作台"), { timeout: 8000 });
    assert.deepEqual(errors, []);
  });
});

// 用户在 A 任务的预览区开着工作台，然后从侧栏点开一个根本没有工作台的 B 任务：
// 右侧不能还白撑着一块空面板（切会话只清结构、不收面板就会出现这个「自动展开」）。
test("切到没有工作台的任务时分栏收起，不白撑空面板", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    const session = await startWorkbenchRound(page, mock);
    session.workbenchBuild(WORKBENCH_DOC);
    session.beginAnswer("<p>已搭好工作台。</p>");
    session.finish();
    await waitForIdle(page);
    await page.waitForSelector("[data-workbench-card]", { timeout: 10000 });
    await sleep(600);
    assert.ok((await panelWidth(page)) > 0, "工作台轮次应把分栏推出来");

    // 另起一个普通任务（不构建工作台）
    assert.ok(await clickText(page, "新任务"));
    await waitForHome(page);
    mock.hold();
    assert.ok(await sendMessage(page, "帮我看下今天的日程"));
    const second = await waitForCalls(mock, 2);
    second.beginAnswer("<p>今天有两场会议。</p>");
    second.finish();
    await waitForIdle(page);
    await sleep(400);

    // 回到工作台那个任务，点回答下方卡片把分栏重新打开
    assert.ok(await clickSidebarTask(page, WORKBENCH_PROMPT));
    await page.waitForSelector("[data-workbench-card]", { timeout: 10000 });
    await page.click("[data-workbench-card]");
    await page.waitForFunction(() => (document.querySelector("aside")?.innerText ?? "").includes("项目管理工作台"), { timeout: 8000 });
    await sleep(500);
    assert.ok((await panelWidth(page)) > 0, "点卡片后分栏应展开");

    // 再切到那个没有工作台的任务：分栏必须收起
    assert.ok(await clickSidebarTask(page, "帮我看下今天的日程"));
    await page.waitForFunction(() => {
      const panel = document.querySelector("aside");
      return !panel || panel.getBoundingClientRect().width === 0;
    }, { timeout: 8000 });
    assert.equal(await panelWidth(page), 0, "切到没有工作台的任务，分栏不能还展开着");
    assert.ok((await chatText(page)).includes("今天有两场会议"), "切过去的正文正常");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

// 全屏态下点「新任务」时，预览区必须当场消失：走 360ms 收起过渡的话，
// 整块 100% 宽的覆盖层会从右往左扫过主区域，看着就是布局在动。
test("导航全屏进来后点「新任务」，预览区直接收起不横扫", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    const session = await startWorkbenchRound(page, mock);
    session.workbenchBuild(WORKBENCH_DOC);
    session.beginAnswer("<p>已搭好工作台。</p>");
    session.finish();
    await waitForIdle(page);
    await page.waitForSelector("[data-workbench-card]", { timeout: 10000 });

    // 加入导航 → 关掉面板 → 从侧栏「更多」点进来（全屏）
    await page.click("[data-workbench-more]");
    await page.waitForSelector("[data-workbench-more-item=\"navigation\"]", { timeout: 4000 });
    await page.click("[data-workbench-more-item=\"navigation\"]");
    await sleep(300);
    await page.evaluate(() => document.querySelector('aside button[aria-label="关闭"]')?.click());
    await page.waitForFunction(() => {
      const panel = document.querySelector("[data-workbench-panel-wrap]");
      return !panel || Math.round(panel.getBoundingClientRect().width) === 0;
    }, { timeout: 8000 });
    // 添加到导航动效期间「更多」行会临时显示工作台名称，按稳定的 data 属性定位触发按钮
    await page.evaluate(() => {
      document.querySelector("[data-sidebar-more-trigger]")?.click();
    });
    const fromNav = await page.evaluate(name => {
      const item = [...document.querySelectorAll('[role="menuitem"]')].find(node => (node.textContent || "").includes(name));
      if (!item) return false;
      item.click();
      return true;
    }, WORKBENCH_DOC.name);
    assert.ok(fromNav, "导航里应有刚加入的工作台");
    await page.waitForFunction(() => document.querySelector("[data-workbench-panel-fs]")?.getAttribute("data-workbench-panel-fs") === "on", { timeout: 8000 });
    await sleep(400);

    // 点「新任务」后逐帧采宽度：预览区先满宽、然后直接 0；对话区也要一帧回到满宽
    // （对话区自己有 360ms 的 width 过渡，全屏时被压在 25%，关闭时播放就是「从右往左长开」）
    const sweep = await page.evaluate(async () => {
      const wrap = document.querySelector("[data-workbench-panel-wrap]");
      const layout = document.querySelector(".chat-layout");
      const pane = document.querySelector(".chat-pane");
      const button = [...document.querySelectorAll("button")].find(node => (node.textContent || "").trim() === "新任务");
      const paneStart = Math.round(pane.getBoundingClientRect().width);
      button?.click();
      const layoutWidth = Math.round(layout.getBoundingClientRect().width);
      const samples = [];
      const paneSamples = [];
      const started = performance.now();
      while (performance.now() - started < 400) {
        samples.push(Math.round(wrap.getBoundingClientRect().width));
        paneSamples.push(Math.round(pane.getBoundingClientRect().width));
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      return { layoutWidth, paneStart, samples, paneSamples, transition: getComputedStyle(wrap).transitionDuration };
    });
    await waitForHome(page);
    assert.ok(sweep.samples.length >= 3, "采样应覆盖到点完之后的几帧");
    assert.equal(sweep.samples[0], sweep.layoutWidth, "点之前是全屏覆盖层");
    assert.equal(sweep.samples.at(-1), 0, "点完预览区应收起");
    assert.equal(
      sweep.samples.filter(width => width > 0 && width < sweep.layoutWidth * 0.9).length,
      0,
      "预览区收起过程中不能出现半路宽度（有过渡就会扫过去）",
    );
    assert.equal(sweep.paneSamples.at(-1), sweep.layoutWidth, "点完对话区应占满主区域");
    assert.equal(
      sweep.paneSamples.filter(width => width > sweep.paneStart + 40 && width < sweep.layoutWidth - 40).length,
      0,
      "对话区也不能播宽度过渡（否则内容从右往左长开）",
    );
    await sleep(400);
    assert.equal(await panelWidth(page), 0, "稍后也不能再撑开");
    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("工作台在定稿前逐块预览，重试清空草稿，只有定稿才能操作", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    const session = await startWorkbenchRound(page, mock);
    const title = "项目风险总览";
    const spec = {
      title, root: "page", nodes: [
        { id: "page", component: "Page", slots: { children: ["section"] } },
        { id: "section", component: "Section", props: { title: "交付情况" }, slots: { children: ["list"] } },
        { id: "list", component: "FieldsBlock", props: { items: ["验收时间"] } },
      ],
    };
    session.startWorkbench();
    session.workbenchPreview({ title, purpose: "跟踪交付进展" });
    await page.waitForSelector("[data-workbench-loading] canvas");
    assert.equal(await page.$("[data-workbench-building]"), null);
    session.workbenchPreview({ title, spec });
    await page.waitForFunction(() => document.querySelector("[data-workbench-loading]")?.innerText.includes("验收时间"));
    // 侧栏打开即挂卡片：定稿前是 pending 态（没有「更多」），且不会重复
    assert.equal(await page.$$eval("[data-workbench-card]", nodes => nodes.length), 1);
    assert.equal(await page.$("[data-workbench-more]"), null);
    assert.equal(await page.$("[data-workbench-loading] canvas"), null);
    await page.waitForSelector("[data-module-draw]");
    const drag = await page.evaluate(async () => {
      const frame = document.querySelector("[data-module-draw]");
      const surface = document.querySelector("[data-workbench-building]");
      const light = () => getComputedStyle(surface, "::after");
      const angle = () => parseFloat(light().getPropertyValue("--workbench-angle"));
      const start = angle();
      const cursor = getComputedStyle(frame, "::after");
      const width = frame.offsetWidth;
      await new Promise(done => setTimeout(done, 420));
      return {
        handles: frame.querySelectorAll("[data-corner]").length,
        grows: frame.offsetWidth > width,
        moves: angle() > start,
        cursor: cursor.width === "24px" && cursor.backgroundImage.includes("workbench-cursor.svg"),
        overlay: Number(light().zIndex) > 0 && light().pointerEvents === "none",
      };
    });
    assert.deepEqual(drag, { handles: 4, grows: true, moves: true, cursor: true, overlay: true });
    await page.waitForSelector("[data-workbench-building] [data-module-sweep] path");
    await page.waitForFunction(() => {
      const row = document.querySelector("[data-workbench-fields] li[data-ink-drawing]");
      const cursor = row && document.querySelector(`[data-workbench-cursor][data-drawing-lane="${row.getAttribute("data-ink-drawing")}"]`);
      return row && cursor && getComputedStyle(row).clipPath !== "none" && getComputedStyle(cursor).opacity === "1";
    }, { timeout: 3000 });
    spec.nodes[2].props.items.push("交付负责人");
    session.workbenchPreview({ title, spec });
    await page.waitForFunction(() => document.querySelector("[data-workbench-loading]")?.innerText.includes("交付负责人"));
    session.workbenchPreview({ retry: true });
    await page.waitForFunction(() => !document.querySelector("[data-workbench-renderer]") && document.body.innerText.includes("正在重新编排页面"));
    session.workbenchPreview({ title, spec });
    await page.waitForSelector("[data-module-sweep]");
    // 从绘制到定稿，内容宽高不变。最后一笔和扫光结束后才收起边缘光。
    await page.evaluate(() => {
      const surface = document.querySelector("[data-workbench-building]");
      const module = surface.querySelector("[data-workbench-section]");
      const size = [module.offsetWidth, module.offsetHeight];
      surface.addEventListener("transitionstart", event => {
        if (event.pseudoElement !== "::after" || event.propertyName !== "opacity") return;
        window.workbenchSettle = {
          stable: module.offsetWidth === size[0] && module.offsetHeight === size[1],
          pending: Boolean(surface.querySelector("[data-ink-pending]")),
          sweeping: Boolean(surface.querySelector("[data-module-sweep]")),
        };
      });
    });
    session.finishWorkbench(title);
    session.workbenchBuild({ name: title, modules: [] }, spec);
    await page.waitForSelector("[data-workbench-more]");
    await page.waitForSelector("[data-workbench-section]");
    assert.equal(await page.$$eval("[data-workbench-card]", nodes => nodes.length), 1, "定稿后换成真实卡片，不能有两张");
    assert.equal(await page.$("[data-workbench-loading]"), null);
    session.beginAnswer("<p>项目风险总览已生成。</p>");
    session.finish();
    await page.waitForSelector('[data-process-phase="closed"]');
    await waitForText(page, "项目风险总览已生成");
    await page.waitForFunction(() => getComputedStyle(document.querySelector(".workbench-surface"), "::after").opacity === "0", { timeout: 6000 });
    const settled = await page.evaluate(() => window.workbenchSettle);
    assert.deepEqual(settled, { stable: true, pending: false, sweeping: false }, "模块尺寸应保持稳定，内容和扫光完成后才能淡出");
  });
});

test("停止工作台生成后丢弃临时预览", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    const session = await startWorkbenchRound(page, mock);
    session.workbenchPreview({ title: "临时页面", purpose: "尚未定稿" });
    await page.waitForSelector("[data-workbench-loading] canvas");
    assert.ok(await clickAria(page, "暂停生成"));
    await page.waitForSelector("[data-workbench-empty]");
    assert.equal(await page.$("[data-workbench-card], [data-workbench-loading]"), null);
    assert.ok(!(await page.$eval("aside", node => node.innerText)).includes("临时页面"));
  });
});

test("工作台图表按真实数值绘制，图例和目标环联动", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    const session = await startWorkbenchRound(page, mock);
    const title = "交付看板";
    const spec = {
      title, root: "page", nodes: [
        { id: "page", component: "Page", slots: { children: ["rings"] } },
        { id: "rings", component: "ChartBlock", props: {
          title: "目标完成度", kind: "rings", sample: true, labels: ["开发", "验收"], values: [90, 70],
        } },
      ],
    };
    session.startWorkbench();
    session.workbenchPreview({ title, spec });
    await page.waitForSelector("[data-workbench-chart] [data-module-draw]");
    await page.waitForFunction(() => document.querySelector("[data-process-phase]")?.innerText.includes("设置「目标完成度」的位置和尺寸"));
    session.finishWorkbench(title);
    session.workbenchBuild({ name: title, modules: [] }, spec);
    session.beginAnswer("<p>交付看板已生成。</p>");
    session.finish();
    await page.waitForFunction(() => !document.querySelector("[data-ink-pending], [data-module-sweep]"));
    assert.match(await page.$eval(".wb-wheel-total strong", el => getComputedStyle(el).fontFamily), /TCloudNumber/);
    const center = () => page.$eval(".wb-wheel-total", node => node.textContent);
    assert.equal(await center(), "80%平均进度");
    await page.hover(".wb-ring-legend button");
    await page.waitForFunction(() => document.querySelector(".wb-wheel-total")?.textContent === "90%开发");
    await page.hover(".wb-chart header");
    assert.equal(await center(), "80%平均进度");
  });
});

test("工作台指标在真实布局中由不同光标并行绘制，第三张直接绘制到既定位置", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await page.setViewport({ width: 1440, height: 900 });
    const session = await startWorkbenchRound(page, mock);
    const title = "交付看板";
    const spec = { title, root: "page", nodes: [
      { id: "page", component: "Page", slots: { children: ["metrics"] } },
      { id: "metrics", component: "GridRow", props: { cols: 3 }, slots: { children: [] } },
    ] };
    const add = kind => {
      spec.nodes[1].slots.children.push(kind);
      spec.nodes.push({ id: kind, component: "ChartBlock", props: {
        title: kind, kind, labels: ["上周", "本周"], values: [12, 26], sample: true,
      } });
    };
    session.startWorkbench();
    add("area");
    add("bars");
    session.workbenchPreview({ title, spec });
    await page.waitForFunction(() => document.querySelectorAll(".wb-chart [data-module-draw]").length === 2);
    const firstFrames = await page.$$eval(".wb-chart [data-module-draw]", frames => frames.map(frame => ({
      color: getComputedStyle(frame).borderColor,
      cursor: getComputedStyle(frame, "::after").backgroundImage,
      lane: frame.dataset.drawingLane,
      parent: frame.parentElement.dataset.workbenchChart,
    })));
    assert.equal(new Set(firstFrames.map(frame => frame.color)).size, 2);
    assert.equal(new Set(firstFrames.map(frame => frame.cursor)).size, 2);
    assert.deepEqual(firstFrames.map(frame => frame.parent), ["area", "bars"]);
    await page.waitForFunction(() => document.querySelectorAll(".wb-chart [data-ink-drawing]").length >= 2);
    const width = await page.$eval(".wb-chart", el => el.offsetWidth);
    add("line");
    session.workbenchPreview({ title, spec });
    await page.waitForSelector('[data-workbench-chart="line"] [data-module-draw]');
    const third = await page.$eval('[data-workbench-chart="line"]', el => ({
      width: el.offsetWidth, top: el.getBoundingClientRect().top,
      left: el.getBoundingClientRect().left, staged: el.hasAttribute("data-staged-card"),
    }));
    assert.equal(third.width, width, "第三个真实模块直接绘制到已声明的第三列，不演示假拖动");
    assert.equal(third.staged, false);
    await page.waitForFunction(() => document.querySelectorAll(".wb-chart").length === 3 &&
      !document.querySelector("[data-shell-pending], [data-ink-pending], [data-ink-drawing]"));
    const cards = await page.$$eval(".wb-chart", els => els.map(el => [el.offsetWidth, el.getBoundingClientRect().top, el.textContent]));
    assert.ok(cards.every(([w, top, text]) => w === width && top === cards[0][1] && !text.includes("示例数据")));
    assert.match(await page.$eval(".wb-stat strong", el => getComputedStyle(el).fontFamily), /TCloudNumber/);
    await page.waitForSelector("[data-workbench-cursor][data-paused]");
    const pulse = await page.$eval("[data-paused]", el => el.getAnimations()[0].effect.getKeyframes().map(frame => Number(frame.opacity)));
    assert.deepEqual(pulse, [1, .25, 1]);
    session.finishWorkbench(title);
    session.workbenchBuild({ name: title, modules: [] }, spec);
    session.beginAnswer("<p>交付看板已完成。</p>");
    session.finish();
    await page.waitForSelector("[data-process-phase=closed] button");
    await page.click("[data-process-phase=closed] button");
    const process = "[data-process-phase=closed]";
    await page.waitForFunction(selector => document.querySelectorAll(selector + " button[aria-expanded=false]").length === 3, {}, process);
    assert.equal(await page.$eval(process, el => getComputedStyle(el).rowGap), "12px");
    const history = () => page.$eval(process, el => el.innerText);
    assert.doesNotMatch(await history(), /绘制累计面积图|调整为三列布局/);
    assert.doesNotMatch(await history(), /我会用|接下来，用|我会绘制|我会整理/);
    const groups = await page.$$(process + " button[aria-expanded=false]");
    assert.deepEqual(await Promise.all(groups.map(group => group.evaluate(el => el.textContent.trim()))),
      ["绘制「area」", "绘制「bars」", "绘制「line」"]);
    const arrowOpacity = () => groups[0].evaluate(el => getComputedStyle(el.lastElementChild).opacity);
    await page.mouse.move(0, 0);
    assert.equal(await arrowOpacity(), "0");
    await groups[0].hover();
    assert.equal(await arrowOpacity(), "1");
    await groups[0].click();
    await page.mouse.move(0, 0);
    assert.equal(await arrowOpacity(), "1");
    assert.ok(await groups[0].evaluate(el => {
      const rows = el.nextElementSibling;
      return getComputedStyle(rows).borderLeftWidth === "0px" &&
        rows.firstElementChild.getBoundingClientRect().left === el.getBoundingClientRect().left;
    }), "工具明细与组标题左对齐，不显示竖线");
    assert.match(await history(), /绘制累计面积图/);
    assert.doesNotMatch(await history(), /调整为三列布局/);
    await groups[2].click();
    assert.match(await history(), /连接每周数据点/);
    assert.equal(await groups[0].evaluate(el => getComputedStyle(el).columnGap), "8px");
    await groups[0].click();
    assert.doesNotMatch(await history(), /绘制累计面积图/);
    assert.match(await history(), /连接每周数据点/);
    await page.click(process + " > button");
    assert.equal(await page.$$eval(process + " button", nodes => nodes.length), 1);
  });
});
