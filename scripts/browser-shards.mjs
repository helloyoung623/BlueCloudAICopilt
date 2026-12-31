#!/usr/bin/env node
// 浏览器回归分片：把 tests/browser/*.test.mjs 按「测试本身耗时」装箱成若干分片。
//
// 背景：每个测试文件都在 before() 里各自跑一次应用构建 + 启动浏览器，固定开销约 55 秒；
// 一个文件一个 CI 任务时，固定开销被重复了 N 遍，而且最慢的那个文件决定整个 PR 的墙钟。
// 这里改成「按耗时装箱」：一个任务跑一组文件，任务数从「文件数」降到「分片数」。
//
// 一个分片 = 一次构建（tests/browser/harness.mjs 的 BROWSER_BUILD_DIR 共享产物）+ 该分片所有文件的测试时间，
// 所以 CI 的浏览器任务要设置 BROWSER_BUILD_DIR（见 PR 里的 ci.yml）。
//
// 权重口径：timings.json 里的值是「测试本身耗时」（逐文件 reporter 耗时扣除测试夹具的准备与清理），
// 没有记录的新文件用 15 + 8 × 用例数 估算；整份文件被 test.skip 的按 0 计。
//
// 用法：
//   node scripts/browser-shards.mjs                # 紧凑 JSON，一行，方便写进 GITHUB_OUTPUT
//   node scripts/browser-shards.mjs --pretty       # 缩进 JSON，方便人看
//   node scripts/browser-shards.mjs --report       # JSON 到 stdout，估算表到 stderr
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// 分片名会被塞进 matrix、再拼进任务名；文件名会被拼进命令行。只放行最保守的字符集。
export const FILE_NAME_PATTERN = /^[A-Za-z0-9._-]+\.test\.mjs$/;

// 按 main 的三次 CI（51801765373、51803475011、51879787338）校准。
// 按文件汇总 TAP 用例耗时后取中位数，拆分文件按新分组统计，安装与构建另计。
export const DEFAULT_TARGET_SECONDS = 95;
// 限制 CI 矩阵的任务数。新增完整导航验收后实际测算总量 1901 秒，20×95 不可装入，
// 保持每组 95 秒与全部用例，经过确认仅增加一组。
export const MAX_SHARDS = 21;
// 未知文件的默认权重：构建/启动之外的余量（15 秒）+ 每个用例 8 秒。
export const DEFAULT_WEIGHT_BASE = 15;
export const DEFAULT_WEIGHT_PER_TEST = 8;

const TEST_CALL = /^\s*test\(/gm;
const SKIP_CALL = /^\s*test\.skip\(/gm;
// 文件里 `{ probe: true }` 说明它会额外构建探针页（tests/browser/probe），
// 该文件所在分片要多付一次 probe 构建。
const PROBE_CALL = /\bprobe\s*:\s*true\b/;

export function assertValidFileName(name) {
  if (!FILE_NAME_PATTERN.test(name)) {
    throw new Error(
      `非法测试文件名：${JSON.stringify(name)}（只允许 A-Z a-z 0-9 . _ -，且必须以 .test.mjs 结尾）`,
    );
  }
  return name;
}

/** 统计文件里 `test(` 的调用数（不含 test.skip）。 */
export function countTests(source) {
  return source.match(TEST_CALL)?.length ?? 0;
}

/** 统计文件里 `test.skip(` 的调用数。 */
export function countSkippedTests(source) {
  return source.match(SKIP_CALL)?.length ?? 0;
}

/**
 * 整份文件都是 test.skip（一个 test( 都没有、又确实写了 skip）：它在 CI 上一秒测试都不跑。
 * 注意这只决定「测试时间」，不决定「运行开销」——文件仍会起进程、起浏览器；
 * 分片内共享构建之后这部分成本很小，但仍然存在。
 */
export function isWholeFileSkipped(source) {
  return countTests(source) === 0 && countSkippedTests(source) > 0;
}

/** 没有 timings 记录时的默认权重。 */
export function estimateWeight(source) {
  if (isWholeFileSkipped(source)) return 0;
  return DEFAULT_WEIGHT_BASE + DEFAULT_WEIGHT_PER_TEST * countTests(source);
}

/** 列出第一层（不递归进子目录）的测试文件，按名字排序保证确定性。 */
export function collectTestFiles(dir) {
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".test.mjs"))
    .filter((name) => statSync(join(dir, name)).isFile())
    .sort();
  if (files.length === 0) throw new Error(`没有在 ${dir} 找到 *.test.mjs`);
  files.forEach(assertValidFileName);
  return files;
}

