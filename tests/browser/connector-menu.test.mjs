import assert from "node:assert/strict";
import { test } from "node:test";
import { withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

// 打开首页头部「连接器」菜单，等连接器面板出现（演示数据里飞书为连接异常）
async function openConnectorPanel(page) {
  await page.waitForFunction(() => {
    return [...document.querySelectorAll('button[aria-haspopup="menu"]')].some(el => el.textContent?.trim() === "连接器");
  }, { timeout: 10000 });
  await page.evaluate(() => {
    const button = [...document.querySelectorAll('button[aria-haspopup="menu"]')].find(el => el.textContent?.trim() === "连接器");
    button?.click();
  });
  await page.waitForSelector('[role="menu"][aria-label="连接器"] button[aria-label^="连接异常"]', { timeout: 5000 });
}

test("连接异常是 16px 纯图标（无按钮底色），提示条在上方右侧带箭头", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await openConnectorPanel(page);

    const before = await page.evaluate(() => {
      const icon = document.querySelector('[role="menu"][aria-label="连接器"] button[aria-label^="连接异常"]');
      const rect = icon.getBoundingClientRect();
      const img = icon.querySelector("img");
      const cs = getComputedStyle(icon);
      return {
        tag: icon.tagName,
        area: `${Math.round(rect.width)}x${Math.round(rect.height)}`,
        iconArea: img ? `${Math.round(img.getBoundingClientRect().width)}x${Math.round(img.getBoundingClientRect().height)}` : null,
        iconSrc: img?.getAttribute("data-icon-source") ?? img?.getAttribute("src") ?? null,
        bg: cs.backgroundColor,
        radius: cs.borderTopLeftRadius,
        center: { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 },
        rect: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
      };
    });
    assert.equal(before.area, "16x16", "警示入口应为 16x16 图标，不再占 24px 按钮位");
    assert.equal(before.iconArea, "16x16", "警示图标按设计稿 16px");
    assert.equal(before.iconSrc, "/assets/connector-warning.svg", "使用设计稿警示图标");
    assert.equal(before.bg, "rgba(0, 0, 0, 0)", "默认无按钮底色");
    assert.equal(before.radius, "0px", "不再带按钮圆角");

    // hover 图标本身：保持透明（设计稿是 icon，不再铺 #FEF9EC 按钮 hover 底色），提示条出现在图标上方
    await page.mouse.move(before.center.x, before.center.y);
    await page.waitForFunction(() => {
      const content = document.querySelector('[data-radix-popper-content-wrapper] [data-side]');
      return content?.textContent?.includes("连接异常，请重新验证");
    }, { timeout: 5000 });

    const hoverState = await page.evaluate(() => {
      const icon = document.querySelector('[role="menu"][aria-label="连接器"] button[aria-label^="连接异常"]');
      const iconRect = icon.getBoundingClientRect();
      const content = document.querySelector('[data-radix-popper-content-wrapper] [data-side]');
      const contentRect = content.getBoundingClientRect();
      const arrow = content.querySelector('img[src="/assets/453fe.svg"]')?.parentElement;
      const arrowRect = arrow?.getBoundingClientRect();
      return {
        iconBg: getComputedStyle(icon).backgroundColor,
        side: content.getAttribute("data-side"),
        align: content.getAttribute("data-align"),
        text: content.textContent,
        contentRect: { top: contentRect.top, bottom: contentRect.bottom, left: contentRect.left, right: contentRect.right },
        iconRect: { top: iconRect.top, bottom: iconRect.bottom, left: iconRect.left, right: iconRect.right },
        arrowRect: arrowRect ? { top: arrowRect.top, bottom: arrowRect.bottom, left: arrowRect.left, right: arrowRect.right } : null,
      };
    });
    assert.equal(hoverState.iconBg, "rgba(0, 0, 0, 0)", "hover 时图标也不铺按钮底色");
    assert.equal(hoverState.side, "top", "提示条改为显示在图标上方");
    assert.equal(hoverState.align, "end", "右对齐，与设计稿小_tips Location=Top Right 一致");
    assert.ok(hoverState.contentRect.bottom <= hoverState.iconRect.top, "提示条整体在图标上方");
    assert.ok(Math.abs(hoverState.contentRect.right - hoverState.iconRect.right) <= 8, "提示条右对齐到图标右侧");
    assert.ok(hoverState.arrowRect, "提示条底部应带小三角");
    assert.ok(hoverState.arrowRect.bottom >= hoverState.contentRect.bottom - 1, "小三角位于提示条底部（朝下指向图标）");
    assert.ok(hoverState.arrowRect.right >= hoverState.contentRect.right - 12, "小三角靠右对齐");
    assert.ok(hoverState.contentRect.left < hoverState.iconRect.left, "提示条位于图标左侧展开");
    assert.equal(errors.length, 0, "页面不应有 JS 错误");
  });
});

