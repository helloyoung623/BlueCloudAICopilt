import assert from "node:assert/strict";
import { test } from "node:test";
import { attachGuard, sendMessage, waitForIdle, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const BAR_BUTTON = ".demo-mode-bar button";
const DIALOG = '[role="dialog"]';

// 演示模式顶部条默认隐藏，指针移到视口顶部中段才显示。
// 这里统一「显示并等待按钮落到原位」，避免不同用例重复这段鼠标舞。
async function revealBar(page) {
  await page.bringToFront();
  await page.mouse.move(720, 5);
  await page.waitForFunction(
    () => document.querySelector(".demo-mode-bar")?.classList.contains("demo-mode-bar--visible"),
    { timeout: 5000 },
  );
  await page.waitForFunction(
    () => Math.abs((document.querySelector(".demo-mode-bar button")?.getBoundingClientRect().top ?? 99)) < 0.1,
    { timeout: 5000 },
  );
}

const barText = (page) => page.$eval(BAR_BUTTON, el => (el.textContent || "").trim());

// 密码弹窗打开后会聚焦第一格；这里显式点一下第一格再敲 6 位，避免和自动聚焦竞态。
async function typePassword(page, code) {
  await page.waitForSelector(DIALOG, { timeout: 5000 });
  await page.waitForSelector(".mpd-input", { timeout: 5000 });
  await page.click(".mpd-input");
  await page.keyboard.type(code, { delay: 40 });
}

// 所有密码/凭证用例都要真实走一遍「默认无凭证」的路径，关掉回归预设的已解锁状态；
// 冷启动 logo 动画与这些用例无关，跳过以免每条用例白白等约 3.7 秒。
const opts = { modelAutostart: false, skipSplash: true };

test("正确密码：验证成功才切换，保留数据与动画，刷新免输密码", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => {
      localStorage.removeItem("wb:demo-mode");
      localStorage.removeItem("wb:model-access");
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(BAR_BUTTON);

    await revealBar(page);
    assert.equal(await barText(page), "退出演示模式");

    // 切换前先写入未发送内容，验证切换不丢数据
    await page.type('textarea[placeholder="有问题，尽管问"]', "未发送的内容");
    await page.click(BAR_BUTTON);

    // 记录「弹窗从 DOM 消失」与「页面翻转开始」的先后顺序
    await page.evaluate(() => {
      const events = [];
      window.__modeSwitchEvents = events;
      const pageNode = document.querySelector(".demo-mode-page");
      const originalAnimate = Element.prototype.animate;
      Element.prototype.animate = function (...args) {
        if (this === pageNode) events.push("flip");
        return originalAnimate.apply(this, args);
      };
      let gone = false;
      const checkDialog = () => {
        if (gone || document.querySelector('[role="dialog"]')) return;
        gone = true;
        events.push("dialogGone");
      };
      new MutationObserver(checkDialog).observe(document.body, { childList: true, subtree: true });
      checkDialog();
    });

    await typePassword(page, "123456");

    // 验证成功后才切换：等待顶部条文字变为「进入演示模式」
    await page.waitForFunction(
      () => (document.querySelector(".demo-mode-bar button")?.textContent || "").trim() === "进入演示模式",
      { timeout: 8000 },
    );
    await page.waitForFunction(() => window.__modeSwitchEvents?.includes("flip"), { timeout: 3000 });
    assert.deepEqual(
      await page.evaluate(() => window.__modeSwitchEvents.slice(0, 2)),
      ["dialogGone", "flip"],
      "页面翻转应在密码弹窗消失后才开始",
    );

    // 数据保留
    assert.equal(
      await page.$eval('textarea[placeholder="有问题，尽管问"]', el => el.value),
      "未发送的内容",
    );

    // 动画仍在（Web Animations 的 3D 翻转），趁 700ms 未结束前抓取
    const flip = await page.$eval(".demo-mode-page", el => {
      const animation = el.getAnimations()[0];
      if (!animation) return null;
      animation.pause();
      animation.currentTime = 175;
      const matrix = new DOMMatrix(getComputedStyle(el).transform);
      animation.finish();
      return { m11: matrix.m11, m13: matrix.m13 };
    });
    assert.ok(flip && Math.abs(flip.m13) > 0.1 && flip.m11 < 0.99, "切换时整个页面应有 3D 旋转");

    // 模式落库 + 凭证持久化
    assert.equal(await page.evaluate(() => localStorage.getItem("wb:demo-mode")), "off");
    const persisted = await page.evaluate(() => JSON.parse(localStorage.getItem("wb:model-access") || "{}"));
    assert.equal(persisted.token, "browser-test-token");
    assert.ok(typeof persisted.expiresAt === "number" && persisted.expiresAt > Date.now());

    // 有效期内刷新：仍在非演示模式，不弹密码框
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(BAR_BUTTON);
    await revealBar(page);
    assert.equal(await barText(page), "进入演示模式");
    assert.equal(await page.$(DIALOG), null);
  }, opts);
});

