import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { CHAT_TEXTAREA, sleep, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app, browser;
setupBrowserFixture(fixture=>{({app,browser}=fixture);},{extraArgs:["--enable-unsafe-swiftshader"]});
const opts={isolated:true, login:false, modelAutostart:false, skipSplash:true, ready:page=>page.waitForSelector(".login-submit")};

async function jsResources(page) {
  const resources=await page.evaluate(()=>performance.getEntriesByType("resource").filter(r=>{
    const u=new URL(r.name);
    return u.origin===location.origin && u.pathname.startsWith("/assets/") && u.pathname.endsWith(".js");
  }).map(r=>({url:r.name,raw:r.decodedBodySize,wire:r.transferSize})));
  const names=[...new Map(resources.map(r=>[r.url,r])).values()];
  const chunks=await Promise.all(names.map(async r=>{
    const response=await fetch(r.url);
    assert.ok(response.ok);
    const bytes=Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.length,r.raw,"measure exact production bytes actually requested");
    return {...r,name:new URL(r.url).pathname,gzip:gzipSync(bytes,{level:6}).length};
  }));
  return {
    count:chunks.length,
    raw:chunks.reduce((sum,r)=>sum+r.raw,0),
    gzip:chunks.reduce((sum,r)=>sum+r.gzip,0),
    chunks:chunks.map(({name,raw,gzip,wire})=>({name,raw,gzip,wire})),
  };
}

test("未登录真实入口只下载登录需要的JS，不装载工作台与聊天业务", {timeout:30000},async()=>{
  await withPage(browser,app,async({page,mock,errors})=>{
    await sleep(250);
    assert.equal(await page.$(CHAT_TEXTAREA),null);
    assert.match(await page.title(),/登录/);
    assert.equal(await page.$eval(".login-card",card=>getComputedStyle(card).animationName),"login-card-in","非Google首次登录保留原卡片入场动画");
    assert.equal(await page.$eval(".login-page",el=>el.hasAttribute("data-skip-card-entrance")),false);
    const initial=await jsResources(page);
    console.log("login-entry-js",JSON.stringify(initial));
    assert.ok(initial.count>0 && initial.raw>0);
    assert.ok(!initial.chunks.some(c=>c.name.includes("authenticated-app")));
    assert.ok(initial.raw<500_000,"cold login must not download the former full 1.48MB app");
    assert.ok(initial.gzip<180_000,"keep compressed login JS substantially below former 474KB");
    await page.click(".login-submit");
    await page.waitForFunction(()=>document.body.innerText.includes("该登录方式在开发中"));
    assert.equal(mock.calls.length,0);
    assert.deepEqual(errors,[]);
  },opts);
});

test("登录深链有已登录会话仍按原路由显示；hash切换、直达、刷新保留演示认证", {timeout:35000},async()=>{
  await withPage(browser,app,async({page,mock,errors})=>{
    await page.evaluate(()=>{
      localStorage.setItem("wb:login-session","demo");
      localStorage.setItem("wb:demo-mode","on");
      location.hash="#/login";
    });
    await page.waitForSelector(".login-submit");
    await page.evaluate(()=>{location.hash="";});
    await page.waitForSelector(CHAT_TEXTAREA,{timeout:15000});
    assert.equal(await page.$(".login-submit"),null);
    const authenticated=await jsResources(page);
    console.log("authenticated-entry-js",JSON.stringify(authenticated));
    assert.ok(authenticated.chunks.some(c=>c.name.includes("authenticated-app")),"only the authenticated destination downloads the business entry");
    await page.evaluate(()=>{location.hash="#/login";});
    await page.waitForSelector(".login-submit");
    assert.equal(await page.$(CHAT_TEXTAREA),null);
    await page.goto(app.url+"login",{waitUntil:"domcontentloaded"});
    await page.waitForSelector(".login-submit");
    await page.goto(app.url+"login.html",{waitUntil:"domcontentloaded"});
    await page.waitForSelector(".login-submit");
    await page.goto(app.url,{waitUntil:"domcontentloaded"});
    await page.waitForSelector(CHAT_TEXTAREA,{timeout:15000});
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForSelector(CHAT_TEXTAREA,{timeout:15000});
    assert.equal(await page.evaluate(()=>localStorage.getItem("wb:login-session")),"demo");
    assert.equal(mock.calls.length,0);
    assert.deepEqual(errors,[]);
  },opts);
});

test("首次未登录保留完整品牌启动动画，同会话刷新不再播放且不加载业务", {timeout:25000},async()=>{
  await withPage(browser,app,async({page,errors})=>{
    await page.waitForFunction(()=>{
      const canvas=document.querySelector("[data-logo-splash] canvas");
      return canvas && getComputedStyle(canvas).visibility==="visible";
    },{timeout:7000});
    const started=Date.now();
    await sleep(300);
    assert.equal(await page.$(".login-submit"),null,"品牌动画播放过程中不能提前展示登录");
    await page.waitForSelector(".login-submit",{timeout:8000});
    assert.ok(Date.now()-started>=3450,"真实完整0.7s停留与3s翻转保留");
    assert.equal(await page.$("[data-logo-splash]"),null);
    assert.equal(await page.evaluate(()=>sessionStorage.getItem("wb:logo-splash-done")),"1");
    const initial=await jsResources(page);
    assert.ok(!initial.chunks.some(c=>c.name.includes("authenticated-app")));
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForSelector(".login-submit");
    assert.equal(await page.$("[data-logo-splash]"),null);
    assert.deepEqual(errors,[]);
  },{...opts,skipSplash:false,ready:async()=>{}});
});
