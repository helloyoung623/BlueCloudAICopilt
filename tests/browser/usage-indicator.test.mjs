import assert from "node:assert/strict";
import { test } from "node:test";
import { sendMessage, waitForCalls, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const meter = '[role="meter"][aria-label="剩余用量"]';
const panel = '[role="dialog"][aria-label="剩余用量"]';
const textarea = 'textarea[placeholder="描述任务"]';

test("演示用量按提问递减、按阈值变色，耗尽后阻止提问并在刷新后重置", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.setItem("wb:demo-mode", "on"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(meter);
    const tomorrow = await page.evaluate(() => {
      const date = new Date();
      date.setDate(date.getDate() + 1);
      return new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric" }).format(date);
    });
    await page.click("[data-sidebar-profile-trigger]");
    assert.equal(await page.$('[role="menu"] [role="menuitem"] img[src="/assets/d0cd0.svg"]'), null);
    await page.keyboard.press("Escape");

    let previousAngle = Infinity;
    let previousProgress = Infinity;
    for (let remaining = 100; remaining >= 0; remaining -= 10) {
      try {
        await page.waitForFunction((selector, value) =>
          document.querySelector(selector)?.getAttribute("aria-valuenow") === String(value), { timeout: 5000 }, meter, remaining);
      } catch (error) {
        error.message += `; expected ${remaining}, actual ${await page.$eval(meter, element => element.getAttribute("aria-valuenow"))}, input ${await page.$(textarea) ? await page.$eval(textarea, element => element.value) : "(hidden)"}`;
        throw error;
      }
      const state = await page.$eval(meter, element => {
        const fill = element.querySelector("[data-usage-fill]");
        const needle = element.querySelector("[data-usage-needle]");
        const track = element.querySelector("svg > circle");
        const empty = element.querySelector("[data-usage-empty]");
        return {
          tag: element.tagName,
          cursor: getComputedStyle(element).cursor,
          empty: Boolean(empty),
          emptyFills: [...(empty?.querySelectorAll("path, rect") ?? [])].map(node => node.getAttribute("fill")),
          color: fill?.getAttribute("stroke") ?? null,
          progress: fill ? Number(fill.getAttribute("stroke-dasharray").split(" ")[0]) : 0,
          trackLength: track ? Number(track.getAttribute("stroke-dasharray").split(" ")[0]) : null,
          startAngle: track ? Number(track.getAttribute("transform").match(/rotate\(([^ ]+)/)[1]) : null,
          needleColor: needle?.getAttribute("fill") ?? null,
          angle: needle ? Number(needle.getAttribute("transform").match(/rotate\(([^ ]+)/)[1]) : null,
        };
      });
      assert.equal(state.tag, "DIV", "额度图标不是可点击按钮");
      assert.equal(state.cursor, "default", "额度图标不显示可点击手势");
      if (remaining === 0) {
        assert.equal(state.empty, true, "额度为 0 时显示空弧 + 感叹号图标");
        assert.deepEqual(state.emptyFills, ["#DCDCDC", "#DCDCDC", "#D9D9D9"]);
        assert.equal(state.color, null, "额度为 0 时不画彩色弧线");
        assert.equal(state.needleColor, null, "额度为 0 时不画指针");
        assert.equal(state.angle, null);
        assert.equal(state.progress, 0);
        assert.ok(state.progress < previousProgress, "弧线应随余量下降：0%");
      } else {
        assert.equal(state.empty, false);
        assert.equal(state.color, remaining > 30 ? "#5e5e5e" : remaining > 10 ? "#f3c63d" : "#fc5926");
        assert.equal(state.needleColor, "#5e5e5e");
        assert.ok(state.angle < previousAngle, `指针应随余量下降：${remaining}%`);
        assert.ok(state.progress < previousProgress, `弧线应随余量下降：${remaining}%`);
        assert.ok(Math.abs(state.progress / state.trackLength - remaining / 100) < 1e-10);
        assert.ok(Math.abs(state.angle - state.startAngle - state.trackLength * 3.6 * remaining / 100) < 1e-10);
        previousAngle = state.angle;
      }
      previousProgress = state.progress;
      if ([100, 90, 30, 10, 0].includes(remaining)) {
        await page.hover(meter);
        await page.waitForSelector(panel, { visible: true });
        const detail = await page.$eval(panel, element => {
          const progress = element.querySelector("[data-usage-progress]");
          const bounds = element.getBoundingClientRect();
          return {
            text: element.textContent,
            width: progress.style.width,
            color: progress.style.backgroundColor,
            panelWidth: bounds.width,
            panelHeight: bounds.height,
            textWidth: element.querySelector("p").scrollWidth,
            availableTextWidth: element.querySelector("p").clientWidth,
          };
        });
        assert.ok(detail.text.includes(`${remaining}%`));
        assert.ok(detail.text.includes(`已使用${100 - remaining}%，${tomorrow}重置用量`));
        assert.equal(detail.width, `${remaining}%`);
        assert.equal(detail.color, remaining > 30 ? "rgb(94, 94, 94)" : remaining > 10 ? "rgb(243, 198, 61)" : "rgb(252, 89, 38)");
        assert.equal(detail.panelWidth, 224);
        assert.equal(detail.panelHeight, 100);
        assert.ok(detail.textWidth <= detail.availableTextWidth, "重置说明不应溢出面板");
        await page.mouse.move(800, 100);
        await page.waitForSelector(panel, { hidden: true });
      }
      if (remaining > 0) {
        await sendMessage(page, "富文本示例");
        await page.waitForFunction(() => !document.querySelector('button[aria-label="发送消息"] img[data-icon-source="/assets/send-loading.svg"]'));
      }
    }

    await page.waitForSelector('[data-usage-notice="exhausted"]', { visible: true });
    const notice = await page.$eval('[data-usage-notice="exhausted"]', element => {
      const style = getComputedStyle(element);
      return {
        width: element.getBoundingClientRect().width,
        paddingTop: style.paddingTop, paddingBottom: style.paddingBottom,
        paddingLeft: style.paddingLeft, paddingRight: style.paddingRight,
        borderRadius: style.borderRadius,
        text: element.textContent,
      };
    });
    assert.equal(notice.width, 800);
    assert.equal(notice.paddingTop, "8px");
    assert.equal(notice.paddingBottom, "8px");
    assert.equal(notice.paddingLeft, "12px");
    assert.equal(notice.paddingRight, "12px");
    assert.equal(notice.borderRadius, "16px");
    assert.ok(notice.text.includes("你的额度已用尽"));
    assert.ok(notice.text.includes("重置后再试"));
    assert.equal(await page.$(textarea), null, "额度用尽时不应显示输入框");
    assert.equal(await page.$('button[aria-label="发送消息"]'), null, "额度用尽时不应显示发送按钮");
    assert.equal(await page.$('[data-suggest-in]'), null, "额度用尽时不应显示推荐问题");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(selector => document.querySelector(selector)?.getAttribute("aria-valuenow") === "100", {}, meter);
    const dimensions = await page.$eval(meter, element => {
      const container = element.getBoundingClientRect();
      const gauge = element.querySelector("svg").getBoundingClientRect();
      return {
        containerWidth: container.width, containerHeight: container.height,
        gaugeWidth: gauge.width, gaugeHeight: gauge.height,
        leftInset: gauge.left - container.left, topInset: gauge.top - container.top,
      };
    });
    assert.deepEqual(dimensions, {
      containerWidth: 32, containerHeight: 32, gaugeWidth: 20, gaugeHeight: 20, leftInset: 6, topInset: 6,
    });
    await page.hover(meter);
    assert.equal(await page.$eval(meter, element => getComputedStyle(element).backgroundColor), "rgba(24, 24, 24, 0.06)");
    await page.mouse.move(800, 100);
    await page.waitForSelector(panel, { hidden: true });
    assert.equal(await page.$eval(meter, element => getComputedStyle(element).backgroundColor), "rgba(0, 0, 0, 0)");
  }, { isolated: true, skipSplash: true });
});

test("悬停面板可移入、点击用量中心并通过键盘关闭", { timeout: 60000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.waitForSelector(meter);
    await page.hover(meter);
    await page.waitForSelector(panel, { visible: true });
    const positions = await page.evaluate((meterSelector, panelSelector) => {
      const trigger = document.querySelector(meterSelector).getBoundingClientRect();
      const popup = document.querySelector(panelSelector).getBoundingClientRect();
      const label = document.querySelector(`${panelSelector} div > div > span:last-child`).getBoundingClientRect();
      const buttonText = document.querySelector(`${panelSelector} button span`).getBoundingClientRect();
      const style = getComputedStyle(document.querySelector(panelSelector));
      return {
        triggerTop: trigger.top, triggerLeft: trigger.left,
        popupBottom: popup.bottom, popupLeft: popup.left,
        paddingTop: style.paddingTop, paddingBottom: style.paddingBottom,
        labelBottom: label.bottom, buttonTextBottom: buttonText.bottom,
      };
    }, meter, panel);
    assert.equal(positions.popupBottom, positions.triggerTop - 8, "用量面板与图标之间应留 8px gap");
    assert.equal(positions.popupLeft, positions.triggerLeft);
    assert.equal(positions.paddingTop, "12px");
    assert.equal(positions.paddingBottom, "12px");
    assert.ok(Math.abs(positions.labelBottom - positions.buttonTextBottom) <= 1, "用量中心文字应与剩余文字水平对齐");
    const target = await page.$eval(`${panel} button`, button => {
      const bounds = button.getBoundingClientRect();
      return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
    });
    await page.mouse.move(target.x, target.y, { steps: 8 });
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.ok(await page.$(panel), "鼠标移入面板后应保持打开");
    await page.click(`${panel} button`);
    await page.waitForFunction(() => document.body.textContent?.includes("用量中心暂未开放"));
    await page.keyboard.press("Escape");
    await page.waitForSelector(panel, { hidden: true });
    // 额度图标不可点击：没有按钮元素，点击后也不会额外改变交互语义
    assert.equal(await page.evaluate(() => Boolean(document.querySelector('[role="meter"][aria-label="剩余用量"]')?.closest("button"))), false);
    await page.hover(meter);
    await page.waitForSelector(panel, { visible: true });
    await page.mouse.move(800, 100);
    await page.waitForSelector(panel, { hidden: true });
  }, { isolated: true, skipSplash: true });
});

