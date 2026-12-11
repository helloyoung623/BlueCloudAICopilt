// 共享构建缓存的回归测试。
//
// 这些测试全部在临时目录里用「假构建」跑，不调用 vite、不启动浏览器，
// 所以能进 pnpm test；真构建只在 tests/browser 的浏览器回归里发生。
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  BUILD_COMPLETE,
  BUILD_ENV_VARS,
  BUILD_INPUTS,
  buildStamp,
  ensureBuild,
  hashInputs,
  withBuildLock,
} from "../tests/browser/support/build-cache.mjs";

const INPUTS = ["src", "index.html", "package.json"];

const git = (cwd, ...args) =>
  spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });

const initRepo = () => {
  const repo = mkdtempSync(join(tmpdir(), "build-cache-"));
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "src", "main.js"), "console.log(1)\n");
  writeFileSync(join(repo, "index.html"), "<div>1</div>\n");
  writeFileSync(join(repo, "package.json"), "{}\n");
  git(repo, "init", "-q");
  git(repo, "-c", "user.email=t@example.com", "-c", "user.name=tester", "add", "-A");
  git(repo, "-c", "user.email=t@example.com", "-c", "user.name=tester", "commit", "-q", "-m", "init");
  return repo;
};

const stamp = (repo, extra = {}) => buildStamp({ repoRoot: repo, inputs: INPUTS, ...extra });

const withRepo = (fn) => {
  const repo = initRepo();
  try {
    return fn(repo);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
};

test("构建输入哈希：同一份输入稳定，改动就变", () => {
  withRepo((repo) => {
    const first = hashInputs(repo, INPUTS);
    assert.equal(hashInputs(repo, INPUTS), first, "同一份输入必须得到同一个哈希");

    // 已跟踪文件、「已改未提交」文件、未跟踪新文件，三种都要改变哈希。
    writeFileSync(join(repo, "index.html"), "<div>2</div>\n");
    const modified = hashInputs(repo, INPUTS);
    assert.notEqual(modified, first, "改了已跟踪文件必须变");

    writeFileSync(join(repo, "src", "extra.js"), "export const a = 1;\n");
    const added = hashInputs(repo, INPUTS);
    assert.notEqual(added, modified, "未跟踪的新文件必须变（以前会漏）");

    writeFileSync(join(repo, "src", "extra.js"), "export const a = 2;\n");
    const edited = hashInputs(repo, INPUTS);
    assert.notEqual(edited, added, "未跟踪文件改了内容也必须变（以前只比路径会漏）");

    rmSync(join(repo, "src", "extra.js"));
    writeFileSync(join(repo, "index.html"), "<div>1</div>\n");
    assert.equal(hashInputs(repo, INPUTS), first, "恢复原状应回到原哈希");
  });
});

test("构建输入哈希：删掉输入里的文件也会变", () => {
  withRepo((repo) => {
    const before = hashInputs(repo, INPUTS);
    rmSync(join(repo, "src", "main.js"));
    assert.notEqual(hashInputs(repo, INPUTS), before, "缺文件不能和原状态同哈希");
  });
});

test("产物戳：configPath 与 kind 参与计算，换配置就是另一份产物", () => {
  withRepo((repo) => {
    const base = stamp(repo);
    assert.equal(stamp(repo), base, "同一配置必须稳定");

    const otherConfig = stamp(repo, { configPath: "vite.config.ts" });
    assert.notEqual(otherConfig, base, "不同 configPath 不能复用同一目录");

    const probe = stamp(repo, { kind: "probe" });
    assert.notEqual(probe, base, "探针构建不能覆盖应用构建");
    assert.notEqual(probe, otherConfig, "探针 + 另一份配置也应是独立目录");
  });
});

test("产物戳：未提交改动、未跟踪文件都会让戳失效（不会静默用旧产物）", () => {
  withRepo((repo) => {
    const committed = stamp(repo);
    writeFileSync(join(repo, "src", "new-feature.js"), "export const x = 1;\n");
    assert.notEqual(stamp(repo), committed, "未跟踪文件必须让戳失效");

    writeFileSync(join(repo, "src", "main.js"), "console.log(2)\n");
    const dirty = stamp(repo);
    assert.notEqual(dirty, committed, "已改未提交必须让戳失效");

    rmSync(join(repo, "src", "new-feature.js"));
    writeFileSync(join(repo, "src", "main.js"), "console.log(1)\n");
    assert.equal(stamp(repo), committed, "改回原样（含删掉未跟踪文件）应回到原戳");
  });
});

test("产物戳：PostCSS 配置内容参与计算（改了 plugin 就换产物）", () => {
  withRepo((repo) => {
    const postcss = join(repo, "postcss.config.mjs");
    // 用真实的 BUILD_INPUTS 目录清单（而不是本文件的精简 INPUTS），验证 postcss 确实被计入。
    const fullStamp = () => buildStamp({ repoRoot: repo });
    const without = fullStamp();
    writeFileSync(postcss, "export default {}\n");
    const withEmpty = fullStamp();
    assert.notEqual(withEmpty, without, "加了 PostCSS 配置后产物戳要变");

    writeFileSync(postcss, "export default { plugins: [somePlugin()] }\n");
    assert.notEqual(fullStamp(), withEmpty, "PostCSS 配置内容变了产物戳必须变");
  });
});

test("BUILD_INPUTS 包含 PostCSS 配置与自定义 configPath 之外的构建输入", () => {
  assert.ok(
    BUILD_INPUTS.some((input) => input.startsWith("postcss.config.")),
    "PostCSS 配置必须列入 BUILD_INPUTS",
  );
});

test("产物戳：自定义 configPath 的文件内容参与计算", () => {
  withRepo((repo) => {
    const custom = "vite.custom.config.ts";
    writeFileSync(join(repo, custom), "export default { base: '/a/' }\n");
    const first = stamp(repo, { configPath: custom });
    assert.equal(stamp(repo, { configPath: custom }), first, "同一份自定义配置必须稳定");

    writeFileSync(join(repo, custom), "export default { base: '/b/' }\n");
    assert.notEqual(stamp(repo, { configPath: custom }), first, "自定义配置内容变了必须换产物");

    rmSync(join(repo, custom));
    assert.notEqual(stamp(repo, { configPath: custom }), first, "自定义配置被删也必须换产物");
  });
});

test("产物戳：会改变产物内容的环境变量参与计算", () => {
  withRepo((repo) => {
    const before = process.env.FIGMA_PUBLIC_URL;
    try {
      delete process.env.FIGMA_PUBLIC_URL;
      const unset = stamp(repo);
      process.env.FIGMA_PUBLIC_URL = "https://cdn.example.com";
      const set = stamp(repo);
      assert.notEqual(set, unset, "FIGMA_PUBLIC_URL 从无到有必须换产物");
      process.env.FIGMA_PUBLIC_URL = "https://other.example.com";
      assert.notEqual(stamp(repo), set, "FIGMA_PUBLIC_URL 的值变了必须换产物");
    } finally {
      if (before === undefined) delete process.env.FIGMA_PUBLIC_URL;
      else process.env.FIGMA_PUBLIC_URL = before;
    }
  });
});

test("BUILD_ENV_VARS 只列会影响产物内容的变量", () => {
  // 这里用「未设置」快照回归：不在列表里的变量即使变了也不该影响产物戳。
  assert.deepEqual(BUILD_ENV_VARS, ["FIGMA_PUBLIC_URL"], "构建相关环境变量清单被误改");
});

const fakeBuild = (log) => (dir) => {
  log?.push(dir);
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(dir, "index.html"), "<div>built</div>\n");
  writeFileSync(join(dir, "assets", "app.js"), "console.log('built')\n");
};

