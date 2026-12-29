// 测试守卫的自检（失败必须红，不能静默放过）与项目文件筛选回归。
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { test } from "node:test";
import { clickAria, clickText, makeFixtureFiles, sleep, startInRealMode, typeVisible, waitForText, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

test("测试守卫：出现外部请求会被判为失败，不会静默放过", { timeout: 60000 }, async () => {
  // 反向自检：这段用例故意让页面访问外网，断言 withPage 必须因此报错。
  // 它保证「mock / 拦截异常导致测试失败」不是一句口号，而是真的会红。
  await assert.rejects(
    withPage(browser, app, async ({ page }) => {
      await page.evaluate(() => fetch("https://example.com/offline-guard").catch(() => "blocked"));
      await sleep(500);
    }),
    /外部网络请求/,
  );
});

test("测试守卫：页面 JavaScript 异常会被判为失败", { timeout: 60000 }, async () => {
  await assert.rejects(
    withPage(browser, app, async ({ page }) => {
      const pageError = new Promise(resolve => page.once("pageerror", resolve));
      await page.evaluate(() => setTimeout(() => { throw new Error("页面异常探针"); }, 0));
      await pageError;
    }),
    /页面 JavaScript 异常：[\s\S]*页面异常探针/,
  );
});

test("测试守卫：保留原始失败并附上页面和 mock 异常", { timeout: 60000 }, async () => {
  const original = new Error("原始测试失败");
  await assert.rejects(
    withPage(browser, app, async ({ page, mock }) => {
      const pageError = new Promise(resolve => page.once("pageerror", resolve));
      await page.evaluate(() => setTimeout(() => { throw new Error("页面异常探针"); }, 0));
      await pageError;
      mock.recordError("mock 异常探针");
      throw original;
    }),
    error => {
      assert.equal(error, original);
      assert.match(error.message, /原始测试失败/);
      assert.match(error.message, /页面 JavaScript 异常：[\s\S]*页面异常探针/);
      assert.match(error.message, /mock \/ 拦截记录到的异常：[\s\S]*mock 异常探针/);
      return true;
    },
  );
});

test("项目文件筛选：格式筛选只留匹配行，重置后恢复", { timeout: 90000 }, async () => {
  const fixture = makeFixtureFiles(["report.pdf", "metrics.xlsx", "notes.txt"]);
  try {
    await withPage(browser, app, async ({ page, errors }) => {
      // 演示模式是产品默认值且会注入演示种子，这里要先回到干净的真实模式基线。
      await startInRealMode(page);
      assert.ok(await clickText(page, "项目"), "应能进入项目页");
      assert.ok(await clickText(page, "新建项目"), "应能打开新建项目弹窗");
      await page.waitForSelector('input[placeholder="请输入项目名称"]', { timeout: 8000 });
      await page.type('input[placeholder="请输入项目名称"]', "筛选回归项目");
      assert.ok(await clickText(page, "确定"), "应能创建项目");
      await waitForText(page, "筛选回归项目", 8000);

      const opened = await page.evaluate((title) => {
        const card = [...document.querySelectorAll('[role="button"]')].find((n) =>
          (n.textContent || "").includes(title),
        );
        if (!card) return false;
        card.click();
        return true;
      }, "筛选回归项目");
      assert.ok(opened, "应能进入项目详情");
      await page.waitForSelector('[role="tablist"][aria-label="项目内容"]', { timeout: 8000 });
      assert.ok(await clickText(page, "来源"), "应能切到来源 Tab");

      const upload = await page.$('input[aria-label="上传项目来源文件"]');
      assert.ok(upload, "来源页应有上传入口");
      await upload.uploadFile(...fixture.paths);
      // 真实模式基线下的新建项目是空的，列表里就只有刚上传的三个文件。
      // 不等总数：只确认这三个名字真的进了列表，再按行数做后续比较。
      await page.waitForFunction(
        () => ["report.pdf", "metrics.xlsx", "notes.txt"].every((name) => document.querySelector('[data-project-files="sources"]')?.innerText.includes(name)),
        { timeout: 10000 },
      );
      const baselineRows = await page.$$eval("tr[data-project-file]", (rows) => rows.length);
      assert.ok(baselineRows >= 3, `上传后应至少有三行，实际=${baselineRows}`);

      // 格式筛选：叠加「表格」后行数应变少，且只剩表格文件。
      // 不依赖项目里预置的示例文件——真实模式基线没有那些种子，断言只看刚上传的这三个。
      assert.ok(await clickAria(page, "筛选"), "应能打开筛选面板");
      await page.waitForSelector('[role="dialog"][aria-label="筛选"]', { timeout: 8000 });
      const checked = await page.evaluate(() => {
        const option = [...document.querySelectorAll('[role="dialog"][aria-label="筛选"] button[role="checkbox"]')]
          .find((b) => (b.textContent || "").trim() === "表格");
        if (!option) return false;
        option.click();
        return true;
      });
      assert.ok(checked, "筛选面板应有「表格」选项");

      await page.waitForFunction(
        (expected) => document.querySelectorAll("tr[data-project-file]").length < expected,
        { timeout: 8000 },
        baselineRows,
      );
      const visible = await page.$$eval("tr[data-project-file]", (rows) => rows.map((r) => r.innerText));
      assert.ok(visible.length > 0, "刚上传的文件里应有表格文件");
      assert.ok(
        visible.every((text) => /\.(xlsx|xls|csv)/i.test(text)),
        `表格筛选后只剩表格文件，实际=${JSON.stringify(visible)}`,
      );
      assert.ok(
        await page.evaluate(() => !!document.querySelector(".library-filter-active")),
        "生效的筛选项应在触发按钮上留痕",
      );

      assert.ok(await clickText(page, "重置筛选项"), "应能重置筛选");
      await page.waitForFunction(
        (expected) => document.querySelectorAll("tr[data-project-file]").length === expected,
        { timeout: 8000 },
        baselineRows,
      );
      // 名称搜索单独验一次：搜 notes 只剩 notes.txt，清空后回到全量。
      assert.ok(await typeVisible(page, 'input[aria-label="搜索文件名称"]', "notes"), "应能搜索文件名称");
      await page.waitForFunction(() => {
        const rows = [...document.querySelectorAll("tr[data-project-file]")];
        return rows.length === 1 && rows[0].innerText.includes("notes.txt");
      }, { timeout: 8000 });
      assert.ok(await clickAria(page, "清空搜索"), "应能清空名称搜索");
      await page.waitForFunction(
        (expected) => document.querySelectorAll("tr[data-project-file]").length === expected,
        { timeout: 8000 },
        baselineRows,
      );
      assert.deepEqual(errors, [], "页面不应有 JS 错误");
    });
  } finally {
    rmSync(dirname(fixture.paths[0]), { recursive: true, force: true });
  }
});

