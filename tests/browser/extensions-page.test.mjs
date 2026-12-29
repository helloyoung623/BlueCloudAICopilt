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
        const button = card.querySelector("button");
        return {
          id: card.getAttribute("data-skill-card"),
          icon: icon?.getAttribute("src"),
          iconSize: rect ? `${Math.round(rect.width)}x${Math.round(rect.height)}` : null,
          iconBg: icon ? getComputedStyle(icon).backgroundColor : null,
          iconRadius: icon ? getComputedStyle(icon).borderRadius : null,
          buttons: card.querySelectorAll("button").length,
          buttonOpacity: button ? getComputedStyle(button).opacity : null,
          buttonIcon: button?.querySelector("img")?.getAttribute("src"),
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
    assert.deepEqual(skills.map(skill=>skill.iconBg),[[30,99,245],[19,194,194],[34,197,94],[245,34,45],[250,219,20],[139,92,246],[249,115,22],[30,99,245]].map(c=>`rgba(${c.join(", ")}, 0.08)`), "技能卡片保留七色顺序且使用 Soft 透明背景");
    assert.ok(skills.every(skill=>skill.iconRadius==="8px"),"移出SVG底色后继续保留原8px圆角");
    assert.ok(skills.every(skill => skill.buttons === 1), "技能卡片右侧应有 1 个 hover 操作按钮");
    assert.ok(skills.every(skill => skill.buttonOpacity === "0"), "技能卡片操作按钮默认隐藏，不常显");
    assert.ok(
      skills.every(skill => skill.buttonIcon === "/assets/200cc.svg"),
      "技能卡片 hover 按钮使用「对话」图标",
    );

    // hover 技能卡片出现「对话」按钮，hover 按钮显示 SmallTip 气泡「使用」
    await page.hover('[data-skill-card="skill-knowledge-qa"]');
    await page.waitForFunction(() =>
      Number(getComputedStyle(document.querySelector('[data-skill-card="skill-knowledge-qa"] button')).opacity) === 1,
    { timeout: 3000 });
    assert.equal(
      await page.$eval('[data-skill-card="skill-knowledge-qa"] button', el => getComputedStyle(el).opacity),
      "1",
      "hover 技能卡片后「对话」按钮出现",
    );
    assert.equal(
      await page.$eval('[data-skill-card="skill-knowledge-qa"] button', el => el.getAttribute("aria-label")),
      "使用知识库问答",
      "「对话」按钮的无障碍名称是「使用 + 技能名」",
    );
    await page.hover('[data-skill-card="skill-knowledge-qa"] button');
    await page.waitForSelector('[role="tooltip"]', { timeout: 5000 });
    assert.equal(
      await page.$eval('[role="tooltip"]', el => el.textContent?.trim()),
      "使用",
      "技能卡片「对话」按钮 hover 提示「使用」",
    );
    await page.mouse.move(10, 10);
    await page.waitForFunction(() =>
      Number(getComputedStyle(document.querySelector('[data-skill-card="skill-knowledge-qa"] button')).opacity) === 0,
    { timeout: 3000 });
    assert.equal(
      await page.$eval('[data-skill-card="skill-knowledge-qa"] button', el => getComputedStyle(el).opacity),
      "0",
      "移开后「对话」按钮重新隐藏",
    );

    // 技能详情弹窗：点击卡片打开，标题/简介/工作方式 + 开关默认开启、使用可用
    await page.click('[data-skill-card="skill-knowledge-qa"]');
    await page.waitForSelector('[role="dialog"][data-extension-detail="skill"]', { timeout: 5000 });
    const skillDetail = await page.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"][data-extension-detail="skill"]');
      const useButton = [...dialog.querySelectorAll("button")].find(button => button.textContent?.trim() === "使用");
      return {
        title: dialog.querySelector("#skill-detail-title")?.textContent?.trim(),
        description: dialog.querySelector("#skill-detail-title")?.nextElementSibling?.textContent?.trim(),
        descriptionColor: getComputedStyle(dialog.querySelector("#skill-detail-title").nextElementSibling).color,
        body: dialog.querySelector("[data-extension-detail-body]")?.textContent ?? "",
        checked: dialog.querySelector('[role="switch"]')?.getAttribute("aria-checked"),
        useDisabled: useButton?.disabled,
        labels: [...dialog.querySelectorAll("button")].map(button => button.textContent?.trim()).filter(Boolean),
      };
    });
    assert.equal(skillDetail.title, "知识库问答");
    assert.equal(skillDetail.description, "检索企业知识库与文档，基于来源给出带引用的回答");
    assert.equal(skillDetail.descriptionColor, "rgba(24, 24, 24, 0.38)", "技能详情简介应为统一的次级文字色");
    assert.ok(skillDetail.body.includes("工作方式"), "技能详情应展示「工作方式」");
    assert.ok(skillDetail.body.includes("检索企业知识库"), "技能详情应展示工作方式正文");
    assert.equal(skillDetail.checked, "true", "技能详情开关默认开启");
    assert.equal(skillDetail.useDisabled, false, "开关开启时「使用」可用");
    assert.deepEqual(skillDetail.labels, ["卸载", "使用"]);

    // 关闭开关后「使用」禁用，重新开启恢复
    await page.click('[role="dialog"][data-extension-detail="skill"] [role="switch"]');
    await sleep(100);
    assert.equal(
      await page.$eval('[role="dialog"][data-extension-detail="skill"] [role="switch"]', el => el.getAttribute("aria-checked")),
      "false",
      "技能详情开关应可关闭",
    );
    assert.equal(
      await page.evaluate(() => [...document.querySelectorAll('[role="dialog"] button')]
        .find(button => button.textContent?.trim() === "使用")?.disabled),
      true,
      "开关关闭时「使用」禁用",
    );
    await page.waitForFunction(() => document.body.textContent?.includes("技能已禁用"), { timeout: 3000 });
    await page.click('[role="dialog"][data-extension-detail="skill"] [role="switch"]');
    await sleep(100);
    await page.waitForFunction(() => document.body.textContent?.includes("技能已启用"), { timeout: 3000 });
    await page.click('[role="dialog"][data-extension-detail="skill"] button[aria-label="关闭"]');
    await sleep(150);
    assert.equal(await page.$('[role="dialog"][data-extension-detail="skill"]'), null, "关闭按钮应关闭技能详情");

    // 技能页搜索：按名称/简介过滤，无结果显示空态，清空恢复全部
    assert.deepEqual(
      await page.evaluate(() => {
        const input = document.querySelector('input[aria-label="搜索技能"]');
        return { exists: Boolean(input), placeholder: input?.getAttribute("placeholder") };
      }),
      { exists: true, placeholder: "搜索技能" },
      "技能页应有搜索框「搜索技能」",
    );
    await page.click('input[aria-label="搜索技能"]');
    await page.type('input[aria-label="搜索技能"]', "会议");
    await sleep(150);
    assert.deepEqual(
      await page.evaluate(() =>
        [...document.querySelectorAll('[data-extensions-panel="skills"] [data-skill-card]')]
          .map(card => card.getAttribute("data-skill-card"))),
      ["skill-meeting-notes"],
      "搜索「会议」只保留匹配的技能卡片",
    );
    // 清空按钮恢复全部卡片
    await page.click('button[aria-label="清空搜索"]');
    await sleep(150);
    assert.equal(
      await page.evaluate(() => document.querySelectorAll('[data-extensions-panel="skills"] [data-skill-card]').length),
      8,
      "清空搜索后恢复 8 张技能卡片",
    );
    // 无结果空态
    await page.click('input[aria-label="搜索技能"]');
    await page.type('input[aria-label="搜索技能"]', "不存在的技能");
    await sleep(150);
    assert.equal(
      await page.evaluate(() => document.querySelectorAll('[data-extensions-panel="skills"] [data-skill-card]').length),
      0,
      "无匹配时不应显示技能卡片",
    );
    assert.ok(
      await page.evaluate(() => document.body.textContent?.includes("未找到相关技能")),
      "搜索无结果应展示空态文案",
    );
    await page.click('button[aria-label="清空搜索"]');
    await sleep(150);

    // 专家页签：12 张静态卡片（设计稿 7 色循环图标，不含灰色）
    await page.click('[data-extensions-tab="experts"]');
    await page.waitForSelector("[data-expert-card]", { timeout: 5000 });
    const experts = await page.evaluate(() => {
      const cards = [...document.querySelectorAll("[data-expert-card]")];
      return cards.map(card => {
        const button = card.querySelector("button");
        return {
          id: card.getAttribute("data-expert-card"),
          title: card.querySelector("p")?.textContent?.trim(),
          icon: card.querySelector("img")?.getAttribute("src"),
          buttons: card.querySelectorAll("button").length,
          buttonOpacity: button ? getComputedStyle(button).opacity : null,
          buttonIcon: button?.querySelector("img")?.getAttribute("src"),
        };
      });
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
    assert.ok(experts.every(card => card.buttons === 1), "专家卡片右侧应有 1 个 hover 操作按钮");
    assert.ok(experts.every(card => card.buttonOpacity === "0"), "专家卡片操作按钮默认隐藏，不常显");
    assert.ok(
      experts.every(card => card.buttonIcon === "/assets/200cc.svg"),
      "专家卡片 hover 按钮使用「对话」图标",
    );

    // hover 专家卡片出现「对话」按钮，hover 按钮显示 SmallTip 气泡「使用」
    await page.hover('[data-expert-card="m365"]');
    await page.waitForFunction(() =>
      Number(getComputedStyle(document.querySelector('[data-expert-card="m365"] button')).opacity) === 1,
    { timeout: 3000 });
    assert.equal(
      await page.$eval('[data-expert-card="m365"] button', el => getComputedStyle(el).opacity),
      "1",
      "hover 专家卡片后「对话」按钮出现",
    );
    assert.equal(
      await page.$eval('[data-expert-card="m365"] button', el => el.getAttribute("aria-label")),
      "使用Microsoft 365 专家",
      "「对话」按钮的无障碍名称是「使用 + 专家名」",
    );
    await page.hover('[data-expert-card="m365"] button');
    await page.waitForSelector('[role="tooltip"]', { timeout: 5000 });
    assert.equal(
      await page.$eval('[role="tooltip"]', el => el.textContent?.trim()),
      "使用",
      "专家卡片「对话」按钮 hover 提示「使用」",
    );
    await page.mouse.move(10, 10);
    await sleep(300);

    // 专家详情弹窗：标题/简介/说明 + 关联连接器与技能 + 开关默认关闭、使用禁用
    await page.click('[data-expert-card="m365"]');
    await page.waitForSelector('[role="dialog"][data-extension-detail="expert"]', { timeout: 5000 });
    const expertDetail = await page.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"][data-extension-detail="expert"]');
      const useButton = [...dialog.querySelectorAll("button")].find(button => button.textContent?.trim() === "使用");
      const sizeOf = (el) => {
        const rect = el?.getBoundingClientRect();
        return rect ? `${Math.round(rect.width)}x${Math.round(rect.height)}` : null;
      };
      return {
        title: dialog.querySelector("#expert-detail-title")?.textContent?.trim(),
        description: dialog.querySelector("#expert-detail-title")?.nextElementSibling?.textContent?.trim(),
        descriptionColor: getComputedStyle(dialog.querySelector("#expert-detail-title").nextElementSibling).color,
        connectorDescriptionColor: getComputedStyle(dialog.querySelector("[data-extension-detail-connector-row] p:last-child")).color,
        skillDescriptionColor: getComputedStyle(dialog.querySelector("[data-extension-detail-skill-row] p:last-child")).color,
        body: dialog.querySelector("[data-extension-detail-body]")?.textContent ?? "",
        checked: dialog.querySelector('[role="switch"]')?.getAttribute("aria-checked"),
        useDisabled: useButton?.disabled,
        connectors: [...dialog.querySelectorAll("[data-extension-detail-connector-row]")].map(row => ({
          id: row.getAttribute("data-extension-detail-connector-row"),
          name: row.querySelector("p")?.textContent?.trim(),
          iconSize: sizeOf(row.querySelector("img")),
        })),
        skills: [...dialog.querySelectorAll("[data-extension-detail-skill-row]")].map(row => ({
          id: row.getAttribute("data-extension-detail-skill-row"),
          name: row.querySelector("p")?.textContent?.trim(),
          iconSize: sizeOf(row.querySelector("img")),
        })),
      };
    });
    assert.equal(expertDetail.title, "Microsoft 365 专家");
    assert.equal(expertDetail.description, "连接 Microsoft 365 服务，管理邮件、日历、文件和 Teams 协作等");
    assert.equal(expertDetail.descriptionColor, "rgba(24, 24, 24, 0.38)", "专家详情简介应为统一的次级文字色");
    assert.equal(expertDetail.connectorDescriptionColor, "rgba(24, 24, 24, 0.38)", "关联连接器简介应为统一的次级文字色");
    assert.equal(expertDetail.skillDescriptionColor, "rgba(24, 24, 24, 0.38)", "关联技能简介应为统一的次级文字色");
    assert.ok(expertDetail.body.includes("Outlook"), "专家详情应展示说明正文");
    assert.equal(expertDetail.checked, "false", "专家详情开关默认关闭");
    assert.equal(expertDetail.useDisabled, true, "开关关闭时「使用」禁用");
    assert.deepEqual(expertDetail.connectors, [
      { id: "m365", name: "M365", iconSize: "40x40" },
    ]);
    assert.deepEqual(expertDetail.skills.map(skill => skill.name), ["邮件处理", "文档写作"]);
    assert.ok(expertDetail.skills.every(skill => skill.iconSize === "40x40"), "关联技能图标应为 40x40");

    await page.click('[role="dialog"][data-extension-detail="expert"] [role="switch"]');
    await sleep(100);
    await page.waitForFunction(() => document.body.textContent?.includes("专家已启用"), { timeout: 3000 });
    assert.equal(
      await page.evaluate(() => [...document.querySelectorAll('[role="dialog"] button')]
        .find(button => button.textContent?.trim() === "使用")?.disabled),
      false,
      "专家详情开关开启后「使用」可用",
    );
    await page.keyboard.press("Escape");
    await sleep(150);
    assert.equal(await page.$('[role="dialog"][data-extension-detail="expert"]'), null, "Esc 应关闭专家详情");

    // 专家页搜索：占位「搜索专家」，过滤专家卡片
    assert.equal(
      await page.evaluate(() => document.querySelector('input[aria-label="搜索专家"]')?.getAttribute("placeholder")),
      "搜索专家",
      "专家页应有搜索框「搜索专家」",
    );
    await page.click('input[aria-label="搜索专家"]');
    await page.type('input[aria-label="搜索专家"]', "飞书");
    await sleep(150);
    assert.deepEqual(
      await page.evaluate(() =>
        [...document.querySelectorAll('[data-extensions-panel="experts"] [data-expert-card]')]
          .map(card => card.getAttribute("data-expert-card"))),
      ["feishu"],
      "搜索「飞书」只保留匹配的专家卡片",
    );
    await page.click('button[aria-label="清空搜索"]');
    await sleep(150);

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

    // 点「创建技能」：不弹表单，回到新任务首页，输入框预填「创建技能助手」内联 token 的提示词
    await page.click('[data-extensions-tab="skills"]');
    await page.waitForSelector("[data-skill-card]", { timeout: 5000 });
    await page.click("[data-extensions-create]");
    await page.waitForFunction(() =>
      document.querySelector('textarea[placeholder="描述任务"]')?.value.includes("创建技能助手"),
    { timeout: 5000 });
    await sleep(150);
    const readComposer = (tokenKind = "skill") => page.evaluate((kind) => {
      const textarea = document.querySelector('textarea[placeholder="描述任务"]');
      const mirror = document.querySelector("[data-input-mirror]");
      const token = mirror?.querySelector(`[data-input-token="${kind}"]`);
      const icon = token?.querySelector("img");
      const rect = icon?.getBoundingClientRect();
      return {
        dialogOpen: Boolean(document.querySelector('[role="dialog"]')),
        value: textarea?.value,
        focused: document.activeElement === textarea,
        selectionStart: textarea?.selectionStart,
        selectionEnd: textarea?.selectionEnd,
        mirrorText: mirror?.textContent,
        tokenName: token?.querySelector("[data-token-name]")?.textContent,
        tokenIcon: icon?.getAttribute("src"),
        tokenIconSize: rect ? `${Math.round(rect.width)}x${Math.round(rect.height)}` : null,
        tokenColor: token ? getComputedStyle(token).color : null,
        tokenKind: token?.getAttribute("data-input-token"),
        tokenStart: token?.getAttribute("data-token-start"),
        tokenEnd: token?.getAttribute("data-token-end"),
      };
    }, tokenKind);
    const skillPrefill = await readComposer();
    assert.equal(skillPrefill.value, "使用 创建技能助手 这个技能帮我创建技能，要求是：");
    assert.equal(skillPrefill.mirrorText, "使用 创建技能助手 这个技能帮我创建技能，要求是：");
    assert.equal(skillPrefill.dialogOpen, false, "点创建不再打开表单弹窗");
    assert.equal(skillPrefill.tokenName, "创建技能助手");
    assert.equal(skillPrefill.tokenIcon, "/assets/edit-ai.svg");
    assert.equal(skillPrefill.tokenIconSize, "18x18", "助手 token 图标应为 18x18");
    assert.equal(skillPrefill.tokenColor, "rgb(28, 97, 241)", "助手 token 名称为品牌蓝 #1C61F1");
    assert.equal(skillPrefill.tokenStart, "3");
    assert.equal(skillPrefill.tokenEnd, "9");
    assert.equal(skillPrefill.selectionStart, skillPrefill.value.length, "光标停在预填文案末尾");
    assert.equal(skillPrefill.selectionEnd, skillPrefill.value.length);
    assert.equal(skillPrefill.focused, true, "预填后输入框自动聚焦");
    // 发送按钮可点（有内容）
    assert.equal(
      await page.$eval('button[aria-label="发送消息"]', el => el.disabled),
      false,
      "预填后发送按钮可用",
    );

    // 点「创建专家」：回到新任务首页预填「创建专家助手」提示词
    await page.hover("[data-sidebar-more-trigger]");
    await page.waitForSelector('[data-nav-collapsed-item="extensions"]', { timeout: 5000 });
    await page.click('[data-nav-collapsed-item="extensions"]');
    await page.waitForSelector("[data-skill-card]", { timeout: 5000 });
    await page.click('[data-extensions-tab="experts"]');
    await page.waitForSelector("[data-expert-card]", { timeout: 5000 });
    await page.click("[data-extensions-create]");
    await page.waitForFunction(() =>
      document.querySelector('textarea[placeholder="描述任务"]')?.value.includes("创建专家助手"),
    { timeout: 5000 });
    await sleep(150);
    const expertPrefill = await readComposer();
    assert.equal(expertPrefill.value, "使用 创建专家助手 这个技能帮我创建专家，要求是：");
    assert.equal(expertPrefill.mirrorText, "使用 创建专家助手 这个技能帮我创建专家，要求是：");
    assert.equal(expertPrefill.dialogOpen, false, "点创建不再打开表单弹窗");
    assert.equal(expertPrefill.tokenName, "创建专家助手");
    assert.equal(expertPrefill.tokenIcon, "/assets/edit-ai.svg");
    assert.equal(expertPrefill.tokenEnd, "9");
    assert.equal(expertPrefill.selectionStart, expertPrefill.value.length);
    assert.equal(expertPrefill.focused, true);

    // 卡片 hover「对话」按钮：点击直接把该技能 token 添加进首页输入框
    await page.hover("[data-sidebar-more-trigger]");
    await page.waitForSelector('[data-nav-collapsed-item="extensions"]', { timeout: 5000 });
    await page.click('[data-nav-collapsed-item="extensions"]');
    await page.waitForSelector("[data-skill-card]", { timeout: 5000 });
    await page.hover('[data-skill-card="skill-meeting-notes"]');
    // 等 hover 态真正生效（按钮完成显隐过渡）再点，避免慢机器上点到未 hover 的卡片
    await page.waitForFunction(() =>
      Number(getComputedStyle(document.querySelector('[data-skill-add="skill-meeting-notes"]')).opacity) === 1,
    { timeout: 3000 });
    await page.click('[data-skill-add="skill-meeting-notes"]');
    await page.waitForFunction(() =>
      document.querySelector('textarea[placeholder="描述任务"]')?.value === "会议纪要 ",
    { timeout: 5000 });
    await sleep(150);
    const addedSkill = await readComposer("skill");
    assert.equal(addedSkill.value, "会议纪要 ", "点卡片「对话」按钮直接添加该技能 token（名称后带空格）");
    assert.equal(addedSkill.mirrorText, "会议纪要 ");
    assert.equal(addedSkill.dialogOpen, false, "点卡片「对话」按钮不应打开详情弹窗");
    assert.equal(addedSkill.tokenKind, "skill");
    assert.equal(addedSkill.tokenName, "会议纪要");
    assert.equal(addedSkill.tokenIcon, "/assets/palette-doc-02.svg", "技能 token 用第 2 色文档图标");
    assert.equal(addedSkill.tokenIconSize, "18x18");
    assert.equal(addedSkill.tokenColor, "rgb(19, 194, 194)", "技能 token 名称颜色对应第 2 色 #13C2C2");
    assert.equal(addedSkill.tokenStart, "0");
    assert.equal(addedSkill.tokenEnd, "4");
    assert.equal(addedSkill.selectionStart, addedSkill.value.length, "光标停在 token 后");
    assert.equal(addedSkill.focused, true, "添加后输入框自动聚焦");

    // 专家卡片 hover「对话」按钮：点击直接把该专家 token 添加进首页输入框
    await page.hover("[data-sidebar-more-trigger]");
    await page.waitForSelector('[data-nav-collapsed-item="extensions"]', { timeout: 5000 });
    await page.click('[data-nav-collapsed-item="extensions"]');
    await page.waitForSelector("[data-skill-card]", { timeout: 5000 });
    await page.click('[data-extensions-tab="experts"]');
    await page.waitForSelector("[data-expert-card]", { timeout: 5000 });
    await page.hover('[data-expert-card="feishu"]');
    // 等 hover 态真正生效（按钮完成显隐过渡）再点，避免慢机器上点到未 hover 的卡片
    await page.waitForFunction(() =>
      Number(getComputedStyle(document.querySelector('[data-expert-add="feishu"]')).opacity) === 1,
    { timeout: 3000 });
    await page.click('[data-expert-add="feishu"]');
    await page.waitForFunction(() =>
      document.querySelector('textarea[placeholder="描述任务"]')?.value === "飞书专家 ",
    { timeout: 5000 });
    await sleep(150);
    const addedExpert = await readComposer("expert");
    assert.equal(addedExpert.value, "飞书专家 ", "点专家卡片「对话」按钮直接添加该专家 token");
    assert.equal(addedExpert.mirrorText, "飞书专家 ");
    assert.equal(addedExpert.dialogOpen, false, "点专家卡片「对话」按钮不应打开详情弹窗");
    assert.equal(addedExpert.tokenKind, "expert");
    assert.equal(addedExpert.tokenName, "飞书专家");
    assert.equal(addedExpert.tokenIcon, "/assets/palette-cap-05.svg", "专家 token 用专家自身图标");
    assert.equal(addedExpert.focused, true, "专家添加后输入框自动聚焦");

    // 技能详情点「使用」：回首页并在输入框直接添加该技能 token
    await page.hover("[data-sidebar-more-trigger]");
    await page.waitForSelector('[data-nav-collapsed-item="extensions"]', { timeout: 5000 });
    await page.click('[data-nav-collapsed-item="extensions"]');
    await page.waitForSelector("[data-skill-card]", { timeout: 5000 });
    await page.click('[data-skill-card="skill-knowledge-qa"]');
    await page.waitForSelector('[role="dialog"][data-extension-detail="skill"]', { timeout: 5000 });
    await page.evaluate(() => [...document.querySelectorAll('[role="dialog"] button')]
      .find(button => button.textContent?.trim() === "使用")?.click());
    await page.waitForFunction(() =>
      document.querySelector('textarea[placeholder="描述任务"]')?.value === "知识库问答 ",
    { timeout: 5000 });
    await sleep(150);
    const usedSkill = await readComposer("skill");
    assert.equal(usedSkill.value, "知识库问答 ");
    assert.equal(usedSkill.mirrorText, "知识库问答 ");
    assert.equal(usedSkill.dialogOpen, false, "点使用后详情弹窗关闭");
    assert.equal(usedSkill.tokenKind, "skill");
    assert.equal(usedSkill.tokenName, "知识库问答");
    assert.equal(usedSkill.tokenIcon, "/assets/palette-doc-01.svg", "技能 token 用第 1 色文档图标");
    assert.equal(usedSkill.tokenColor, "rgb(30, 99, 245)", "技能 token 名称颜色对应第 1 色 #1E63F5");
    assert.equal(usedSkill.tokenStart, "0");
    assert.equal(usedSkill.tokenEnd, "5");
    assert.equal(usedSkill.selectionStart, usedSkill.value.length);
    assert.equal(usedSkill.focused, true);
    assert.ok(
      await page.evaluate(() => document.body.textContent?.includes("已使用 知识库问答")),
      "点使用仍提示已使用",
    );

    // 专家详情点「使用」：开启开关后点击，回首页直接添加该专家 token
    await page.hover("[data-sidebar-more-trigger]");
    await page.waitForSelector('[data-nav-collapsed-item="extensions"]', { timeout: 5000 });
    await page.click('[data-nav-collapsed-item="extensions"]');
    await page.waitForSelector("[data-skill-card]", { timeout: 5000 });
    await page.click('[data-extensions-tab="experts"]');
    await page.waitForSelector("[data-expert-card]", { timeout: 5000 });
    await page.click('[data-expert-card="m365"]');
    await page.waitForSelector('[role="dialog"][data-extension-detail="expert"]', { timeout: 5000 });
    await page.click('[role="dialog"][data-extension-detail="expert"] [role="switch"]');
    await sleep(150);
    await page.evaluate(() => [...document.querySelectorAll('[role="dialog"] button')]
      .find(button => button.textContent?.trim() === "使用")?.click());
    await page.waitForFunction(() =>
      document.querySelector('textarea[placeholder="描述任务"]')?.value === "Microsoft 365 专家 ",
    { timeout: 5000 });
    await sleep(150);
    const usedExpert = await readComposer("expert");
    assert.equal(usedExpert.value, "Microsoft 365 专家 ");
    assert.equal(usedExpert.mirrorText, "Microsoft 365 专家 ");
    assert.equal(usedExpert.dialogOpen, false, "点使用后专家详情关闭");
    assert.equal(usedExpert.tokenKind, "expert");
    assert.equal(usedExpert.tokenName, "Microsoft 365 专家");
    assert.equal(usedExpert.tokenIcon, "/assets/palette-cap-01.svg", "专家 token 用专家自身图标");
    assert.equal(usedExpert.tokenColor, "rgb(30, 99, 245)", "专家 token 名称颜色对应第 1 色 #1E63F5");
    assert.equal(usedExpert.tokenStart, "0");
    assert.equal(usedExpert.tokenEnd, String("Microsoft 365 专家".length));
    assert.equal(usedExpert.selectionStart, usedExpert.value.length);
    assert.equal(usedExpert.focused, true);

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

