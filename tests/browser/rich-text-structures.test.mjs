import assert from "node:assert/strict";
import {test} from "node:test";
import {sendMessage,waitForIdle,withPage} from "./harness.mjs";
import {setupBrowserFixture} from "./support/browser-fixture.mjs";
import {plainToHtml} from "../../server/chat-text.mjs";
let app,browser;
setupBrowserFixture(f=>({app,browser}=f));

test("服务器真实格式转换后，标题、两类列表、引用、代码、链接及分隔线不丢结构", {timeout:90000},async()=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  const raw='## 小节标题\n\n- **重点**\n  - 子项\n- 第二条\n\n3. 第一步\n4. 第二步\n\n> 有依据的引用\n\n\x60\x60\x60js\nconst s = "<div>**字面**</div>";\n\x60\x60\x60\n\n[资料来源](https://example.test/path)\n\n---\n下一段';
  mock.hold();assert.ok(await sendMessage(page,"检查所有富文本样式"));
  const session=await mock.waitForSession();
  const html=plainToHtml(raw);
  assert.equal(session.beginAnswer(html),true);assert.equal(session.finish(),true);
  await page.waitForFunction(()=>document.querySelector(".acrt")?.textContent.includes("下一段"),{timeout:20000});
  await waitForIdle(page);
  const rendered=await page.evaluate(()=>{const a=document.querySelector(".acrt");return{heading:a.querySelector("h4")?.textContent,ul:a.querySelectorAll("ul li").length,ol:a.querySelectorAll("ol li").length,nested:a.querySelector("ul li ul li")?.textContent,olStart:a.querySelector("ol")?.getAttribute("start"),quote:a.querySelector("blockquote")?.textContent,code:a.querySelector("pre")?.textContent,link:a.querySelector("a")?.getAttribute("href"),hr:!!a.querySelector("hr"),strong:a.querySelector("ul strong")?.textContent}});
  assert.deepEqual({...rendered,code:undefined},{heading:"小节标题",ul:3,ol:2,nested:"子项",olStart:"3",quote:"有依据的引用",code:undefined,link:"https://example.test/path",hr:true,strong:"重点"});
  assert.match(rendered.code,/const s = "<div>\*\*字面\*\*<\/div>";/);
  assert.deepEqual(errors,[]);
 });
});
