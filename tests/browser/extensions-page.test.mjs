// 回归：「技能·专家·连接器」模块页——头像菜单移除「连接器」入口，改由侧栏导航进入；
// 默认落在技能页签（8 张静态卡片），可切到专家页签（4 张静态卡片）与连接器页签。
import assert from "node:assert/strict";
import { test } from "node:test";
import { sleep, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

test("技能·专家·连接器：侧栏入口打开技能页，三个页签可切换，头像菜单不再有连接器", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await page.waitForSelector("[data-sidebar-more-trigger]", { timeout: 20000 });

    // 头像菜单：不再出现「连接器」入口
    await page.click("[data-sidebar-profile-trigger]");
    await page.waitForSelector('[role="menu"][aria-label="用户菜单"]', { timeout: 5000 });
    const menuText = await page.evaluate(() =>
      [...document.querySelectorAll('[role="menu"][aria-label="用户菜单"] [role="menuitem"]')]
        .map(item => item.textContent?.trim() ?? ""));
    assert.ok(menuText.length > 0, "头像菜单应正常展开");
    assert.equal(menuText.some(text => text.includes("连接器")), false, "头像菜单不应再有连接器入口");
    await page.keyboard.press("Escape");
    await sleep(250);

    // 侧栏「更多」→ 技能·专家·连接器 → 默认技能页
    await page.hover("[data-sidebar-more-trigger]");
    await page.waitForSelector('[data-nav-collapsed-item="extensions"]', { timeout: 5000 });
    await page.click('[data-nav-collapsed-item="extensions"]');
    await page.waitForSelector("[data-skill-card]", { timeout: 5000 });

    const defaultTab = await page.evaluate(() => {
      const selected = document.querySelector('[role="tab"][aria-selected="true"]');
      return {
        tab: selected?.textContent?.trim(),
        id: selected?.getAttribute("data-extensions-tab"),
      };
    });
    assert.equal(defaultTab.id, "skills", "默认选中技能页签");
    assert.equal(defaultTab.tab, "技能");

    // 技能页签：8 张静态卡片（与专家页同布局，左侧为 40px 彩色图标）
    const skills = await page.evaluate(() =>
      [...document.querySelectorAll('[data-extensions-panel="skills"] [data-skill-card]')].map(card => {
        const icon = card.querySelector("img");
        const rect = icon?.getBoundingClientRect();
        return {
          id: card.getAttribute("data-skill-card"),
          icon: icon?.getAttribute("src"),
          iconSize: rect ? `${Math.round(rect.width)}x${Math.round(rect.height)}` : null,
          buttons: card.querySelectorAll("button").length,
        };
      }));
    assert.deepEqual(skills.map(skill => skill.id), [
      "skill-knowledge-qa",
      "skill-meeting-notes",
      "skill-doc-writing",
      "skill-data-analysis",
      "skill-research",
      "skill-coding",
      "skill-translation",
      "skill-email",
    ]);
    assert.ok(skills.every(skill => skill.icon?.startsWith("/assets/skill-icon-")), "技能卡片应带独立图标");
    assert.equal(skills.at(-1).icon, "/assets/skill-icon-01.svg", "第 8 个技能按 7 色循环回到第 1 色，不再使用灰色图标");
    assert.ok(skills.every(skill => skill.iconSize === "40x40"), "技能图标应为 40x40");
    assert.ok(skills.every(skill => skill.buttons === 0), "技能卡片右侧 +/- 仅静态展示，不应是按钮");

    // 技能卡片 + 按钮 hover 显示 SmallTip 气泡「添加」
    await page.hover('[data-extensions-panel="skills"] [data-skill-card] > span:last-child');
    await page.waitForSelector('[role="tooltip"]', { timeout: 5000 });
    assert.equal(
      await page.$eval('[role="tooltip"]', el => el.textContent?.trim()),
      "添加",
      "技能卡片 + 按钮 hover 提示「添加」",
    );
    await page.mouse.move(10, 10);

    // 专家页签：12 张静态卡片（设计稿 7 色循环图标，不含灰色）
    await page.click('[data-extensions-tab="experts"]');
    await page.waitForSelector("[data-expert-card]", { timeout: 5000 });
    const experts = await page.evaluate(() => {
      const cards = [...document.querySelectorAll("[data-expert-card]")];
      return cards.map(card => ({
        id: card.getAttribute("data-expert-card"),
        title: card.querySelector("p")?.textContent?.trim(),
        icon: card.querySelector("img")?.getAttribute("src"),
        buttons: card.querySelectorAll("button").length,
      }));
    });
    assert.deepEqual(experts.map(card => card.id), [
      "m365",
      "dingtalk",
      "wecom",
      "tencent-meeting",
      "feishu",
      "slack",
      "notion",
      "github",
      "jira",
      "confluence",
      "trello",
      "zoom",
    ]);
    assert.deepEqual(
      experts.map(card => card.title),
      [
        "Microsoft 365 专家",
        "钉钉专家",
        "企业微信专家",
        "腾讯会议专家",
        "飞书专家",
        "Slack 专家",
        "Notion 专家",
        "GitHub 专家",
        "Jira 专家",
        "Confluence 专家",
        "Trello 专家",
        "Zoom 专家",
      ],
    );
    assert.deepEqual(
      experts.map(card => card.icon),
      [
        "/assets/palette-cap-01.svg", "/assets/palette-cap-02.svg",
        "/assets/palette-cap-03.svg", "/assets/palette-cap-04.svg",
        "/assets/palette-cap-05.svg", "/assets/palette-cap-06.svg",
        "/assets/palette-cap-07.svg", "/assets/palette-cap-01.svg",
        "/assets/palette-cap-02.svg", "/assets/palette-cap-03.svg",
        "/assets/palette-cap-04.svg", "/assets/palette-cap-05.svg",
      ],
      "专家图标按 7 色循环，不再出现灰色第 8 色",
    );
    assert.ok(experts.every(card => card.buttons === 0), "专家卡片右侧 +/- 仅静态展示，不应是按钮");

    // 专家卡片 + 按钮 hover 显示 SmallTip 气泡「添加」
    await page.hover('[data-expert-card="m365"] > span:last-child');
    await page.waitForSelector('[role="tooltip"]', { timeout: 5000 });
    assert.equal(
      await page.$eval('[role="tooltip"]', el => el.textContent?.trim()),
      "添加",
      "专家卡片 + 按钮 hover 提示「添加」",
    );
    await page.mouse.move(10, 10);
    await sleep(300);

    // 连接器页签：复用原连接器卡片列表
    await page.click('[data-extensions-tab="connectors"]');
    await page.waitForSelector('[data-extensions-panel="connectors"] [role="button"][aria-label$="详情"]', { timeout: 5000 });
    const connectorNames = await page.evaluate(() =>
      [...document.querySelectorAll('[data-extensions-panel="connectors"] [role="button"][aria-label$="详情"]')]
        .map(card => card.getAttribute("aria-label")));
    assert.ok(connectorNames.some(name => name?.startsWith("飞书")), "连接器页签应展示连接器卡片");
    const headings = await page.evaluate(() => [...document.querySelectorAll("main h1")].map(el => el.textContent?.trim()));
    assert.equal(headings.includes("连接器"), false, "连接器页签下不再重复渲染旧页面标题");

    // 连接器卡片未连接的「+」按钮 hover 显示 SmallTip 气泡「连接」
    await page.hover('[data-extensions-panel="connectors"] button[aria-label^="连接 "]');
    await page.waitForSelector('[role="tooltip"]', { timeout: 5000 });
    assert.equal(
      await page.$eval('[role="tooltip"]', el => el.textContent?.trim()),
      "连接",
      "连接器卡片 + 按钮 hover 提示「连接」",
    );
    await page.mouse.move(10, 10);
    await sleep(300);

    // M365 详情页：标题/描述 + 4 个服务开关
    await page.click('[data-extensions-panel="connectors"] [role="button"][aria-label^="M365"]');
    await page.waitForSelector('[role="dialog"] [data-m365-services]', { timeout: 5000 });
    const m365 = await page.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"]');
      return {
        title: dialog?.querySelector("#connector-dialog-title")?.textContent?.trim(),
        desc: dialog?.querySelector("p")?.textContent?.trim(),
        services: [...(dialog?.querySelectorAll("[data-m365-service]") ?? [])].map(row => {
          const icon = row.querySelector("img");
          const rect = icon?.getBoundingClientRect();
          return {
            id: row.getAttribute("data-m365-service"),
            label: row.querySelector("span")?.textContent?.trim(),
            checked: row.querySelector('[role="switch"]')?.getAttribute("aria-checked"),
            iconSize: rect ? `${Math.round(rect.width)}x${Math.round(rect.height)}` : null,
          };
        }),
      };
    });
    assert.equal(m365.title, "连接 M365");
    assert.equal(m365.desc, "轻松访问、搜索、整理并回复电子邮件，提高工作效率。");
    assert.deepEqual(m365.services.map(service => service.id), ["teams", "outlook", "onedrive", "sharepoint"]);
    assert.deepEqual(m365.services.map(service => service.label), ["Teams", "Outlook", "OneDrive", "SharePoint"]);
    assert.ok(m365.services.every(service => service.iconSize === "32x32"), "M365 服务图标应为 32x32");
    assert.ok(m365.services.every(service => service.checked === "true"), "M365 服务开关默认全开");
    await page.click('[data-m365-service="teams"] [role="switch"]');
    await sleep(150);
    assert.equal(
      await page.$eval('[data-m365-service="teams"] [role="switch"]', el => el.getAttribute("aria-checked")),
      "false",
      "服务开关应可切换关闭",
    );
    await page.keyboard.press("Escape");
    await sleep(150);

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});
