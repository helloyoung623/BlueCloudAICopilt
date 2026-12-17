import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyFileContents,
  commitFileContents,
  fromStoredProjects,
  loadPendingFileContents,
  toStoredProjects,
  toStoredProjectsWithContent,
} from "./project-file-persistence.ts";

const base = { id: 42, name: "真实项目", instruction: "" };
const fileBase = { owner: "我", createdAt: 1000, status: "enabled" };

/** Node 里没有 IndexedDB：模拟「只能靠内联」的环境，验证兜底与失败上报。 */
function withFileReader(handler) {
  const original = globalThis.FileReader;
  globalThis.FileReader = class {
    readAsDataURL(blob) {
      blob.arrayBuffer().then(buffer => {
        try {
          this.result = handler(blob, buffer);
          this.onload?.();
        } catch (error) {
          this.error = error;
          this.onerror?.();
        }
      }, error => {
        this.error = error;
        this.onerror?.();
      });
    }
  };
  return () => { globalThis.FileReader = original; };
}

test("URL 文件完整往返，不再被整体移除", () => {
  const projects = [{
    ...base,
    files: {
      sources: [{ ...fileBase, id: "s1", name: "合同.pdf", url: "/uploads/a", size: 123 }],
      artifacts: [{ ...fileBase, id: "a1", name: "方案.docx", owner: "任务A", url: "/uploads/b", size: 456 }],
    },
  }];
  const stored = toStoredProjects(projects);
  assert.equal(stored[0].files.sources.length, 1);
  assert.deepEqual(fromStoredProjects(stored), projects);
});

test("演示文件夹的 isFolder、cloudSource、webUrl 与 children 落盘往返不丢失", () => {
  const projects = [{
    ...base,
    files: {
      sources: [{
        ...fileBase,
        id: "source-folder-demo",
        name: "文件夹名称",
        url: "/uploads/folder",
        size: 2048,
        isFolder: true,
        cloudSource: "SharePoint",
        webUrl: "https://contoso.sharepoint.com/sites/demo/folder",
        children: [
          { ...fileBase, id: "child-1", name: "子文件.docx", url: "/uploads/c1", size: 100 },
          { ...fileBase, id: "child-2", name: "子表.xlsx", url: "/uploads/c2", size: 300 },
        ],
      }],
      artifacts: [],
    },
  }];
  const stored = toStoredProjects(projects);
  const storedFolder = stored[0].files.sources[0];
  assert.equal(storedFolder.isFolder, true, "落盘应保留文件夹标记");
  assert.equal(storedFolder.cloudSource, "SharePoint", "落盘应保留云盘来源（跳转提示变量）");
  assert.equal(storedFolder.webUrl, "https://contoso.sharepoint.com/sites/demo/folder", "落盘应保留跳转链接");
  assert.equal(storedFolder.children?.length, 2, "落盘应保留子文件列表");
  assert.deepEqual(fromStoredProjects(stored), projects, "读回后文件夹与子文件应完整还原");
});

test("内容还没提交事务时只写元信息，不冒充「已保存到文件库」", () => {
  const projects = [{
    ...base,
    files: {
      sources: [{ ...fileBase, id: "s1", name: "笔记.txt", blob: new Blob(["hello"], { type: "text/plain" }) }],
      artifacts: [],
    },
  }];
  const uncommitted = toStoredProjects(projects);
  assert.equal(uncommitted[0].files.sources[0].kind, "meta", "没有提交成功就不能声称内容在文件库里");
  // 提交成功（contentSaved）之后，同步落盘才允许直接记内容引用。
  const committed = toStoredProjects([{
    ...base,
    files: {
      sources: [{ ...fileBase, id: "s1", name: "笔记.txt", blob: new Blob(["hello"], { type: "text/plain" }), contentSaved: true }],
      artifacts: [],
    },
  }]);
  assert.equal(committed[0].files.sources[0].kind, "idb");
  const file = fromStoredProjects(committed)[0].files.sources[0];
  assert.equal(file.name, "笔记.txt");
  assert.equal(file.size, 5);
  assert.equal(file.contentPending, true);
  assert.equal(file.contentMissing, undefined, "还没取回来不能判成丢失");
});

