import assert from "node:assert/strict";
import { test } from "node:test";
import { appViewReducer, getViewFlags } from "./view-state.ts";

const PAGES = ["projects", "automation", "archive", "extensions", "library"];
const FLAG_OF = {
  projects: "projectListOpen",
  automation: "automationOpen",
  archive: "archiveOpen",
  extensions: "extensionsOpen",
  library: "libraryOpen",
};

function litFlags(view) {
  return Object.entries(getViewFlags(view))
    .filter(([, on]) => on)
    .map(([name]) => name);
}

test("open 从任意页面切到目标页，只会点亮一个页面开关", () => {
  for (const view of PAGES) {
    for (const from of ["chat", ...PAGES]) {
      const next = appViewReducer(from, { type: "open", view });
      assert.equal(next, view);
      assert.deepEqual(litFlags(next), [FLAG_OF[view]]);
    }
  }
});

test("chat 复位所有页面开关，会话页五个开关全为 false", () => {
  for (const from of PAGES) {
    assert.equal(appViewReducer(from, { type: "chat" }), "chat");
  }
  assert.deepEqual(litFlags("chat"), []);
});

test("chatKeepArchive 保留归档页，其余页面回到聊天页", () => {
  assert.equal(appViewReducer("archive", { type: "chatKeepArchive" }), "archive");
  for (const from of ["chat", ...PAGES.filter(view => view !== "archive")]) {
    assert.equal(appViewReducer(from, { type: "chatKeepArchive" }), "chat");
  }
});

test("连续 dispatch 按顺序结算：关归档后再选中任务不会退回归档页", () => {
  const first = appViewReducer("archive", { type: "chat" });
  const second = appViewReducer(first, { type: "chatKeepArchive" });
  assert.equal(second, "chat");
});
