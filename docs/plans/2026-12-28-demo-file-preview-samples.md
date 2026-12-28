# 演示模式真实文件预览样例

> 状态：已完成

## 目标

PR #256 已经把「文件预览」做完整并通过验收（真实 PDF / DOCX / PPTX / XLSX / 图片组 / Markdown / EML / 真 Outlook MSG / 异常态），
但当时用的样例只存在于浏览器回归测试的合成夹具里，没有随生产发布。
正式站点进入演示模式后，用户不上传文件、不调用模型，也打不开任何真实预览。

本方案把同一批合成夹具以「真实文件字节」的形式补进演示模式现有的项目 / 任务 / 资料库入口。

## 样例清单

| key | 展示名 | 真实格式 | 覆盖点 |
|---|---|---|---|
| image-single | 现场照片.png | PNG 1000×750 | 单张图片（无相册缩略图） |
| image-landscape | 团队合影-横图.png | PNG 1200×675 | 多图组·横图 |
| image-portrait | 人物特写-竖图.png | PNG 675×1200 | 多图组·竖图 |
| image-wide | 发布会全景-宽幅.png | PNG 1400×600 | 多图组·不同宽高比 |
| pdf-report | 季度经营分析报告.pdf | PDF 4 页 | 多页 PDF 翻页 |
| docx-plan | 项目方案.docx | DOCX | Word 排版 |
| pptx-deck | 产品路线图.pptx | PPTX 3 页 | 幻灯片 |
| xlsx-budget | 预算明细表.xlsx | XLSX 3 工作表 | 工作表切换 |
| md-notes | 会议纪要.md | Markdown | 排版 / 外链剥离 |
| eml-mail | 周报邮件（含附件）.eml | RFC 5322 | 正文 + TXT / PDF 附件 |
| eml-plain | 通知邮件（无附件）.eml | RFC 5322 | 无附件邮件 |
| eml-two | 资料邮件（两个附件）.eml | RFC 5322 | 多附件邮件 |
| msg-outlook | Outlook 邮件.msg | MS-OXMSG | 真 Outlook MSG |
| damaged-pdf | 损坏的报告.pdf | PDF 头但正文坏 | 损坏文件异常态 |
| macro-xlsx | 含宏表格.xlsx | XLSX 带 vbaProject | 合法但暂不支持预览 |

## 实现要点

- 字节来源：复用 PR #256 已验证的合成夹具与生成方式
  （`tests/browser/support/email-fixtures.mjs` 的 EML / MSG / 附件 PDF，
  `docx` 生成 Word，`pdfkit` + 仓库自带中文字体生成 PDF，JSZip 生成 OOXML，
  node:zlib 生成真实 PNG）。
- 产物：`public/assets/demo-samples/` 下的真实文件 + `manifest.json`（字节数、mime、文件名）。
  `scripts/generate-demo-samples.mjs` 可重复生成，结果确定。
- 载入：按需加载。字节只在用户真的打开预览时才取，取回后缓存在模块内存里；
  首屏不下载任何样例。
- 载体：沿用现有结构 —— 任务用 `Message.attachments`（`ChatAttachment`）与
  `TaskArtifact{source:"report"}`，项目用 `ProjectFile.blob`，资料库用 `LibraryFile.demoSample`。
  不新增页面、不改导航、不改预览 UI。
- 落盘：演示样例的附件只活在内存里（真实字节按需取回），落盘时整条剥掉 ——
  演示数据里因此不会出现「用户上传附件」，与既有不变量一致；刷新后打开样例任务时
  按布局重新挂回附件与字节。样例任务的消息结构沿用既有演示任务：
  需求 → 执行过程 → 回复（产物挂在回复里），资料库「定位到消息位置」依赖这个结构。
- 隔离：只在演示模式初始化；数据落在浏览器本地（IndexedDB / 内存），
  不写 Google 账号、Supabase 或生产私有资料库。
- 幂等：样例 id 固定（`demo-sample:<key>`）；初始化只补缺失项，不重复添加、
  不覆盖用户既有数据、不复活用户删掉的条目。

## 样例入口

- 资料库：演示模式资料库列表最前面 12 行是真实样例，点文件名直接开预览，
  菜单里可以下载原件；点「来源」可定位到样例任务里的对应文件卡片。
- 侧栏任务：演示模式下的「文件预览样例」任务，含单图附件、多图组附件（横图 / 竖图 / 宽幅）
  和 12 个真实文件产物卡片（PDF / DOCX / PPTX / XLSX / Markdown / EML / MSG / 异常样例）。
- 项目资料：演示项目资料里新增 5 行真实样例（PDF / DOCX / XLSX / PPTX / Markdown）。

## 改动范围

- 新增：`scripts/generate-demo-samples.mjs`、`public/assets/demo-samples/*`、
  `src/app/preview/demo-samples.ts`、`src/app/preview/demo-samples.test.mjs`、
  `src/app/chat/demo-sample-task.ts`、`src/app/components/file-size.ts`、
  `tests/browser/demo-file-preview.test.mjs`、本方案。
- 修改：`src/app/App.tsx`、`src/app/mode-snapshot.ts`、
  `src/app/components/{library-example-files,library-view,project-files,task-artifacts,attachment-tray}.tsx`、
  `package.json`（单测脚本登记）、`tests/browser/timings.json`（登记实测耗时）、
  `.gitattributes`（eml / msg / md 标记为不做换行转换）、`guidelines/Guidelines.md`（演示样例稳定规则）。
- 未改动：`src/app/preview/*` 的预览实现（继续走 PR #256 已验收的代码路径）、
  任何 UI 样式 / 布局 / 图标 / 动画、任何服务端接口与数据库。

## 测试结果

- `pnpm check`（单测 1390 个 + typecheck + build:check）通过。
- 新增浏览器回归 `tests/browser/demo-file-preview.test.mjs` 5 个用例通过：
  资料库 PDF 翻页与下载字节一致、定位到来源任务；单图 / 多图组 / PPTX / Markdown / EML 附件真预览；
  损坏文件与含宏文件如实报错；样例附件只在内存里（落盘数据不含附件、别的演示任务不被注入）；
  刷新持久化、不重复、真实账号看不到演示样例。
  所有用例均断言 `mock.calls.length === 0`（不调用模型）。
- 全量浏览器回归 `pnpm test:browser`：425 个用例，424 通过、0 失败、1 跳过。
- `node scripts/browser-shards.mjs --report`：79 个文件 → 18 个分片，最重分片 95.0 秒，仍满足 95 秒预算。