// 响应式：技能 / 专家页头与「项目」列表页一致——<800px 搜索收起为图标按钮、点击展开，
// 清空且失焦自动收起；<560px「创建技能 / 创建专家」收起为 32px 圆形加号图标按钮。
test("技能页头响应式：搜索收起展开与创建按钮两态跟项目页一致", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await page.waitForSelector("[data-sidebar-more-trigger]", { timeout: 20000 });
    await page.hover("[data-sidebar-more-trigger]");
    await page.waitForSelector('[data-nav-collapsed-item="extensions"]', { timeout: 5000 });
    await page.click('[data-nav-collapsed-item="extensions"]');
    await page.waitForSelector("[data-skill-card]", { timeout: 5000 });

    const boxes = () => page.evaluate(() => {
      const box = (selector) => {
        const el = document.querySelector(selector);
        if (!el) return null;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 ? `${Math.round(rect.width)}x${Math.round(rect.height)}` : null;
      };
      return {
        desktopSearch: box('header input[aria-label="搜索技能"]'),
        searchIcon: box('header button[aria-label="搜索技能"]'),
        createText: box("header [data-extensions-create]"),
        createCompact: box("header [data-extensions-create-compact]"),
        narrowInputs: [...document.querySelectorAll('header input[aria-label="搜索技能"]')]
          .filter(input => input.getBoundingClientRect().width > 0).length,
      };
    });

    // 700px：搜索收起为 32x32 图标按钮，「创建技能」仍是蓝色文字按钮
    await page.setViewport({ width: 700, height: 900, deviceScaleFactor: 1 });
    await sleep(150);
    const at700 = await boxes();
    assert.equal(at700.desktopSearch, null, "<800px 常驻搜索框收起");
    assert.equal(at700.searchIcon, "32x32", "<800px 显示 32x32 搜索图标按钮");
    assert.equal(at700.narrowInputs, 0, "未点击搜索图标前不显示窄屏输入框");
    assert.ok(at700.createText, "≥560px 显示文字版「创建技能」按钮");
    assert.equal(at700.createCompact, null, "≥560px 不显示图标版创建按钮");

    // 点击搜索图标展开窄屏输入框，输入后按名称/简介过滤
    await page.click('header button[aria-label="搜索技能"]');
    await page.waitForFunction(() =>
      [...document.querySelectorAll('header input[aria-label="搜索技能"]')]
        .some(input => input.getBoundingClientRect().width > 0), { timeout: 3000 });
    await page.keyboard.type("会议");
    await sleep(150);
    assert.deepEqual(
      await page.evaluate(() =>
        [...document.querySelectorAll('[data-extensions-panel="skills"] [data-skill-card]')]
          .map(card => card.getAttribute("data-skill-card"))),
      ["skill-meeting-notes"],
      "窄屏展开的搜索框同样可按关键字过滤",
    );
    // 点击清空后失焦自动收起为图标按钮
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button[aria-label="清空搜索"]')]
        .find(el => el.getBoundingClientRect().width > 0);
      btn?.click();
    });
    await sleep(150);
    await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
    await sleep(200);
    const afterBlur = await boxes();
    assert.equal(afterBlur.narrowInputs, 0, "清空且失焦后窄屏输入框自动收起");
    assert.equal(afterBlur.searchIcon, "32x32", "收起后恢复搜索图标按钮");
    assert.equal(
      await page.evaluate(() => document.querySelectorAll('[data-extensions-panel="skills"] [data-skill-card]').length),
      8,
      "清空搜索后恢复全部技能卡片",
    );

    // 切换到没有搜索/创建按钮的「连接器」页签：页头高度与卡片起始位置不变（不抖动），
    // 且 <800px 已有顶部栏，内容区不再叠加桌面端的 48px 顶部间距
    const beforeSwitch = await page.evaluate(() => {
      const header = document.querySelector("main header")?.getBoundingClientRect();
      const card = document.querySelector("[data-skill-card]")?.getBoundingClientRect();
      const main = document.querySelector("main");
      return {
        headerH: Math.round(header?.height ?? 0),
        cardTop: Math.round(card?.top ?? 0),
        padTop: main ? getComputedStyle(main).paddingTop : null,
      };
    });
    assert.equal(beforeSwitch.padTop, "0px", "<800px 内容区顶部不再额外叠加 48px");
    await page.click('[data-extensions-tab="connectors"]');
    await sleep(200);
    const afterSwitch = await page.evaluate(() => {
      const header = document.querySelector("main header")?.getBoundingClientRect();
      const card = document.querySelector('[data-extensions-panel="connectors"] [role="button"]')?.getBoundingClientRect();
      const main = document.querySelector("main");
      return {
        headerH: Math.round(header?.height ?? 0),
        cardTop: Math.round(card?.top ?? 0),
        scrollbarGutter: main ? getComputedStyle(main).scrollbarGutter : null,
      };
    });
    assert.equal(afterSwitch.headerH, beforeSwitch.headerH, "切换页签后页头高度保持不变");
    assert.equal(afterSwitch.cardTop, beforeSwitch.cardTop, "切换页签后卡片起始位置不跳动");
    assert.ok(afterSwitch.scrollbarGutter.includes("stable"), "内容区预留滚动条槽位，避免长短列表切换时横向抖动");
    await page.click('[data-extensions-tab="skills"]');
    await sleep(150);

    // 500px：创建按钮收起为 32x32 圆形加号图标按钮，点击同样预填输入框
    await page.setViewport({ width: 500, height: 900, deviceScaleFactor: 1 });
    await sleep(150);
    const at500 = await boxes();
    assert.equal(at500.createText, null, "<560px 隐藏文字版创建按钮");
    assert.equal(at500.createCompact, "32x32", "<560px 显示 32x32 加号图标按钮");
    assert.equal(
      await page.$eval("header [data-extensions-create-compact]", el => el.getAttribute("aria-label")),
      "创建技能",
    );
    await page.click("header [data-extensions-create-compact]");
    await page.waitForFunction(() =>
      document.querySelector('textarea[placeholder="描述任务"]')?.value === "使用 创建技能助手 这个技能帮我创建技能，要求是：",
    { timeout: 5000 });
    await sleep(150);
    const compactPrefill = await page.evaluate(() => {
      const textarea = document.querySelector('textarea[placeholder="描述任务"]');
      return {
        value: textarea?.value,
        tokenName: document.querySelector('[data-input-mirror] [data-input-token="skill"] [data-token-name]')?.textContent,
        dialogOpen: Boolean(document.querySelector('[role="dialog"]')),
      };
    });
    assert.deepEqual(compactPrefill, {
      value: "使用 创建技能助手 这个技能帮我创建技能，要求是：",
      tokenName: "创建技能助手",
      dialogOpen: false,
    }, "窄屏图标按钮同样回到首页并预填提示词与 token");

    // 斜杠过滤没有任何匹配时整个大面板不显示（不出现「无匹配结果」空卡片）
    const textareaSel = 'textarea[placeholder="描述任务"]';
    const paletteSel = '[role="dialog"][aria-label="技能·专家·连接器"]';
    await page.click(textareaSel);
    await page.$eval(textareaSel, el => el.setSelectionRange(0, el.value.length));
    await page.keyboard.type("/反倒是f");
    await page.waitForFunction(sel => !document.querySelector(sel), { timeout: 5000 }, paletteSel);
    assert.equal(await page.$(paletteSel), null, "无匹配时大面板不应显示");
    assert.equal(
      await page.evaluate(() => document.body.textContent?.includes("无匹配结果") ?? false),
      false,
      "无匹配时不再渲染空态文案",
    );
    // 继续改成有匹配的词：面板恢复显示对应条目
    await page.$eval(textareaSel, el => el.setSelectionRange(0, el.value.length));
    await page.keyboard.type("/会议");
    await page.waitForSelector(paletteSel, { timeout: 5000 });
    await page.waitForFunction(sel => {
      const dialog = document.querySelector(sel);
      return !!dialog && [...dialog.querySelectorAll("button")].some(el => el.textContent?.includes("会议纪要"));
    }, { timeout: 5000 }, paletteSel);
    await page.keyboard.press("Escape");
    await page.waitForFunction(sel => !document.querySelector(sel), { timeout: 5000 }, paletteSel);

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});
