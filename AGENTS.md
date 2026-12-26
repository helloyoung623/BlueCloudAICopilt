# BlueCloud（21V Office Agent）

React + Vite + Tailwind 前端，配一个 Node 服务端（`server/`），最初由 Figma Make 生成。
多个 AI 工具（Claude、Copilot、Codex、Cursor 等）会同时参与开发。**任何 AI 开始工作前都必须先读完本文件并遵守。**

阅读顺序：

1. 本文件：目录地图、文件放置规范、协作规则
2. [guidelines/Guidelines.md](guidelines/Guidelines.md)：设计与交互规范（改 UI 前必读）
3. [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md)：完整开发流程、CI、已知坑

## Agent 执行过程（过程透明度）

新增功能显示 Agent 思考、工具调用、用时或执行记录时，统一复用 [AgentProcess](src/app/components/agent-process.tsx)。业务只提供数据，不单独实现间距、图标、动画和展开收起。接入示例和验收规则见 [设计规范](guidelines/Guidelines.md#agent-process)。

## 目录地图

| 路径 | 内容 |
|---|---|
| `src/main.tsx` | 浏览器入口 |
| `src/app/` | 应用代码，按功能分子目录：`chat/` `home/` `sidebar/` `projects/` `workbench/` `automation/` `ppt/` `dialogs/` `platform/` |
| `src/app/components/` | 跨功能复用组件；`components/ui/` 是 shadcn 基础组件 |
| `src/styles/` | 全局样式、主题、字体 |
| `src/imports/` | Figma Make 导出的设计原稿和素材（**只读**，不要改，也不要往里加新文件） |
| `server/` | 本地 Node 服务（`pnpm serve`）：agent、搜索、工作台、防护等；主聊天 Agent 图在 `agent-graph.mjs` |
| `server/skills/` | Agent 技能：`<技能名>/SKILL.md`，新增规则见 `server/skills/README.md` |
| `server/report-*.mjs` | 调研报告：`report-intent`（这一轮要不要出报告 + 格式）/ `report-build`（来源收集、提示词、校验、兜底、聊天正文）/ `report-file`（docx / pdf / md 渲染）。行为说明见 `docs/README.md` 的「调研报告」一节 |
| `server/assets/fonts/` | PDF 用的中文字体（Noto Sans SC 静态实例 + `OFL.txt`，SIL OFL 1.1）。**不要替换成系统字体**：`vercel.json` 的 `includeFiles` 把它打进函数包，换成需要联网下载的方案会在线上失效 |
| `api/` | Vercel Serverless 函数 |
| `public/` | 静态资源：`assets/` 图标图片，`fonts/` 字体，`vendor/` 第三方脚本 |
| `scripts/` | 构建、检查、测试分片等工程脚本 |
| `tests/browser/` | 浏览器回归测试；`support/` 公共辅助，`probe/` 测试探针页面 |
| `docs/` | 项目文档，见 [docs/README.md](docs/README.md) |
| `docs/plans/` | 开发方案 |
| `guidelines/` | 设计与交互规范 |
| `deploy/` | Docker + nginx 部署配置 |
| `.github/` | CI 工作流、贡献指南 |
| `.figma/`、`vite.figma.config.ts`、`default_shadcn_theme.css`、`ATTRIBUTIONS.md` | Figma Make 托管文件，**不要改、不要移动** |

## 文件放置规范

新文件按下表放，**没有对应位置时先问用户，不要自己在仓库根目录新建文件或目录**。

| 要新建的东西 | 放在哪里 | 命名 |
|---|---|---|
| 某个功能的组件 / 逻辑 | `src/app/<功能>/` | 组件 `PascalCase.tsx` 或 `kebab-case.tsx`，与同目录保持一致；逻辑 `kebab-case.ts` |
| 多个功能共用的组件 | `src/app/components/` | `kebab-case.tsx` |
| 单元测试 | 紧挨被测文件 | `<被测文件名>.test.mjs`，并加进 `package.json` 的 `test` 脚本 |
| 浏览器回归测试 | `tests/browser/` | `<功能>.test.mjs` |
| 服务端代码 | `server/` | `kebab-case.mjs`，测试 `kebab-case.test.mjs` |
| 新的 Agent 技能 | `server/skills/<技能名>/SKILL.md` | 目录名即技能名，只允许小写字母、数字、连字符 |
| 图标 / 图片 | `public/assets/` | 沿用现有命名 |
| 开发方案、设计说明 | `docs/plans/` | `YYYY-MM-DD-<英文短主题>.md`，标题下一行写 `> 状态：草稿 / 进行中 / 已完成 / 已放弃` |
| 稳定的设计规则 | 追加到 `guidelines/Guidelines.md` 对应小节 | — |
| 工程脚本 | `scripts/` | `kebab-case.mjs` |

规则：

- **一个主题只留一份文档。** 更新时直接改原文件，不要另存 `xxx_v2.md`、`xxx_重制版.md`、`xxx-final.md`。旧内容由 git 历史保留。
- **方案做完后把状态改成「已完成」**，不要删除，也不要留着状态不改。
- **临时文件不进仓库。** 调试截图、日志、草稿脚本放到你自己的会话或临时目录（仓库外）。实在要放仓库里，就用 `.tmp-` 前缀（已在 `.gitignore` 中忽略），用完删除。
- **不要提交** `.env*`（`.env.example` 除外）、`dist/`、`node_modules/`、`.DS_Store`、缓存目录。
- 仓库外的 `../归档_过时交互文档/` 是**已过时**的旧交互文档，**不要阅读、引用或据此实现**。以代码和 `guidelines/` 为准。

## 多 AI 协作规则

多个 AI 共用这台电脑上的同一个仓库，以下规则用来避免互相覆盖：

1. **不要在主目录里切分支或改动别人的未提交内容。** 开始前先跑 `git status`。如果有不是你产生的改动，说明别人正在工作，不要 `checkout`、`stash`、`reset`、`clean`，也不要提交这些改动。
2. **每个任务用独立的 git worktree（独立工作目录）+ 独立分支：**
   ```bash
   git fetch origin
   git worktree add -b <type>/<description> <仓库外的目录> origin/main
   ```
   worktree 目录放在仓库外（例如你自己的会话目录），不要放进 `BlueCloud/` 或它的上级 `21v/`。
3. **一个分支只做一件事。** 不要顺手改无关文件，也不要格式化整份文件。
4. **改动只通过 PR 合入 `main`**，详见下方开发流程。
5. **任务结束后清理 worktree 和分支：**
   - PR 确认已合并、工作区干净且没有其他 worktree 正在使用该分支后，移除自己的 worktree：`git worktree remove <目录>`。
   - worktree 移除后删除本地分支：`git branch -d <分支名>`。
   - 如果 GitHub 没有自动删除已合并 PR 的远程分支，再删除远程分支：`git push origin --delete <分支名>`。远程分支已不存在时无需处理。
   - **绝不删除** `main`、`gh-pages`、仍有开放 PR 的分支，或未合并分支。关闭但未合并的 PR 分支只有在用户明确要求后才能删除。
   - 清理前确认分支名和 PR 状态；若分支不属于当前任务或仍被其他 worktree 使用，先停止并确认，不要猜测。

## 测试效率

- 开发过程中只运行覆盖当前改动的最小测试；不要每次小改动后都跑完整回归。
- 相关改动完成后，再集中运行必要的类型检查、构建和关键浏览器回归；已通过且未受后续改动影响的测试不必重复运行。
- 不得为节省时间跳过关键验收场景。涉及文件持久化时，覆盖保存失败、立即刷新和模式切换；其他功能按实际风险选择边界场景。
- 提交 PR 前仍须按下方流程运行 `pnpm check`；无法执行的检查要明确说明。

## 开发流程

**不要直推 `main`。** `main` 开了分支保护：直推会被拒绝，必须走 PR，并且 CI 通过才能合并。

1. 从最新 `main` 切分支（用上面的 worktree 命令）。分支前缀：`feat/` `fix/` `chore/` `docs/` `refactor/` `style/` `perf/` `test/`
2. 改代码。
3. 本地跑 `pnpm check`，它会依次跑 `pnpm test`、`pnpm typecheck`、`pnpm build:check`，三项必须全部通过。
4. 提交、推分支、开 PR。PR 描述用大白话写：改了什么 / 为什么 / 风险在哪。
5. 等 `CI` 检查通过后，用 squash 方式合并。不要自己 approve 自己的 PR。

工具链：Node 22 + pnpm 10.34.3（见 `.mise.toml`）。用 `corepack pnpm@10.34.3`，更新版本的 pnpm 会报 `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH`。`pnpm` 必须在 `PATH` 上，因为 `pnpm check` 内部会调用 `pnpm`。

在 Figma Make 内运行时，Vite 开发服务器始终跑在 `$PORT`（默认 8443），改源码会热更新。本地开发用 `pnpm dev`。