/** 读取 timings.json（文件名 → 测试本身秒数），格式不对直接报错。 */
export function loadTimings(path) {
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(`读不到 ${path}：${error.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`${path} 不是合法 JSON：${error.message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${path} 应该是一个「文件名 → 秒数」的对象`);
  }
  for (const [name, seconds] of Object.entries(parsed)) {
    assertValidFileName(name);
    if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) {
      throw new Error(`${path} 里 ${name} 的权重必须是 ≥ 0 的数字，实际是 ${JSON.stringify(seconds)}`);
    }
  }
  return parsed;
}

/**
 * 每个文件的权重。优先级：
 * 1. 整份文件 test.skip → 0（不管 timings.json 里有没有旧记录，规则优先）；
 * 2. timings.json 里有实测值 → 用实测值；
 * 3. 都没有 → 15 + 8 × 用例数。
 */
export function buildItems(dir, timings) {
  return collectTestFiles(dir).map((name) => {
    const source = readFileSync(join(dir, name), "utf8");
    const probe = PROBE_CALL.test(source);
    if (isWholeFileSkipped(source)) {
      return { name, weight: 0, source: "skipped", probe };
    }
    const measured = timings[name];
    if (typeof measured === "number") {
      return { name, weight: measured, source: "timings", probe };
    }
    return { name, weight: estimateWeight(source), source: "default", probe };
  });
}

// When both greedy strategies miss the budget, try bounded moves/swaps of up to two files.
// The penalty strictly decreases on every step. No file is dropped, no timing or
// target is altered, and traversal order makes the result deterministic.
function rebalanceOverBudget(bins, target) {
  const penalty = w => Math.max(0, w - target) ** 2;
  const weight = files => files.reduce((sum, item) => sum + item.weight, 0);
  for (const bin of bins) {
    bin.files.sort((a, b) => a.name.localeCompare(b.name));
    bin.weight = weight(bin.files);
  }
  for (let attempt = 0; attempt < 200; attempt++) {
    let best = null;
    for (let i = 0; i < bins.length; i++) for (let j = i + 1; j < bins.length; j++) {
      const a = bins[i], b = bins[j], before = penalty(a.weight) + penalty(b.weight);
      if (!before) continue;
      for (let p = -1; p < a.files.length; p++) for (let q = -1; q < b.files.length; q++) {
        if (p < 0 && q < 0) continue;
        const x = a.files[p]?.weight ?? 0, y = b.files[q]?.weight ?? 0;
        const gain = before - penalty(a.weight - x + y) - penalty(b.weight - y + x);
        if (gain > 1e-9 && (!best || gain > best.gain)) best = { i, j, p, q, gain };
      }
    }
    if (best) {
      const { i, j, p, q } = best;
      const a = bins[i], b = bins[j];
      const x = p < 0 ? null : a.files.splice(p, 1)[0];
      const y = q < 0 ? null : b.files.splice(q, 1)[0];
      if (x) b.files.push(x);
      if (y) a.files.push(y);
      a.weight = weight(a.files); b.weight = weight(b.files);
      continue;
    }
    // A single swap can reach a local optimum near a packed budget. Try two-file
    // groups as a whole, preserving strict improvement and deterministic order.
    const bundles = files => {
      const groups = [[]];
      for (let i = 0; i < files.length; i++) {
        groups.push([files[i]]);
        for (let j = i + 1; j < files.length; j++) groups.push([files[i], files[j]]);
      }
      return groups;
    };
    let compound = null;
    for (let i = 0; i < bins.length; i++) for (let j = i + 1; j < bins.length; j++) {
      const a = bins[i], b = bins[j], before = penalty(a.weight) + penalty(b.weight);
      if (!before) continue;
      for (const x of bundles(a.files)) for (const y of bundles(b.files)) {
        if (x.length < 2 && y.length < 2) continue;
        const gain = before - penalty(a.weight - weight(x) + weight(y)) - penalty(b.weight - weight(y) + weight(x));
        if (gain > 1e-9 && (!compound || gain > compound.gain)) compound = { a, b, x, y, gain };
      }
    }
    if (!compound) break;
    const { a, b, x, y } = compound;
    a.files = [...a.files.filter(item => !x.includes(item)), ...y];
    b.files = [...b.files.filter(item => !y.includes(item)), ...x];
    a.weight = weight(a.files); b.weight = weight(b.files);
  }
}

// A very tightly packed suite can leave greedy exchanges at a local optimum.
// Search exact integer-tenth bins in a bounded, deterministic fallback. It never
// changes the measured weights, per-shard budget, count, or file coverage.
function exactTenthPacking(items, target, count) {
  const capacity = Math.round(target * 10);
  if (Math.abs(target * 10 - capacity) > 1e-8 || items.some(item => Math.abs(item.weight * 10 - Math.round(item.weight * 10)) > 1e-8)) return null;
  const positive = items.filter(item => item.weight > 0);
  const zeros = items.filter(item => item.weight === 0);
  const weights = positive.map(item => Math.round(item.weight * 10));
  const slack = count * capacity - weights.reduce((sum, w) => sum + w, 0);
  if (slack < 0 || slack > 50 || positive.length < count || positive.length > 80) return null;
  let visited = 0, calls = 0;
  const solution = [];
  function search(left, remainingSlack, remainingBins) {
    if (!left.length) return remainingBins === 0;
    if (remainingBins <= 0 || left.length < remainingBins || ++calls > 10000 || visited > 500000) return false;
    const [anchor, ...rest] = left;
    const need = capacity - weights[anchor], candidates = [];
    function enumerate(at, sum, chosen) {
      if (++visited > 500000) return;
      if (sum >= need - remainingSlack) {
        candidates.push({ ids: [anchor, ...chosen], gap: need - sum });
        if (sum === need) return;
      }
      for (let j = at; j < rest.length; j++) {
        const id = rest[j];
        if (sum + weights[id] > need) continue;
        chosen.push(id); enumerate(j + 1, sum + weights[id], chosen); chosen.pop();
      }
    }
    enumerate(0, 0, []);
    candidates.sort((a, b) => a.gap - b.gap || b.ids.length - a.ids.length);
    for (const group of candidates) {
      if (visited > 500000) return false;
      const used = new Set(group.ids);
      solution.push(group.ids);
      if (search(left.filter(i => !used.has(i)), remainingSlack - group.gap, remainingBins - 1)) return true;
      solution.pop();
    }
    return false;
  }
  if (!search(positive.map((_, i) => i), slack, count)) return null;
  const result = solution.map(ids => ({ files: ids.map(i => positive[i]) }));
  result[0].files.push(...zeros);
  return result.map(bin => ({ ...bin, weight: bin.files.reduce((sum, item) => sum + item.weight, 0) }));
}

/**
 * 最长优先 + 放进当前最轻的分片（LPT 贪心）。
 * 分片超出目标时，先尝试按目标容量依次填箱；仍放不下才增加分片。
 */
export function packShards(items, options = {}) {
  const target = options.target ?? DEFAULT_TARGET_SECONDS;
  const maxShards = options.maxShards ?? MAX_SHARDS;
  if (items.length === 0) throw new Error("没有可装箱的测试文件");

  const total = items.reduce((sum, item) => sum + item.weight, 0);
  let count = Math.min(Math.max(1, Math.ceil(total / target)), maxShards, items.length);

  // 先按权重降序，同权重按文件名升序：同一份输入永远得到同一份结果。
  const byHeaviest = [...items].sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name));
  for (;;) {
    let bins = Array.from({ length: count }, () => ({ weight: 0, files: [] }));
    for (const item of byHeaviest) {
      let lightest = bins[0];
      for (const bin of bins) if (bin.weight < lightest.weight) lightest = bin;
      lightest.files.push(item);
      lightest.weight += item.weight;
    }
    let heaviest = Math.max(...bins.map((bin) => bin.weight));
    if (heaviest > target) {
      const fitted = Array.from({ length: count }, () => ({ weight: 0, files: [] }));
      const fits = byHeaviest.every((item) => {
        const bin = fitted.find((candidate) => candidate.weight + item.weight <= target);
        if (!bin) return false;
        bin.files.push(item);
        bin.weight += item.weight;
        return true;
      });
      if (fits) {
        bins = fitted;
        heaviest = Math.max(...bins.map((bin) => bin.weight));
      } else if (total <= count * target && byHeaviest[0].weight <= target) {
        rebalanceOverBudget(bins, target);
        heaviest = Math.max(...bins.map((bin) => bin.weight));
        if (heaviest > target + 1e-9) {
          const exact = exactTenthPacking(byHeaviest, target, count);
          if (exact) {
            bins = exact;
            heaviest = Math.max(...bins.map((bin) => bin.weight));
          }
        }
      }
    }
    if (heaviest <= target + 1e-9 || count >= maxShards || count >= items.length) {
      // 空分片会让 CI 那个任务无文件可跑（直接失败），所以永远不输出空分片；
      // 序号按「非空分片」重新连续编号。
      return bins
        .filter((bin) => bin.files.length > 0)
        .map((bin, index) => {
          const files = [...bin.files].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
          return {
            name: `shard-${index + 1}`,
            files: files.map((item) => item.name).join(" "),
            // Sum in the same order as the emitted files so decimal weights agree with the report.
            weight: files.reduce((sum, item) => sum + item.weight, 0),
            probe: files.some((item) => item.probe),
          };
        });
    }
    count += 1;
  }
}

export function buildShards(options = {}) {
  const dir = options.dir ?? join(repoRoot, "tests/browser");
  const timingsPath = options.timingsPath ?? join(dir, "timings.json");
  const timings = loadTimings(timingsPath);
  const items = buildItems(dir, timings);
  return { items, shards: packShards(items, options) };
}

function parseArgs(argv) {
  const options = { pretty: false, report: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      const value = argv[index + 1];
      if (value === undefined) throw new Error(`${arg} 需要一个值`);
      index += 1;
      return value;
    };
    if (arg === "--pretty") options.pretty = true;
    else if (arg === "--report") options.report = true;
    else if (arg === "--dir") options.dir = resolve(next());
    else if (arg === "--timings") options.timingsPath = resolve(next());
    else if (arg === "--target") options.target = Number(next());
    else if (arg === "--max-shards") options.maxShards = Number(next());
    else throw new Error(`未知参数：${arg}`);
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const { items, shards } = buildShards(options);
  const payload = shards.map(({ name, files }) => ({ name, files }));
  process.stdout.write(`${JSON.stringify(payload, null, options.pretty ? 2 : 0)}\n`);

  if (options.report) {
    const target = options.target ?? DEFAULT_TARGET_SECONDS;
    const lines = [
      `共 ${items.length} 个文件 → ${shards.length} 个分片（目标 ${target} 秒测试时间）`,
      "估算口径：墙钟 ≈ 55（沿用旧 CI「每文件 55 秒」里的安装 + 一次构建 + 起浏览器）",
      "          + 测试时间合计 + (文件数 - 1) × 每文件额外启动开销（本机实测约 1.5–3 秒，CI 未知）。",
      "这些是估算，不是 CI 实测值。含 probe:true 文件的分片会额外构建探针页（本机约 1 秒，CI 未知）。",
    ];
    for (const shard of shards) {
      const names = shard.files ? shard.files.split(" ") : [];
      const extra = Math.max(0, names.length - 1);
      lines.push(
        `${shard.name}: ${names.length} 个文件，测试 ${shard.weight.toFixed(1)} 秒，估算 ${(shard.weight + 55).toFixed(1)}～${(shard.weight + 55 + extra * 3).toFixed(1)} 秒` +
          (extra ? `（含 ${extra} 个额外启动）` : "（单文件分片，没有额外启动）") +
          (shard.probe ? "；另含 probe 构建（本机约 1 秒，CI 未知）" : ""),
      );
    }
    process.stderr.write(`${lines.join("\n")}\n`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`browser-shards: ${error.message}\n`);
    process.exit(1);
  }
}
