import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEMO_SAMPLES, demoSampleArtifact, demoSampleId } from "./demo-samples.ts";

// 演示样例必须是真的文件：目录里登记的字节与仓库里生成的字节必须一致，
// 且文件头确实是它声称的格式。任何一边漂移都会在这里被挡住。
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../public/assets/demo-samples");

const SIGNATURES = {
  png: bytes => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  pdf: bytes => bytes.subarray(0, 5).toString("latin1") === "%PDF-",
  docx: bytes => bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])),
  xlsx: bytes => bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])),
  pptx: bytes => bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])),
  eml: bytes => /^From:/i.test(bytes.subarray(0, 64).toString("utf8")),
  msg: bytes => bytes.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])),
  md: bytes => bytes.subarray(0, 1).toString("utf8") === "#",
};

function extensionOf(name) {
  return name.split(".").pop().toLowerCase();
}

test("演示样例目录与生成的清单一一对应", async () => {
  const manifest = JSON.parse(await readFile(path.join(dir, "manifest.json"), "utf8"));
  assert.ok(Array.isArray(manifest.samples) && manifest.samples.length > 0);
  const generated = new Map(manifest.samples.map(sample => [sample.key, sample]));
  assert.equal(generated.size, manifest.samples.length, "清单里有重复的 key");
  assert.equal(generated.size, DEMO_SAMPLES.length, "清单与代码里的样例数量对不上");
  for (const sample of DEMO_SAMPLES) {
    const entry = generated.get(sample.key);
    assert.ok(entry, `清单缺少样例 ${sample.key}`);
    assert.equal(entry.file, sample.file);
    assert.equal(entry.name, sample.name);
    assert.equal(entry.mime, sample.mime);
    assert.equal(entry.bytes, sample.bytes);
  }
});

test("每个演示样例都是真的文件字节", async () => {
  for (const sample of DEMO_SAMPLES) {
    const bytes = await readFile(path.join(dir, sample.file));
    assert.equal(bytes.length, sample.bytes, `${sample.file} 的字节数与登记的不一致`);
    const signature = SIGNATURES[extensionOf(sample.name)];
    assert.ok(signature, `没有为 ${sample.name} 登记文件头校验`);
    assert.ok(signature(bytes), `${sample.file} 的文件头不是它声称的格式`);
  }
});

test("样例 id 固定且互不重复", () => {
  const ids = DEMO_SAMPLES.map(sample => demoSampleId(sample.key));
  assert.equal(new Set(ids).size, ids.length);
  for (const sample of DEMO_SAMPLES) {
    const artifact = demoSampleArtifact(sample);
    assert.equal(artifact.id, demoSampleId(sample.key));
    assert.equal(artifact.name, sample.name);
    assert.equal(artifact.source, "report");
  }
});
