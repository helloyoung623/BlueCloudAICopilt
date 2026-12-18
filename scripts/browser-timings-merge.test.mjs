import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { mergeReports, parseJson, parseJunit } from "./browser-timings-merge.mjs";

const SCRIPT = fileURLToPath(new URL("./browser-timings-merge.mjs", import.meta.url));

function nodeJunit({ cases, elapsedMs, failures = 0 }) {
  const rows = cases.map(({ name = "case", seconds, skipped = false }) =>
    `<testcase name="${name}" time="${seconds}" classname="test">${skipped ? "<skipped/>" : ""}</testcase>`).join("\n");
  return `<?xml version="1.0" encoding="utf-8"?>\n<testsuites>\n${rows}\n<!-- tests ${cases.length} -->\n<!-- pass ${cases.length - failures} -->\n<!-- fail ${failures} -->\n<!-- cancelled 0 -->\n<!-- duration_ms ${elapsedMs} -->\n</testsuites>\n`;
}

test("JSON：读取纯测试秒数，或从 file wall time 扣除 before/after", () => {
  assert.deepEqual(parseJson(JSON.stringify({
    timings: {
      "demo-mode.test.mjs": 12,
      next: { file: "/tmp/library.test.mjs", duration_ms: 2500 },
    },
  })), {
    "demo-mode.test.mjs": [12],
    "library.test.mjs": [2.5],
  });
  assert.deepEqual(parseJson(JSON.stringify([
    { file: "wall.test.mjs", wall_ms: 12_000, setup_ms: 3_000, teardown_ms: 1_000 },
  ])), { "wall.test.mjs": [8] });
  assert.throws(() => parseJson('{"../escape.test.mjs":1}'), /无效的浏览器测试文件名/);
  assert.throws(() => parseJson('[{"file":"bad.test.mjs","wall_ms":100,"setup_ms":80,"teardown_ms":30}]'), /小于 setup_ms/);
});

test("JUnit：按单文件报告求 testcase 时间，并排除 before 和 after", () => {
  const path = "/tmp/demo-mode.test.mjs.xml";
  const source = nodeJunit({
    cases: [{ seconds: 1.25 }, { seconds: 2.5 }],
    elapsedMs: 4_200,
  });
  const result = parseJunit(source, {
    reportPath: path,
    metadata: { file: "demo-mode.test.mjs", setup_ms: 500, teardown_ms: 200 },
  });
  assert.deepEqual(result, { "demo-mode.test.mjs": 3.5 });
  assert.throws(() => parseJunit(source, {
    reportPath: path,
    metadata: { file: "other.test.mjs", setup_ms: 0, teardown_ms: 0 },
  }), /与报告 .* 不一致/);
  assert.throws(() => parseJunit(source, { reportPath: path }), /sidecar/);
  assert.throws(() => parseJunit(nodeJunit({ cases: [{ seconds: 1 }], elapsedMs: 500, failures: 1 }), {
    reportPath: path,
    metadata: { file: "demo-mode.test.mjs", setup_ms: 0, teardown_ms: 0 },
  }), /失败/);
  assert.throws(() => parseJunit(source.slice(0, -12), {
    reportPath: path,
    metadata: { file: "demo-mode.test.mjs", setup_ms: 0, teardown_ms: 0 },
  }), /不完整/);
});