test("窄屏导航中的用量面板悬停展开且不会被弹窗遮挡", { timeout: 60000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
    await page.waitForSelector('button[aria-label="展开导航"]', { visible: true });
    await page.click('button[aria-label="展开导航"]');
    await page.waitForSelector(meter, { visible: true });
    await page.waitForFunction(selector => {
      const bounds = document.querySelector(selector)?.getBoundingClientRect();
      return bounds && bounds.width >= 32 && bounds.left >= 0;
    }, {}, meter);
    await page.hover(meter);
    await page.waitForSelector(panel, { visible: true });
    await page.click(`${panel} button`);
    await page.waitForFunction(() => document.body.textContent?.includes("用量中心暂未开放"));
    await page.keyboard.press("Escape");
    await page.waitForSelector(panel, { hidden: true });
    assert.ok(await page.$(meter), "关闭用量面板不应关闭导航");
  }, { isolated: true, skipSplash: true });
});

test("英文用量面板的说明与操作不溢出", { timeout: 60000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => {
      localStorage.setItem("wb:locale", "en");
      localStorage.setItem("wb:demo-mode", "on");
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    const englishMeter = '[role="meter"][aria-label="Usage remaining"]';
    const englishPanel = '[role="dialog"][aria-label="Usage remaining"]';
    await page.waitForSelector(englishMeter, { visible: true });
    await page.hover(englishMeter);
    await page.waitForSelector(englishPanel, { visible: true });
    const geometry = await page.$eval(englishPanel, element => {
      const text = element.querySelector("p");
      const heading = element.querySelector("div");
      const [value, button] = heading.children;
      return {
        text: text.textContent,
        textFits: text.scrollWidth <= text.clientWidth,
        headingFits: value.getBoundingClientRect().right <= button.getBoundingClientRect().left,
        buttonFits: button.getBoundingClientRect().right <= heading.getBoundingClientRect().right,
      };
    });
    const tomorrow = await page.evaluate(() => {
      const date = new Date();
      date.setDate(date.getDate() + 1);
      return new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric" }).format(date);
    });
    assert.equal(geometry.text, `0% used · resets ${tomorrow}`);
    assert.ok(geometry.textFits && geometry.headingFits && geometry.buttonFits);
  }, { isolated: true, skipSplash: true });
});

