// 演示模式「原有示例文件」的真实字节目录的单测。
//
// 守三条：
// ・目录与 #256 的原始名单一一对应：名字、顺序不多不少（不新增、不改名、不改序）；
// ・目录里的字节数等于磁盘上文件的大小（大小按真实字节核对，不伪造）；
// ・每个文件都是对应格式的真字节（签名可验），不是改扩展名凑数。

import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const JSZip = require("jszip");
import {
  DEMO_FILES,
  DEMO_MANAGED_RUN_FILES,
  demoFileArtifact,
  demoFileAssetUrl,
  demoFileByArtifactId,
  demoFileById,
  isDemoFileArtifactId,
} from "./demo-files.ts";
import { exampleFileSeeds, libraryFileId } from "../components/library-example-seeds.ts";

import { DEMO_RUN_ARTIFACTS } from "../automation/demo-results.ts";
const assetsDir = fileURLToPath(new URL("../../../public/assets/demo-files/", import.meta.url));

const zipEntries = async bytes => Object.keys((await JSZip.loadAsync(bytes)).files).filter(name => !name.endsWith("/"));

const signatureOf = bytes => {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  if (bytes.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return "zip";
  // Outlook MSG 是 MS-CFB 复合文档：固定签名 + 目录里的流名。
  if (bytes.subarray(0, 8).toString("hex") === "d0cf11e0a1b11ae1") return "msg";
  // EML 是 RFC 5322 文本邮件：头部字段 + base64 附件段。
  const text = bytes.subarray(0, 512).toString("latin1");
  if (text.startsWith("From: ") && text.includes("MIME-Version:")) return "eml";
  return "unknown";
};

test("目录与原始名单一一对应：名字、顺序不多不少", () => {
  assert.deepEqual(DEMO_FILES.map(file => file.name), exampleFileSeeds.map(([name]) => name));
  assert.equal(DEMO_FILES.length, exampleFileSeeds.length);
});

test("每个文件在磁盘上都有对应的真字节，字节数与目录一致", () => {
  for (const file of DEMO_FILES) {
    const bytes = readFileSync(join(assetsDir, file.slug));
    assert.equal(bytes.length, file.bytes, `${file.name} 的字节数与目录不一致`);
    const extension = file.name.split(".").pop().toLowerCase();
    const signature = signatureOf(bytes);
    const expected = extension === "png" ? "png"
      : extension === "pdf" ? "pdf"
      : extension === "eml" ? "eml"
      : extension === "msg" ? "msg"
      : "zip";
    assert.equal(signature, expected, `${file.name} 的真实格式不对（签名 ${signature}）`);
  }
});

test("Office 文件里有真正的工作表 / 幻灯片 / 正文部件", async () => {
  for (const file of DEMO_FILES.filter(item => item.name.endsWith(".docx"))) {
    const parts = await zipEntries(readFileSync(join(assetsDir, file.slug)));
    assert.ok(parts.includes("word/document.xml"), `${file.name} 缺少正文部件`);
  }
  for (const file of DEMO_FILES.filter(item => item.name.endsWith(".pptx"))) {
    const parts = await zipEntries(readFileSync(join(assetsDir, file.slug)));
    assert.ok(parts.some(part => /^ppt\/slides\/slide\d+\.xml$/.test(part)), `${file.name} 缺少幻灯片部件`);
  }
  for (const file of DEMO_FILES.filter(item => item.name.endsWith(".xlsx"))) {
    const parts = await zipEntries(readFileSync(join(assetsDir, file.slug)));
    assert.ok(parts.includes("xl/workbook.xml"), `${file.name} 缺少工作簿部件`);
    assert.ok(parts.filter(part => /^xl\/worksheets\/sheet\d+\.xml$/.test(part)).length >= 3, `${file.name} 的工作表数量不足`);
    assert.ok(parts.includes("xl/sharedStrings.xml"), `${file.name} 缺少共享字符串表`);
  }
});

test("产物 id 稳定且唯一，资料库与任务产物指向同一份字节", () => {
  const artifactIds = new Set();
  for (const [name] of exampleFileSeeds) {
    const fileId = libraryFileId(name);
    const file = demoFileById(fileId);
    assert.ok(file, `${name} 不在目录里`);
    const artifact = demoFileArtifact(fileId);
    assert.ok(artifact, `${name} 没有产物`);
    assert.equal(artifact.name, name);
    assert.equal(artifact.id, `demo-lib-file-${fileId}`);
    assert.ok(isDemoFileArtifactId(artifact.id), "产物 id 认不出来");
    assert.equal(demoFileByArtifactId(artifact.id), file, "产物 id 没有指向同一个文件");
    assert.ok(!artifactIds.has(artifact.id), "产物 id 重复");
    artifactIds.add(artifact.id);
    assert.equal(demoFileAssetUrl(file), `/assets/demo-files/${file.slug}`);
  }
});

test("自动化每个真实产物都从运行目录保留同一ID、字节和资料库管理记录", async () => {
  const originals=DEMO_RUN_ARTIFACTS.flatMap(run=>run.artifacts);
  assert.deepEqual(DEMO_MANAGED_RUN_FILES.map(row=>row.artifact.id),originals.map(a=>a.id));
  for(const {artifact,file} of DEMO_MANAGED_RUN_FILES){
    assert.equal(demoFileByArtifactId(artifact.id),file);
    assert.ok(isDemoFileArtifactId(artifact.id));
    const bytes=readFileSync(new URL("../../../public"+demoFileAssetUrl(file),import.meta.url));
    assert.equal(bytes.length,file.bytes);
    assert.ok((await zipEntries(bytes)).includes("xl/workbook.xml"));
  }
});
