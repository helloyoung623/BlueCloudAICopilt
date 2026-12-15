import test from "node:test";
import assert from "node:assert/strict";
import { MAX_SOURCE_BADGES, SOURCE_FILE_ICON, SOURCE_PLACEHOLDER_ICON, sourceIconSrc, visibleSources } from "./source-badges-core.ts";

test("文件来源显示文件 icon", () => {
  assert.equal(sourceIconSrc({ title: "季度报告.pdf", kind: "file" }), SOURCE_FILE_ICON);
});

test("网站来源取 url 的站点 favicon", () => {
  const url = "https://www.example.com/news/today?from=chat";
  assert.equal(sourceIconSrc({ title: "今日新闻", url, kind: "web" }), "https://www.example.com/favicon.ico");
});

test("没有 url 或 url 不是 http(s) 时用占位 icon", () => {
  assert.equal(sourceIconSrc({ title: "无链接来源", kind: "web" }), SOURCE_PLACEHOLDER_ICON);
  assert.equal(sourceIconSrc({ title: "非法链接", url: "not a url", kind: "web" }), SOURCE_PLACEHOLDER_ICON);
  assert.equal(sourceIconSrc({ title: "脚本链接", url: "javascript:alert(1)" }), SOURCE_PLACEHOLDER_ICON);
});

test("最多显示 3 个徽标，来源总数仍按实际条数显示", () => {
  const sources = Array.from({ length: 9 }, (_, index) => ({ title: `来源${index}`, kind: "web" }));
  assert.equal(MAX_SOURCE_BADGES, 3);
  assert.deepEqual(visibleSources(sources), sources.slice(0, 3));
  assert.equal(sources.length, 9);
});
