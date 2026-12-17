#!/usr/bin/env node
// Merge per-file Node test-runner JUnit reports (with hook metadata) or explicit JSON timings.
import { existsSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BROWSER_DIR = join(ROOT, "tests/browser");
const NAME = /^[A-Za-z0-9._-]+\.test\.mjs$/;

function xmlDecode(value) {
  return value.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

function safeName(name) {
  if (typeof name !== "string" || !NAME.test(name)) throw new Error(`无效的浏览器测试文件名：${name}`);
  return name;
}

function safeSeconds(value, label) {
  if (typeof value !== "number" && (typeof value !== "string" || value.trim() === "")) {
    throw new Error(`${label} 的耗时必须是非负数字`);
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) throw new Error(`${label} 的耗时必须是非负数字`);
  return number;
}

function addSample(samples, filename, seconds) {
  const name = safeName(filename);
  (samples[name] ??= []).push(safeSeconds(seconds, name));
}

function parseAttributes(source) {
  return Object.fromEntries([...source.matchAll(/([\w:-]+)="([^"]*)"/g)]
    .map(([, key, value]) => [key, xmlDecode(value)]));
}

function nodeSummary(source, key) {
  return Number(source.match(new RegExp(`<!--\\s*${key}\\s+(\\d+)\\s*-->`))?.[1] ?? NaN);
}

function reportFileFromPath(reportPath) {
  const reportName = basename(reportPath);
  const match = reportName.match(/^(.+\.test\.mjs)\.xml$/i);
  if (match) return safeName(match[1]);
  throw new Error(`${reportName} 未带可识别的 <file>.test.mjs.xml 文件名`);
}

/**
 * Parse one Node JUnit report. Node 22 does not consistently emit a testcase `file` attribute,
 * so the safe supported form is one test file per report plus a matching timing sidecar.
 * JUnit case time can overlap the file-level before hook. Clamp its sum to the observed full-run
 * duration minus measured setup and teardown, so build/startup and cleanup never become test weight.
 */
export function parseJunit(source, { reportPath, metadata } = {}) {
  if (!/<testsuites\b/.test(source) || !/<\/testsuites>\s*$/.test(source)) {
    throw new Error("JUnit 报告不完整（缺少 testsuites 根节点或结束标签）");
  }

  const rows = [];
  let failed = 0;
  for (const match of source.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const attrs = parseAttributes(match[1]);
    const body = match[2] ?? "";
    const time = safeSeconds(attrs.time, "JUnit testcase");
    const fileAttr = attrs.file ? safeName(basename(attrs.file)) : null;
    rows.push({ time, fileAttr, skipped: /<skipped\b/.test(body) });
    if (/<(?:failure|error)\b/.test(body) || attrs.failure || attrs.error) failed += 1;
  }
  if (!rows.length) throw new Error("JUnit 报告没有 testcase");
  if (failed) throw new Error(`JUnit 报告有 ${failed} 个失败/error testcase；拒绝更新 timings`);

  const expectedCases = nodeSummary(source, "tests");
  if (!Number.isFinite(expectedCases) || expectedCases !== rows.length) {
    throw new Error(`JUnit testcase 数不完整：报告声明 ${expectedCases}，实际解析 ${rows.length}`);
  }
  if ((nodeSummary(source, "fail") || 0) > 0 || (nodeSummary(source, "cancelled") || 0) > 0) {
    throw new Error("JUnit 汇总包含失败或取消的测试；拒绝更新 timings");
  }

  const filename = reportFileFromPath(reportPath ?? "");
  if (metadata && metadata.file !== filename) throw new Error(`sidecar 文件名 ${metadata.file} 与报告 ${filename} 不一致`);
  for (const row of rows) {
    if (row.fileAttr && row.fileAttr !== filename) {
      throw new Error(`JUnit testcase file=${row.fileAttr} 与 sidecar ${filename} 不一致`);
    }
  }

  const skippedOnly = rows.every((row) => row.skipped);
  if (skippedOnly) return { [filename]: 0 };
  if (!metadata) throw new Error(`${filename} 缺少 .timing.json sidecar，无法扣除 before/after 固定耗时`);
  const setupMs = safeSeconds(metadata.setup_ms, `${filename}.setup_ms`);
  const teardownMs = safeSeconds(metadata.teardown_ms, `${filename}.teardown_ms`);
  const elapsedMs = Number(source.match(/<!--\s*duration_ms\s+([\d.]+)\s*-->/)?.[1]);
  if (!Number.isFinite(elapsedMs) || elapsedMs < setupMs + teardownMs) {
    throw new Error(`${filename} JUnit duration_ms 缺失或小于 before/after 记录，报告/sidecar 可能不匹配`);
  }

  const caseSeconds = rows.reduce((sum, row) => sum + (row.skipped ? 0 : row.time), 0);
  const testSeconds = Math.min(caseSeconds, Math.max(0, elapsedMs - setupMs - teardownMs) / 1000);
  return { [filename]: Number(testSeconds.toFixed(1)) };
}

/** JSON supports `{file: seconds}`, `{file, duration_seconds}`, or wall/setup/teardown records. */
export function parseJson(source) {
  const parsed = JSON.parse(source);
  const samples = {};
  const addRecord = (record) => {
    if (!record || typeof record !== "object" || Array.isArray(record)) throw new Error("JSON timing record 必须是对象");
    const file = safeName(basename(record.file ?? record.filename ?? ""));
    if (record.duration_seconds !== undefined || record.test_seconds !== undefined) {
      addSample(samples, file, record.duration_seconds ?? record.test_seconds);
      return;
    }
    if (record.wall_ms !== undefined) {
      const wall = safeSeconds(record.wall_ms, `${file}.wall_ms`);
      const before = safeSeconds(record.setup_ms, `${file}.setup_ms`);
      const after = safeSeconds(record.teardown_ms, `${file}.teardown_ms`);
      if (wall < before + after) throw new Error(`${file} wall_ms 小于 setup_ms + teardown_ms`);
      addSample(samples, file, (wall - before - after) / 1000);
      return;
    }
    if (record.duration_ms !== undefined) {
      addSample(samples, file, safeSeconds(record.duration_ms, `${file}.duration_ms`) / 1000);
      return;
    }
    // The hook sidecar is consumed alongside a JUnit report and is not itself a duration record.
    if (record.setup_ms !== undefined || record.teardown_ms !== undefined) return;
    throw new Error(`${file} JSON record 缺少 duration_seconds/test_seconds/duration_ms/wall_ms`);
  };

  if (Array.isArray(parsed)) {
    parsed.forEach(addRecord);
    return samples;
  }
  if (!parsed || typeof parsed !== "object") throw new Error("JSON timings 必须是对象或数组");
  if (parsed.file || parsed.filename) {
    addRecord(parsed);
    return samples;
  }
  const map = parsed.timings && typeof parsed.timings === "object" ? parsed.timings : parsed;
  for (const [filename, value] of Object.entries(map)) {
    if (typeof value === "number") addSample(samples, filename, value);
    else if (value && typeof value === "object") addRecord({ file: filename, ...value });
    else throw new Error(`${filename} JSON timing 格式无效`);
  }
  return samples;
}

export function mergeReports(paths, { expectedFiles } = {}) {
  const samples = {};
  const seenFiles = new Set();
  for (const reportPath of paths) {
    const source = readFileSync(reportPath, "utf8");
    if (/\.xml$/i.test(reportPath) || /^\s*<\?xml|^\s*<testsuites/.test(source)) {
      const sidecarPath = reportPath.replace(/\.xml$/i, ".timing.json");
      let metadata;
      if (existsSync(sidecarPath)) metadata = JSON.parse(readFileSync(sidecarPath, "utf8"));
      const parsed = parseJunit(source, { reportPath, metadata });
      for (const [filename, value] of Object.entries(parsed)) {
        addSample(samples, filename, value);
        seenFiles.add(filename);
      }
    } else {
      const parsed = parseJson(source);
      for (const [filename, values] of Object.entries(parsed)) {
        for (const value of values) addSample(samples, filename, value);
        seenFiles.add(filename);
      }
    }
  }
  if (!seenFiles.size) throw new Error("报告中没有可用的浏览器文件耗时");
  const missing = expectedFiles?.filter((file) => !seenFiles.has(file)) ?? [];
  if (missing.length) throw new Error(`产物不完整：缺少 ${missing.length} 个浏览器文件报告：${missing.join(", ")}`);
  return Object.fromEntries([...seenFiles].sort((a, b) => a.localeCompare(b)).map((name) => {
    const values = samples[name];
    const average = values.reduce((sum, value) => sum + value, 0) / values.length;
    return [name, Number(average.toFixed(1))];
  }));
}

function collectReports(path) {
  const info = statSync(path);
  if (info.isFile()) return [path];
  if (!info.isDirectory()) throw new Error(`输入既不是文件也不是目录：${path}`);
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const full = join(path, entry.name);
    if (entry.isDirectory()) return collectReports(full);
    if (/\.timing\.json$/i.test(entry.name)) return [];
    return /\.(?:xml|json)$/i.test(entry.name) ? [full] : [];
  }).sort();
}

