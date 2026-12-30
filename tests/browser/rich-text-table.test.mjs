import assert from "node:assert/strict";
import {test} from "node:test";
import {sendMessage,waitForIdle,withPage} from "./harness.mjs";
import {setupBrowserFixture} from "./support/browser-fixture.mjs";
import {plainToHtml} from "../../server/chat-text.mjs";
let app,browser;
setupBrowserFixture(f=>({app,browser}=f));

test("历史回复的段落表格、未包空行Markdown、流式最终回复均渲染为真正表格", {timeout:90000},async()=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  const rows=["| 功能类别 | Microsoft 365 Copilot | ChatGPT Business | Claude Team |","| --- | --- | --- | --- |","| 文件与知识库访问 | √ | √ | √ |","| 跨应用执行 | √ | √ | √ |","| 任务规划 | √ | √ | √ |","| 权限审批 | √ | √ | √ |","| 自动化 | √ | √ | √ |","| 产物交付 | √ | √ | √ |"];
  const original="<p>以下是功能对比表格：</p>"+rows.map(x=>"<p>"+x+"</p>").join("")+"<p>以下是更详细的信息。</p>";
  mock.hold();assert.ok(await sendMessage(page,"检查旧回复渲染"));
  const session=await mock.waitForSession();
  assert.equal(session.beginAnswer(original),true);assert.equal(session.finish(),true);
  await page.waitForFunction(()=>document.querySelectorAll(".acrt-table tbody td").length===24 && document.querySelector(".acrt")?.textContent.includes("以下是更详细的信息。"),{timeout:20000});
  await waitForIdle(page);
  const info=await page.evaluate(()=>{
   const t=document.querySelector(".acrt-table");return {headers:[...t.querySelectorAll("thead th")].map(e=>e.textContent),rows:[...t.tBodies[0].rows].map(r=>[...r.cells].map(c=>c.textContent)),copy:!!document.querySelector('button[aria-label="复制表格"]'),wrap:getComputedStyle(t.closest(".acrt-table-wrap")).overflowX, margin:getComputedStyle(t.closest(".acrt-table-block")).marginTop,text:document.querySelector(".acrt").textContent}
  });
  assert.deepEqual(info.headers,["功能类别","Microsoft 365 Copilot","ChatGPT Business","Claude Team"]);
  assert.equal(info.rows.length,6);assert.ok(info.rows.every(row=>row.length===4));
  assert.equal(info.copy,true);assert.equal(info.wrap,"auto");assert.equal(info.margin,"16px");
  assert.ok(!info.text.includes("| ---"));
  await page.screenshot({path:"/tmp/bluecloud-render-table-fixed.png"});
  mock.hold();assert.ok(await sendMessage(page,"检查流式表格"));
  const next=await mock.waitForSession();
  const lead="对比：\n| A | B |\n| --- | --- |\n";
  assert.equal(next.beginAnswer(lead),true);
  assert.equal(next.delta("| 1 | 2 |\n| 3 | 4 |"),true);
  assert.equal(next.finish(),true);
  await page.waitForFunction(()=>[...document.querySelectorAll(".acrt-table")].at(-1)?.tBodies[0]?.querySelectorAll("td").length===4 && [...document.querySelectorAll(".acrt-table")].at(-1)?.tBodies[0]?.rows.length===2,{timeout:20000});
  await waitForIdle(page);
  assert.deepEqual(errors,[]);
 });
});

