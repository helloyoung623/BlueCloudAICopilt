import assert from "node:assert/strict";
import { test } from "node:test";
import { markdownToHtml } from "./markdown-to-html.ts";

// 列表必须真正变成 <ul>/<ol>/<li>，而不是 <p> 里带「- 」「1. 」的纯文本。
// 之前段落终止正则末尾误加了 $，带正文的列表行被吞进 <p>，界面上就没有圆点/序号样式。

test("小节标题后的无序列表渲染成 ul/li，不再留文本 - 号", () => {
  const html = markdownToHtml("## 本周经营复盘\n\n**关键数据**\n- 周活跃用户 1.24 万，环比 +6.8%\n- 交付准时率 92%，环比 -2pct\n");
  assert.match(html, /<h4>本周经营复盘<\/h4>/);
  assert.match(html, /<p><strong>关键数据<\/strong><\/p>/);
  assert.match(html, /<ul><li>周活跃用户 1\.24 万，环比 \+6\.8%<\/li><li>交付准时率 92%，环比 -2pct<\/li><\/ul>/);
  assert.ok(!html.includes("<br>- "), "正文里不应再留 `- ` 文本");
});

test("有序列表渲染成 ol/li，不再留文本 1. 号", () => {
  const html = markdownToHtml("**下周动作**\n1. 拆分测试环境、压测错峰排期\n2. 复核低价套餐毛利\n");
  assert.match(html, /<ol><li>拆分测试环境、压测错峰排期<\/li><li>复核低价套餐毛利<\/li><\/ol>/);
  assert.ok(!html.includes("<br>1. "), "正文里不应再留 `1. ` 文本");
});

test("周报里标题 + 无序 + 有序混排，各自成列表", () => {
  const html = markdownToHtml(
    "## 本周经营复盘\n\n**关键数据**\n- 周活跃用户 1.24 万\n\n**下周动作**\n1. 环境隔离\n2. 毛利复核",
  );
  assert.equal((html.match(/<ul>/g) ?? []).length, 1);
  assert.equal((html.match(/<ol>/g) ?? []).length, 1);
  assert.ok(!/<p>[^<]*<br>[-*+]\s/.test(html), "没有列表行被吞进段落");
});

test("真正的分隔线仍是 hr，不会被误判成列表", () => {
  const html = markdownToHtml("上一段\n\n---\n\n下一段");
  assert.match(html, /<hr>/);
  assert.ok(!html.includes("<ul>"));
});

test("列表项里的行内样式仍然生效", () => {
  const html = markdownToHtml("- **周活跃** 1.24 万\n- `代码`\n");
  assert.match(html, /<li><strong>周活跃<\/strong> 1\.24 万<\/li>/);
  assert.match(html, /<li><code>代码<\/code><\/li>/);
});

test("普通句子里的 1. 不会误转成列表", () => {
  const html = markdownToHtml("本次环比提升 1. 2 个百分点，属于正常波动。");
  assert.match(html, /<p>/);
  assert.ok(!html.includes("<ol>"), "句子中间的 1. 不是列表标记");
});

test("多列 Markdown 表格渲染成 table，分隔行每一列都能识别", () => {
  const html = markdownToHtml(
    "当然可以。以下是按重庆四季气候特点整理成表格的格式：\n\n" +
      "| 季节 | 气温 | 降水 | 特点 |\n" +
      "| --- | --- | --- | --- |\n" +
      "| 夏季 | 35℃以上 | 集中 | 炎热潮湿，暴雨和雷阵雨频繁 |\n" +
      "| 冬季 | 0℃-15℃ | 少 | 温和少雨，春末秋初多雾 |\n",
  );
  assert.match(html, /<p>当然可以。以下是按重庆四季气候特点整理成表格的格式：<\/p>/);
  assert.match(html, /<table><thead><tr><th>季节<\/th><th>气温<\/th><th>降水<\/th><th>特点<\/th><\/tr><\/thead>/);
  assert.match(html, /<tbody><tr><td>夏季<\/td><td>35℃以上<\/td><td>集中<\/td><td>炎热潮湿，暴雨和雷阵雨频繁<\/td><\/tr>/);
  assert.ok(!html.includes("| ---"), "分隔行不应残留成正文");
  assert.ok(!/<p>[^<]*\| 季节 \|/.test(html), "表头行不应退化成纯文本");
});

