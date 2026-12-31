import assert from "node:assert/strict";
import { test } from "node:test";
import { withPage, sleep, clickAria, clickText, sendMessage, waitForText, waitForIdle } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";
let app, browser;
setupBrowserFixture(f => ({app,browser}=f));
const shell='.sidebar-shell', peek='[data-sidebar-peek]', trigger='[data-sidebar-expand-trigger]';
const panelGeometry=page=>page.$eval(shell,e=>{const r=e.getBoundingClientRect(),cs=getComputedStyle(e);return {left:r.left,top:r.top,width:r.width,height:r.height,border:cs.border,shadow:cs.boxShadow,radius:cs.borderRadius};});
async function assertPeekGeometry(page,docked){
  assert.equal(docked.shadow,'none');
  const actual=await panelGeometry(page);
  assert.deepEqual({...actual,shadow:'none'},docked);
  const tokenShadow=await page.evaluate(()=>{const e=document.createElement('div');e.style.boxShadow='var(--shadow-s)';document.body.append(e);const value=getComputedStyle(e).boxShadow;e.remove();return value;});
  assert.notEqual(tokenShadow,'none');assert.equal(actual.shadow,tokenShadow);
}
const geometry=page=>page.$eval('.chat-layout', e=>({left:e.getBoundingClientRect().left,width:e.getBoundingClientRect().width}));
async function fold(page) {
  await page.click('button[aria-label="收起侧边栏"]');
  await page.waitForSelector(trigger,{visible:true});
  await page.mouse.move(1000,300); await sleep(350);
  assert.equal(await page.$(peek),null);
}
async function openPeek(page) {
  await page.hover(trigger);
  await page.waitForSelector(peek,{visible:true,timeout:5000});
}
async function closed(page){await page.waitForSelector(peek,{hidden:true});}
const options={isolated:true,skipSplash:true,path:"?demo=sidebar"};
test('悬停临时导航不改变布局，移入浮层保持、移出收起，点击固定展开',async()=>{
  await withPage(browser,app,async({page})=>{
    const docked=await panelGeometry(page);await fold(page);const base=await geometry(page);
    assert.equal(base.left,0);
    await openPeek(page);assert.deepEqual(await geometry(page),base);await assertPeekGeometry(page,docked);
    const r=await (await page.$(peek)).boundingBox();
    await page.mouse.move(r.x+60,r.y+70,{steps:6});await sleep(300);
    assert.ok(await page.$(peek));
    assert.equal(await page.$eval(peek,e=>getComputedStyle(e).position),'absolute');
    await page.mouse.move(1000,300);await closed(page);assert.deepEqual(await geometry(page),base);
    await openPeek(page);await page.click(trigger);await closed(page);await sleep(300);
    assert.ok((await geometry(page)).left>0);assert.equal(await page.$eval(shell,e=>e.inert),false);assert.equal((await panelGeometry(page)).shadow,"none");
    await page.mouse.move(1000,300);await sleep(350);assert.ok((await geometry(page)).left>0);
  },options);
});
test('宽侧栏临时展开顶部操作保留左上位置，固定后才恢复宽版布局，收起还原',async()=>{
  await withPage(browser,app,async({page})=>{
    await page.evaluate(()=>localStorage.setItem('sidebar-width','360'));
    await page.reload({waitUntil:'domcontentloaded'});await page.waitForSelector('button[aria-label="收起侧边栏"]',{visible:true});await sleep(350);
    const docked=await panelGeometry(page);assert.equal(docked.width,360);
    const rect=async(selector)=>page.$eval(selector,e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height};});
    const fixedToggle=await rect(`${shell} button[aria-label="收起侧边栏"]`);
    const fixedSearch=await rect(`${shell} button[aria-label="搜索"]`);
    assert.ok(fixedToggle.x>300);assert.ok(fixedSearch.x>260);
    await fold(page);const base=await geometry(page), collapsedToggle=await rect(trigger);
    await openPeek(page);
    await assertPeekGeometry(page,docked);assert.deepEqual(await geometry(page),base);
    const peekToggle=await rect(`${peek} button[aria-label="展开侧边栏"]`);
    const peekSearch=await rect(`${peek} button[aria-label="搜索"]`);
    assert.deepEqual(peekToggle,collapsedToggle);
    assert.deepEqual(peekSearch,{...collapsedToggle,x:collapsedToggle.x+32});
    await page.mouse.click(peekToggle.x+12,peekToggle.y+12);await closed(page);await sleep(300);assert.equal((await geometry(page)).left,360);
    assert.deepEqual(await rect(`${shell} button[aria-label="收起侧边栏"]`),fixedToggle);
    assert.deepEqual(await rect(`${shell} button[aria-label="搜索"]`),fixedSearch);assert.equal((await panelGeometry(page)).shadow,"none");
    await fold(page);assert.deepEqual(await rect(trigger),collapsedToggle);
    console.log('四态坐标',JSON.stringify({collapsedToggle,peekToggle,peekSearch,fixedToggle,fixedSearch,collapsedAgain:await rect(trigger)}));
  },options);
});
test('临时选择任务、项目自动收起，保持原目的地及内容宽度',async()=>{
  await withPage(browser,app,async({page})=>{
    await fold(page);await openPeek(page);
    const task=await page.evaluateHandle(()=>[...document.querySelectorAll('[data-sidebar-peek] [role="button"]')].find(e=>e.textContent?.trim()==='独立任务：竞品分析'));
    assert.ok(task.asElement());await task.asElement().click();await closed(page);
    await page.waitForFunction(()=>document.querySelector('[data-header-title]')?.textContent?.includes('独立任务：竞品分析'));
    assert.equal((await geometry(page)).left,0);
    await openPeek(page);
    const project=await page.evaluateHandle(()=>[...document.querySelectorAll('[data-sidebar-peek] [role="button"]')].find(e=>e.querySelector('span')?.textContent?.trim()==='客户调研'));
    assert.ok(project.asElement());await project.asElement().click();await closed(page);
    await page.waitForFunction(()=>document.querySelector('[data-header-title]')?.textContent?.includes('客户调研'));
    assert.equal((await geometry(page)).left,0);
  },options);
});
test('Esc关闭浮层，键盘可固定展开；手机点击仍为原抽屉',async()=>{
  await withPage(browser,app,async({page})=>{
    await fold(page);await openPeek(page);await page.keyboard.press('Escape');await closed(page);
    await page.focus(trigger);await page.keyboard.press('Enter');await page.waitForFunction(()=>document.querySelector('.chat-layout').getBoundingClientRect().left>0);
    await page.setViewport({width:600,height:800,deviceScaleFactor:1});
    await page.waitForSelector('button[aria-label="展开导航"]');await page.hover('button[aria-label="展开导航"]');await sleep(250);assert.equal(await page.$(peek),null);
    await page.click('button[aria-label="展开导航"]');await page.waitForSelector('[role="dialog"]',{visible:true});
  },options);
});

