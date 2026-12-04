// 「构建工作台」右侧分栏回归：
//   生成中 → Ripple 点阵球动效；结构到达 → 按模块画的卡片；关掉面板后点回答下方卡片能整份重开。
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
    await waitForText(page, "正在生成工作台", 8000);
    assert.equal((await moduleCards(page)).length, 0, "结构还没到就不该画模块");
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
    await page.waitForSelector("[data-workbench-card]", { timeout: 10000 });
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
