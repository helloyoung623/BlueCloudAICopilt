# Agent 技能（Skill）

一个技能 = 这个目录下的一个子目录 + 一份 `SKILL.md`。它只是**写给模型的工作说明**，
新增技能不需要改 `server/index.mjs` 的对话主流程。

> 技能不代表系统真的接上了外部能力。写「每天发送邮件」不会让服务端真的发邮件；
> 目前真实可用的工具只有当前时间、计算、天气、联网搜索、股票行情、创建自动化任务（只保存配置）。
> 技能里只能引用这些工具（`TOOL_SCHEMAS` 里的名字），否则加载时直接报错。

## 目录与命名

```
server/
  skills/
    README.md            ← 本文件（不是技能，加载器只读子目录）
    skills.mjs 同级…
    research/SKILL.md
    automation/SKILL.md
```

技能名**只允许小写字母、数字和连字符**（`^[a-z0-9]+(?:-[a-z0-9]+)*$`），并且必须与目录名完全一致。
不合法、不一致、缺字段、格式错误、重名、一个技能都没有 —— 加载器一律抛错，不做部分加载。

## 文件格式

```markdown
---
name: research
description: 调研、资讯、最新动态类问题：先联网搜索再回答，不凭记忆编造
when: [research]
model_tier: strong
tools: [web_search]
---
（这里是给模型看的完整说明，原样拼进系统提示词）
```

| 字段 | 必填 | 含义 |
|---|---|---|
| `name` | 是 | 技能名，必须等于目录名 |
| `description` | 是 | 一句话说明。`load_skill` 打开时列给模型看 |
| `when` | 否 | 意图列表，取值只能是 `chat` / `ppt` / `research` / `automation`。命中时自动预加载，不需要模型调用工具；留空表示不参与预加载、只能通过 `load_skill` 取用。写 `workbench` 会被直接拒绝（见下） |
| `model_tier` | 否 | `fast` / `strong`。命中的技能里有任何一个声明 `strong`，本轮就按复杂任务排序（只在用户已解锁的模型里排序，不会解锁任何模型） |
| `tools` | 否 | 这个技能需要的工具名，必须是 `server/tools.mjs` 的 `TOOL_SCHEMAS` 里真实存在的工具 |

frontmatter 只支持 `key: value` 和 `key: [a, b]` 两种写法，未知字段、重复字段、写错格式都会报错。
解析器是自己写的，**不要为了写技能去装 YAML 库**。

### `when` 的生效范围（写之前先看）

`when` 只接受**这一轮真的会把技能正文拼进系统提示词**的意图。目前实际生效的通道：

| 通道 | 技能是否生效 | 说明 |
|---|---|---|
| 普通聊天（`chat`） | 生效 | 正文追加到 system 末尾 |
| 调研 / 资讯（`research`） | 生效 | 同上，由 `intent.mjs` 的规则判定 |
| 自动化意图（`automation`） | 生效 | 同上 |
| 幻灯片意图（`ppt`） | 生效 | 目前和普通聊天走同一条 Agent 链路 |
| **工作台轮次（`workbench`）** | **不生效** | 工作台页面结构由 `page-generator` 单独生成，那条链路根本不读技能正文 |

所以 `when: [workbench]` 是**非法配置**，加载器会明确报错而不是静默收下：
一个永远不生效的技能比没有技能更危险 —— 文档写着「工作台已按技能执行」，线上却没有。

还有一条**显式追加**通道（不看 `when`）：

- **调研报告轮次**：`server/report-intent.mjs` 判定这一轮要出报告时，`server/index.mjs` 会按名字
  （`research-report`）单独取这份技能正文追加到 system 末尾。之所以不用 `when: [research]`：
  资讯类问题（「今天有什么新闻」）也属于 `research` 意图，但它们不该按「写报告」的方式回答。
  技能缺失会让启动检查报错（缺 `server/skills/research-report/SKILL.md`），不会静默少一段提示词。

两个**特殊通道不吃技能正文**（刻意的，黄金快照守着，改之前先想想行为变化）：

- **自动化「立即执行」**（`body.automationRun === true`）：system 用固定的「这是任务执行」提示词，
  同时把 `create_automation` 从工具表里摘掉。
- **「新建自动化任务」弹窗**（`body.automationSeed` 有值）：system 用固定的「表单已填齐」提示词，
  参数以表单为准。

也就是说 `when: [automation]` 只在**用户口述**自动化需求的那一轮生效，这两条通道不会按技能正文改写提示词。


正文就是 frontmatter 结束标记 `---` 之后的内容：

- 去掉开头的一个换行和末尾的所有换行；
- 拼进系统提示词时，每个技能正文前面会补一个 `\n`；
- 所以正文里**不要在开头留空行**，结尾也不用留空行。

## 加一个技能

1. 新建 `server/skills/<技能名>/SKILL.md`，按上面的格式写。
2. 把它加进 `package.json` 的 `test`？**不需要** —— `server/skills.test.mjs` 会自动加载整个目录。
3. 跑测试：

   ```bash
   node --test server/skills.test.mjs   # 解析、加载、查找、路由
   node --test server/agent-golden.test.mjs   # 系统提示词哈希不变（预加载会影响提示词时除外）
   pnpm check
   ```

4. 走 PR 上线。技能文件只在构建时从仓库里读，**没有**界面上传入口。

## 加载与安全边界

- 技能只从项目里受版本管理的 `server/skills/` 读：路径由 `import.meta.url` 计算，**不用 `process.cwd()`**，
  本地和 Vercel 打包后都能找到（打包配置见根目录 `vercel.json` 的 `functions["api/chat.mjs"].includeFiles`）。
- `load_skill` 工具只按**已加载成功的技能名**查表，不拼路径、不读文件、不接受目录以外的路径。
  名字不存在（包括 `../../etc/passwd` 这类写法）一律返回 `ok: false`。
- `load_skill` **默认关闭**，只有环境变量 `AGENT_SKILL_TOOL=1` 才挂到工具表里。
  原因：现在的 flash 模型偏弱，多一个工具容易乱调；等第二期用真实模型评估后再决定是否默认打开。
- 关闭是**执行侧**也关的：工具表里摘掉只是不给模型看，模型仍可能凭历史消息、把调用写在正文里，
  或上游直接返回一个 `tool_calls` 硬发这个工具。`executeTool` 在开关不为严格 `true` 时直接
  返回 `ok: false`（「技能工具当前未启用，服务端拒绝执行 load_skill」），连查表都不做。
  黄金快照里 `skill-tool-forged-when-disabled` / `skill-tool-text-when-disabled` 两个场景守这条。

## 现有技能

| 技能 | 触发 | 说明 |
|---|---|---|
| `research` | 意图 `research` 自动预加载 | 先联网搜索再回答，产出结论与要点，不凭记忆编造 |
| `automation` | 意图 `automation` 自动预加载 | 用户在做重复性安排，直接创建自动化任务，不先聊一轮 |
| `research-report` | 报告判定命中时显式追加（`when: []`，不参与预加载） | 先分几个关键词检索真实资料，再按「结论 + 分节要点 + 来源编号」整理；结论必须能对上本轮检索到的资料，查不到就说明查不到 |

这两段的正文是从 `server/index.mjs` 里原来的 `RESEARCH_PROMPT` / `AUTOMATION_PROMPT` 逐字节搬过来的，
`server/agent-golden.snapshots.json` 里 `research-intent` / `automation-missed` / `automation-run` /
`automation-seed` 等场景的 `messages` 哈希就是「一个字都没错」的证据。
改这两段正文等于改线上行为，必须同步看黄金快照的差异。
