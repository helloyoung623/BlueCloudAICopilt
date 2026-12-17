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
// 权重口径：timings.json 里的值是「测试本身耗时」（CI 任务耗时 − 55 秒固定开销），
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

// 目标：每个分片的「测试本身耗时」约 75 秒（加上 55 秒固定开销，约 130 秒一个任务）。
export const DEFAULT_TARGET_SECONDS = 75;
// 硬上限：分片数不超过 17，再多下去多出来的固定开销就吃掉并行的收益了。
// 从 14 提到 15：新增的文件内容验收用例（>512KB 大文件 / 切模式 / 产物导入 / 保存失败）
// 把总耗时推到 14 个分片装不下，15 个分片时最重 78 秒。
// 从 15 提到 16：再补「内容提交后才算保存 / 回填不覆盖并发修改 / 未接入能力界面提示」一组用例后，
// 16 个分片时其余文件最重 78 秒。
// 从 16 提到 17：实测约 108 秒的 library-locate.test.mjs 拆成 4 个文件后共 36 个文件、
// 总耗时约 1286 秒，16 个分片的理论下界就到 80.4 秒装不下；17 个分片时最重 78 秒。
// 从 17 提到 18：新增 report-download.test.mjs（调研报告真实下载，5 个用例约 45 秒）后
// 共 38 个文件、总耗时约 1347 秒；17 个分片装不下（实测装箱最重 83 秒），18 个分片时最重 78 秒。
// 从 18 提到 19：新增 workbench-library.test.mjs（工作台落资料库与任务联动，约 18 秒）后
// 18 个分片装箱最重 82 秒，19 个分片时最重 78 秒。
// 从 19 提到 20：新增 connector-menu.test.mjs（连接器下拉，2 个用例约 31 秒）后
// 共 43 个文件，19 个分片装箱最重 83 秒，20 个分片时最重 77 秒。
//
// 预算守卫是固定的 80 秒（见 browser-shards.test.mjs），不因单个慢文件而抬高。
// 拆分慢文件、增加分片数都是合规解法；改守卫掩盖超限是不允许的。
// 新登记 timings.json 时按共享构建下的实测墙钟填写，口径 = CI 任务耗时 − 55 秒固定开销。
export const MAX_SHARDS = 20;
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

/**
 * 最长优先 + 放进当前最轻的分片（LPT 贪心）。
 * 分片数从 ceil(总耗时 / 目标) 起步；若最重的分片仍超过目标、且还没到上限，就加一个分片重装。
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
    const bins = Array.from({ length: count }, (_, index) => ({ index, weight: 0, files: [] }));
    for (const item of byHeaviest) {
      let lightest = bins[0];
      for (const bin of bins) if (bin.weight < lightest.weight) lightest = bin;
      lightest.files.push(item);
      lightest.weight += item.weight;
    }
    const heaviest = Math.max(...bins.map((bin) => bin.weight));
    if (heaviest <= target || count >= maxShards || count >= items.length) {
      // 空分片会让 CI 那个任务无文件可跑（直接失败），所以永远不输出空分片；
      // 序号按「非空分片」重新连续编号。
      return bins
        .filter((bin) => bin.files.length > 0)
        .map((bin, index) => ({
          name: `shard-${index + 1}`,
          files: bin.files.map((item) => item.name).sort().join(" "),
          weight: bin.weight,
          probe: bin.files.some((item) => item.probe),
        }));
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
        `${shard.name}: ${names.length} 个文件，测试 ${shard.weight} 秒，估算 ${shard.weight + 55}～${shard.weight + 55 + extra * 3} 秒` +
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