test("切模式时的同步落盘不会把已保存的内容降级成纯元信息", () => {
  const previous = toStoredProjects([{
    ...base,
    files: {
      sources: [{ ...fileBase, id: "s1", name: "笔记.txt", blob: new Blob(["hello"], { type: "text/plain" }), contentSaved: true }],
      artifacts: [],
    },
  }]);
  // 切换到别的模式再切回来：内存里只剩元信息（url 为空、没有 blob）。
  const metadataOnly = [{
    ...base,
    files: { sources: [{ ...fileBase, id: "s1", name: "笔记.txt", url: "", size: 5, contentPending: true }], artifacts: [] },
  }];
  const stored = toStoredProjects(metadataOnly, previous);
  assert.equal(stored[0].files.sources[0].kind, "idb", "已有内容引用必须保留");
  assert.equal(stored[0].files.sources[0].size, 5);
});

test("IndexedDB 不可用时小文件退回内联，恢复后能读出原文", async () => {
  const restore = withFileReader((blob, buffer) => `data:${blob.type};base64,${Buffer.from(buffer).toString("base64")}`);
  try {
    const result = await toStoredProjectsWithContent([{
      ...base,
      files: {
        sources: [{ ...fileBase, id: "s1", name: "笔记.txt", blob: new Blob(["hello"], { type: "text/plain" }) }],
        artifacts: [],
      },
    }]);
    assert.deepEqual(result.failures, []);
    assert.equal(result.projects[0].files.sources[0].kind, "data");
    const file = fromStoredProjects(result.projects)[0].files.sources[0];
    assert.equal(file.contentMissing, undefined);
    assert.equal(await file.blob.text(), "hello");
  } finally {
    restore();
  }
});

test("超过内联上限且存不进 IndexedDB 时如实上报失败，不谎报已保存", async () => {
  const big = new Uint8Array(600 * 1024).fill(7);
  const result = await toStoredProjectsWithContent([{
    ...base,
    files: {
      sources: [{ ...fileBase, id: "big", name: "大文件.bin", blob: new Blob([big]) }],
      artifacts: [],
    },
  }]);
  assert.deepEqual(result.failures, ["大文件.bin"]);
  assert.equal(result.projects[0].files.sources[0].kind, "meta");
});

test("这次写失败时沿用上一次已存的内容，不会把旧内容也弄丢", async () => {
  const previous = [{ id: "idb-1", kind: "idb", mime: "application/pdf", ...fileBase, name: "大文件.pdf", size: 700 * 1024 }];
  const big = new Blob([new Uint8Array(700 * 1024)]);
  const result = await toStoredProjectsWithContent([{
    ...base,
    files: { sources: [{ ...fileBase, id: "idb-1", name: "大文件.pdf", blob: big }], artifacts: [] },
  }], [{ ...base, files: { sources: previous, artifacts: [] } }]);
  assert.equal(result.projects[0].files.sources[0].kind, "idb");
  assert.equal(result.projects[0].files.sources[0].mime, "application/pdf");
});

test("没有待回填的文件时不产生多余读取，缺失内容能被标记出来", async () => {
  const done = [{ ...base, files: { sources: [{ ...fileBase, id: "s1", name: "a", url: "/a", size: 1 }], artifacts: [] } }];
  const empty = await loadPendingFileContents(done);
  assert.equal(empty.loaded.size, 0);
  assert.deepEqual(empty.missing, []);

  const pending = [{ ...base, files: { sources: [{ ...fileBase, id: "p1", name: "b", url: "", size: 2, contentPending: true }], artifacts: [] } }];
  const result = await loadPendingFileContents(pending);
  assert.equal(result.loaded.size, 0, "Node 没有 IndexedDB，读不到内容");
  assert.deepEqual(result.missing, ["p1"], "读不到要如实报缺失");
});

test("旧格式与无文件项目原样通过，不引入假文件", () => {
  const legacy = [{ ...base, files: { sources: [{ ...fileBase, id: "old", name: "老文件", url: "/old", size: 3 }], artifacts: [] } }];
  assert.deepEqual(fromStoredProjects(legacy), legacy);
  const noFiles = [{ ...base }];
  assert.deepEqual(fromStoredProjects(noFiles), noFiles);
  assert.deepEqual(toStoredProjects(noFiles), [{ ...base }]);
});

// ── 提交闸门：只有事务提交成功才算保存 ─────────────────────────────────────
test("commitFileContents：提交不成功的大文件如实报失败，不进入来源", async () => {
  // Node 里没有 IndexedDB → putFileContent 必然返回 false（等价于事务没提交）。
  const big = { ...fileBase, id: "big-1", name: "大文件.pdf", blob: new Blob([new Uint8Array(600 * 1024)]) };
  const result = await commitFileContents([big]);
  assert.deepEqual(result.failures, ["大文件.pdf"]);
  assert.deepEqual(result.saved, []);
});