test("ensureBuild：同一戳只构建一次，产物目录带完成标记", () => {
  withRepo((repo) => {
    const root = join(repo, "cache");
    const calls = [];
    const first = ensureBuild({ root, stamp: stamp(repo), build: fakeBuild(calls) });
    const second = ensureBuild({ root, stamp: stamp(repo), build: fakeBuild(calls) });
    assert.equal(first, second, "同一戳必须复用同一目录");
    assert.equal(calls.length, 1, "同一戳只能真正构建一次");
    assert.ok(existsSync(join(first, BUILD_COMPLETE)), "产物目录必须有完成标记");
    assert.equal(readFileSync(join(first, "index.html"), "utf8"), "<div>built</div>\n");
  });
});

test("ensureBuild：构建期间看不到半成品，旧产物对已有读取者保持不变", () => {
  withRepo((repo) => {
    const root = join(repo, "cache");
    const oldStamp = stamp(repo);
    const oldDir = ensureBuild({ root, stamp: oldStamp, build: fakeBuild() });
    const oldIndex = readFileSync(join(oldDir, "index.html"), "utf8");

    // 输入一变 → 新戳。构建时检查：最终目录在这期间还不存在（不会读到写了一半的产物）。
    writeFileSync(join(repo, "src", "main.js"), "console.log(3)\n");
    const newStamp = stamp(repo);
    assert.notEqual(newStamp, oldStamp);
    let visibleDuringBuild = true;
    const newDir = ensureBuild({
      root,
      stamp: newStamp,
      build: (dir) => {
        visibleDuringBuild = existsSync(join(root, "builds", newStamp));
        fakeBuild([dir].filter(Boolean))(dir);
      },
    });

    assert.equal(visibleDuringBuild, false, "构建过程中最终目录不能出现");
    assert.notEqual(newDir, oldDir, "换了输入必须落到新目录");
    // 已有的读取者（例如正在跑测试的静态服务）继续读旧目录，内容不能被动过。
    assert.equal(readFileSync(join(oldDir, "index.html"), "utf8"), oldIndex, "旧产物不能被改写");
    assert.ok(existsSync(join(oldDir, BUILD_COMPLETE)), "旧产物目录必须还在");
    assert.equal(readFileSync(join(newDir, "index.html"), "utf8"), "<div>built</div>\n");
  });
});