// Arrow assets from Figma 101:1826; project row toggling and menu actions remain unchanged.
test('项目与置顶项目两种折叠状态悬停箭头，离开恢复原图标', async()=>{
  await withPage(browser,app,async({page})=>{
    const projectRows=['[data-sidebar-pinned-project="9001"]','[data-sidebar-drag-row="project:9002"]'];
    for(const selector of projectRows){
      const row=await page.waitForSelector(selector,{visible:true});
      const asset=()=>row.$eval('img',e=>(e.getAttribute('data-icon-source')??e.getAttribute('src')));
      const rect=()=>row.$eval('img',e=>({x:e.getBoundingClientRect().x,y:e.getBoundingClientRect().y,w:e.getBoundingClientRect().width,h:e.getBoundingClientRect().height}));
      const before=await rect();assert.match(await asset(),/6bcaa.svg$/);
      await row.hover();assert.match(await asset(),/sidebar-project-chevron-right.svg$/);assert.deepEqual(await rect(),before);
      await row.click();await page.waitForFunction(s=>document.querySelector(s)?.getAttribute('aria-expanded')==='true',{},selector);
      assert.match(await asset(),/question-down.svg$/);assert.deepEqual(await rect(),before);
      await page.mouse.move(1000,300);assert.match(await asset(),/bf868.svg$/);
      await row.hover();await row.click();await page.waitForFunction(s=>document.querySelector(s)?.getAttribute('aria-expanded')==='false',{},selector);
      assert.match(await asset(),/sidebar-project-chevron-right.svg$/);
      await page.mouse.move(1000,300);assert.match(await asset(),/6bcaa.svg$/);
    }
    await fold(page);await openPeek(page);
    const row=await page.$('[data-sidebar-peek] [data-sidebar-drag-row="project:9002"]');await row.hover();
    await row.$eval('button[aria-label="项目更多操作"]',e=>e.click());
    await page.waitForSelector('[data-operation-menu]',{visible:true});
    const menu=await page.$('[data-operation-menu]');await menu.hover();await sleep(350);assert.ok(await page.$(peek));
    await page.mouse.click(1000,300);await closed(page);
  },options);
});

test('空项目悬停保留文件夹，有任务才显示箭头（普通及置顶）',async()=>{
  await withPage(browser,app,async({page})=>{
    const normal='[data-sidebar-drag-row="project:9003"]';
    const row=await page.waitForSelector(normal,{visible:true});await row.hover();
    assert.match(await row.$eval('img',e=>(e.getAttribute('data-icon-source')??e.getAttribute('src'))),/6bcaa.svg$/);
    await row.$eval('button[aria-label="项目更多操作"]',e=>e.click());
    assert.ok(await clickText(page,'置顶此项目'));
    const pinned='[data-sidebar-pinned-project="9003"]';const pinnedRow=await page.waitForSelector(pinned,{visible:true});await pinnedRow.hover();
    assert.match(await pinnedRow.$eval('img',e=>(e.getAttribute('data-icon-source')??e.getAttribute('src'))),/6bcaa.svg$/);
    assert.ok(await clickAria(page,'在客户调研中新建任务'));
    assert.ok(await sendMessage(page,'空项目变有任务验证'));
    await waitForText(page,'已收到：空项目变有任务验证',10000);await waitForIdle(page);
    await pinnedRow.hover();await page.waitForFunction(s=>{const r=document.querySelector(s);return (r?.querySelector('img')?.getAttribute('data-icon-source')??r?.querySelector('img')?.getAttribute('src'))?.endsWith(r.getAttribute('aria-expanded')==='true'?'question-down.svg':'sidebar-project-chevron-right.svg')},{timeout:8000},pinned);
  },options);
});