test("commitFileContents：小文件写不进文件库时必须真正读出内联内容才算成功", async () => {
  const restore = withFileReader((blob, buffer) => `data:${blob.type};base64,${Buffer.from(buffer).toString("base64")}`);
  try {
    const small = { ...fileBase, id: "small-1", name: "笔记.txt", blob: new Blob(["hello"], { type: "text/plain" }) };
    const result = await commitFileContents([small]);
    assert.deepEqual(result.failures, []);
    assert.equal(result.saved.length, 1);
    assert.equal(result.saved[0].contentSaved, undefined, "没进文件库就不能打上已提交标记");
    // 关键：内容必须在提交闸门里就真正读成内联 data URL，上层才能同步落盘、立即刷新可读。
    assert.match(result.saved[0].inlineDataUrl, /^data:text\/plain;base64,/, "必须带上读出的内联内容");
    const stored = toStoredProjects([{ ...base, files: { sources: result.saved, artifacts: [] } }]);
    assert.equal(stored[0].files.sources[0].kind, "data", "同步落盘就要写真实内容，不能是 meta");
    assert.equal(stored[0].files.sources[0].dataUrl, result.saved[0].inlineDataUrl);
  } finally {
    restore();
  }
});

test("commitFileContents：小文件既写不进文件库、内联也读失败时如实报失败", async () => {
  const restore = withFileReader(() => { throw new Error("读取失败"); });
  try {
    const small = { ...fileBase, id: "small-2", name: "坏文件.txt", blob: new Blob(["hello"], { type: "text/plain" }) };
    const result = await commitFileContents([small]);
    // Node 无 IndexedDB → put 失败；内联读取也抛错 → 两个兜底都没了，必须失败。
    assert.deepEqual(result.failures, ["坏文件.txt"]);
    assert.deepEqual(result.saved, []);
  } finally {
    restore();
  }
});

test("commitFileContents：URL 文件不是从本地写的，直接放行", async () => {
  const remote = { ...fileBase, id: "url-1", name: "云文件.docx", url: "/uploads/a.docx", size: 10 };
  const result = await commitFileContents([remote]);
  assert.deepEqual(result.failures, []);
  assert.equal(result.saved.length, 1);
});

// ── 异步回填不得覆盖期间的并发修改 ────────────────────────────────────────
const pendingFile = (patch = {}) => ({
  ...fileBase,
  id: "s1",
  name: "原始名字.txt",
  url: "",
  size: 5,
  contentPending: true,
  ...patch,
});

test("回填只补内容：期间改过的名字 / 状态不被覆盖", async () => {
  const current = [{
    ...base,
    files: { sources: [pendingFile({ name: "用户改过的名字.txt", status: "disabled", owner: "张三" })], artifacts: [] },
  }];
  const merged = applyFileContents(current, new Map([["s1", new Blob(["hello"], { type: "text/plain" })]]));
  const file = merged[0].files.sources[0];
  assert.equal(file.name, "用户改过的名字.txt", "回填不能把名字改回取回时的旧值");
  assert.equal(file.status, "disabled", "回填不能把停用状态改回已启用");
  assert.equal(file.owner, "张三");
  assert.equal(file.contentPending, undefined, "内容到位后不能再标待回填");
  assert.equal(file.contentMissing, undefined);
  assert.equal(file.size, 5);
  assert.equal(await file.blob.text(), "hello");
});

test("回填不会复活已被删除的文件，也不会顶掉期间重新上传的内容", async () => {
  const withoutDeleted = [{ ...base, files: { sources: [], artifacts: [] } }];
  const deleted = applyFileContents(withoutDeleted, new Map([["s1", new Blob(["old"])]]));
  assert.equal(deleted[0].files.sources.length, 0, "用户已删除的文件不能因回填复活");

  const replaced = [{
    ...base,
    files: { sources: [{ ...fileBase, id: "s1", name: "重新上传.txt", blob: new Blob(["new"]), contentSaved: true }], artifacts: [] },
  }];
  const kept = applyFileContents(replaced, new Map([["s1", new Blob(["old"])]]));
  assert.equal(await kept[0].files.sources[0].blob.text(), "new", "期间重新上传的内容优先");
  assert.equal(kept[0].files.sources[0].name, "重新上传.txt");
});

test("回填后同步落盘仍保留内容引用（不会退回纯元信息）", () => {
  const current = [{ ...base, files: { sources: [pendingFile()], artifacts: [] } }];
  const merged = applyFileContents(current, new Map([["s1", new Blob(["hello"], { type: "text/plain" })]]));
  const stored = toStoredProjects(merged, toStoredProjects(current));
  assert.equal(stored[0].files.sources[0].kind, "idb", "回填到的内容必须能继续以引用形式落盘");
});