function loadExisting(path) {
  if (!existsSync(path)) return {};
  const parsed = JSON.parse(readFileSync(path, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${path} 不是 timings 对象`);
  for (const [name, value] of Object.entries(parsed)) {
    safeName(name);
    if (typeof value !== "number") throw new Error(`${path}:${name} 的耗时必须是非负数字`);
    safeSeconds(value, `${path}:${name}`);
  }
  return parsed;
}

function main(argv) {
  const input = argv[0];
  if (!input) throw new Error("用法：node scripts/browser-timings-merge.mjs <artifact-dir-or-report> [--output tests/browser/timings.json] [--allow-partial]");
  const outputFlag = argv.indexOf("--output");
  if (outputFlag >= 0 && !argv[outputFlag + 1]) throw new Error("--output 后必须指定文件路径");
  const allowPartial = argv.includes("--allow-partial");
  const inputPath = resolve(input);
  const output = outputFlag < 0 ? join(BROWSER_DIR, "timings.json") : resolve(argv[outputFlag + 1]);
  const reports = collectReports(inputPath).filter((path) => path !== output);
  if (!reports.length) throw new Error(`目录中没有 XML/JSON 耗时报告：${inputPath}`);
  const completeRun = statSync(inputPath).isDirectory() && !allowPartial;
  const expectedFiles = completeRun
    ? readdirSync(BROWSER_DIR).filter((file) => file.endsWith(".test.mjs")).sort()
    : undefined;
  const fresh = mergeReports(reports, { expectedFiles });
  const existing = loadExisting(output);
  const merged = { ...existing, ...fresh };
  const serialized = `${JSON.stringify(Object.fromEntries(Object.entries(merged).sort(([a], [b]) => a.localeCompare(b))), null, 2)}\n`;
  const temporary = `${output}.tmp-${process.pid}`;
  writeFileSync(temporary, serialized, { flag: "wx" });
  try {
    renameSync(temporary, output);
  } catch (error) {
    // Retain the original output on replacement failure; leave no misleading partial file.
    try { unlinkSync(temporary); } catch {}
    throw error;
  }
  const preserved = Object.keys(existing).filter((name) => !(name in fresh)).length;
  process.stdout.write(`已合并 ${reports.length} 份报告、更新 ${Object.keys(fresh).length} 个文件、保留 ${preserved} 条旧记录 → ${output}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); }
  catch (error) { process.stderr.write(`browser-timings-merge: ${error.message}\n`); process.exitCode = 1; }
}