test("错误密码：保持演示模式", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => {
      localStorage.removeItem("wb:demo-mode");
      localStorage.removeItem("wb:model-access");
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(BAR_BUTTON);

    await revealBar(page);
    await page.click(BAR_BUTTON);
    await typePassword(page, "000000");

    // 服务端返回「密码错误」，弹窗保留、模式不变
    await page.waitForFunction(
      () => (document.querySelector('[role="status"]')?.textContent || "").includes("密码错误"),
      { timeout: 8000 },
    );
    assert.equal(await barText(page), "退出演示模式");
    assert.equal(await page.evaluate(() => localStorage.getItem("wb:demo-mode")), null);
    assert.ok(await page.$(DIALOG), "密码错误后弹窗不应关闭");

    // 关闭弹窗，仍在演示模式
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'), { timeout: 5000 });
    assert.equal(await barText(page), "退出演示模式");
  }, opts);
});

test("密码弹窗：支持字母数字输入，仅显示 8×8px 圆点掩码", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await page.evaluate(() => {
      localStorage.removeItem("wb:demo-mode");
      localStorage.removeItem("wb:model-access");
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(BAR_BUTTON);
    await revealBar(page);
    await page.click(BAR_BUTTON);
    await typePassword(page, "aB3dE9");

    const dots = await page.$$eval(".mpd-dot", nodes => nodes.map(node => {
      const style = getComputedStyle(node);
      return { width: style.width, height: style.height, radius: style.borderRadius, text: node.textContent };
    }));
    assert.equal(dots.length, 6, "6 位密码应显示 6 个圆点");
    for (const dot of dots) {
      assert.deepEqual([dot.width, dot.height], ["8px", "8px"], "圆点应为 8×8px");
      assert.equal(dot.radius, "50%");
      assert.equal(dot.text, "", "圆点内不显示字符");
    }
    assert.equal(await page.$eval(".mpd-row", node => node.textContent), "", "密码明文不应出现在页面上");

    // 回归 mock 只认 123456：字母密码原样发到服务端，返回密码错误
    await page.waitForFunction(
      () => (document.querySelector('[role="status"]')?.textContent || "").includes("密码错误"),
      { timeout: 8000 },
    );
    assert.ok(mock.modelPasswords.includes("aB3dE9"), "字母密码应原样提交到 /api/model");
  }, opts);
});

test("取消：保持演示模式", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => {
      localStorage.removeItem("wb:demo-mode");
      localStorage.removeItem("wb:model-access");
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(BAR_BUTTON);

    await revealBar(page);
    await page.click(BAR_BUTTON);
    await page.waitForSelector(DIALOG, { timeout: 5000 });

    // 点右上角关闭按钮取消
    await page.click('[aria-label="关闭输入密码弹窗"]');
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'), { timeout: 5000 });

    assert.equal(await barText(page), "退出演示模式");
    assert.equal(await page.evaluate(() => localStorage.getItem("wb:demo-mode")), null);
    assert.equal(await page.evaluate(() => localStorage.getItem("wb:model-access")), null);
  }, opts);
});

test("凭证过期：刷新后回落到演示模式", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => {
      localStorage.setItem("wb:demo-mode", "off");
      localStorage.setItem("wb:model-access", JSON.stringify({ token: "expired-token", expiresAt: Date.now() - 1000 }));
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(BAR_BUTTON);

    await revealBar(page);
    // 凭证过期 → 回到演示模式，需要重新验证才能退出
    assert.equal(await barText(page), "退出演示模式");
    assert.equal(await page.evaluate(() => localStorage.getItem("wb:demo-mode")), "on");
    assert.equal(await page.evaluate(() => localStorage.getItem("wb:model-access")), null);
  }, opts);
});