test("未连接行的「连接」按钮 hover 有可见底色", { timeout: 90000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await openConnectorPanel(page);
    // Verify actual CSS color parsing in both themes; no dark UI toggle is added.
    const modes = await page.evaluate(() => {
      const root = document.documentElement;
      const wasDark = root.classList.contains("dark");
      const probe = document.createElement("span");
      document.body.append(probe);
      const resolve = (name, property = "backgroundColor") => {
        probe.style[property] = "var(--bc-" + name + ")";
        return getComputedStyle(probe)[property];
      };
      try {
        return [false,true].map(dark => {
          root.classList.toggle("dark",dark);
          return {
            states: ["default","hover","selected","pressed","disabled"].map(name => resolve("bg-gray-"+name)),
            text: ["primary","secondary","tertiary","quaternary"].map(name => resolve("content-"+name,"color")),
            base: resolve("bg-gray-container"),
          };
        });
      } finally {root.classList.toggle("dark",wasDark);probe.remove();}
    });
    const brand = await page.evaluate(() => {
      const root=document.documentElement, wasDark=root.classList.contains("dark");
      const probe=document.createElement("span");document.body.append(probe);
      try{return [false,true].map(dark=>{root.classList.toggle("dark",dark);return ["default","hover","selected","pressed","disabled"].map(state=>{probe.style.backgroundColor=`var(--bc-bg-color-low-${state})`;return getComputedStyle(probe).backgroundColor;});});}
      finally {root.classList.toggle("dark",wasDark);probe.remove();}
    });
    assert.deepEqual(brand,[
      [.08,.12,.10,.25,.08].map(a=>`rgba(30, 99, 245, ${a})`),
      [.20,.28,.24,.40,.20].map(a=>`rgba(27, 89, 219, ${a})`),
    ],"品牌 Low Full 五个状态必须精确采用 Figma P6 的 Light/Dark 透明度");
    const solidAndLine = await page.evaluate(() => {
      const root=document.documentElement, wasDark=root.classList.contains("dark");
      const probe=document.createElement("span");document.body.append(probe);
      try{return [false,true].map(dark=>{root.classList.toggle("dark",dark);return ["bg-color-full-default","bg-color-full-hover","bg-color-full-pressed","bg-color-full-disabled","line-gray-light","line-gray-default","line-gray-dark","line-color-default","content-color-default"].map(key=>{probe.style.backgroundColor="var(--bc-"+key+")";return getComputedStyle(probe).backgroundColor;});});}
      finally {root.classList.toggle("dark",wasDark);probe.remove();}
    });
    assert.deepEqual(solidAndLine,[
      [[30,99,245],[71,136,255],[14,69,207],[153,195,255],[242,242,242],[230,230,230],[197,197,197],[30,99,245],[30,99,245]],
      [[27,89,219],[65,123,232],[108,160,245],[3,38,143],[36,36,36],[56,56,56],[75,75,75],[27,89,219],[27,89,219]],
    ].map(values=>values.map(rgb=>"rgb("+rgb.join(", ")+")")),"品牌 Full 与线条两种模式采用 Figma 语义值");
    const dimensions = await page.evaluate(() => {
      const probe=document.createElement("span");document.body.append(probe);
      const read=(property,prefix,keys)=>keys.map(key=>{probe.style[property]="var(--bc-"+prefix+"-"+key+")";return getComputedStyle(probe)[property];});
      try{return {
        radius:read("borderRadius","radius",["none","2","4","6","8","12","16","20","24","full"]),
        space:read("gap","space",["none","4","8","12","16","20","24","32","48","64"]),
        font:read("fontSize","font-size-default",["s1","s2","s3","s4","s5","s6","s7"]),
        line:read("lineHeight","line-height-default",["h1","h2","h3","h4","h5","h6","t7"]),
        number:read("fontSize","font-size-number",["s1","s2","s3","s4","s5","s6","s7"]),
        numberLine:read("lineHeight","line-height-number",["h1","h2","h3","h4","h5","h6","h7"]),
      };}finally{probe.remove();}
    });
    assert.deepEqual(dimensions, Object.fromEntries(Object.entries({
      radius:[0,2,4,6,8,12,16,20,24,999999],space:[0,4,8,12,16,20,24,32,48,64],
      font:[12,14,16,20,24,32,46],line:[20,22,24,28,32,42,56],
      number:[12,14,16,18,20,24,32],numberLine:[20,22,24,26,28,32,42],
    }).map(([key,nums])=>[key,nums.map(n=>n+"px")])), "全部尺寸变量应与 Figma 原值相等");
    const palette = await page.evaluate(() => {
      const root=document.documentElement, wasDark=root.classList.contains("dark");
      const probe=document.createElement("span");document.body.append(probe);
      try{return [false,true].map(dark=>{root.classList.toggle("dark",dark);return ["blue","cyan","green","red","yellow","violet","orange","gray"].map(hue=>["base","soft","light"].map(state=>{probe.style.backgroundColor=`var(--bc-color-base-${hue}-${state})`;return getComputedStyle(probe).backgroundColor;}));});}
      finally {root.classList.toggle("dark",wasDark);probe.remove();}
    });
    const base=[[30,99,245],[19,194,194],[34,197,94],[245,34,45],[250,219,20],[139,92,246],[249,115,22],[94,94,94]];
    const darkBase=[[27,89,219],[18,181,181],[34,197,94],[230,53,64],[250,165,30],[139,92,246],[249,115,22],[197,197,197]];
    const expected=(colors,soft,light)=>colors.map(c=>[`rgb(${c.join(", ")})`,`rgba(${c.join(", ")}, ${soft})`,`rgba(${c.join(", ")}, ${light})`]);
    assert.deepEqual(palette,[expected(base,.08,.25),expected(darkBase,.20,.40)],"八色 Base 保持原值，Soft/Light 在浅深模式独立引用同一基色");
    assert.deepEqual(modes, [
      {states:[.04,.06,.05,.15,.04].map(a=>`rgba(24, 24, 24, ${a})`),text:[.88,.60,.38,.26].map(a=>`rgba(24, 24, 24, ${a})`),base:"rgb(255, 255, 255)"},
      {states:[.09,.12,.10,.25,.09].map(a=>`rgba(250, 250, 250, ${a})`),text:[.92,.55,.36,.22].map(a=>`rgba(250, 250, 250, ${a})`),base:"rgb(16, 16, 16)"},
    ], "中性色Token应精确遵循Light/Dark两套Figma透明度");
    const buttonCenter = await page.evaluate(() => {
      const panel = document.querySelector('[role="menu"][aria-label="连接器"]');
      const button = [...panel.querySelectorAll("button")].find(b => b.textContent?.trim() === "连接" && !b.disabled);
      if (!button) return null;
      const rect = button.getBoundingClientRect();
      const row=button.closest('[role="menuitem"]').getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, rowX:row.x+8, rowY:row.y+row.height/2 };
    });
    assert.ok(buttonCenter, "面板里应有可点的「连接」按钮");
    await page.mouse.move(buttonCenter.rowX, buttonCenter.rowY);
    await page.waitForFunction(() => {
      const panel=document.querySelector('[role="menu"][aria-label="连接器"]');
      const button=[...panel.querySelectorAll("button")].find(b=>b.textContent?.trim()==="连接"&&!b.disabled);
      return button && getComputedStyle(button.closest('[role="menuitem"]')).backgroundColor==="rgba(24, 24, 24, 0.06)" && getComputedStyle(button).backgroundColor==="rgba(0, 0, 0, 0)";
    }, {timeout:5000});
    await page.mouse.move(buttonCenter.x, buttonCenter.y);
    await page.waitForFunction(() => {
      const panel = document.querySelector('[role="menu"][aria-label="连接器"]');
      const button = [...panel.querySelectorAll("button")].find(b => b.textContent?.trim() === "连接" && !b.disabled);
      return button && getComputedStyle(button).backgroundColor === "rgba(24, 24, 24, 0.06)";
    }, { timeout: 5000 });
    const colors = await page.evaluate(() => {
      const panel = document.querySelector('[role="menu"][aria-label="连接器"]');
      const button = [...panel.querySelectorAll("button")].find(b => b.textContent?.trim() === "连接" && !b.disabled);
      const row = button.closest('[role="menuitem"]');
      return {
        button: getComputedStyle(button).backgroundColor,
        row: getComputedStyle(row).backgroundColor,
        buttonHovered: button.matches(":hover"),
        nested: row.contains(button),
      };
    });
    assert.equal(colors.buttonHovered, true);
    assert.equal(colors.row, "rgba(24, 24, 24, 0.06)", "整行 hover 使用统一的半透明 Gray Hover");
    assert.equal(colors.button, "rgba(24, 24, 24, 0.06)", "嵌套按钮 hover 使用同一个半透明 Gray Hover");
    assert.equal(colors.button, colors.row, "父子复用同一语义色");
    assert.equal(colors.nested, true, "按钮必须确实位于行内，才能叠加");
    // Both layers are rgba(24,24,24,.06), not an opaque replacement.
    const rowOnWhite = 255 * .94 + 24 * .06;
    const buttonOnRow = rowOnWhite * .94 + 24 * .06;
    assert.ok(rowOnWhite - buttonOnRow > 12, "嵌套叠加产生可见的额外明度差");
    assert.equal(errors.length, 0, "页面不应有 JS 错误");
  });
});