test("Node 内置 reporter 端到端：单报告文件可合并，hook wall time 不进纯测试权重", () => {
  const dir = mkdtempSync(join(tmpdir(), "browser-node-junit-e2e-"));
  try {
    const filename = "reporter-fixture.test.mjs";
    const fixture = join(dir, filename);
    const xml = join(dir, `${filename}.xml`);
    const output = join(dir, "timings.json");
    writeFileSync(fixture, `
      import { after, before, test } from "node:test";
      import { performance } from "node:perf_hooks";
      import { mkdirSync, writeFileSync } from "node:fs";
      import { join } from "node:path";
      import { setTimeout as sleep } from "node:timers/promises";
      let setupMs = 0;
      let teardownMs = 0;
      before(async () => { const start = performance.now(); await sleep(400); setupMs = performance.now() - start; });
      after(async () => {
        const start = performance.now(); await sleep(300); teardownMs = performance.now() - start;
        const file = process.argv[1].split(/[\\\\/]/).at(-1);
        writeFileSync(join(${JSON.stringify(dir)}, file + ".timing.json"), JSON.stringify({ file, setup_ms: setupMs, teardown_ms: teardownMs }));
      });
      test("first", async () => { await sleep(120); });
      test("second", async () => { await sleep(100); });
    `);
    const childEnv = { ...process.env };
    delete childEnv.NODE_TEST_CONTEXT;
    const run = spawnSync(process.execPath, [
      "--test", "--test-reporter=junit", "--test-reporter-destination", xml, fixture,
    ], { encoding: "utf8", env: childEnv, timeout: 10_000 });
    assert.equal(run.status, 0, `${run.error ?? ""}\n${run.stderr || run.stdout}`);
    assert.ok(existsSync(xml), `Node reporter 没有生成 XML：${run.stderr || run.stdout}`);
    const source = readFileSync(xml, "utf8");
    assert.match(source, /<testcase/);
    const metadata = JSON.parse(readFileSync(join(dir, `${filename}.timing.json`), "utf8"));
    assert.ok(metadata.setup_ms >= 380);
    assert.ok(metadata.teardown_ms >= 280);
    const caseSeconds = [...source.matchAll(/<testcase\b[^>]*\btime="([\d.]+)"/g)]
      .reduce((sum, match) => sum + Number(match[1]), 0);
    const measured = mergeReports([xml]);
    const testSeconds = measured[filename];
    assert.ok(testSeconds >= 0.2 && testSeconds < 0.5, `纯测试耗时不在预期范围：${testSeconds}`);
    assert.ok(caseSeconds - testSeconds > 0.1, "hook 与 runner 的墙钟不能重复计入测试权重");

    writeFileSync(output, JSON.stringify({ "preserved.test.mjs": 18 }, null, 2));
    const cli = spawnSync(process.execPath, [SCRIPT, xml, "--output", output], { encoding: "utf8" });
    assert.equal(cli.status, 0, cli.stderr);
    assert.deepEqual(JSON.parse(readFileSync(output, "utf8")), {
      "preserved.test.mjs": 18,
      [filename]: testSeconds,
    });

    const original = readFileSync(output, "utf8");
    rmSync(join(dir, `${filename}.timing.json`));
    const incomplete = spawnSync(process.execPath, [SCRIPT, xml, "--output", output], { encoding: "utf8" });
    assert.notEqual(incomplete.status, 0);
    assert.match(incomplete.stderr, /sidecar/);
    assert.equal(readFileSync(output, "utf8"), original, "缺失 sidecar 时不得覆盖已有 timings");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("合并多份 JSON：同一文件取新产物的平均值", () => {
  const dir = mkdtempSync(join(tmpdir(), "browser-timing-merge-"));
  try {
    const one = join(dir, "one.json");
    const two = join(dir, "two.json");
    writeFileSync(one, JSON.stringify({ "demo-mode.test.mjs": 12, "other.test.mjs": 5 }));
    writeFileSync(two, JSON.stringify({ "demo-mode.test.mjs": 18 }));
    assert.deepEqual(mergeReports([one, two]), {
      "demo-mode.test.mjs": 15,
      "other.test.mjs": 5,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("完整目录缺文件时拒绝更新，避免静默丢失旧记录", () => {
  const dir = mkdtempSync(join(tmpdir(), "browser-timing-incomplete-"));
  try {
    const report = join(dir, "only.test.mjs.json");
    writeFileSync(report, JSON.stringify({ "only.test.mjs": 4 }));
    assert.throws(() => mergeReports([report], { expectedFiles: ["only.test.mjs", "missing.test.mjs"] }), /产物不完整/);
    const output = join(dir, "timings.json");
    const existing = '{"demo-mode.test.mjs":19}\n';
    writeFileSync(output, existing);
    const run = (...options) => spawnSync(process.execPath, [SCRIPT, dir, "--output", output, ...options], { encoding: "utf8" });
    const incomplete = run();
    assert.notEqual(incomplete.status, 0);
    assert.match(incomplete.stderr, /产物不完整/);
    assert.equal(readFileSync(output, "utf8"), existing);
    const partial = run("--allow-partial");
    assert.equal(partial.status, 0, partial.stderr);
    assert.deepEqual(JSON.parse(readFileSync(output, "utf8")), { "demo-mode.test.mjs": 19, "only.test.mjs": 4 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