test("ensureBuild：构建失败不留残留，插戳不改、下次仍会重建", () => {
  withRepo((repo) => {
    const root = join(repo, "cache");
    const bad = () => {
      throw new Error("构建炸了");
    };
    assert.throws(() => ensureBuild({ root, stamp: stamp(repo), build: bad }), /构建炸了/);
    assert.equal(existsSync(join(root, "builds", stamp(repo))), false, "失败不能留下可复用目录");
    const leftovers = existsSync(join(root, "builds"))
      ? readdirSync(join(root, "builds")).filter((name) => name.startsWith(".staging-"))
      : [];
    assert.deepEqual(leftovers, [], "失败不能留下 staging 目录");

    const calls = [];
    const dir = ensureBuild({ root, stamp: stamp(repo), build: fakeBuild(calls) });
    assert.equal(calls.length, 1, "失败后必须允许重建");
    assert.ok(existsSync(join(dir, BUILD_COMPLETE)));
  });
});

test("目录锁：函数抛错也要释放，不会把后面的人卡死", () => {
  withRepo((repo) => {
    const root = join(repo, "cache");
    assert.throws(() => withBuildLock(root, () => {
      throw new Error("崩了");
    }), /崩了/);
    assert.equal(existsSync(join(root, ".build.lock")), false, "锁必须释放");
    assert.equal(withBuildLock(root, () => "ok"), "ok", "锁释放后能再拿到");
  });
});

test("目录锁：真正同时启动多进程时，同一戳只构建一次", async () => {
  const repo = initRepo();
  try {
    const root = join(repo, "cache");
    const log = join(repo, "builds.log");
    const stampValue = stamp(repo);
    const script = `
      import { ensureBuild } from ${JSON.stringify(new URL("../tests/browser/support/build-cache.mjs", import.meta.url).href)};
      import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
      import { join } from "node:path";
      const log = ${JSON.stringify(log)};
      appendFileSync(log, "start:" + process.pid + ":" + Date.now() + "\\n");
      ensureBuild({
        root: ${JSON.stringify(root)},
        stamp: ${JSON.stringify(stampValue)},
        build: (dir) => {
          appendFileSync(log, "build:" + process.pid + "\\n");
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
          mkdirSync(join(dir, "assets"), { recursive: true });
          writeFileSync(join(dir, "index.html"), "<div>built</div>\\n");
        },
      });
      appendFileSync(log, "end:" + process.pid + ":" + Date.now() + "\\n");
    `;

    // 关键：先用 spawn（异步）把三个进程全部 launch 出来，再统一等结束。
    // spawnSync 是一个跑完再跑下一个，等于串行，测不出并发锁。
    const children = await Promise.all(
      [0, 1, 2].map(() => new Promise((resolve) => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
        let stderr = "";
        child.stderr.on("data", (chunk) => { stderr += chunk; });
        child.on("close", (code) => resolve({ code, stderr }));
      })),
    );
    for (const child of children) assert.equal(child.code, 0, child.stderr);

    const lines = readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
    const starts = lines.filter((l) => l.startsWith("start:")).map((l) => Number(l.split(":")[2]));
    const ends = lines.filter((l) => l.startsWith("end:")).map((l) => Number(l.split(":")[2]));
    const builds = lines.filter((l) => l.startsWith("build:"));

    assert.equal(builds.length, 1, `三个进程并发只应真正构建一次，实际 ${builds.length} 次`);
    assert.equal(starts.length, 3, "三个进程都应该启动");
    assert.equal(ends.length, 3, "三个进程都应该结束");
    // 三个进程的启动时间要早于任意一个进程的结束时间，才算真正重叠（并发），
    // 而不是「跑完一个再跑下一个」的串行。
    assert.ok(
      Math.max(...starts) < Math.min(...ends),
      `进程没有真正重叠：start=${starts} end=${ends}`,
    );
    assert.ok(existsSync(join(root, "builds", stampValue, BUILD_COMPLETE)));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
