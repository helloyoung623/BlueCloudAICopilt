import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_TEXTAREA, cloudTestToken, clickSidebarTask, sendMessage, sleep, waitForIdle, waitForPause, waitForText, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app, browser;
setupBrowserFixture(fixture => { ({ app, browser } = fixture); });

test("长对话：40轮历史正文只在首次挂载解析，10个新回复分片不重解析旧消息", { timeout: 40000 }, async () => {
  await withPage(browser, app, async ({ page, mock, errors }) => {
    const owner = "eeeeeeee-eeee-4eee-aeee-eeeeeeeeeeee";
    const title = "长会话性能真实回归";
    const marker = "旧正文审计MARK";
    const messages = Array.from({length:40}, (_,i) => [
      {role:"user", text:"历史问题"+i},
      {role:"ai", text:`<p>${marker}${i}，旧回复保持原样。</p>`, plainText:`${marker}${i}，旧回复保持原样。`, instant:true},
    ]).flat();
    mock.cloudRows.set(owner, {revision:1, conversations:[{id:123,title,messages}]});
    await page.evaluateOnNewDocument(marker => {
      const parse = DOMParser.prototype.parseFromString;
      window.__auditParses = { historic:0, total:0 };
      DOMParser.prototype.parseFromString = function(input, type) {
        window.__auditParses.total++;
        if (typeof input === "string" && input.includes(marker)) window.__auditParses.historic++;
        return parse.call(this,input,type);
      };
    }, marker);
    await page.evaluate(({owner,token})=>{
      localStorage.clear();
      localStorage.setItem("wb:login-session","google:"+owner);
      localStorage.setItem("wb:demo-mode","off");
      localStorage.setItem("wb:model-access",JSON.stringify({token,expiresAt:Date.now()+3600000}));
    },{owner,token:cloudTestToken(owner)});
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForSelector(CHAT_TEXTAREA,{timeout:15000});
    await clickSidebarTask(page,title);
    await page.waitForFunction(()=>document.querySelectorAll("[data-message-index]").length===80);
    assert.ok((await page.evaluate(()=>window.__auditParses.historic))>=40,"历史正文必须真实解析并渲染");
    await waitForText(page,marker+"39");
    mock.hold({summary:"普通阶段",title:"处理问题"});
    assert.ok(await sendMessage(page,"新的普通问题"));
    const session=await mock.waitForSession();
    await waitForPause(page);
    session.beginAnswer("<p>");
    await sleep(300);
    await page.evaluate(()=>{window.__auditParses={historic:0,total:0};});
    for(let i=0;i<10;i++){
      assert.equal(session.delta("新正文"+i+" "),true);
      await sleep(180);
    }
    const counts=await page.evaluate(()=>({...window.__auditParses}));
    session.delta("</p>");
    session.write("event: answer.end\ndata: {}\n\n");
    session.finish();
    await waitForIdle(page);
    await waitForText(page,"新正文9");
    const visible=await page.evaluate(marker=>({old:[...document.querySelectorAll("[data-message-index]")].filter(el=>el.textContent.includes(marker)).length,rows:document.querySelectorAll("[data-message-index]").length}),marker);
    console.log("long-history-render",JSON.stringify({oldRows:80,deltas:10,...counts,...visible}));
    assert.equal(visible.old,40);
    assert.equal(visible.rows,82);
    assert.ok(counts.total>0,"新正文必须真的解析而非跳过整个渲染");
    assert.equal(counts.historic,0,"新回复正文更新不得重复解析40条历史答复");
    assert.deepEqual(errors,[]);
  },{isolated:true,skipSplash:true,login:false,modelAutostart:false,ready:async()=>{}});
});
