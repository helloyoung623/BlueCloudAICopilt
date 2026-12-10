// 分片内共享构建的缓存层：内容定址 + 目录锁 + 原子换入。
//
// 目标：一个 CI 分片只构建一次应用，但绝不因为「看起来一样」而复用过期产物。
//
// 三条硬规则：
// 1. 构建产物的目录名由「构建输入的内容哈希」决定，输入一变，目录名就变，不可能命中旧产物。
//    输入是按文件内容算的，**不依赖 git 索引**：未跟踪文件、改了没提交的文件、删掉的文件
//    都会改变哈希。
// 2. 产物目录一经出现就不再修改（构建在 `.staging-*` 里完成，成功后 rename 成最终目录）。
//    已经在读旧目录的进程（静态服务、浏览器）永远读到同一个版本，不会读到新旧混合的目录。
// 3. 同一份输入的并发构建用目录锁串行化，抢到锁后二次检查，后到的进程直接复用。
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

/** 默认的构建入口配置（`pnpm build` 用的那份）。 */
export const DEFAULT_CONFIG = "vite.figma.config.ts";

/**
 * 参与哈希的构建输入。必须是「会影响产物内容」的东西：
 * 源码、静态资源、构建配置、依赖锁，以及 vite.figma.config.ts 会读的 .figma/make/。
 * 探针构建（tests/browser/probe）也要算进来，它同样是分片内共享的产物。
 */
export const BUILD_INPUTS = [
  "src",
  "public",
  "index.html",
  "vite.config.ts",
  "vite.figma.config.ts",
  "package.json",
  "pnpm-lock.yaml",
  ".figma/make",
  "tests/browser/probe",
];

/** 产物目录里的完成标记；只会出现在已经 rename 到位的目录里。 */
export const BUILD_COMPLETE = ".build-complete";

const sha1 = (data) => createHash("sha1").update(data).digest("hex");

/** 递归列出目录下的文件（相对路径，字典序），符号链接按文件处理，不进目录。 */
function listFiles(root, entry, out) {
  const abs = join(root, entry);
  let stat;
  try {
    stat = statSync(abs);
  } catch {
    out.push({ path: entry, missing: true });
    return;
  }
  if (stat.isDirectory()) {
    for (const name of readdirSync(abs).sort()) listFiles(root, join(entry, name), out);
    return;
  }
  out.push({ path: entry, size: stat.size, digest: sha1(readFileSync(abs)) });
}

/**
 * 把一组构建输入压成一个哈希。
 * 缺失的输入记成 missing（删掉文件也会改变哈希），目录递归、路径排序保证确定性。
 */
export function hashInputs(repoRoot, inputs = BUILD_INPUTS) {
  const entries = [];
  for (const input of inputs) listFiles(repoRoot, input, entries);
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const lines = entries.map((item) =>
    item.missing ? `${item.path}\u0000missing` : `${item.path}\u0000${item.size}\u0000${item.digest}`,
  );
  return sha1(lines.join("\n"));
}

function gitHead(repoRoot) {
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8" });
  // 没有 git（例如导出的源码包）也不阻塞：输入哈希本身已经足够判断产物是否过期。
  return head.status === 0 ? head.stdout.trim() : "no-git";
}

/**
 * 产物戳：决定产物目录名。
 * - configPath 参与计算：换一份 vite 配置就是另一份产物，不会复用错的目录。
 * - kind 参与计算：应用构建和探针构建互不覆盖。
 * - HEAD 参与计算只为可读性/可排查，正确性靠输入哈希（含未跟踪文件内容）。
 */
export function buildStamp({ repoRoot, configPath = DEFAULT_CONFIG, kind = "app", inputs = BUILD_INPUTS }) {
  return sha1(
    [kind, resolve(repoRoot, configPath), gitHead(repoRoot), hashInputs(repoRoot, inputs)].join("|"),
  );
}

const sleepSync = (ms) => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/**
 * 目录锁：mkdir 的原子性保证只有一个进程能拿到。超时直接报错，不静默降级成「不构建」。
 */
export function withBuildLock(root, fn, options = {}) {
  const timeoutMs = options.timeoutMs ?? 15 * 60 * 1000;
  const pollMs = options.pollMs ?? 250;
  const sleep = options.sleep ?? sleepSync;
  mkdirSync(root, { recursive: true });
  const lock = join(root, ".build.lock");
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (Date.now() > deadline) throw new Error(`等待共享构建锁超时：${lock}`);
      sleep(pollMs);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

const isComplete = (dir) => existsSync(join(dir, BUILD_COMPLETE));

/**
 * 拿到某个戳对应的产物目录，没有就现构建一份。
 *
 * 返回值是一个**不可变**目录：之后无论谁来重新构建，都不会改动它
 * （新构建落到新目录），所以正在读它的静态服务不会读到混合版本。
 *
 * @param {object} options
 * @param {string} options.root      共享根目录（CI 里是 ${{ runner.temp }}/browser-build）
 * @param {string} options.stamp     产物戳，见 buildStamp()
 * @param {(dir: string) => void} options.build 构建函数，往给定目录里写产物
 */
export function ensureBuild({ root, stamp, build }) {
  const buildsDir = join(root, "builds");
  const target = join(buildsDir, stamp);
  if (isComplete(target)) return target;

  return withBuildLock(root, () => {
    // 抢到锁再检查一次：并发时先到的进程可能已经建好了。
    if (isComplete(target)) return target;
    mkdirSync(buildsDir, { recursive: true });
    // 上一次构建崩溃留下的半成品，别留着占地方。
    for (const entry of readdirSync(buildsDir)) {
      if (entry.startsWith(".staging-")) rmSync(join(buildsDir, entry), { recursive: true, force: true });
    }
    const staging = join(buildsDir, `.staging-${process.pid}-${Date.now()}`);
    rmSync(staging, { recursive: true, force: true });
    try {
      build(staging);
      writeFileSync(join(staging, BUILD_COMPLETE), stamp);
      // 原子换入：目录名就是内容哈希，目标不可能已存在（前面检查过）。
      renameSync(staging, target);
    } catch (error) {
      rmSync(staging, { recursive: true, force: true });
      throw error;
    }
    return target;
  });
}