test("宽侧栏面板对齐图标左上角，模拟重置日期跨年正确", { timeout: 60000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluateOnNewDocument(() => {
      const RealDate = Date;
      window.Date = class extends RealDate {
        constructor(...args) {
          super(...(args.length ? args : ["2026-12-31T12:00:00"]));
        }
        static now() { return new RealDate("2026-12-31T12:00:00").getTime(); }
      };
    });
    await page.evaluate(() => localStorage.setItem("sidebar-width", "480"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(meter, { visible: true });
    await page.hover(meter);
    await page.waitForSelector(panel, { visible: true });
    const result = await page.$eval(panel, element => ({
      left: element.getBoundingClientRect().left,
      bottom: element.getBoundingClientRect().bottom,
      triggerLeft: document.querySelector('[role="meter"][aria-label="剩余用量"]').getBoundingClientRect().left,
      triggerTop: document.querySelector('[role="meter"][aria-label="剩余用量"]').getBoundingClientRect().top,
      text: element.querySelector("p").textContent,
    }));
    assert.equal(result.left, result.triggerLeft);
    assert.equal(result.bottom, result.triggerTop - 8);
    assert.match(result.text, /1月1日重置用量/);
    const button = await page.$eval(`${panel} button`, element => {
      const rect = element.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    await page.mouse.move(button.x, button.y, { steps: 20 });
    await page.click(`${panel} button`);
    await page.waitForFunction(() => document.body.textContent?.includes("用量中心暂未开放"));
  }, { isolated: true, skipSplash: true });
});

test("演示模式正常模型提问后减少一次用量", { timeout: 60000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await page.evaluate(() => localStorage.setItem("wb:demo-mode", "on"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(meter);
    await sendMessage(page, "你好");
    await waitForCalls(mock, 1);
    await page.waitForFunction(selector => document.querySelector(selector)?.getAttribute("aria-valuenow") === "90", {}, meter);
  }, { isolated: true, skipSplash: true });
});

test("非演示模式保留固定示例用量，不随提问减少", { timeout: 60000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.setItem("wb:demo-mode", "off"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(selector => document.querySelector(selector)?.getAttribute("aria-valuenow") === "90", {}, meter);
    await sendMessage(page, "富文本示例");
    await page.waitForFunction(() => document.body.textContent?.includes("富文本示例"));
    assert.equal(await page.$eval(meter, element => element.getAttribute("aria-valuenow")), "90");
  }, { isolated: true, skipSplash: true });
});

test("套餐已过期与额度已用尽提示横幅按设计稿显示并替代输入框", { timeout: 60000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.goto(`${app.url}?usage=expired`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-usage-notice="expired"]', { visible: true });
    const expired = await page.$eval('[data-usage-notice="expired"]', element => {
      const style = getComputedStyle(element);
      return {
        width: element.getBoundingClientRect().width,
        paddingTop: style.paddingTop, paddingLeft: style.paddingLeft,
        borderRadius: style.borderRadius,
        text: element.textContent,
        icon: element.querySelector("img")?.getAttribute("src"),
      };
    });
    assert.equal(expired.width, 800);
    assert.equal(expired.paddingTop, "8px");
    assert.equal(expired.paddingLeft, "12px");
    assert.equal(expired.borderRadius, "12px");
    assert.equal(expired.icon, "/assets/plan-expired.svg");
    assert.ok(expired.text.includes("套餐已过期"));
    assert.ok(expired.text.includes("当前套餐已到期；如需继续使用，请联系企业管理员"));
    assert.equal(await page.$(textarea), null, "套餐过期时不应显示输入框");
    assert.equal(await page.$('button[aria-label="发送消息"]'), null, "套餐过期时不应显示发送按钮");
    assert.equal(await page.$('[data-suggest-in]'), null, "套餐过期时不应显示推荐问题");

    await page.goto(`${app.url}?usage=exhausted`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-usage-notice="exhausted"]', { visible: true });
    assert.equal(await page.$eval('[data-usage-notice="exhausted"] img', img => img.getAttribute("src")), "/assets/usage-exhausted.svg");
    assert.equal(await page.$eval(meter, element => element.getAttribute("aria-valuenow")), "0");
  }, { isolated: true, skipSplash: true });
});