test("表格紧随引导语、行间空行、转义竖线和代码竖线都保留", () => {
  const src = "以下是对比表：\n| 功能类别 | A | B |\n\n| --- | --- | ---: |\n\n| 功能 | A\\|B | `foo|bar` |\n\n备注：普通 A | B 不是表格";
  const html=markdownToHtml(src);
  assert.match(html,/<p>以下是对比表：<\/p><table>/);
  assert.match(html,/<td>A\|B<\/td><td data-align="right"><code>foo\|bar<\/code><\/td>/);
  assert.match(html,/<p>备注：普通 A \| B 不是表格<\/p>/);
  assert.ok(!html.includes("| ---"));
});

test("错误分隔符或不同列数不转成表格、不丢字",()=>{
  const raw="A | B | C\n--- | ---\n保留内容 | 1 | 2";
  assert.ok(!markdownToHtml(raw).includes("<table>"));
  assert.match(markdownToHtml(raw),/保留内容/);
});

test("代码围栏内的HTML、星号、竖线按字面显示，紧接标题与引用",()=>{
  const src='\x60\x60\x60js\nconst s = "<div>**字面内容**</div>";\n\x60\x60\x60\n## 小节\n> 引用文字';
  const html=markdownToHtml(src);
  assert.match(html,/<pre><code class="language-js">const s = &quot;&lt;div&gt;\*\*字面内容\*\*&lt;\/div&gt;&quot;;<\/code><\/pre>/);
  assert.match(html,/<h4>小节<\/h4><blockquote><p>引用文字<\/p><\/blockquote>/);
  assert.match(markdownToHtml("`**a**` **b** *c* ~~d~~ [链接](https://example.test/)"),/<code>\*\*a\*\*<\/code> <strong>b<\/strong> <em>c<\/em> <del>d<\/del> <a href="https:\/\/example.test\/">链接<\/a>/);
});

test("未完成的空项目符号不会卡住主循环",()=>{
  assert.match(markdownToHtml("- "),/<p>- <\/p>/);
  assert.match(markdownToHtml("1. "),/<p>1\. <\/p>/);
});

test("服务端与浏览器复用表格、列表、代码和引用规范化",async()=>{
  const {plainToHtml}=await import("../../../server/chat-text.mjs");
  const raw="对比：\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n1. 第一步\n2. 第二步\n\n> 内容";
  const html=plainToHtml(raw);
  assert.match(html,/<table>/);assert.match(html,/<ol>/);assert.match(html,/<blockquote>/);
  const source='\x60\x60\x60js\nconst a="<div>内容</div>";\n\x60\x60\x60';
  assert.match(plainToHtml(source),/<pre><code class="language-js">.*&lt;div&gt;/);
  const rawHtml='<p>介绍</p><table><thead><tr><th>ID</th></tr></thead></table>';
  assert.equal(plainToHtml(rawHtml),rawHtml);
});

test("嵌套列表保留父子关系，有序列表保留实际起始序号",()=>{
 const html=markdownToHtml("- 首项\n  - 子项\n  - 另一子项\n- 第二项\n\n3. 第三步\n4. 第四步");
 assert.match(html,/<ul><li>首项<ul><li>子项<\/li><li>另一子项<\/li><\/ul><\/li><li>第二项<\/li><\/ul>/);
 assert.match(html,/<ol start="3"><li>第三步<\/li><li>第四步<\/li><\/ol>/);
});

