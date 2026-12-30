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

test("真实 HTML 与 Markdown 混排能恢复多种结构，保留字面转义和已有代码", {timeout:90000},async()=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  const raw='<div><p>导语<br>## 混排标题<br>正文 **粗体** 和 _斜体_ 与 ***粗斜体***</p><p>3. 第三项</p><p>4. 第四项</p><p>&gt; 引用内容</p><p>~~~js</p><p>const value = "__字面__";</p><p>~~~</p></div><p>保留 <code>**代码**</code> 和 \\*转义\\*，以及 __补充__、`<div>`。</p><table><thead><tr><th>字段</th></tr></thead><tbody><tr><td>**值**</td></tr></tbody></table><p>结束</p>';
  mock.hold();assert.ok(await sendMessage(page,"检查混排格式"));
  const session=await mock.waitForSession();
  assert.equal(session.beginAnswer(raw),true);assert.equal(session.finish(),true);
  await page.waitForFunction(()=>document.querySelector(".acrt")?.textContent.includes("结束"),{timeout:20000});
  await waitForIdle(page);
  const rendered=await page.evaluate(()=>{const a=document.querySelector(".acrt"),ol=a.querySelector("ol"),li=ol?.querySelector("li");return{
    title:a.querySelector("h4")?.textContent, strong:[...a.querySelectorAll("strong")].map(x=>x.textContent), em:[...a.querySelectorAll("em")].map(x=>x.textContent),olStart:ol?.getAttribute("start"),counterReset:ol&&getComputedStyle(ol).counterReset,items:[...ol?.querySelectorAll("li")??[]].map(x=>x.textContent),quote:a.querySelector("blockquote")?.textContent,pre:a.querySelector("pre")?.textContent,inlineCode:[...a.querySelectorAll(".acrt-inline-code")].map(x=>x.textContent),table:a.querySelector("td")?.textContent,text:a.textContent
  }});
  assert.equal(rendered.title,"混排标题");
  assert.ok(rendered.strong.includes("粗体")&&rendered.strong.includes("粗斜体")&&rendered.strong.includes("补充")&&rendered.strong.includes("值"));
  assert.ok(rendered.em.includes("斜体")&&rendered.em.includes("粗斜体"));
  assert.equal(rendered.olStart,"3");assert.equal(rendered.counterReset,"acrt1 2"); assert.deepEqual(rendered.items,["第三项","第四项"]);
  assert.equal(rendered.quote,"引用内容"); assert.equal(rendered.pre,'const value = "__字面__";');
  assert.deepEqual(rendered.inlineCode,["**代码**","<div>"]);assert.equal(rendered.table,"值");
  assert.ok(rendered.text.includes("*转义*"),rendered.text);
  assert.ok(!rendered.text.includes("**粗体**")&&!rendered.text.includes("## 混排标题")&&!rendered.text.includes("~~~js"),rendered.text);
  assert.deepEqual(errors,[]);
 });
});

test("真实聊天恢复中文标题、任务清单、中文序号、引用内列表、括号链接", {timeout:90000},async()=>{
 await withPage(browser,app,async({page,mock,errors})=>{
  const raw='<p>###工作计划</p><p>概要</p><p>===</p><p>1、第一项</p><p>2、第二项</p><p>- [x] 已完成</p><p>- [ ] 待处理</p><p>&gt; **引用标题**<br>&gt; - 引用列表</p><p>[资料](https://example.test/wiki/A_(B))</p><p>结束</p>';
  mock.hold();assert.ok(await sendMessage(page,"检查中文写法"));
  const session=await mock.waitForSession();
  assert.equal(session.beginAnswer(raw),true);assert.equal(session.finish(),true);
  await page.waitForFunction(()=>document.querySelector(".acrt")?.textContent.includes("结束"),{timeout:20000});
  await waitForIdle(page);
  const inspect=()=>page.evaluate(()=>{const a=document.querySelector(".acrt");return{
    headings:[...a.querySelectorAll("h3,h5")].map(x=>x.textContent),ol:[...a.querySelectorAll("ol li")].map(x=>x.textContent),
    tasks:[...a.querySelectorAll("[data-task]")].map(x=>[x.dataset.task,x.textContent,getComputedStyle(x,"::before").content]),
    quote:a.querySelector("blockquote ul li")?.textContent,link:a.querySelector("a")?.getAttribute("href"),text:a.textContent
  }});
  const rendered=await inspect();
  assert.deepEqual(rendered.headings,["工作计划","概要"]);
  assert.deepEqual(rendered.ol,["第一项","第二项"]);
  assert.deepEqual(rendered.tasks.map(x=>x.slice(0,2)),[["done","已完成"],["pending","待处理"]]);
  assert.ok(rendered.tasks.every(x=>x[2]!=="none"));
  assert.equal(rendered.quote,"引用列表");assert.equal(rendered.link,"https://example.test/wiki/A_(B)");
  assert.ok(!/###|\[x\]|\[ \]|===/.test(rendered.text),rendered.text);
  assert.deepEqual(errors,[]);
 });
});