test("演示模式有完整凭证时仍使用独立智谱凭证", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await page.evaluate(() => {
      localStorage.setItem("wb:demo-mode", "on");
      localStorage.setItem("wb:model-access", JSON.stringify({ token: "full-token", expiresAt: Date.now() + 3600000 }));
      localStorage.removeItem("wb:demo-model-access");
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="有问题，尽管问"]');
    await page.type('textarea[placeholder="有问题，尽管问"]', "你好");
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

    await revealBar(page);
    await page.click(BAR_BUTTON);
    await typePassword(page, "123456");
    await page.waitForFunction(() => localStorage.getItem("wb:demo-mode") === "off", { timeout: 8000 });
    await page.waitForFunction(() => !document.body.innerText.includes("独立任务：竞品分析"), { timeout: 8000 });
    await page.waitForSelector(DIALOG, { hidden: true });
    await page.waitForFunction(() => document.querySelector(".demo-mode-page")?.getAnimations().length === 0);
    await sendMessage(page, "真实模式测试消息");
    await page.waitForFunction(() => document.body.innerText.includes("已收到：真实模式测试消息"), { timeout: 10000 });
    await waitForIdle(page);

    await revealBar(page);
    await page.click(BAR_BUTTON);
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

test("验证中途取消：请求随后成功也不能切换或保存凭证", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    await page.evaluate(() => {
      localStorage.removeItem("wb:demo-mode");
      localStorage.removeItem("wb:model-access");
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(BAR_BUTTON);

    // 把验证接口的响应吊在途，确保「关弹窗」发生在请求返回之前。
    mock.modelDelayMs = 1200;

    await revealBar(page);
    await page.click(BAR_BUTTON);
    await typePassword(page, "123456");
    // 输入完立刻关闭弹窗，请求仍在途
    await page.click('[aria-label="关闭输入密码弹窗"]');
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'), { timeout: 5000 });

    // 等请求返回：无论成功与否，都不能切换、不能保存凭证
    await new Promise(resolve => setTimeout(resolve, 1600));
    assert.equal(await barText(page), "退出演示模式");
    assert.equal(await page.evaluate(() => localStorage.getItem("wb:demo-mode")), null);
    assert.equal(await page.evaluate(() => localStorage.getItem("wb:model-access")), null);
  }, opts);
});

test("取消验证后立即重新打开，旧请求不能污染新弹窗", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, mock }) => {
    mock.modelDelayMs = 1200;
    await revealBar(page);
    await page.click(BAR_BUTTON);
    await typePassword(page, "123456");
    await page.click('[aria-label="关闭输入密码弹窗"]');
    await page.waitForSelector(DIALOG, { hidden: true });
    await revealBar(page);
    await page.click(BAR_BUTTON);
    await page.waitForSelector(DIALOG);
    await new Promise(resolve => setTimeout(resolve, 1500));
    assert.ok(await page.$(DIALOG), "旧请求不应关闭新弹窗");
    assert.equal(await page.$eval('[role="status"]', node => node.textContent.trim()), "");
    mock.modelDelayMs = 0;
    await typePassword(page, "123456");
    await page.waitForFunction(
      () => (document.querySelector(".demo-mode-bar button")?.textContent || "").trim() === "进入演示模式",
      { timeout: 8000 },
    );
  }, opts);
});

test("凭证 expiresAt 缺失/损坏：视为无效并清除，回落到演示模式", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    // undefined 表示「完全不放 expiresAt」；字符串 / null 表示「损坏」。
    for (const bad of [undefined, "not-a-number", null]) {
      await page.evaluate(value => {
        localStorage.setItem("wb:demo-mode", "off");
        const payload = { token: "bad-token" };
        if (value !== undefined) payload.expiresAt = value;
        localStorage.setItem("wb:model-access", JSON.stringify(payload));
      }, bad);
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForSelector(BAR_BUTTON);

      await revealBar(page);
      assert.equal(await barText(page), "退出演示模式", `expiresAt=${String(bad)} 应回落演示模式`);
      assert.equal(await page.evaluate(() => localStorage.getItem("wb:demo-mode")), "on");
      assert.equal(await page.evaluate(() => localStorage.getItem("wb:model-access")), null);
    }
  }, opts);
});

test("多标签页：验证成功后不被其他已打开标签页切回演示模式", { timeout: 120000 }, async () => {
  const mock = app.mockForPage();
  const errors = [];
  const pageA = await browser.newPage();
  const pageB = await browser.newPage();
  const openPage = async (page) => {
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
    page.on("pageerror", error => errors.push(`pageerror: ${String(error)}`));
    await attachGuard(page, mock);
    await page.goto(app.url, { waitUntil: "domcontentloaded" });
    // 多标签页里非激活标签的 requestAnimationFrame 会被节流，冷启动 logo 动画可能一直不结束；
    // 这里先把「已播放」标记写进本标签的 sessionStorage，再刷新，跳过动画直接进页面。
    await page.evaluate(() => {
      sessionStorage.setItem("wb:logo-splash-done", "1");
      localStorage.removeItem("wb:demo-mode");
      localStorage.removeItem("wb:model-access");
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(BAR_BUTTON, { timeout: 10000 }).catch(() => {
      throw new Error(`刷新后页面未出现演示条按钮。errors=${JSON.stringify(errors)}`);
    });
  };
  try {
    await openPage(pageA);
    await openPage(pageB);

    // 标签页 A 验证成功，切换到非演示模式
    await revealBar(pageA);
    await pageA.click(BAR_BUTTON);
    await typePassword(pageA, "123456");
    await pageA.waitForFunction(
      () => (document.querySelector(".demo-mode-bar button")?.textContent || "").trim() === "进入演示模式",
      { timeout: 8000 },
    );

    // 标签页 B 应同步到非演示模式，而不是把模式又写回演示
    await pageB.waitForFunction(
      () => localStorage.getItem("wb:demo-mode") === "off",
      { timeout: 8000 },
    );
    // 留出事件风暴窗口，确认没有标签页把演示模式写回去
    await new Promise(resolve => setTimeout(resolve, 1500));
    assert.equal(await pageA.evaluate(() => localStorage.getItem("wb:demo-mode")), "off");
    assert.equal(await pageB.evaluate(() => localStorage.getItem("wb:demo-mode")), "off");

    await revealBar(pageB);
    assert.equal(await barText(pageB), "进入演示模式");
    assert.equal(await pageB.$(DIALOG), null);
  } finally {
    await pageA.close().catch(() => {});
    await pageB.close().catch(() => {});
  }
  assert.deepEqual(errors, [], `页面 JavaScript 异常：\n- ${errors.join("\n- ")}`);
});