test("粗斜体、下划线强调与混合嵌套标记得到真实行内元素",()=>{
  const html=markdownToHtml("__粗体__、_斜体_、***粗斜体***、**粗 *斜***、*斜 **粗***");
  assert.equal(html,"<p><strong>粗体</strong>、<em>斜体</em>、<strong><em>粗斜体</em></strong>、<strong>粗 <em>斜</em></strong>、<em>斜 <strong>粗</strong></em></p>");
  assert.equal(markdownToHtml("field_name_id；2*3=6；3*4=12"),"<p>field_name_id；2*3=6；3*4=12</p>");
  assert.match(markdownToHtml("\\*字面\\*；\x60__代码__\x60"),/<span data-acrt-literal="">\*<\/span>字面<span data-acrt-literal="">\*<\/span>；<code>__代码__<\/code>/);
});

test("单列表、显式简短表格行和周报模板省略号保留原意，不生成虚构单元格内容",()=>{
  assert.match(markdownToHtml("| 标题 |\n| --- |\n| 实际文字 |"),/<th>标题<\/th>.*<td>实际文字<\/td>/);
  const html=markdownToHtml("| 日期 | 项目 | 工作 |\n| --- | --- | --- |\n| ... | ... | ... |\n| ... |\n\n备注：A | B | C");
  assert.match(html,/<tr><td>\.\.\.<\/td><td>\.\.\.<\/td><td>\.\.\.<\/td><\/tr><tr><td>\.\.\.<\/td><td><\/td><td><\/td><\/tr>/);
  assert.match(html,/<\/table><p>备注：A \| B \| C<\/p>/);
});

test("波浪线围栏内容不被再次格式化，段落分隔的历史列表保持序号",()=>{
  assert.match(markdownToHtml("~~~js\nconst a = '__文字__';\n~~~\n\n3. 第一项\n\n4. 第二项"),/<pre><code class="language-js">const a = '__文字__';<\/code><\/pre><ol start="3"><li>第一项<\/li><li>第二项<\/li><\/ol>/);
});

test("行内反引号里的 HTML 是代码，不应被服务器误当成真实 HTML",async()=>{
 const {plainToHtml}=await import("../../../server/chat-text.mjs");
 assert.equal(plainToHtml('选择 \x60<div>\x60 或 \x60<a href="sample">\x60'),'<p>选择 <code>&lt;div&gt;</code> 或 <code>&lt;a href=&quot;sample&quot;&gt;</code></p>');
});

test("历史 HTML 段落包住的代码围栏不应被行内代码保护器错误吞并",async()=>{
 const {mapInlineCode}=await import("./markdown-to-html.mjs");
 const src="<p>\x60\x60\x60js</p><p>const a = 'x';</p><p>\x60\x60\x60</p>";
 assert.equal(mapInlineCode(src,()=>"replaced"),src);
});

test("中文紧贴井号标题、Setext标题、中文编号、项目符号和带勾选状态的清单",async()=>{
 const {plainToHtml}=await import("../../../server/chat-text.mjs");
 const raw="###工作计划\n概要\n===\n1、第一项\n2、第二项\n• 补充内容\n- [x] 已完成\n- [ ] 待处理";
 const html=plainToHtml(raw);
 assert.match(html,/<h5>工作计划<\/h5><h3>概要<\/h3>/);
 assert.match(html,/<ol><li>第一项<\/li><li>第二项<\/li><\/ol>/);
 assert.match(html,/<li>补充内容<\/li><li data-task="done">已完成<\/li><li data-task="pending">待处理<\/li>/);
});
test("嵌套引用支持列表，链接带括号及标题不漏出符号",async()=>{
 const {plainToHtml}=await import("../../../server/chat-text.mjs");
 const html=plainToHtml('> **标题**\n> - 内容\n> - 详细\n\n[资料](https://example.test/wiki/A_(B))\n[链接](https://example.test/a "说明")');
 assert.match(html,/<blockquote><p><strong>标题<\/strong><\/p><ul><li>内容<\/li><li>详细<\/li><\/ul><\/blockquote>/);
 assert.match(html,/<a href="https:\/\/example.test\/wiki\/A_\(B\)">资料<\/a>/);
 assert.match(html,/<a href="https:\/\/example.test\/a">链接<\/a>/);
});
