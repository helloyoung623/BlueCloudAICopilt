# 演示模式「原有示例文件」的真实字节

> 状态：已完成（PR #257，未合并、未部署）

## 目标

PR #256 已经把「文件预览」做完整并通过验收（真实 PDF / DOCX / PPTX / XLSX / 图片 / 邮件 / 异常态），
但演示资料库里那 30 个原始示例文件只有名字和编造的大小，点开是「为交互示例，未连接真实文件或任务」。

本方案不给演示模式另起一套样例，而是**给原有文件注入真实、同格式、可解析的字节**：
文件名、文件 id、列表顺序、来源任务 / 项目、消息锚点、既有绑定结构全部保持 #256 基线不变。

经确认后追加的两行（接在原名单末尾）：EML 与真正的 Outlook MSG。
「同一消息多图组」没有追加（原始演示数据里没有对应条目，不擅自新增）。

## 范围

- 资料库演示文件 32 个（`src/app/components/library-example-seeds.ts`）：
  原 30 个 —— PDF 6 / DOCX 6 / XLSX 6 / PPTX 6 / PNG 6，顺序不变；
  追加 2 个 —— 合同审阅邮件.eml、合同审阅来函.msg（来源任务「合同审阅记录」）。

## 实现要点

- 字节来源：`scripts/generate-demo-files.mjs` 生成到 `public/assets/demo-files/`，
  复用已验收的生成方式：pdfkit + 仓库中文字体、docx 包、JSZip 写 OOXML、node:zlib 写真实 PNG，
  邮件直接复用 PR #256 的夹具（`tests/browser/support/email-fixtures.mjs` 的 makeTwoAttachmentEml / makeMsg）。
  **产物完全确定**：ZIP 的目录条目与 docx 的核心属性时间戳都写死，连跑两次字节一致。
- 目录：`src/app/preview/demo-files.ts` 登记每个文件的真实字节数与静态资源路径；
  `src/app/preview/demo-files.test.mjs` 守着「目录 ↔ 原始名单 ↔ 磁盘字节 → 格式签名」一致。
- 同一份字节：资料库那一行与来源任务里的产物卡片用**同一个 artifact id**
  （`demo-lib-file-<文件 id>`，沿用既有锚点规则），因此两边落到浏览器文件库的同一个键。
- 读取路径：演示文件的字节按需取回（打开预览时才取），登记进**演示模式的内存文件库**；
  预览与下载都走应用既有的本机真实文件路径（`readLocalReport` / `downloadTaskArtifact`）。
- 大小：资料库与产物卡片显示的都是真实字节数（`formatFileSize`）。
  老落盘数据里的历史文案（例如 2.9MB）**不改写**（演示数据的既有约定：用户改过就保留原样），
  只在「老数据是否可安全升级」的逐字段比较里按历史文案对齐——名单第 4 列就是这份历史文案。
- 隔离：只在演示模式可读；写入前再核验模式，迟到的请求不写进任何账号的文件库；
  缓存随模式生命周期失效；不碰 Supabase、不调用模型。

## 样例入口

演示模式 → 资料库：32 行文件现在都能直接点开预览、翻页、切表、看图、读邮件与附件、
下载原件、定位到来源任务消息。不需要新增任务、项目或导航入口。

## 改动范围

- 新增：`scripts/generate-demo-files.mjs`、`public/assets/demo-files/*`（32 个文件）、
  `src/app/preview/demo-files.ts`、`src/app/preview/demo-file-bytes.ts`、
  `src/app/preview/demo-files.test.mjs`、`src/app/components/library-example-seeds.ts`、
  `tests/browser/demo-file-preview.test.mjs`、本方案。
- 修改：`src/app/components/library-example-files.ts`、`src/app/components/library-view.tsx`、
  `src/app/preview/provider.tsx`、`src/app/chat/report-file.ts`、
  `src/app/mode-snapshot.ts`、`src/app/components/attachment-tray.tsx`（体积格式化拆成纯模块）、
  `src/app/components/file-size.ts`（新增）、`src/app/components/library-locate.ts`（历史大小文案 + 扩展名映射）、
  `src/app/projects/file-content-store.ts`（新增演示专用写入）、`package.json`（登记单测）、
  `tests/browser/timings.json`（登记实测耗时）、`guidelines/Guidelines.md`（补稳定规则）、
  `tests/browser/harness.mjs`（登录预置改为沙箱安全）。
- 未改动：预览 UI / 布局 / 图标 / 动画、导航、服务端接口、数据库、上传上限、任何 UI 交互约定。

## 测试结果

- `pnpm check`：exit 0，单测 1391 个全部通过（含分片预算端到端断言）+ typecheck + build:check。
- 新增单测 `src/app/preview/demo-files.test.mjs`：4 个用例通过
  （目录 ↔ 原始名单一一对应；磁盘字节数 = 目录字节数 + 格式签名（EML 头字段 / MSG 的 MS-CFB 签名）；
  Office 包内确有 word/document.xml、ppt/slides/slideN.xml、xl/workbook.xml + 3 个工作表 + sharedStrings；
  artifact id 稳定唯一且指向同一文件）。
- 新增浏览器回归 `tests/browser/demo-file-preview.test.mjs`：2 条用例通过（实测 13.3 秒，已登记进 timings.json）
  - 资料库与 #256 基线一致：34 行 = 2 条工作台行 + 原 30 个文件行（文件名与顺序逐项比对）+ 追加的 EML / MSG 两行；
  - 原样例真的能打开：PDF 翻到「2 / 3」、下载字节与仓库原件逐字节一致、定位到「已按需求整理并生成《项目方案.pdf》」；
  - 资料库那一行与来源任务产物卡片下载到的是同一份字节；
  - 各类文件都能预览：DOCX 正文、XLSX 三个工作表可切换、PPTX 渲染、PNG 查看器、
    EML 正文 + 2 个附件、Outlook MSG 正文 + 1 个附件；
  - 追加的两行也能定位到来源任务消息；
  - 模式来回切换 + 慢请求迟到：真实账号 IndexedDB 里没有 `demo-lib-file-*` 键；
  - 所有用例都断言 `mock.calls.length === 0`（不调用模型）。
- 修复的真实回归：把演示文件的大小改成真实字节数后，老种子升级识别曾把「用户没改过」误判成「改过」
  （`tests/browser/library-locate-legacy.test.mjs` 两条用例失败）。修法是让旧种子比较继续使用历史大小文案，
  既保住升级能力，也保住「用户改过 size 就算改过」的既有判定。
- 分片：81 个文件 → 19 个分片，最重分片 93.8 秒，仍在 95 秒预算内（未放宽标准）。
- 全量浏览器回归 `pnpm test:browser`：见交付说明里的真实结果。

## 基线说明

分支已合并 `origin/main`（#259 文件拖放上传），该提交把 `MAX_SHARDS` 从 18 提到 19，
95 秒的分片目标没有变；本 PR 没有改动任何分片常量。
