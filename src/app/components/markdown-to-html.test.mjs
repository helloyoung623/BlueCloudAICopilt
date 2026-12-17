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
