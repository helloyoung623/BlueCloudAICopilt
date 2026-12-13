# 接入 LangGraph.js 作为 Agent Harness

> 状态：进行中（1A、1B、1D 已完成；第二期调研报告已完成；1C 按产品负责人决定暂缓，故第一期**尚未**整体完成）

## 0. 先读这一节

这份文档同时给三类人看：

| 角色 | 读哪些章节 |
|---|---|
| **执行 AI**（写代码的） | 第 0–3 节全部 + 你当前负责的那个阶段（第 4 节里的一个小节）。其他阶段不要做。 |
| **验收 AI**（审 PR 的） | 第 0–3 节 + 当前阶段的「验收清单」+ 第 6 节验收流程。 |
| **产品负责人** | 第 1、2、5、7 节。 |

**执行 AI 的铁律（违反任何一条，PR 直接打回）：**

1. 开工前先读完仓库根目录的 `AGENTS.md`，按里面的规则用 **独立 worktree + 独立分支** 工作，不要在主目录改东西。
2. **一次只做一个阶段**，一个阶段一个 PR。不要顺手做下一个阶段，也不要顺手「优化」无关代码。
3. 本文档写了「照抄」「原样搬运」的地方，**一个字都不许改**（包括中文注释、提示词、正则）。
4. 本文档没写到、你又拿不准的地方，**停下来，在 PR 描述的「待确认问题」里写清楚**，不要猜。
5. 不许修改已有测试的断言来让测试通过。已有测试失败 = 你改坏了行为，回去修代码。唯一例外是本文档明确写了「允许更新快照」的场景。
6. 不许新增本文档「依赖清单」以外的 npm 包。
7. 不许把任何 API Key、密码、数据库连接串写进代码、测试或文档。
8. 提交 PR 前必须本地跑 `pnpm check` 并全部通过；在 PR 描述里贴出最后 20 行输出。

## 1. 背景与目标

### 1.1 现状

- 主聊天的 Agent 循环全部写在 `server/index.mjs` 的 `handleChat()` 里（约 700 行）。它是手写的 while 循环：调模型 → 执行工具 → 结果回灌 → 再调模型，中间夹了大量针对弱模型的补丁（重复调用吸收、纸面工具调用代执行、只出 JSON 重试、提工具不调重试、漏项补做、结果自检重写、推荐追问）。
- 前端通过自研 SSE 事件（`run.start` / `intent.mode` / `plan.summary` / `tool.call` / `tool.result` / `verify.*` / `answer.start` / `message.delta` / `answer.end` / `run.end` / `run.error`）展示执行过程，解析在 `src/app/agent-client.ts` 和 `src/app/chat/agent-stream.ts`。
- 模型：智谱（`glm-4-flash`）和 DeepSeek（`deepseek-v4.1-flash-...`），都走 OpenAI 兼容接口，靠密码开关 + HMAC 凭证解锁（`server/model-access.mjs`），失败时由 `withModelFallback` 按顺序降级。
- 部署：Vercel，`api/chat.mjs` 直接复用 `server/index.mjs` 的 `handleChat`。没有数据库。
- 真实可用的工具只有：当前时间、计算、天气、联网搜索、股票行情、创建自动化任务（只保存配置）。

### 1.2 问题

1. 循环是手写的，没有「暂停 → 等人审批 → 从断点继续」的能力，也没有持久化的运行状态。
2. 新增一种业务能力只能改 `handleChat` 和系统提示词，没有可插拔的 Skill 机制。
3. 模型选择是写死的顺序（DeepSeek 优先），不能按任务类型挑模型。

### 1.3 目标（按顺序，一期一期做）

| 期 | 内容 | 本文档里的详细程度 |
|---|---|---|
| **第一期** | 只换 harness 底座，**现有能力和行为保持不变**；同时建好四项基础能力：多模型自动路由、细粒度运行事件、高危操作审批暂停、Skill 机制 | **详细到可以直接照做**（第 4 节，拆成 1A–1D 四个 PR） |
| 第二期 | 调研 / 资料整理：联网搜索后产出结构化报告 | 只有大纲和待确认问题（第 5 节），开工前另写详细方案 |
| 第三期 | 真实生成 Word / Excel / PPT 文件并可下载 | 同上 |
| 第四期 | 自动化任务真的按计划在后台执行 | 同上 |
| 第五期 | 资料库：上传文件后可以被检索和引用 | 同上 |

## 2. 已确认的决策（不要再讨论）

| 事项 | 决定 |
|---|---|
| Harness | **LangGraph.js**（`@langchain/langgraph`），不用 Python 版，不用 OpenHarness |
| 模型 | 只用智谱 + DeepSeek，**保留现有密码开关和 HMAC 凭证**，一行都不改它的安全逻辑 |
| 模型切换方式 | **系统按任务类型自动选**：简单任务用快模型，复杂任务用强模型；只在用户已解锁的模型里选；失败仍按顺序降级 |
| 前端事件协议 | **保留现有自研 SSE 事件**，后端把 LangGraph 的运行过程映射成这些事件；新增事件只做加法 |
| 高危操作（需要人工审批） | **删除任何数据**、**覆盖或修改已有文件**。创建自动化任务、发邮件等**不算**高危 |
| 部署 | **零预算**：继续用 **Vercel Hobby（免费版）**，开启 Fluid compute 后函数最长 300 秒（2026-12 官方文档：Hobby 默认和上限都是 300 秒）；数据库用 **Neon 免费版**（每个项目 1 GB 存储、每月 100 CU 小时，空闲自动休眠），通过 Vercel Marketplace 创建，自动注入 `DATABASE_URL`。**不许引入任何需要付费的服务。** |
| Skill 来源 | 开发者在仓库里写 `SKILL.md`，走 PR 上线；界面上传以后再说 |
| 演示模式 | **必须继续可用** |
| 模型名 / 降级情况 | **界面上不显示**（2026-12-12 产品确认）。后端照常下发 `model.selected` / `model.fallback` 事件供排查问题用，前端只加类型定义、不渲染 |
| 验收方式 | 每个阶段一个 PR → 执行 AI 提 PR → 验收 AI 按清单审核 → 产品负责人合并 |
| 第一期是否接邮件 | 不接 |

## 3. 总体设计

### 3.1 结构图

```text
浏览器（现有 UI，基本不动）
   │  POST /api/chat           （开始一轮）
   │  POST /api/chat-resume    （1C 新增：审批后继续）
   ▼
server/index.mjs  handleChat / handleChatResume
   │  1. 校验凭证 → resolveChatModels（不改）
   │  2. model-router 选模型顺序（1B 新增）
   │  3. 组装 RunContext（res、SSE 发送器、AbortController、模型配置、callModel…）
   │  4. graph.invoke / graph.stream
   ▼
server/agent-graph.mjs（1A 新增）—— LangGraph StateGraph
   START → route ─┬─► workbench ─► END
                  └─► agent ─┬─► tools ─► agent …（循环）
                             ├─► approval ─► tools（1C 新增，仅高危调用）
                             ├─► finalize ─► END
                             └─► END
   │
   ├─ 状态持久化：checkpointer（1C：Postgres；本地无 DATABASE_URL 时用内存）
   ├─ 工具：server/tools.mjs（不改执行逻辑）+ server/tool-policy.mjs（1C：风险等级）
   └─ Skill：server/skills/<name>/SKILL.md + server/skills.mjs（1D）
```

### 3.2 关键原则

1. **搬运，不重写。** 1A 的本质是把 `handleChat` 里的 while 循环拆进 LangGraph 的节点，每段逻辑原样搬过去。所有弱模型补丁一条都不能丢。
2. **用「黄金快照测试」守住行为。** 1A 第一步先在**旧代码**上录下一批场景的 SSE 事件序列和发给模型的请求摘要，之后每次改动都必须和快照完全一致。这是整个第一期最重要的安全网。
3. **图的状态只放可序列化的普通数据。** `res`、`AbortController`、模型配置（含 API Key）、函数，一律放在 RunContext（闭包）里，**绝不进图状态**，否则 1C 接 Postgres 后 API Key 会被写进数据库。
4. **节点不直接抛异常给用户。** 连接关闭（用户点停止）时，节点返回 `{ next: 'end' }` 安静结束，和现在 `if (closed) return` 的语义一致。
5. **SSE 事件只做加法。** 已有事件的名字、字段、顺序都不改。

### 3.3 依赖清单（只允许这些）

| 包 | 版本 | 哪个阶段加 |
|---|---|---|
| `@langchain/langgraph` | `1.8.0`（精确版本，不带 `^`） | 1A |
| `@langchain/core` | `1.5.4`（精确版本） | 1A |
| `@langchain/langgraph-checkpoint-postgres` | `1.2.0`（精确版本） | 1C |

安装命令（必须用这个 pnpm 版本，否则 lockfile 会冲突）：

```bash
corepack pnpm@10.34.3 add -E @langchain/langgraph@1.8.0 @langchain/core@1.5.4
```

装完检查：`git diff package.json` 只应多出这几行依赖；`pnpm-lock.yaml` 有变化是正常的。

**不要装** `@langchain/openai`、`langchain`、`deepagents`。模型调用继续用现有的 `fetchUpstream`（原因：智谱的流式输出有自己的怪癖，现有代码已经处理好了；换 SDK 等于重新踩坑）。

### 3.4 新增 / 修改文件总表

| 文件 | 阶段 | 说明 |
|---|---|---|
| `server/agent-golden.test.mjs` | 1A | 黄金快照测试 |
| `server/agent-golden.snapshots.json` | 1A | 快照数据（由测试生成） |
| `server/agent-graph.mjs` | 1A | 图的状态定义、节点、构建函数 |
| `server/agent-graph.test.mjs` | 1A | 图本身的单元测试（路由、递归上限） |
| `server/index.mjs` | 1A–1D | `handleChat` 改为驱动图；1C 加 `handleChatResume` 和路由 |
| `server/model-router.mjs` + `.test.mjs` | 1B | 按任务类型选模型顺序 |
| `server/model-access.mjs` | 1B | `withModelFallback` 加一个可选回调参数（只加不改） |
| `server/checkpointer.mjs` + `.test.mjs` | 1C | 选择 Postgres / 内存 checkpointer |
| `server/tool-policy.mjs` + `.test.mjs` | 1C | 工具风险等级、测试专用高危工具 |
| `api/chat-resume.mjs` | 1C | Vercel 上的审批恢复接口 |
| `src/app/agent-client.ts` | 1B、1C | 新事件类型；`resumeChat()` |
| `src/app/chat/agent-stream.ts`、`generation-state.ts` | 1C | 「已暂停」不是失败 |
| `src/app/chat/approval-card.tsx` | 1C | 审批卡片 |
| `server/skills.mjs` + `.test.mjs` | 1D | Skill 加载器 |
| `server/skills/<name>/SKILL.md` | 1D | Skill 文件 |
| `server/skills/README.md` | 1D | 怎么写 Skill、字段说明、加载边界 |
| `vercel.json` | 1C、1D | 函数时长、打包 skills 目录 |
| `package.json` 的 `test` 脚本 | 每个阶段 | 新测试文件必须加进去（AGENTS.md 规定） |
| `AGENTS.md`、`docs/README.md`、本文档 | 每个阶段 | 同步目录地图、已知限制、状态 |

---

## 4. 第一期：分 4 个 PR

**顺序固定：1A → 1B → 1C → 1D。** 上一个 PR 合并进 `main` 之后，下一个阶段才能从最新的 `main` 切分支。

### 4.1 阶段 1A：换底座，行为零变化（已完成）

**分支名：** `refactor/langgraph-harness`
**PR 标题：** `refactor: 主聊天 Agent 循环迁移到 LangGraph（行为不变）`

#### 1A-目标

用户在界面上看不出任何区别：同样的输入，产生**完全相同**的 SSE 事件序列，发给模型的请求也完全相同。

#### 1A-步骤 1：在旧代码上录黄金快照（必须最先做，单独一个 commit）

新建 `server/agent-golden.test.mjs`。写法参考 `server/agent-plan.test.mjs`（它已经演示了怎么造假请求、假响应、替换 `globalThis.fetch`、签模型凭证），**把需要的辅助函数复制过来**，不要 import 那个测试文件。

测试要做的事：

1. 对下面每个场景调用一次 `handleChat(req, res)`。
2. `globalThis.fetch` 替换成假实现：
   - 请求模型接口（URL 以 `/chat/completions` 结尾）时：按场景脚本**依次**返回预设的流式响应；同时把请求体记下来。
   - 请求其他地址（天气、搜索、RSS 等）时：返回固定的假数据，**不许真的联网**。
3. 把 `res` 收到的 SSE 文本解析成事件数组（可以 import `src/app/chat/agent-events.ts` 里的 `parseSseBuffer`，如果 node 无法直接 import `.ts`，就在测试里复制一份同样逻辑的解析函数）。
4. 对结果做**归一化**，去掉每次运行都会变的东西：
   - `callId` 形如 `fake_数字` 的，按出现顺序替换成 `fake_1`、`fake_2`…
   - 删除 `run.end.data.usage`。
   - 发给模型的请求体只保留：`model`、`tools` 里的函数名数组、`tool_choice`、`max_tokens`、`messages` 中每条的 `role` + 内容的 sha256 前 12 位 + `tool_calls` 的函数名。算哈希前，先用正则 `/【当前时间】[^。]*。/g` 把当前时间那一句替换成 `【当前时间】X。`。
5. 快照文件 `server/agent-golden.snapshots.json` 结构：`{ "<场景名>": { "events": [...], "modelRequests": [...] } }`。
6. 环境变量 `UPDATE_GOLDEN=1` 时把结果**写入**快照文件；否则读取快照并用 `assert.deepStrictEqual` 比较。

**必须覆盖的场景**（场景名照抄，括号里是怎么触发的。工具优先用 `calculate`，因为它不联网、结果固定）：

| 场景名 | 触发方式 |
|---|---|
| `plain-chat` | 模型直接回一段正文，不调工具 |
| `single-tool` | 第 1 次模型调用返回 `calculate` 的 tool_call，第 2 次返回正文 |
| `two-tools-one-round` | 一次返回两个不同参数的 `calculate` |
| `duplicate-tool-call` | 连续两轮返回**同参数**的 `calculate`（触发重复调用吸收）；再连续一次触发 `dupStreak >= 2` 收口 |
| `fake-tool-text` | 模型正文是 `calculate {"expression":"1+1"}`（触发纸面工具调用代执行） |
| `json-only-answer` | 第 1 次只返回计划 JSON（参考 `stripPlanJson` 会剥掉的格式），第 2 次返回正文 |
| `tool-mention-retry` | 正文是「您需要我调用工具来获取吗？」，第 2 次返回正文 |
| `automation-missed` | 用户说「每天早上9点提醒我喝水」，模型第 1 次直接回正文不调工具（触发漏项补做） |
| `step-capped` | 模型每次都返回新参数的 `calculate`，直到触发 `MAX_AGENT_STEPS` |
| `verify-rewrite` | 先读 `server/verify.mjs`，构造一个让 `verifyAnswer` 判定不通过的回答，第 2 次（重写）返回合格正文 |
| `workbench-round` | `body.workbench = true`，模型返回合法页面结构（复制 `agent-plan.test.mjs` 里的 `SAMPLE_PAGE`） |
| `research-intent` | 用户问「帮我调研一下最近国产大模型的价格变化」（应命中 research 意图，系统提示词里带调研提示），模型调用一次 `web_search` 后回正文 |
| `news-summary` | 「今天有什么新闻」，假搜索返回 2 条固定结果 |
| `model-fallback` | 同时配置 DeepSeek 和智谱；DeepSeek 返回 500，智谱返回正文 |
| `all-models-fail` | 所有模型都返回 500，应得到 `run.error` |
| `demo-mode` | 用演示凭证（看 `model-access.mjs` 里怎么签 demo 凭证） |
| `automation-run` | `body.automationRun = true`，确认工具表里没有 `create_automation` |
| `automation-seed` | 带合法的 `body.automationSeed`，模型返回 `create_automation` 调用 |

做完后：

```bash
UPDATE_GOLDEN=1 node --test server/agent-golden.test.mjs   # 生成快照
node --test server/agent-golden.test.mjs                    # 再跑一次，必须通过
node --test server/agent-golden.test.mjs                    # 再跑一次，必须通过（确认结果稳定、不随时间变化）
```

把这个测试加进 `package.json` 的 `test` 脚本，然后**单独提交**：`test: 为主聊天 Agent 循环录制黄金快照`。

> 如果某个场景录出来的结果每次都不一样，说明还有没归一化的东西。找出来加进归一化规则，**不要删场景**。实在搞不定的写进 PR 的「待确认问题」。

#### 1A-步骤 2：安装依赖

按 3.3 节的命令安装，单独提交：`chore: 引入 LangGraph.js`。

#### 1A-步骤 3：新建 `server/agent-graph.mjs`

照下面的骨架写。**注释里写了每个节点应该从 `handleChat` 搬哪段代码。**

```js
// 主聊天 Agent 的 LangGraph 图。
// 只放可序列化的数据进状态；res / AbortController / 模型配置（含 API Key）/ 函数
// 一律走 ctx（每次请求新建的 RunContext），绝不能进状态，否则接 Postgres 后会被持久化。
import { Annotation, StateGraph, START, END } from '@langchain/langgraph'

// 所有字段都用「后写覆盖」：节点返回新值即替换，不做合并。
// 节点必须返回新数组 / 新对象（[...old, x]），不许原地修改 state 里的数组。
export const ChatState = Annotation.Root({
  // 请求里的输入，在整轮里不变（1C 恢复运行时要靠它，所以必须放在状态里）
  input: Annotation(),          // { messages, lastUserContent, intentMode, workbenchRound, demoMode, automationSeed, activeToolNames }
  conversation: Annotation(),   // OpenAI 格式消息数组，等同原来的 conversation
  step: Annotation(),
  capped: Annotation(),
  dupStreak: Annotation(),
  flags: Annotation(),          // { automationTried, jsonRetried, toolMentionRetried, fakeToolTried }
  toolLog: Annotation(),
  toolCache: Annotation(),      // 普通对象 { [key]: output }。原来是 Map，Map 不能序列化，必须改成对象
  collectedSources: Annotation(),
  clarifyQuestion: Annotation(),
  pending: Annotation(),        // { calls: [...], source: 'model' | 'fake' } | null，等待 tools 节点执行的调用
  final: Annotation(),          // { answer, text, textChunks, newsFailed } | null，交给 finalize 节点
  next: Annotation(),           // 'agent' | 'tools' | 'finalize' | 'end'
})

export const RECURSION_LIMIT = 100

export function initialChatState(input, conversation) {
  return {
    input,
    conversation,
    step: 0,
    capped: false,
    dupStreak: 0,
    flags: { automationTried: false, jsonRetried: false, toolMentionRetried: false, fakeToolTried: false },
    toolLog: [],
    toolCache: {},
    collectedSources: [],
    clarifyQuestion: '',
    pending: null,
    final: null,
    next: 'agent',
  }
}

/**
 * @param {object} ctx  RunContext，见 server/index.mjs 里的 createRunContext
 * @param {{ checkpointer?: any }} [options]
 */
export function buildChatGraph(ctx, options = {}) {
  // route：原 handleChat 里 `if (workbenchRound) { … return }` 的分叉
  const route = state => (state.input.workbenchRound ? 'workbench' : 'agent')

  // workbench：直接调用 ctx.runWorkbenchRound()（原 if (workbenchRound) {…} 整块搬进 index.mjs 的一个函数）
  async function workbench() {
    await ctx.runWorkbenchRound()
    return { next: 'end' }
  }

  // agent：原 while(true) 循环体里「调模型」到「决定下一步」的全部逻辑：
  //   步数用尽 capped 提示 → newsFailed 判断 → callModel →
  //   toolCalls 为空时：漏项补做 / 只出 JSON 重试 / 纸面工具调用 / 提工具不调重试 / clarifyQuestion 纠正 →
  //       真正收口时把 answer 等写进 final，next='finalize'
  //       纸面工具调用：不要在这里执行，写进 pending（source:'fake'），next='tools'
  //   capped 且仍要调工具 → 原样发兜底文案 + run.end，next='end'
  //   把 assistant(tool_calls) 推进 conversation →
  //   重复调用吸收（整轮都命中缓存）→ 回灌缓存结果，next='agent'
  //   否则 pending = { calls: toolCalls, source: 'model' }，next='tools'
  // 原来的 `step++; continue` 一律改成「返回 step: state.step + 1, next: 'agent'」。
  // 原来的 `if (closed) return` 一律改成 `if (ctx.isClosed()) return { next: 'end' }`。
  async function agent(state) { /* 搬运 */ }

  // tools：原「const plan = buildPlanRound(toolCalls) …… for (const tc of toolCalls) {…} step++」整段，
  //   以及原纸面工具调用分支里「plan.summary → tool.call → executeTool → tool.result」那段。
  //   source === 'fake' 时保持原纸面分支的差异：不套 automationSeed、userText 用 lastUserContent、
  //   toolLog 不写 raw、不写 toolCache、额外 push 那条空 content 的 assistant 消息（原代码在纸面分支里 push 的）。
  //   结束后 pending=null, step+1, next='agent'。
  async function tools(state) { /* 搬运 */ }

  // finalize：原「结果自检」到「run.end」整段（verify.* → answer.* → message.delta → 推荐追问 → run.end）
  async function finalize(state) { /* 搬运 */ return { next: 'end' } }

  const pick = state => state.next

  return new StateGraph(ChatState)
    .addNode('workbench', workbench)
    .addNode('agent', agent)
    .addNode('tools', tools)
    .addNode('finalize', finalize)
    .addConditionalEdges(START, route, ['workbench', 'agent'])
    .addEdge('workbench', END)
    .addConditionalEdges('agent', pick, { agent: 'agent', tools: 'tools', finalize: 'finalize', end: END })
    .addConditionalEdges('tools', pick, { agent: 'agent', end: END })
    .addEdge('finalize', END)
    .compile(options.checkpointer ? { checkpointer: options.checkpointer } : {})
}
```

**容易踩的坑（每条都必须处理）：**

| 坑 | 正确做法 |
|---|---|
| LangGraph 默认递归上限是 25 步；原循环最多 12 步工具 + 若干次重试，每步会走 agent 和 tools 两个节点，会超 | `invoke` 时传 `recursionLimit: RECURSION_LIMIT`（100） |
| `toolCache` 原来是 `Map` | 改成普通对象，`has` 改成 `key in obj`，`set` 改成返回 `{ ...obj, [key]: value }` |
| 原 `callModelOnce` / `callModel` / `rewriteAnswer` / `checkNewsSummary` 默认读闭包里的 `conversation`、`activeTools` | 改成**必须显式传入** `messages` 和 `tools`，节点里传 `state.conversation`。逻辑其他部分不动 |
| `usage` 原来是闭包变量 | 留在 ctx 上（`ctx.usage`），不进状态 |
| 原代码里 `lastUserContent` 和 `[...messages].reverse().find(...)` 被算了好几次 | 统一用 `state.input.lastUserContent`，值完全一样 |
| 节点里抛异常 | 不要在节点里 try/catch 吞掉；让它冒到 `handleChat` 外层原来那个 `catch`，照旧发 `run.error` |
| `activeTools`（schema 数组）不能放进状态 | 状态里放 `activeToolNames`（字符串数组），ctx 里放 `activeTools`。`parsedName` 的判断改用名字数组 |

#### 1A-步骤 4：改 `server/index.mjs` 的 `handleChat`

1. 从「读 body」到「写 SSE 响应头 + 发 `run.start` + 发 `intent.mode`」这一段**不动**。
2. 把 `callModelOnce`、`callModel`、`rewriteAnswer`、`checkNewsSummary` 按上面的坑表改成显式传参，其他不动。
3. 把原 `if (workbenchRound) { … }` 整块原样搬进 `handleChat` 内部的一个函数 `async function runWorkbenchRound() { … }`（里面的 `return` 保持原样）。
4. 组装 ctx：

```js
const ctx = {
  res,
  emit: (event, payload) => sse(res, event, payload),
  isClosed: () => closed,
  signal: controller.signal,
  modelConfigs,
  activeTools,
  automationSeed,
  callModel,
  rewriteAnswer,
  checkNewsSummary,
  runWorkbenchRound,
  usage: null,
}
```

5. 原 `try { …while… } catch { run.error } finally { … }` 改为：

```js
try {
  const graph = buildChatGraph(ctx)
  await graph.invoke(initialChatState(input, conversation), { recursionLimit: RECURSION_LIMIT })
} catch (error) {
  // 原 catch 块原样保留
} finally {
  // 原 finally 块原样保留
}
```

6. `run.end` 里用到的 `usage` 改成读 `ctx.usage`。

#### 1A-步骤 5：新建 `server/agent-graph.test.mjs`

只测图本身的结构，不要重复黄金快照已经覆盖的东西：

- `buildChatGraph` 在 `workbenchRound: true` 时只走 workbench 节点（用假 ctx，记录被调用的函数）。
- 假 ctx 让 agent 节点连续 30 次返回 `next: 'agent'` 时，图**不会**报递归上限错误（验证 `RECURSION_LIMIT` 生效）。
- `initialChatState` 返回的对象可以被 `JSON.parse(JSON.stringify(x))` 原样还原（验证状态可序列化）。

#### 1A-步骤 6：自测

```bash
node --test server/agent-golden.test.mjs     # 必须全过，快照文件不许有改动
node --test server/agent-plan.test.mjs server/model-fallback.test.mjs server/agent-graph.test.mjs
git diff origin/main -- server/agent-golden.snapshots.json   # 和步骤 1 的 commit 比必须没有差异
pnpm check
pnpm test:browser
```

#### 1A-步骤 7：更新文档

- 本文档顶部状态改为「进行中」，并在 1A 小节标题后加 `（已完成）`。
- `docs/README.md` 的开发方案表追加本方案一行（如果还没有）。
- `AGENTS.md` 目录地图里 `server/` 那行的说明补一句「主聊天 Agent 图在 `agent-graph.mjs`」。

#### 1A-验收清单（验收 AI 逐条打勾）

- [ ] 第一个 commit 只包含黄金测试和快照，并且是在**旧代码**上生成的（`git show <第一个commit> --stat` 里不能有 `server/index.mjs`）。
- [ ] 快照覆盖了 4.1 表格里的全部 18 个场景（`node -e "console.log(Object.keys(require('./server/agent-golden.snapshots.json')).length)"` 输出 18，场景名逐一对照）。
- [ ] 第一个 commit 之后，快照文件**没有任何改动**：`git diff <第一个commit> HEAD -- server/agent-golden.snapshots.json` 输出为空。
- [ ] 把快照里任意一个事件的 label 手动改一个字，`node --test server/agent-golden.test.mjs` 会失败（验证测试真的在比较；改完要还原）。
- [ ] `package.json` 只新增了 `@langchain/langgraph` 和 `@langchain/core` 两个依赖，并且都是精确版本。
- [ ] `server/agent-graph.mjs` 的状态里**没有** `apiKey`、`res`、`controller`、函数。搜索：`grep -n "apiKey\|modelConfigs" server/agent-graph.mjs` 只能出现在注释或 `ctx.` 访问里。
- [ ] `invoke` 带了 `recursionLimit`。
- [ ] 原 `handleChat` 里的全部补丁都还在。逐一搜索这些关键字，每个都必须能在新代码里找到：`automationTried`、`jsonRetried`、`toolMentionRetried`、`fakeToolTried`、`dupStreak`、`clarifyQuestion`、`newsFailed`、`verify.retry`、`generateFollowUps`、`automationSeed && tc.function.name === 'create_automation'`。
- [ ] 已有测试文件 `git diff origin/main -- server/*.test.mjs tests/` 里**除了新增文件外没有改动**。
- [ ] `pnpm check` 全绿；`pnpm test:browser` 全绿；GitHub CI 全绿。
- [ ] **人工冒烟**（在 Vercel Preview 部署上，用真实模型）：普通聊天、「帮我算 128*36+50」、「今天重庆天气」、「每天早上 9 点提醒我喝水」、打开构建工作台开关发「做一个项目管理工作台」、演示模式问一个问题、发出后立刻点停止。表现与线上生产环境一致。

---

### 4.2 阶段 1B：模型自动路由 + 运行事件补充

**分支名：** `feat/model-router`
**PR 标题：** `feat: 按任务类型自动选择模型`

#### 1B-目标

1. 在用户**已解锁**的模型里，按任务类型自动决定先用哪个：简单任务用快模型，复杂任务用强模型；失败照旧降级到另一个。
2. 后端新增两个 SSE 事件，告诉前端这一轮用的是哪个模型、有没有降级。**前端只加类型定义，不做界面展示**（产品已确认界面上不显示模型名和降级情况）。

#### 1B-设计

**模型分档**（环境变量，可选，有默认值）：

| 变量 | 默认值 | 含义 |
|---|---|---|
| `MODEL_ROUTE_FAST` | `zhipu` | 快模型 |
| `MODEL_ROUTE_STRONG` | `deepseek` | 强模型 |

值只允许 `zhipu` 或 `deepseek`，非法值按默认值处理，并在 `server/env.mjs` 的检查里给出 warning（参照该文件已有的 warnings 写法）。

**判定为「复杂任务」的规则**（纯规则、零延迟、可测试；满足任意一条就是复杂任务，否则是简单任务）：

1. `intent.mode` 是 `research`、`workbench`、`automation` 之一；
2. `body.automationRun === true` 或带合法 `automationSeed`；
3. 本轮用户原话去掉空白后超过 120 个字；
4. 本轮用户原话里出现 2 个及以上的连接词：`然后`、`并且`、`同时`、`再`、`另外`、`以及`、`；`（同一个词出现两次也算两个）。

**新文件 `server/model-router.mjs`：**

```js
// 按任务类型给「已解锁的模型」排顺序。只排序，不增不减：
// 哪些模型可用由 resolveChatModels（凭证 + 开关）决定，这里绝不放进新的模型。
export function classifyTask({ intentMode, automationRun, hasAutomationSeed, userText }) { /* 返回 { tier: 'fast'|'strong', reason: string } */ }

export function orderModels(models, tier, { fast = 'zhipu', strong = 'deepseek' } = {}) {
  /* models 是 resolveChatModels 返回的 [{ model, config }]。
     把 tier 对应的模型挪到最前面，其余保持原有相对顺序；目标模型不在列表里时原样返回。 */
}
```

**`handleChat` 的改动：**

- 在 `resolveChatModels` 之后、组装 `modelConfigs` 之前，调用 `classifyTask` + `orderModels`。
- 演示模式（`selection.scope === 'demo'`）**不参与路由**，保持只用智谱。
- 发完 `intent.mode` 之后，紧接着发：
  `sse(res, 'model.selected', { model: '<zhipu|deepseek>', tier: '<fast|strong>', reason: '<规则说明>' })`
- `withModelFallback` 增加**可选**的第三个参数字段 `onFallback(fromConfig, toConfig, error)`，在换下一个模型前调用；`callModel` 里用它发：
  `sse(res, 'model.fallback', { from: '<id>', to: '<id>', reason: '<错误简述，不含 key 和 URL>' })`
  `fromConfig` / `toConfig` 里没有模型 id 的话，就在 `modelConfigs` 旁边同时保存一个 id 数组并按下标对应。**事件里绝不能出现 apiKey、baseUrl。**

**前端：** `src/app/agent-client.ts` 的 `AgentEvent` 联合类型里加上这两个事件的类型定义。不改任何 UI。

#### 1B-快照

- 允许更新快照的场景：**只有**因为路由导致模型顺序变化的场景（预期是 `plain-chat`、`single-tool` 等简单任务的 `modelRequests[].model` 变成智谱，以及所有场景都多出 `model.selected` 事件）。
- 更新方法：`UPDATE_GOLDEN=1 node --test server/agent-golden.test.mjs`，然后 `git diff server/agent-golden.snapshots.json`，**在 PR 描述里逐个场景说明每一处差异的原因**。
- 新增场景 `route-strong-research`（调研类问题，应先用 DeepSeek）和 `route-fallback-event`（强模型失败，应出现 `model.fallback` 事件）。

#### 1B-测试 `server/model-router.test.mjs`

- `classifyTask` 对 4 条规则各有一条命中用例，再加一条都不命中的用例。
- `orderModels`：只解锁一个模型时原样返回；两个都解锁时 fast/strong 各排一次；环境变量反过来配置时顺序跟着反过来。
- 演示凭证下不论什么任务都只有智谱（在 `server/model-access.test.mjs` 现有用例风格下新增，或放在 golden 场景里）。

#### 1B-验收清单

- [ ] `resolveChatModels` 函数体**没有改动**（`git diff origin/main -- server/model-access.mjs` 里只有 `withModelFallback` 新增的可选回调）。
- [ ] `orderModels` 不会让未解锁的模型出现在结果里（看测试，并自己读一遍实现）。
- [ ] `model.selected` / `model.fallback` 事件中没有 `apiKey`、`baseUrl`、`Authorization`：`grep -n "model.fallback\|model.selected" -A3 server/index.mjs` 人工确认。
- [ ] 快照差异与 PR 描述里的解释逐条对得上，没有解释不了的差异。
- [ ] `pnpm check`、`pnpm test:browser`、CI 全绿。
- [ ] 人工冒烟（Preview 部署）：两个模型都打开时，「你好」由智谱回答，「帮我调研一下 2026 年国内大模型价格战」由 DeepSeek 回答（看浏览器开发者工具 Network 里 `/api/chat` 的事件流里的 `model.selected`）；只开智谱时两者都由智谱回答。

---

### 4.3 阶段 1C：高危操作审批暂停 / 恢复（暂缓）

> **2026-12-12 产品负责人决定：本阶段暂缓，1D 先做。** 暂缓期间不实现审批卡片、不接数据库、
> 不加登录，也不新增任何删除 / 覆盖 / 修改已有文件的真实高危工具；`server/tool-policy.mjs`
> 与 `TOOL_RISK` 登记**本期不实现**（1D 里 `load_skill` 的 `TOOL_RISK = read` 登记随 1C 一起补，
> 现阶段不虚构一套审批系统去承接它）。1C 恢复时需要先补齐下面的「开工前提」，再按本节实现。

**分支名：** `feat/agent-approval`
**PR 标题：** `feat: 高危操作执行前暂停等待用户确认`

#### 1C-开工前提（产品负责人先完成，执行 AI 不要自己做）

1. 在 Vercel 项目的 Storage / Marketplace 里创建 Neon Postgres，**选 Free 免费档**（区域选离 `hkg1` 最近的新加坡），连接到本项目的 Preview 和 Production 环境，确认环境变量里出现了 `DATABASE_URL`（要用带 `-pooler` 的连接池地址）。不需要绑信用卡，也不需要升级 Vercel。
2. 执行 AI 本地开发**不需要**数据库：没有 `DATABASE_URL` 时自动用内存 checkpointer。
3. 免费额度说明：Neon 空闲 5 分钟后自动休眠，下次请求冷启动需要几百毫秒，这是正常现象，不算 bug。每次运行的检查点数据很小，1 GB 存储足够第一期使用；过期检查点的清理放到第四期统一处理。

#### 1C-目标

1. 工具有风险等级。等级为 `dangerous` 的调用，执行前图暂停，前端弹出确认卡片；用户点「确认执行」或「取消」后，从断点继续跑完这一轮。
2. 暂停后刷新页面，卡片还在，点了照样能继续（24 小时内）。
3. 现在的真实工具里**没有**高危工具（删除和覆盖文件在第三、五期才会出现）。所以本阶段用一个**测试专用**工具来验证整条链路。生产环境绝不能出现这个工具。

#### 1C-后端设计

**`server/tool-policy.mjs`**

```js
// 工具风险等级：read 只读；write 有副作用但不需要确认；dangerous 执行前必须由用户确认。
// 产品规则（2026-12-12）：删除任何数据、覆盖或修改已有文件 = dangerous；其他写操作 = write。
export const TOOL_RISK = {
  get_current_time: 'read',
  calculate: 'read',
  get_weather: 'read',
  web_search: 'read',
  stock_quote: 'read',
  create_automation: 'write',
}
export function riskOf(name) { return TOOL_RISK[name] ?? 'write' }   // 未登记的工具按 write 处理

// 测试专用高危工具：只有 AGENT_TEST_TOOLS=1 且不在 Vercel 生产环境（VERCEL_ENV !== 'production'）时才注册。
export const TEST_DANGEROUS_TOOL_NAME = 'debug_delete_note'
export function testToolsEnabled(env = process.env) { /* … */ }
```

`debug_delete_note` 的 schema：参数 `{ noteId: string }`，描述写「【测试专用】删除一条测试笔记」；执行时什么都不删，只返回 `{ ok: true, output: { deleted: true, noteId } }`。启用时把它加进 `activeTools`、`TOOL_META`（label「删除测试笔记」，icon 沿用一个已有的删除类图标；找不到就用 `'tool'`）和 `TOOL_RISK`（`dangerous`）。

**新增图节点 `approval`**（放在 `agent` 和 `tools` 之间）：

```js
import { interrupt, Command } from '@langchain/langgraph'

// 一次只处理一个「还没决定」的高危调用。interrupt 之前绝不能有任何副作用（不发 SSE、不执行工具），
// 因为恢复时 LangGraph 会从头重跑这个节点。
async function approval(state) {
  const decided = state.approvals ?? {}
  const call = state.pending.calls.find(c => riskOf(c.function.name) === 'dangerous' && !(c.id in decided))
  if (!call) return { next: 'tools' }
  const answer = interrupt({
    kind: 'approval',
    approvalId: call.id,
    tool: call.function.name,
    args: safeParse(call.function.arguments),
  })
  const ok = answer && answer.approvalId === call.id && answer.decision === 'approve'
  return { approvals: { ...decided, [call.id]: ok ? 'approve' : 'reject' }, next: 'approval' }
}
```

- 状态新增 `approvals` 字段（`{ [callId]: 'approve' | 'reject' }`），初始值 `{}`，每轮工具执行完（tools 节点结束时）清空。
- `agent` 节点原来返回 `next: 'tools'` 的地方，改为：pending 里有 dangerous 调用就 `next: 'approval'`，否则 `next: 'tools'`。
- `tools` 节点里，被拒绝的调用**不执行**，照常发 `tool.call` 和 `tool.result`，其中 `label` 用「已取消：<原动作文案>」，`ok: false`，`output: { rejected: true }`；回灌给模型的 tool 消息内容是 `{"rejected":true,"message":"用户拒绝了这个操作。不要重试，直接告诉用户已取消。"}`。
- 图编译时传入 checkpointer。

**`server/checkpointer.mjs`**

```js
// 有 DATABASE_URL → PostgresSaver（首次使用时 setup 一次，结果缓存）；
// 没有 → 本地开发用进程内 MemorySaver（单例）；
// Vercel 生产环境（VERCEL_ENV === 'production'）没有 DATABASE_URL → 返回错误，由 getStartupErrors 报出来。
export async function getCheckpointer() { /* … */ }
```

`getStartupErrors()`（`server/index.mjs` 里已有）补一条：生产环境缺 `DATABASE_URL` 时报错，文案「生产环境缺少 DATABASE_URL：审批暂停需要数据库保存运行状态」。

**`handleChat` 改动：**

- 每轮生成 `threadId = crypto.randomUUID()`，`invoke` 的 config 带 `configurable: { thread_id: threadId }`。
- 改用 `graph.stream(…, { streamMode: 'updates', … })` 驱动，逐块检查：出现 `__interrupt__` 时，取出 interrupt 的 value，发：
  1. `sse(res, 'approval.required', { threadId, approvalId, tool, label, summary, args, risk: 'dangerous' })`：`label` 用 `describeToolAction(tool, args)`，`summary` 用一句中文「执行前需要你确认：<label>」；
  2. `sse(res, 'run.paused', { threadId, approvalId })`；
  然后正常结束响应（走原 finally）。

**新接口 `POST /api/chat-resume`**（本地：`server/index.mjs` 路由表里加一条；Vercel：新建 `api/chat-resume.mjs`，照抄 `api/chat.mjs` 的限流、大小检查和错误处理，只把调用换成 `handleChatResume`）。

请求体：`{ threadId, approvalId, decision: 'approve' | 'reject', model, modelToken }`

`handleChatResume` 流程：

1. 校验字段：`threadId` 必须是 UUID 格式，`decision` 只能是两个值之一，否则返回 400。
2. 照 `handleChat` 的方式调用 `resolveChatModels` 校验凭证（凭证失效返回 403），再按状态里保存的 `input` 重新跑路由（1B），得到 `modelConfigs`。**模型配置不从数据库取。**
3. `graph.getState({ configurable: { thread_id: threadId } })`：
   - 找不到，或者没有待处理的 interrupt → 409，`{ error: '这个操作已经处理过或不存在' }`；
   - 待处理 interrupt 的 `approvalId` 和请求里的不一致 → 409；
   - 检查点创建时间早于 24 小时前 → 410，`{ error: '确认已过期，请重新发起' }`。
4. 写 SSE 响应头，发 `sse(res, 'run.resume', { threadId, approvalId, decision })`，然后 `graph.stream(new Command({ resume: { approvalId, decision } }), sameConfig)`，后续逻辑和 `handleChat` 共用（把驱动循环抽成一个函数 `driveGraph(graph, input, config, ctx)`，两边都调用）。
5. 可能再次遇到下一个高危调用，再次暂停，流程相同。

**`vercel.json`**：加上顶层字段 `"fluid": true`（显式开启 Fluid compute；Hobby 免费版只有开启 Fluid compute 才能跑到 300 秒），以及 `"functions": { "api/chat.mjs": { "maxDuration": 300 }, "api/chat-resume.mjs": { "maxDuration": 300 } }`。同时把两个文件里的 `export const maxDuration` 改成 300，注释改为「Vercel Hobby + Fluid compute 上限 300s」。**不要**写超过 300 的值，否则免费版部署会失败。

#### 1C-前端设计

1. **`src/app/agent-client.ts`**
   - `AgentEvent` 联合类型加上：`approval.required`、`run.paused`、`run.resume`。
   - 新函数 `resumeChat({ threadId, approvalId, decision, model, modelToken, signal, onEvent })`：`POST /api/chat-resume`，响应流的解析逻辑和 `streamChat` 共用（把解析循环抽成内部函数，不要复制粘贴）。
2. **`src/app/chat/generation-state.ts`**：`classifyStreamEnd` 增加入参 `sawRunPaused`；为 true 时返回新的结果 `"paused"`（优先级排在 `aborted` 之后、`sawRunEnd` 之前）。同步更新它的类型定义和已有测试文件 `generation-state.test.mjs`（只能**新增**用例，不能改原有用例）。
3. **`src/app/chat/agent-stream.ts`**：识别 `run.paused`：不当作失败，不弹错误提示，保留本轮的执行过程，发送按钮恢复可用；新增回调 `callbacks.onPaused(approval)`。
4. **审批状态持久化**：把待审批信息 `{ threadId, approvalId, label, summary, status: 'pending' | 'approved' | 'rejected' | 'expired' }` 存进这条 assistant 消息上（在 `src/app/chat/types.ts` 的消息类型里新增可选字段 `approval`），复用现有的会话持久化，这样刷新后还能显示。
5. **新组件 `src/app/chat/approval-card.tsx`**，渲染在这一轮执行过程的末尾：
   - 标题：「需要你确认」
   - 正文：`summary`
   - 两个按钮：「确认执行」（主按钮）、「取消」（次按钮）。**先读 `guidelines/Guidelines.md`**，按钮样式复用 `src/app/components/ui/` 里已有的 Button，不要自己写样式。
   - 点击后：两个按钮立即禁用；调用 `resumeChat`；后续事件接回**同一条消息、同一个 runId** 的执行过程和正文（流程和首轮一样）。
   - 状态文案：`approved` →「已确认执行」，`rejected` →「已取消」，`expired`（接口返回 409/410）→「这个确认已失效」。
   - 用户在审批卡片待处理时又发了一条新消息：卡片状态改成 `expired`，不再调用接口。
6. **演示模式**：链路一样可用（演示凭证也能调用 resume）。

#### 1C-测试

- `server/tool-policy.test.mjs`：`riskOf` 的默认值；`testToolsEnabled` 在 `VERCEL_ENV=production` 时一定返回 false。
- `server/checkpointer.test.mjs`：无 `DATABASE_URL` 时返回 MemorySaver 并且是单例；生产环境无 `DATABASE_URL` 时报错。
- 黄金快照新增场景（设置 `AGENT_TEST_TOOLS=1`）：
  - `approval-pause`：模型调用 `debug_delete_note` → 事件流以 `approval.required` + `run.paused` 结束，并且**没有** `tool.result`。
  - `approval-approve`：接着调用 `handleChatResume` 传 approve → 出现 `run.resume`、`tool.call`、`tool.result(ok:true)`，最后是 `run.end`。
  - `approval-reject`：传 reject → `tool.result` 的 `ok:false`、`output.rejected:true`，最后是 `run.end`。
  - `approval-twice`：同一个 approvalId 恢复两次，第二次返回 409。
  - `approval-mixed`：同一轮里一个 `calculate` 加一个 `debug_delete_note`，暂停前 `calculate` **没有**被执行（看 `tool.result` 事件数）。
  - 其他已有场景的快照**不许变化**，只允许多出新场景（`AGENT_TEST_TOOLS` 只在新场景里开启，跑完立刻删掉这个环境变量）。
- `src/app/chat/generation-state.test.mjs`：新增 `paused` 用例。
- 浏览器回归 `tests/browser/agent-approval.test.mjs`：用 `tests/browser/harness.mjs` 的 mock `handleChat` 依次返回「暂停」和「恢复」的事件流，验证：出现卡片 → 点「确认执行」→ 按钮禁用 → 正文出现；刷新页面后卡片状态仍是「已确认执行」；另一条用例点「取消」后显示「已取消」。按 `AGENTS.md` 的要求在 `tests/browser/timings.json` 登记耗时。

#### 1C-文档

- `docs/README.md`「当前已知限制」表加一行：「操作审批：已有暂停/确认机制，但目前没有真实的高危工具；审批链接只靠不可猜的 threadId 保护，未绑定登录用户（产品没有真实登录）」。
- `.env.example` 加上 `DATABASE_URL=`、`AGENT_TEST_TOOLS=`、`MODEL_ROUTE_FAST=`、`MODEL_ROUTE_STRONG=`，并写一行注释说明用途（不写真实值）。

#### 1C-验收清单

- [ ] `approval` 节点在 `interrupt()` 之前没有任何副作用（读代码确认：没有 `ctx.emit`、没有 `executeTool`、没有写外部数据）。
- [ ] 状态里仍然没有任何 API Key：本地设置一个 `DATABASE_URL` 连到测试库，跑一次暂停，然后执行 `SELECT * FROM checkpoints` 等表，搜索 key 的前 6 位，必须搜不到。
- [ ] `debug_delete_note` 在 `VERCEL_ENV=production` 下绝对不会注册（看测试 + 读代码）。
- [ ] `handleChatResume` 对非 UUID 的 threadId 返回 400、对已处理的返回 409、对过期的返回 410、对无效凭证返回 403（每种都有测试）。
- [ ] 原有 18 个场景（以及 1B 新增的场景）的快照没有变化：`git diff origin/main -- server/agent-golden.snapshots.json` 里只有新增的 key。
- [ ] `classifyStreamEnd` 原有用例没改。
- [ ] 审批卡片按钮复用的是 `components/ui` 里的组件；文案和本文档完全一致。
- [ ] `pnpm check`、`pnpm test:browser`、CI 全绿。
- [ ] **人工冒烟（Preview 部署，需在 Preview 环境临时设置 `AGENT_TEST_TOOLS=1`，验收完删除）**：
  1. 发「帮我删除测试笔记 note-1」→ 出现确认卡片，执行过程停在那里，发送按钮可用；
  2. 刷新页面 → 卡片还在；点「确认执行」→ 继续执行并给出回答；
  3. 再发一次，点「取消」→ 回答里说明已取消；
  4. 再发一次，不点卡片，直接发一条新消息 → 旧卡片显示「这个确认已失效」；
  5. 普通问题（不涉及高危工具）的表现和 1B 一致；
  6. 冒烟结束后确认 Preview 环境已删除 `AGENT_TEST_TOOLS`。

---

### 4.4 阶段 1D：Skill 机制（已完成）

**分支名：** `feat/agent-skills`
**PR 标题：** `feat: 引入 SKILL.md 技能机制`

#### 1D-目标

1. 以后新增一种业务能力 = 在 `server/skills/` 下新建一个目录、写一个 `SKILL.md`，走 PR 上线，不用改 `handleChat`。
2. 把现有两段按意图追加的提示词（`RESEARCH_PROMPT`、`AUTOMATION_PROMPT`）迁成 Skill，**发给模型的提示词逐字节不变**（靠黄金快照证明）。
3. 提供让模型自己按需加载 Skill 的 `load_skill` 工具，但**默认关闭**（`AGENT_SKILL_TOOL=1` 才开）。原因：现在的 flash 模型偏弱，多一个工具可能让它乱调；第二期用真实模型评估后再决定是否默认打开。

#### 1D-为什么不用 deepagents

deepagents 会自带一套提示词、文件系统工具和子 agent。这些对现在的弱模型来说噪声太大，也会破坏 1A 守住的行为。我们只借用它的 Skill **文件格式**（与 Anthropic Agent Skills 的 `SKILL.md` 格式一致），加载器自己写，大约 100 行。

#### 1D-Skill 文件格式

路径：`server/skills/<技能名>/SKILL.md`。技能名只能用小写字母、数字和连字符，并且必须和目录名一致。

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
| `name` | 是 | 技能名，等于目录名 |
| `description` | 是 | 一句话说明，`load_skill` 打开时会列给模型看 |
| `when` | 否 | 意图列表（取值同 `intent.mode`）。命中时**自动预加载**，不需要模型调用工具 |
| `model_tier` | 否 | `fast` / `strong`。预加载命中时作为 1B 路由的额外输入：只要有任何一个命中的 Skill 是 strong，就按复杂任务处理 |
| `tools` | 否 | 这个 Skill 需要的工具名。本阶段只做校验：工具名必须存在于 `TOOL_SCHEMAS`，否则加载时报错 |

frontmatter 只支持 `key: value` 和 `key: [a, b]` 两种写法，**自己写解析函数，不引入 YAML 库**。

#### 1D-实现

**`server/skills.mjs`**

```js
export function parseSkill(text, dirName) { /* 返回 { name, description, when, modelTier, tools, body }，格式不对就抛出带文件名的错误 */ }
export function loadSkills(rootDir) { /* 读 rootDir 下每个子目录的 SKILL.md；名字重复或解析失败直接抛错 */ }
export function skillsForIntent(skills, intentMode) { /* 返回 when 包含 intentMode 的技能，按 name 排序 */ }
export function renderSkillCatalog(skills) { /* 生成「可用技能」清单文本，给 load_skill 模式用 */ }
```

- 模块加载时读取一次 `server/skills/`，结果缓存。路径用 `new URL('./skills/', import.meta.url)` 计算，不要依赖 `process.cwd()`。
- **迁移现有提示词**：`server/index.mjs` 里的 `RESEARCH_PROMPT`、`AUTOMATION_PROMPT` 是**数组 `.join('')`** 出来的字符串，并且都以 `'\n'` 开头。迁移规则：
  1. 在 node 里打印出这两个常量 join 之后的最终字符串（`JSON.stringify` 输出，能看清每个字符）。
  2. 去掉开头的那个 `\n`，剩下的内容作为 `SKILL.md` 的正文。原数组几段之间是**直接相连、没有换行**的，所以正文必须写成**一行**，中间不能插入换行。
  3. 解析时规定：正文 = frontmatter 结束标记 `---` 之后的内容，去掉开头的一个换行和末尾的所有换行。
  4. 拼进系统提示词时，每个 Skill 正文前面加一个 `'\n'`（还原原来开头的换行）。
  5. 删除这两个常量，原来使用它们的地方改为拼接 `skillsForIntent(...)` 的结果。
  6. 跑黄金快照：`research`、`automation` 相关场景的 `messages` 哈希必须不变。不一致说明多了或少了字符，修到一致为止。
- `load_skill` 工具（只有 `AGENT_SKILL_TOOL=1` 时注册）：
  - schema：`{ name: string }`，描述「按名称加载一个技能的完整说明。只有当用户需求明显匹配下面某个技能时才调用」。
  - 系统提示词末尾追加 `renderSkillCatalog` 的输出。
  - 执行：返回 `{ ok: true, output: { name, instructions: body } }`；名字不存在返回 `ok: false`。
  - `TOOL_META` 登记 label「加载技能」，`describeToolAction` 显示为「加载技能「<name>」」；`TOOL_RISK` 登记为 `read`。
- `vercel.json` 的两个函数配置加上 `"includeFiles": "server/skills/**"`。不加的话 Vercel 打包时不会带上 `.md` 文件，线上会读不到。
- 新建 `server/skills/README.md`，写清楚：怎么新建 Skill、字段说明、改完要跑哪些测试。`AGENTS.md` 的文件放置规范表加一行：「新的 Agent 技能 → `server/skills/<技能名>/SKILL.md`」。

#### 1D-测试 `server/skills.test.mjs`

- `parseSkill`：正常文件；缺少 `name`；`name` 和目录名不一致；`tools` 里写了不存在的工具；正文首尾换行的处理。
- `loadSkills`：用 `node:os` 的临时目录造两个技能；名字重复时报错。
- 真实目录 `server/skills/` 能加载成功，并且至少有 `research` 和 `automation` 两个技能（防止以后有人把格式写坏）。
- 黄金快照：已有场景**完全不变**。新增场景 `skill-tool-enabled`（`AGENT_SKILL_TOOL=1`，模型调用 `load_skill`）。

#### 1D-验收清单

- [ ] `git diff origin/main -- server/agent-golden.snapshots.json` 只有新增的 `skill-tool-enabled` 一个 key。这一条直接证明迁移后的提示词逐字节一致。
- [ ] `server/index.mjs` 里已经找不到 `RESEARCH_PROMPT`、`AUTOMATION_PROMPT` 的字符串内容。
- [ ] 不设置 `AGENT_SKILL_TOOL` 时工具表里没有 `load_skill`（快照里 `modelRequests[].tools` 可以证明）。
- [ ] 没有新增 YAML 解析依赖。
- [ ] `vercel.json` 有 `includeFiles`；**Preview 部署上**问一个调研类问题，能正常回答（证明线上读得到 Skill 文件）。
- [ ] `server/skills/README.md` 存在；`AGENTS.md` 已更新。
- [ ] `pnpm check`、`pnpm test:browser`、CI 全绿。
- [ ] 1D 合并后，本文档状态更新为「第一期已完成」。
  > 暂不适用：1C 已按产品负责人决定暂缓，第一期只剩 1D 完成，整体仍是「进行中」。文档顶部状态与
  > 4.3 小节已按这个口径标注。

#### 1D-实际实现说明（与上面条文的差异，验收时以这一节为准）

1. **`vercel.json` 没有「两个函数配置」。** 计划写这一条时的假设不成立：当前 `vercel.json` 只有
   `regions` 和 `rewrites`，一个函数的配置都没有。实际引用 `server/index.mjs`（也就是会读技能文件）
   的入口只有 `api/chat.mjs`，所以只给它加了 `"includeFiles": "server/skills/**"`；
   `api/model.mjs`、`api/model/demo.mjs`、`api/icon.mjs` 不读技能，不加。函数时长、内存、
   `maxDuration` 一律没动（零预算，不改 Production 配置）。
2. **技能目录解析不依赖 `process.cwd()`。** 用 `import.meta.url` 依次试
   `./skills/`、`../server/skills/`、`../skills/`，取第一个存在的目录：本地跑源码命中第一个，
   Vercel 打包后函数入口在 `api/` 下、`includeFiles` 带进来的文件保持项目相对路径，命中第二个。
   三个都不存在就抛错，错误信息列出试过的绝对路径。
3. **加载失败不静默。** `server/skills.mjs` 在模块加载时读一次并缓存；失败原因由
   `PROJECT_SKILLS_ERROR` 交给 `server/index.mjs` 的 `getStartupErrors()`，和「缺 API Key」同样
   处理：本地 `pnpm serve` 拒绝启动，`/api/chat` 直接 500 并带上原因。绝不带着缺失的提示词继续跑。
4. **`load_skill` 的执行经 `executeTool` 的 `context.loadSkill` 分发**，不在 `tools.mjs` 里
   `import` `skills.mjs`：`skills.mjs` 要 import `TOOL_SCHEMAS` 校验工具名，反向 import 会成环。
   工具函数只在 `AGENT_SKILL_TOOL=1` 时追加到工具表末尾，`TOOL_META` 里的 label 与
   `describeToolAction` 的「加载技能「<name>」」照计划实现；`TOOL_RISK` 登记随 1C 补。
5. **`load_skill` 只做名字精确匹配**（去掉首尾空白），不拼路径、不读文件。`../` 之类的输入直接
   `ok: false`，不存在「目录以外文件」这条路径。
6. **`model_tier` 只做「快 → 强」的单向提升**，而且放在意图判定之后：`research` / `automation`
   本来就由 `intent:*` 判成强模型，reason 保持原样，既有 `model.selected` 事件一个字都不变。
   新增技能若声明 `strong` 且 `when` 命中一个原本走快模型的意图，reason 是 `skill:<name>`。
7. 新增 `server/skills/README.md`（怎么写技能、字段、加载边界），`AGENTS.md` 的目录地图和
   文件放置规范各加一行。`server/skills.test.mjs` 已加进 `package.json` 的 `test` 脚本。
8. 黄金快照只新增 `skill-tool-enabled` 一个场景（`AGENT_SKILL_TOOL=1` + 模型调用 `load_skill`），
   其余 20 个场景逐字节不变 —— 这就是「迁移后提示词逐字节一致」和「默认关闭时工具表不变」的证据。
   测试文件顶部显式 `delete process.env.AGENT_SKILL_TOOL`，场景级变量跑完立刻还原。
9. **关闭是执行侧也关的。** 从工具表里摘掉只挡住「模型看到工具后正常调用」；模型仍可能凭历史消息、
   把调用写在正文里（`agent-graph` 的纸面调用分支），或上游直接返回一个 `tool_calls` 硬发过来。
   现在 `executeTool` 在 `context.skillToolEnabled !== true` 时直接返回
   `ok: false`（「技能工具当前未启用，服务端拒绝执行 load_skill」），连查表都不做；
   `agent-graph` 的两条执行路径（真实 `tool_calls` 与纸面调用）都显式传这个开关。
   黄金快照新增 `skill-tool-forged-when-disabled`（真实 `tool_calls` 越权）、
   `skill-tool-text-when-disabled`（正文里写调用）、`skill-tool-text-enabled`（开关打开后正文调用被执行）三场景守着。
10. **`when` 只接受真的会读技能正文的通道。** `workbench` 轮次由 `page-generator` 单独生成页面结构，
    那条链路根本不读技能正文，所以 `when: [workbench]` 是非法配置（`UNSUPPORTED_SKILL_INTENTS`），
    加载时明确报错，不静默收下。`when` 留空视为「只通过 `load_skill` 按需取用」。
    两个特殊通道**刻意不吃技能正文**且行为不变：自动化「立即执行」（`automationRun`）与
    「新建自动化任务」弹窗（`automationSeed`）各用固定提示词，黄金快照的 `automation-run` /
    `automation-seed` 场景守着它们。
11. **`/api/chat` 的 500 提示改成按真实原因生成。** 原来无论缺的是什么、甚至不是密钥问题，
    都写「（Vercel 项目环境变量缺 ZHIPU_API_KEY？）」，排查时容易一路查到密钥上去。
    现在只有错误文本里真的出现 `ZHIPU_API_KEY` / `DEEPSEEK_API_KEY` / `MODEL_SWITCH_SECRET` 才点名，
    否则明确写「下面就是真实原因，不是密钥问题」。错误正文（`errors.join('；')`）一字未改。

---

## 5. 第二至五期大纲（开工前要另写详细方案）

**这一节不是施工图。** 每期开工前，由验收 AI 或产品负责人先回答下面的「待确认问题」，再按第 4 节的粒度写详细方案追加到本文档，然后才能派给执行 AI。

### 5.1 第二期：调研 / 资料整理 → 结构化报告（已确认需求，方案已细化）

> 状态：**已完成**（2026-12-13 产品负责人确认需求并实施；实施结果与偏差见 5.1.10）。

#### 5.1.1 原大纲（保留，供对照）

- 新增 Skill `research-report`、只读工具 `fetch_page`、固定报告结构、复用 `verify.mjs` 检查来源。
- 原「待确认问题」的处理结果：
  1. **报告形态**：聊天里照常出正文（结构化 HTML），同时生成**可下载文件**；文件不依赖第三期，本期用服务端本地渲染 + 浏览器本地保存（详见 5.1.4）。
  2. **搜索服务**：不新增、不更换。继续用现有 `web_search`（Brave 有 key 时走 Brave，否则 Google 新闻 / Bing 新闻 RSS），不引入付费服务、不申请新账号。
  3. **报告规模**：结论摘要 ≤ 200 字；分节 1~6 个；每节要点 1~8 条、单条 ≤ 400 字；引用来源上限 12 个（超出按出现顺序截断）。详略仍由问题决定：问题窄则 1~2 节，问题宽则最多 6 节。
  4. **`AGENT_SKILL_TOOL`**：维持默认关闭。本期不依赖模型自己调 `load_skill`，报告正文由服务端显式取用（见 5.1.3）。

#### 5.1.2 已确认需求（产品负责人，2026-12-13）

1. 用户**要求实际调研**时：联网搜索真实资料 → 整理成报告 → 生成可下载文件。普通新闻查询、解释「什么是调研」不触发。
2. 复用现有回答下方的产物卡片与顶部产物面板，**不新增界面**；现有「本地示例：开始下载」的提示只留给旧示例产物，本期要真的能下载。
3. 支持 Word（.docx）、PDF（.pdf）、Markdown（.md）。按用户指定格式生成；未指定默认 Word；明确要求多种格式时每种各一份。
4. 报告含：结论摘要、分节正文、来源、资料不足/不确定之处。有依据的结论标注可追溯来源；猜测不得写成事实。
5. 文件存在当前浏览器，刷新后仍可下载；不承诺跨设备。浏览器存储失败必须明确提示，**不得出现无法下载的成功卡片**。
6. 只用现有搜索能力；没有足够资料时如实说明，不编造来源或结论。
7. 不购买服务、不升级 Vercel、不新建数据库、不改生产配置。
8. 不新增删除/覆盖/修改已有文件的高危工具（1C 仍暂缓）；报告下载不得覆盖用户已有文件。
9. 界面不显示模型名与降级信息；不新增未经确认的 UI。

#### 5.1.3 服务端设计

**① 何时算「要出报告」——新文件 `server/report-intent.mjs`**

`detectIntent`（`intent.mjs`）的 `mode` 值**一个都不改**（`chat / ppt / automation / research / workbench`）：改 `mode` 会让已有意图测试断言和既有快照里的 `intent.mode` 全部变化，而「资讯」和「调研」本来就同属 `research`。这里加一个**正交判定**：

```js
export const REPORT_FORMATS = ['docx', 'pdf', 'md']            // 默认顺序
export function detectReportRequest(text)                       // → { wants, formats, reason }
export function parseReportFormats(text, wants)                 // → ['docx'] | ['pdf'] | ['docx','pdf','md']
```

`wants` 规则（**全部满足**才出报告）：

1. 命中调研词：`调研 / 研究报告 / 调研报告 / 深度研究 / 行业(分析|研究) / 市场(分析|研究) / 竞品(分析|调研) / 趋势分析 / 分析报告 / 综述 / 梳理一下…(行业|市场|现状) / 盘点一下…(行业|市场|现状)`；
2. 命中**请求动作**：`帮我 / 帮忙 / 麻烦 / 请 / 给我 / 替我 / 为我 / 我要 / 我想 / 需要 / 做一份 / 写一份 / 出一份 / 生成一份 / 整理成 / 整理一份 / 调研一下`；
3. **不**命中解释型提问：`什么是 / 是什么 / 是什么意思 / 怎么(做|写|进行|样) / 如何(做|写|进行) / 为什么 / 有哪些(方法|类型|步骤|工具|技巧) / 介绍一下 / 科普`。

因此「今天有什么新闻」「什么是调研」「如何做用户调研」「分析一下这段代码」都不出报告，行为与现在一致。

`formats` 规则：显式格式词决定；`各一份 / 都要 / 每种格式 / 三种格式` → 全部三种；`不要/不用/别用 PDF` 这类否定会排除该格式；没有任何格式词 → `['docx']`。

**② 报告正文里的引用编号从哪来**

新增 `collectReportSources(toolLog)`（`server/report-build.mjs`）：只取本轮**成功**的 `web_search` 结果，按出现顺序去重（同 URL 只留一次），上限 12 条，返回 `[{ index, title, url, publisher? }]`。演示模式下搜索结果是模拟数据（无 url），照实收下并把整份报告标记为 `demo: true`。

**③ 结构化报告：一次独立的 JSON 调用**

新增 `server/report-build.mjs`：

```js
export const REPORT_PROMPT_MARK = '【调研报告整理】'   // 黄金快照据此识别这次调用
export function buildReportPrompt({ question, sources, draft, demo })
export function parseReportJson(raw)                    // 允许 ```json 包裹；失败返回 null
export function normalizeReport(parsed, { question, sources })  // 校验 + 收敛 + 来源对账
export function fallbackReport({ question, sources, draft })
export function renderReportHtml(report, { sources, demo })
```

模型输出（只输出 JSON，不带工具）：

```json
{ "title": "…", "summary": "一句话结论",
  "sections": [{ "heading": "…", "points": [{ "text": "…", "sources": [1, 3] }] }],
  "limitations": ["…"] }
```

`normalizeReport` 的硬规则（**来源必须对得上真实资料**，不是只看链接格式）：

- `sources` 里的编号必须是 `1..N` 的整数且落在本轮真实来源里，**越界或非整数一律丢弃**；
- 一条要点丢掉全部编号后 → 不进正文，改放进「资料不足与不确定之处」，写成「未能核实：<原文>（没有找到可对应的资料）」；
- 没有任何有效要点的分节整节丢弃；全部丢弃时走 `fallbackReport`；
- `title` ≤ 60 字、`summary` ≤ 200 字、每条 ≤ 400 字、分节 ≤ 6、每节要点 ≤ 8、`limitations` ≤ 6 条，超出截断；
- 报告对象**只允许**字符串和编号，不含 HTML；渲染时统一转义。

`fallbackReport`：把本轮草稿正文压成要点 + 真实来源清单，`limitations` 写明「本次只完成资料罗列，没有完成分节归纳」。**绝不新增来源**。

**④ 图里的新节点**

`server/agent-graph.mjs` 增 `report` 节点，`agent` 在「不再调工具、准备收口」的那一处按 `state.input.reportFormats.length` 决定 `next: 'report'`（否则仍是 `'finalize'`）。`report` 节点调用 `ctx.runReportTurn(state)`（与 `runWorkbenchRound` 同一套写法，重活放 `index.mjs` 的闭包里，状态里仍只有可序列化数据），自己发完 `answer.*` / `run.end` 后 `next: 'end'`。

报告轮次**不经过** `finalize`（避免既有 `verify.*` 顺序与「按工具记录重写正文」破坏已生成的结构化报告）；来源对账由 `normalizeReport` 在服务端完成，比 `verifyAnswer` 的「提到来源但没来源」更严格。

**⑤ SSE 事件（只做加法）**

新增一个事件，其余事件的名字、字段、顺序都不动：

```
event: report.file
data: { id, name, format: 'docx'|'pdf'|'md', mime, size, base64, demo?: true }
```

发送顺序：`plan.summary` + `tool.call`（执行过程复用现有步骤渲染，label「整理调研报告」、icon `react-generate`）→ `tool.result` → `report.file` × N → `answer.start` → `message.delta` → `answer.end` → `run.end`。**不新增界面**：步骤、正文、产物卡片、来源徽标都是现有元素。

**⑥ 文件怎么到浏览器**

服务端只渲染字节，**不落盘、不建存储**：把 `base64` 放进 `report.file` 事件（单文件上限 1.5 MB，超出则该格式降级为「生成失败」如实提示）。前端解码成 Blob，写进现有 IndexedDB（`bluecloud-file-content`，键就是事件里的 `id`，`crypto.randomUUID()`），消息上只留 `{ id, name, extension, size }` —— 与项目文件同一套持久化，刷新后仍能读回 Blob。**没有服务端文件、没有下载链接、不覆盖任何已有文件**。

**⑦ 超时与预算（按当前部署的真实时限，不假设升级）**

`api/chat.mjs` 现在 `maxDuration = 60`，本期**不改**这个值和 `vercel.json`。整轮预算按 60 s 设计：

- `TURN_BUDGET_MS = 55000`，从 `handleChat` 开始计时；
- 进报告阶段时 `remaining = 55000 - elapsed`；`remaining < 8000` → 不调模型，直接 `fallbackReport`；
- 报告 JSON 调用单模型超时 `min(25000, remaining - 5000)`，且受本轮 `controller.signal` 控制（用户停止 / 整轮超时立刻结束）；
- 渲染三份文件是同步计算（< 1 s），放在发 `answer.*` 之前完成，保证 `run.end` 一定能发出；
- 报告轮次**不生成推荐追问**（省掉一次模型调用，把时间留给报告本身）；`run.end` 的 `followUps` 为空数组。

**⑧ 失败、无资料、被停止、演示**

| 情况 | 行为 |
|---|---|
| 来源数 0 | 不发 `report.file`；正文明确「没有取得可确认的资料，因此没有生成报告」，并说明缺什么 |
| 来源 1~2 条 | 照常出报告，「资料不足与不确定之处」写明来源有限 |
| 模型 JSON 两次都不合法 / 超时 / 剩余时间不足 | `fallbackReport`：只罗列真实来源 + 草稿要点，正文说明「结构化整理未完成」 |
| 用户中途停止 | 节点立即返回，不再发任何事件；没有 `run.end`，前端按「已停止生成」收尾，不出现产物卡片 |
| 演示模式 | 报告照常生成，但正文、文件首页、文件名都带「演示」标识，`report.file.demo = true` |
| 文件渲染失败 | 该格式不发文件，正文说明哪种格式没生成成功（不静默） |

**⑨ Skill**

新增 `server/skills/research-report/SKILL.md`（`when: []`、`model_tier: strong`、`tools: [web_search]`）。**不写 `when: [research]`**：资讯与调研同属 `research` 意图，写进 `when` 会让「今天有什么新闻」也吃这段「整理成报告」的正文，违反「新闻查询不生成报告」。报告轮次由 `index.mjs` 在判定 `wants` 时**显式追加**这段正文（与 `skillsForIntent` 并列的第二个取用入口），文件格式、字段校验、加载失败处理全部复用现有 `skills.mjs`。`server/skills/README.md` 增加该通道说明。

#### 5.1.4 文件渲染（服务端）

新文件 `server/report-file.mjs`：

```js
export const REPORT_MIME = { docx: '…wordprocessingml.document', pdf: 'application/pdf', md: 'text/markdown; charset=utf-8' }
export async function renderReportFile(report, { format, sources, demo })   // → { bytes, mime, extension }
export function reportFileName(title, format, { demo })                     // 去掉 /\:*?"<>| 与控制字符、限长 60
```

- **Markdown**：`# 标题` → 生成时间 → 结论摘要 → 各节 `## 标题` + `- 要点 [1]` → 资料不足 → `## 参考来源`（`[1] 标题 — URL`）。
- **Word**：`docx`（MIT），A4、正文宋体/微软雅黑（`font: { ascii, eastAsia, hAnsi }`），标题用 `HeadingLevel`，来源用有序列表；**不嵌字体**（Word 用本机字体即可，中文本来就是 UTF-8 XML）。
- **PDF**：`pdfkit`（MIT）+ 随仓库携带的 `server/assets/fonts/NotoSansSC-Regular.ttf`（SIL OFL 1.1，见 5.1.5），注册为默认字体，自动分页、页脚页码。
- 三种格式内容同源（同一个 `report` 对象），只是排版不同；**不靠改扩展名冒充格式**。

`vercel.json` 的 `api/chat.mjs` 增加 `"server/assets/**"` 到 `includeFiles`（与现有 `server/skills/**` 同一行配置，函数时长/内存一律不动）。

#### 5.1.5 依赖与字体（许可证已核实）

| 包 | 版本（精确） | 许可证 | 用途 |
|---|---|---|---|
| `docx` | `9.16.2` | MIT | 生成 .docx |
| `pdfkit` | `0.15.2` | MIT | 生成 .pdf |
| `pdfjs-dist` | `4.10.38` | Apache-2.0 | **仅测试用**（devDependency），在 node 里提取 PDF 文本做断言 |

字体：`server/assets/fonts/NotoSansSC-Regular.ttf`（10 MB，SIL OFL 1.1，随仓库携带）+ `OFL.txt`；由上游可变字体 `NotoSansSC[wght].ttf` 在 `wght=400` 用 `fonttools` 生成静态实例（OFL 允许修改与再分发，保留许可证；`Noto` 不是保留字体名）。选静态实例而不是 OTF 的原因：`pdfkit` 对 CFF 子集化输出 68 KB、对静态 TTF 只输出 13 KB，渲染与文本提取都正常（已用 Chrome 截图 + pdfjs 提取实测）。

尝试过但**未采用**：`pdf-lib` + `@pdf-lib/fontkit`（子集化后中文字形丢失/错位，实测截图确认；完整嵌入则单文件 13 MB，无法放进 SSE）。依赖变更已更新 `pnpm-lock.yaml`。

#### 5.1.6 前端设计（不新增界面）

| 文件 | 改动 |
|---|---|
| `src/app/agent-client.ts` | `AgentEvent` 联合类型加 `report.file` |
| `src/app/chat/report-file.ts`（新） | `storeReportFile(event)`：base64 → Blob → `putFileContent`，失败返回 null；`downloadTaskArtifact(artifact)`：读 IndexedDB → 触发浏览器下载，返回 `downloaded / missing / sample` |
| `src/app/App.tsx` | 收到 `report.file` 就落盘，成功才把产物挂到本轮回答上（`runId` 匹配；`run.end` 之前的先挂到待挂队列） |
| `src/app/components/task-artifacts.tsx` | `TaskArtifact` 加可选 `source?: 'report'`；旧示例产物不带这个字段 |
| `src/app/chat/ChatView.tsx`、`src/app/chat/ChatHeader.tsx` | 下载按钮改为调用 `downloadTaskArtifact`：`report` 产物真下载；旧示例仍提示「本地示例：开始下载」；内容丢失时明确报错「文件内容已丢失，请重新生成」 |

**存储失败/丢失**：`putFileContent` 返回 false（隐私模式、配额不足、事务未提交）→ 不挂卡片 + `toast.error("报告文件保存失败，本次无法下载，请重试")`。用户清过浏览器数据导致 Blob 丢失 → 卡片仍在但点击时明确提示丢失，不假装成功。

**模式隔离**：产物 `id` 是随机 UUID，Blob 按 `id` 存；会话列表本来就按 `bluecloud.demo.` 前缀分区，所以演示/真实切换后不会互相看到卡片，也不会读到对方的文件。

#### 5.1.7 测试方案

**单元/集成（node:test）**

| 文件 | 覆盖 |
|---|---|
| `server/report-intent.test.mjs` | 触发（调研、指定 PDF/Markdown、各一份）、不触发（今日新闻、什么是调研、如何做调研、分析代码、闲聊）、格式解析与否定排除 |
| `server/report-build.test.mjs` | `collectReportSources` 去重/上限/演示来源；`normalizeReport` 越界编号丢弃、无来源要点转「未能核实」、空分节丢弃、长度截断；`fallbackReport` 不新增来源；`renderReportHtml` 含节标题与 `[n]`；演示标识 |
| `server/report-file.test.mjs` | 三种格式逐字节校验：docx 解压后 XML 含中文标题/要点/来源；pdf 用 pdfjs 提取文本含中文与来源；md 含 `[1]` 与 URL；演示横幅；文件名清洗 |
| `server/agent-golden.test.mjs` | 新场景 `report-success`（docx 一份）、`report-multi-format`（pdf+md）、`report-no-sources`（搜索失败→无文件、如实说明）、`report-demo`（演示标识）；既有 `research-intent` / `route-strong-research` 因本次预期行为变化更新（逐场景说明见 PR） |

**浏览器回归** `tests/browser/report-download.test.mjs`（`tests/browser/timings.json` 登记实测耗时）

1. 调研回答下方出现真实产物卡片；点击下载，落盘文件用 node 解析（docx/pdf/md 各一条）。
2. 顶部产物面板的同一份报告也能下载，且与卡片下载的文件字节一致。
3. 刷新页面后卡片还在、仍能下载（IndexedDB 持久化）。
4. IndexedDB 被禁用（`page.evaluateOnNewDocument` 打断 `indexedDB.open`）时：**没有卡片**，出现错误提示。
5. 切到演示模式：看不到真实模式的报告卡片（模式隔离）。

**回归**：`pnpm test`（含全部既有用例与快照）、`pnpm typecheck`、`pnpm build:check`、`pnpm test:browser`、GitHub CI。

#### 5.1.8 文档

- 本文档（5.1 即施工图；完成后状态改「已完成」）。
- `docs/README.md`「当前已知限制」：报告文件只存在当前浏览器、不跨设备；默认 Word；演示模式的内容是模拟数据；来源不足时的行为。
- `AGENTS.md` 目录地图：`server/report-*.mjs`、`server/assets/fonts/`。
- `server/skills/README.md`：`research-report` 技能与「报告轮次显式追加」通道。

#### 5.1.9 明确不做

- 不新增 `fetch_page` 网页正文读取（本期只基于现有搜索结果的标题/摘要；正文读取涉及 SSRF/重定向/元数据地址等一整套约束，另开一期）。
- 不做服务端文件存储、不做分享链接、不建数据库、不改函数时长与内存。
- 不把 `AGENT_SKILL_TOOL` 默认打开。
- 不新增删除/覆盖类高危工具（1C 仍暂缓）。
- 不改已有 SSE 事件的名字/字段/顺序，不改既有测试的断言（`research-intent` 等**快照**更新属于本次预期行为变化，逐场景说明）。

#### 5.1.10 实施结果（含与施工图的偏差）

已按 5.1.2–5.1.9 落地，实际交付如下。

| 交付物 | 位置 |
|---|---|
| 报告判定与格式解析 | `server/report-intent.mjs`（`detectReportRequest` / `parseReportFormats`，`intent.mode` 不改） |
| 来源收集、提示词、校验、兜底、聊天正文 | `server/report-build.mjs` |
| 三格式渲染 | `server/report-file.mjs` + `server/assets/fonts/NotoSansSC-Regular.ttf`（静态实例，OFL 1.1） |
| Graph 节点与轮次 | `server/agent-graph.mjs` 的 `report` 节点 → `server/index.mjs` 的 `runReportTurn`（预算 `REPORT_TURN_BUDGET_MS = 55s`） |
| SSE 新事件 | `report.file`（id / name / format / mime / size / base64，正文之前下发） |
| 前端落盘与下载 | `src/app/chat/report-file.ts`（复用语项目和产物同一份 IndexedDB）；`task-artifacts.tsx` 增加 `md` 格式与 `source: "report"` |
| 测试 | `server/report-intent.test.mjs`、`server/report-build.test.mjs`、`server/report-file.test.mjs`、`tests/browser/report-download.test.mjs`；`server/agent-golden.test.mjs` 新增报告场景（5.1.11 四个，5.1.12 再加三个） |

**与施工图不一致、需要验收时留意的三点**

1. **报告轮次不走 `finalize`，因此没有 `verify.*` 这一步。** 施工图 5.1.3 只写了「agent 收口后进报告节点」，落地时它替代了整个 `finalize`（`verify.start/result` → `answer.*` → 推荐追问）。理由：`verify.mjs` 是拿模型正文跟工具记录对账，而报告正文是由**校验过的结构化报告**渲染出来的——每条要点都必须带本轮真实来源编号，比 verify 更严；同时省下一次模型调用，把 55 秒预算留给报告整理。代价是用户在报告轮次看到的执行步骤是「整理调研报告」而不是「检查回答和工具状态」。黄金快照里 `research-intent` / `route-strong-research` 删除 `verify.*` 就是这个原因，逐场景说明见 PR。
2. **报告文件的大小不进黄金快照。** docx 的 zip 条目时间戳、pdf 的 CreationDate 都随渲染时刻变化，同一份内容也可能差几个字节，进快照会变成随机失败。快照只记「产出了哪种格式、叫什么名字、是不是演示文件」，字节正确性由 `server/report-file.test.mjs` 按格式解析验证、浏览器回归按 SHA-256 逐字节比对。
3. **浏览器回归分片上限 17 → 18。** 新增 `report-download.test.mjs`（5 个用例约 45 秒）后总耗时约 1347 秒，17 个分片装不下（实测最重 83 秒 > 80 秒预算），按 `scripts/browser-shards.mjs` 的规则增加一个分片，预算守卫仍是 80 秒未动。

**新增依赖**：`docx@9.16.2`（MIT）、`pdfkit@0.15.2`（MIT）；测试用 `pdfjs-dist@4.10.38`（Apache-2.0，devDependency）。字体 Noto Sans SC 静态实例随仓库携带（SIL OFL 1.1，许可原文见 `server/assets/fonts/OFL.txt`）。

**打包**：`vercel.json` 的 `functions["api/chat.mjs"].includeFiles` 写成单个字符串 `"server/**"`。**不能写成数组**——Vercel 的 schema 校验只接受字符串，写成 `["server/skills/**","server/assets/**"]` 会让整次部署在 build 之前就失败（`functions.api/chat.mjs.includeFiles should be string`），CI 与本地 `pnpm check` 都发现不了。`server/**` 把技能、字体和 44 个服务端模块一起带上，体积约 11MB（其中字体 10MB）。

**未做（与 5.1.9 一致）**：不新增 `fetch_page`、不做服务端文件存储、不改函数时长与内存、不把 `AGENT_SKILL_TOOL` 默认打开、不新增删除/覆盖类高危工具。

#### 5.1.11 验收修复（合入 #89 之后，同一 PR #88）

**一、与最新 main 合并。** main 的 #89（演示模式改用真实数据源、PPT 意图改用 `detectIntent`）与本期只在一处冲突：`server/index.mjs` 的系统提示词收口。解决方式是保留 #89 的「真实/演示统一能力边界」整段，同时保留本期的 `${reportSkillText}`（报告轮次显式追加技能正文）。其余同区文件（`agent-graph.mjs`、`App.tsx`、`tools.mjs`、快照）由 git 自动合并，`pnpm test` 与 `pnpm check` 全绿，没有覆盖 #89 的行为。

**二、报告内容改成「有依据才输出」。** 原来的 `normalizeReport` 只校验编号范围，编号有效并不证明来源支持结论；摘要则完全没校验。现在：

| 约束 | 实现 | 失败时 |
|---|---|---|
| 数值一致性 | `numericValues` 把「一万亿 / 50% / 九成 / 1.2 万辆」统一成数值，逐个要求出现在**被引资料**的标题与摘要里（四位年份同样必须来自资料，5.1.12 起） | 进「资料不足（[n] 的标题/摘要里没有出现「…」）」 |
| 未知冲突 | 资料出现「未知 / 未公布 / 无法确认」且要点是量化断言 | 进「未能核实（[n] 的摘要说明该项未知…）」 |
| 字面重合 | 要点与被引资料要有足够的二字词重合（去掉虚词组合） | 进「未能核实（[n] 的标题与摘要里没有对应表述）」 |
| 摘要 | 过同一套核对；自称「已核实」直接判不合格；不合格时改用**已通过的要点**拼句并注明出处 | 不再出现「模型摘要比正文更大胆」 |
| 兜底报告 | 摘要固定说明「没完成可核对归纳」，草稿句子只能进「未核实」 | 草稿里的编造（如「市场规模一万亿元」）不会成为结论摘要 |

**必须诚实说明的边界**：这套检查只做**字面可追溯**（必要不充分），不能判断语义是否被曲解，也不能判断资料本身真假；所以正文、三种文件、系提示词都不允许写「已核实 / 已确认」，只写「编号对应哪条检索结果」。报告的依据范围明确为**标题与摘要**，没有读取网页正文。

**三、调研意图。** 「为什么」不再算解释型提问（「调研一下为什么新能源车涨价」「帮我调研…为什么价格上涨」都命中）；新增「以调研/研究/分析开头 + 内容」的祈使句判定；问概念/问方法改成覆盖全部调研名词的正则（`什么是 X` / `X 怎么写` / `如何做 X` / `X 有哪些方法` / `解释一下为什么 X`），误触发面比原来更小。

**四、格式解析。** 改成逐小句解析：否定只作用于所在小句；点名格式优先于「各一份」；「其他格式/三种格式都要」= 全部减去明确排除的格式。验收要求的五组输入都有回归测试。

**五、搜索摘要。** Google 新闻 RSS 的 `description` 之前被丢掉（`snippet` 只有发布时间），报告只能靠标题，几乎必然走兜底。现在 description ≥30 字且不包含标题时才作为摘要保留；报告层再把「发布时间：…」前缀去掉，避免日期数字被当成资料提供的数据。

**六、快照与测试。** 合并后重录一次快照，逐场景核对过：`demo-mode` 与 main 完全一致（只是 JSON 键顺序不同）；`route-fallback-event`、`skill-tool-enabled`、`skill-tool-text-enabled` 与本期上一版一致（本期既有变化）；本轮的差异只有 `research-intent`、`route-strong-research`（系统提示词多一段依据约束、正文多一句依据范围说明）和 `report-success` / `report-multi-format` / `report-demo`（同一原因）。单元/集成 505 项全绿。

#### 5.1.12 第二轮验收修复（同一 PR #88，不新建 PR）

**一、证据约束（量级写法 / 年份 / 同一小句）。** 复现的两个问题：资料只说「国产大模型价格上涨」，正文写「上涨三倍」也能过；资料写「2025 年下调 20%」，用户问 2026 年，正文写「2026 年下调 20%」也能过。

| 漏洞 | 原因 | 现在 |
|---|---|---|
| 「三倍 / 一半 / 百分之九 / 数倍」绕过 | `numericValues` 原来只认阿拉伯数字、中文单位数字与「九成」，认不出的量级等于没写数字 | 增加百分比汉字、倍数、一半/半数、翻番、数倍的识别；「数倍」无法定量，只按原文比对 |
| 提问年份被当成依据 | 四位年份命中提问原话就豁免 | 取消豁免：年份必须在被引资料里出现；资料没写年份，正文也不能替它补一个 |
| 两条资料拼一句 | 数值按「被引资料合集」核对 | 每个含数字的小句必须由**同一条**被引资料同时支持；只有合集能凑齐时降级为「未能核实（数字不是同一条资料给出的）」 |
| 摘要比正文松 | 摘要另走一套判断 | 摘要与要点走同一套数值 + 同一小句核对；不合格改用已通过要点拼句，仍不合格则整份走兜底 |

测试不再只测数字提取函数：`server/report-build.test.mjs` 断言 `normalizeReport` + `renderReportHtml` 的最终正文（编造的幅度只能出现在「资料不足」里、摘要不含），`server/report-file.test.mjs` 从模型原始 JSON 渲染 docx / pdf / md 并解析字节断言三种文件同样不出现，`server/agent-golden.test.mjs` 新增 `report-unsupported-claim` 走完整 `handleChat`（假 RSS 检索 → 草稿 → 报告整理 → 文件 → 正文）。

**二、只排除 Word 时不再默认 Word。** 「帮我调研新能源，不要Word」原来落到 `DEFAULT_REPORT_FORMAT` 直接给 docx。现在格式解析返回 `choice`：

- 排除 Word、又没指定替代格式 → `needs-choice`：本轮只问「需要 PDF 还是 Markdown？」，**不检索、不生成文件、不调用模型**（图新增 `clarify` 节点，快照里 `modelRequests` 为空）；
- 只剩一种可选（同时排除 Word 和 PDF）→ 用剩下那种，不算猜；三种都排除 → 同样先问；
- 用户回「用 PDF / Markdown 就行」且上一轮正是这种请求 → `resolveFormatAnswer` 把它补成完整请求再走正常流程；回到被排除的格式、或上一轮不是这种请求时不接管；
- 默认 Word 只在 Word 未被排除时继续生效（「不需要 PDF」仍然是 Word）。

**三、测试与快照。** 新增 `report-format-choice` / `report-format-answer` / `report-unsupported-claim` 三个黄金场景；4 个既有报告场景只有 system 提示词哈希变化（提示词多了年份与量级约束），其余事件未变。单元/集成 512 项全绿。

**仍未解决（如实）**：核对是机械的字面一致性，不是事实核查。语义曲解、资料本身有误、把「翻两番」改写成「增长三倍」这类等价说法、跨小句拼接（两句各取一半）仍可能漏检；「大幅 / 显著」这类没有具体数值的隐含量级无法判定。做不到「数字绝不出错」的承诺。

#### 5.1.13 第三轮验收修复（同一 PR #88）

**一、方向相反的说法不再算「有依据」。** 复现：唯一来源的标题与摘要都是「国产大模型价格下降20%」，模型摘要与要点写「国产大模型价格上涨20%」并引用 [1]。数字、年份、字面重合全都对得上，旧检查直接放行，最终正文把它当结论输出。

| 层 | 现在 |
|---|---|
| 判定 | 新增 `contradictedClaims`：同一小句里既有数值又有方向词（上涨 / 增长 / 提高 … vs 下降 / 下调 / 减少 …）时，找出资料里**提到同一数值**的小句；如果这些资料小句全是反方向、没有一条同方向，就判为「与资料原文相反」 |
| 不误伤 | 资料同一数值两个方向都出现过（「高端涨 20%，入门跌 20%」）、或一小句里两个方向都有（「上涨但涨幅收窄」）时不判 |
| 输出 | 被拦下的要点进「资料不足」并写明资料原话：`与资料原文相反（[1] 原文写的是「国产大模型价格下降20%」）：国产大模型价格上涨20%` |
| 整份兜底 | 唯一要点被拦下时 `normalizeReportDetailed` 返回 `report: null` + 拦截原因；`fallbackReport` 把原因原样列出，来源标题（原文）照旧作为可核对条目 |
| 摘要 | `summaryIsSupported` 走同一套方向检查；不合格改用已通过要点拼句，没有可用要点就整份兜底 |
| 提示词 | 补 3d：资料写「下降」不要写「上涨」，同一数值两个方向时不要挑一个当结论 |

测试断言的是最终产物：`report-build.test.mjs` 断言 `normalizeReport` / `renderReportHtml` 的聊天正文（相反结论只能出现在「资料不足」，摘要不含），`report-file.test.mjs` 从同一份模型 JSON 渲染 docx / pdf / md 并解析字节断言同样不出现，`agent-golden.test.mjs` 新增 `report-contradicted-claim` 走完整 `handleChat`。

**二、三种格式都被排除后，用户点名一种算更正。** 「帮我调研新能源，不要Word、PDF和Markdown」→ 系统问「要哪一种」→ 用户回「用 PDF」，原来 `resolveFormatAnswer` 因为 PDF 也在排除列表里直接返回 null，追问悬空。现在：

- 候选为空（三种都被排除）时，用户点名的任何一种都视为对排除条件的更正，接续原调研；
- 接续前先用 `stripFormatSpec` 剥掉旧的格式小句，否则「不要 Word、PDF 和 Markdown」仍然生效，解析会再次落到 needs-choice；
- 只排除 Word 的旧行为不变：候选仍是 PDF / Markdown，选这两种照旧接续；回到被排除的 Word 仍视为没答到问题上，不接管。

新增 `report-format-all-excluded`（第一轮问格式、0 次模型调用、不出文件）与 `report-format-all-excluded-answer`（第二轮只出 PDF）；原有的 `report-format-choice` / `report-format-answer` 与五组格式解析用例全部保留。

**三、兜底报告里的草稿去掉 HTML 标签**（列表里不再出现转义的 `<p>`）。

**仍未解决（如实）**：方向检查只在「同一数值 + 方向词」同时出现时有效，换成「由涨转跌」「不及预期」「涨幅回落」这类措辞就判不出来；等价量级（「翻两番」和「增长三倍」）、跨小句拼接仍可能漏检。它提高的是「明显相反结论」的拦截率，不是事实核查，**不承诺数字或涨跌绝不出错**。

#### 5.1.14 第四轮验收修复（同一 PR #88）

**问题：格式更正靠「删句重拼」，把主题和要求一起删掉了。** 复现两条：

| 原话 | 旧行为 | 现在 |
|---|---|---|
| 帮我调研新能源**但**不要Word、PDF和Markdown → 回「用 PDF」 | 没有逗号，整段是一个小句；`stripFormatSpec` 按小句删格式说明，等于什么都没删，原话带着「不要…」再解析 → 又回到 needs-choice，**第二次追问格式** | 格式由状态给出，原话不动 → 直接生成 PDF |
| 帮我调研新能源不要Word、PDF和Markdown，**重点分析价格趋势** → 回「用 PDF」 | 删掉含格式的第一小句后只剩「重点分析价格趋势」，没有调研词与请求词 → `wants:false`，**进不了报告流程** | 原话逐字保留，主题与「重点分析价格趋势」都进检索与报告 |

**改法：把格式当状态，不再重建请求。**

- `resolveReportPlan(text, messages)`：一轮的报告状态由它统一给出 —— `question`（逐字原话）、`formats`、`needsFormatChoice`、`excludedFormats`、`formatCandidates`。格式追问的回答只覆盖 `formats`，`question` 始终是原话。
- `index.mjs` 不再改写 `messages[lastUserMessageIndex].content`：意图判定、检索主题、报告标题与提示词都用 `reportPlan.question`；`reportNeedsFormatChoice` 在用户已答格式时强制为 false。
- 给模型补的接续说明是**追加**两条消息（assistant 一句 + user 一句系统提示），不替换原话；说明里的展示副本用 `stripFormatMentions` 去掉旧格式片段（否则模型看到「不要 PDF」会以为又不该给 PDF），状态里的原话仍是逐字的。
- `deriveReportTitle` 复用同一段清理，标题不会出现「不要 Word、PDF 和 Markdown」。
- 删掉 `stripFormatSpec`（按小句删格式说明的实现），避免以后再走「删句重建」这条老路。

**测试**：`report-intent.test.mjs` 增加复现一 / 复现二的状态断言（原话逐字、主题与额外要求保留、不再追问、旧行为不回归），`report-build.test.mjs` 加标题用例；`agent-golden.test.mjs` 新增 `report-format-answer-inline-negation`、`report-format-answer-keeps-topic` 两个两轮端到端场景（断言只出一个 PDF、正文不出现追问、模型收到的接续说明含主题与额外要求、报告整理的 `question` 不是「用 PDF」）。黄金测试的执行器开始把**原始请求体**传给 `assert`（只用于断言，不进快照）。在修复前的代码上运行：`stripFormatSpec('…但不要Word、PDF和Markdown')` 原样返回 → 解析仍是 needs-choice；`stripFormatSpec('…，重点分析价格趋势')` 只剩「重点分析价格趋势」→ `wants:false`，与复现一致。

**仍做不到**：只说主题、没给任何格式线索又排除全部格式时仍要先问一次；把格式要求混在更复杂的从句里（「除了 Word 以外都行，但别给 Markdown」这类组合）仍按逐小句规则解析，命中不了的按未指定处理。

#### 5.1.15 第五轮：Preview 调研超时（同一 PR #88）

**现象（演示模式实测）**：「你好」正常；「帮我调研新能源但不要Word、PDF和Markdown」→「用 PDF」、「帮我调研新能源行业现状，生成 Word 报告」都在模型调用处超时。

**先定位：是哪一次调用、什么原因**（不猜、不索取密钥）：

| 结论 | 依据 |
|---|---|
| 失败发生在 **agent 阶段那次流式调用**（工具决策 / 草稿），不是报告整理 | 「模型调用超时」这句文案只由 `server/index.mjs` 的单次调用计时器产生（`callTimer` → `abort(new Error('模型调用超时'))`）；报告整理那次调用（`requestReportJson`）即使超时也只 `return ''` 走兜底报告，**不会发 run.error**。前端只把 `run.error.message` 原样放进 toast，没有别的来源。 |
| 不是网络不通、也不是上游 4xx/5xx | 连不上会得到 `fetch failed：UND_ERR_CONNECT_TIMEOUT`，4xx/5xx 会得到 `模型服务返回 N`；整轮兜底会得到「模型服务响应超时，请稍后重试」。三种都不是实测那句。且「你好」能正常回答，说明上游可达。 |
| 是代码侧：把「一次生成完整报告」塞进 25s，且演示模式没有降级链 | 报告轮次要么连做「工具决策 → 完整报告草稿 → 报告 JSON 整理」多次调用，每次都有独立的 25s 截止；演示凭证只放行智谱一个模型，`withModelFallback` 无人可换 → 草稿一超时整轮就以 run.error 结束，**已经检索到的资料全废**。整轮也没有预算概念：前两阶段可以把 55s 预算吃光，报告阶段只剩几秒。 |
| 另一个代码 bug：兜底 guard 在线上永远不会触发 | `upstreamGuard` 写的是 90s，而部署的 `maxDuration` 是 60s —— 平台先杀函数，`run.error` 根本发不出去。 |

**修复（不是延长超时、不是伪装成功）**：

1. 新增 `server/turn-budget.mjs`（纯策略，有单测）：`REPORT_TURN_BUDGET_MS`（55s，可用环境变量覆盖）、`REPORT_RESERVE_MS`（22s，留给报告整理与渲染）、`REPORT_MIN_AGENT_MS`（5s）；`resolveTurnGuardMs` 在 Vercel 上把 guard 压到 58s（本地保持宽松值），`agentCallTimeoutMs` 把报告轮次的单次调用截止时间改成 `min(25s, 剩余 - 预留)`。
2. **少写一次**：`research-report` 技能正文改成「正文只写 3~5 句要点（≤200 字），不要分节、不要写成完整报告」—— 完整报告本来就由后续 JSON 步骤与文件生成，草稿写全等于把同一份报告生成两遍，还把预算用光。
3. **超时可降级**：报告轮次里，只要这次调用是「被我们自己的截止时间掐断」（错误码 `MODEL_CALL_TIMEOUT`），就带着已检索到的资料进报告阶段；`draft` 传空串，不拿半截文字冒充。4xx/5xx 与「上游提前断流」照常报错，不降级。
4. **连检索都没开始就超时**：用问题主题（`reportSearchQuery`：剥请求外壳与格式词）通过**现有** `web_search` 补一次检索，再整理；一条都没搜到就如实说「没有检索到可确认的资料」，不出文件。
5. **可诊断**：`run.error` 增加 `diagnostic: { phase, elapsedMs, firstByteMs, receivedBytes }`（不含模型名 / 地址 / 密钥），以后一眼能看出卡在哪个阶段、上游有没有开始吐字节。

**测试**：`server/turn-budget.test.mjs`（6 条：guard ≤ 58s、本地宽松值不变、截止时间留预留、预算不足必须收口、只有自家计时器算超时、默认常量）；`server/report-timeout.test.mjs`（3 条，用一个「先吐一点再持续慢速吐字」且**响应 abort** 的假上游，把单调用超时调到 700ms）—— 修复前实测：`run.error = 模型调用超时`，745ms 收尾、无 `report.file`；修复后：草稿超时仍出 docx、报告整理的 `draft` 为空串；无资料时如实说明且不出文件；连工具决策都超时则补一次检索后再出报告。黄金快照重录：只有 26 处 system 提示词哈希（技能正文改动）与 1 处 `run.error.diagnostic`，事件序列本身未变。

**仍做不到 / 未验证**：当前沙箱到 `*.vercel.app` 的 CONNECT 被代理拦（502）、也没有 Vercel 凭证，**拿不到 Preview 的运行时日志**，所以「上游在 25s 内到底吐了多少字」没有实测数字，只能证明「同一条错误路径只可能由自家计时器产生」；Preview 上的端到端人工验收（调研 → 生成 → 下载 → 刷新再下载）需要在能访问 Preview 的环境里做。

#### 5.1.16 第六轮：换模型重复消费报告预留（同一 PR #88）

**根因**：5.1.15 只在进节点时算一次 `timeoutMs`，`withModelFallback` 却把这个值原样用在每个候选模型上。搜索 6s + 两个模型各 25s = 56s，报告阶段的 22s 预留被换模型重复花掉，`requestReportJson` 因 `remaining < REPORT_MIN_MODEL_MS` 直接 break，报告整理被跳过（最终退回兜底报告）。强制补搜索同样没有看剩余预算，可能把预留吃掉。

**修复**：

1. `callModel(options)` 新增可选 `budget`（`remainingMs / reserveMs / minAgentMs / modelTimeoutMs`）：**每次尝试之前**重新 `agentCallTimeoutMs(剩余 - 预留)`；`attempt > 0` 且 `shouldStopAgentForReport` 为真时不再发起调用，抛内部错误 `AGENT_BUDGET_EXHAUSTED`；这种「不会真的换模型」的情况下不广播 `model.fallback`（不谎报已切换）。非报告轮次不传 `budget`，降级行为一字未改。
2. `agent-graph`：报告轮次把预算策略交给 `callModel`（不再自己算一次）；捕获 `AGENT_BUDGET_EXHAUSTED` → 带已有资料进报告阶段、草稿留空；用户主动停止（`ctx.isClosed()`）先判，不发 `run.error`；强制补搜索前用 `shouldForceSearchForReport`（剩余 - 预留 ≥ `REPORT_FORCED_SEARCH_MS`，默认 12s）判一次，不够就不搜、如实说没资料。
3. `agentCallTimeoutMs` 去掉 1500ms 下限：预算不够时返回 1ms（由调用方提前拦住），不再出现「截止时间比剩余预算还长」。
4. `REPORT_MIN_AGENT_MS`、`REPORT_FORCED_SEARCH_MS`、`REPORT_MIN_MODEL_MS`、`REPORT_MODEL_MAX_MS` 支持环境变量覆盖（只为集成测试等比缩小，线上仍用默认值）。

**测试**：`server/report-budget.test.mjs`（8 条 `handleChat` 级集成，假上游 + 4s 预算 / 1.2s 预留 / 1.6s 单调用上限等比缩小）：双模型换模型有界、双模型预算不足不再换、强制搜索看预算、单模型、搜索失败、用户停止、上游 500 换模型成功、401 如实报错。修复前实测失败 3 条：`换模型这次调用只能用到剩余预算（956ms），实际 1602ms —— 又消费了报告预留`；预算不足仍向第二个模型发起了草稿调用；强制搜索照搜（`searchQueries` 1 次）。修复后 8/8 通过。`server/turn-budget.test.mjs` 8 条（新增 `shouldForceSearchForReport` 与 `AGENT_BUDGET_EXHAUSTED` 两条）；`pnpm test` 544 passed。

**仍做不到**：这里的「不超预算」是**按剩余时间收口**，不是端到端保证整轮一定 ≤ 55s：搜索工具自身最坏要 16s（Google 8s 失败后再试 Bing 8s），若强制搜索实际走到这个回退，仍可能占用预留里的最多 ~4s，但报告阶段仍保有 ≥18s（高于 9s 的报告整理下限），不会因此被跳过。整轮仍有 58s guard 兜底。

#### 5.1.17 第七轮：真实错误被预算错误覆盖 + 检索不受剩余预算约束（同一 PR #88）

**问题一：预算拦住重试时把上一次的真实错误吞掉了。**
5.1.16 里 `callModel` 在预算不足时抛的是内部错误 `AGENT_BUDGET_EXHAUSTED`，`withModelFallback` 抛出的又是**最后一个**错误，于是 401 / 500 / 断流都被这个内部错误盖住；`agent-graph` 再按「预算不足 → 带资料降级」处理，结果是**没有 `run.error`、还生成了一份成功报告**。复现：搜索成功后首个模型延迟返回 401，此时剩余预算不够再试第二个模型。

修复：
1. `callModel` 记住 `lastAttemptError`，预算拦住重试时把它挂到 `AGENT_BUDGET_EXHAUSTED.cause` 上（必须 `attempt > 0`，即上一次真的发起过调用）。
2. `agent-graph`：捕获 `AGENT_BUDGET_EXHAUSTED` 时先看 `cause`——不是 `MODEL_CALL_TIMEOUT` 就**原样抛出**（401/500/断流照常报错、不出文件）；只有上一次确实被我们自己的截止时间掐断时才降级进报告。

**问题二：强制搜索只判「开始时还剩 ≥12s」，检索实际跑多久没人管。**
Google 8s + 失败后 Bing 8s 的回退完全可以把 22s 预留吃光，而正文还会把它说成「没有检索到资料」。

修复：
1. `turn-budget.mjs` 新增 `reportSearchTimeoutMs({ remainingMs, reserveMs })` = `max(0, 剩余 - 预留)`；`agent-graph` 的 tools 节点把它作为 `searchTimeoutMs` 传给 `executeTool`，并同时传 `ctx.signal`（用户停止 / 整轮 guard 时正在跑的检索也要停）。
2. `tools.mjs`：`webSearch` 接受 `timeoutMs`（总时限）与 `signal`，逐次取 `min(单来源 8s, 剩余)`；Google 失败后的 Bing 回退受同一个 deadline 约束，到点直接不发起；`fetchJson` 不再用写死的 12s 覆盖调用方的 signal。失败会打标记：`SEARCH_TIMEOUT` / `SEARCH_BUDGET_EXHAUSTED` / `SEARCH_ABORTED`，与「搜了但没结果」区分开。
3. 没有来源时的正文按 `reportSearchOutcome(toolLog)` 分三种说：`interrupted`（检索没跑完）、`skipped`（根本没执行检索）、`no-results`（跑完了没结果）。三者都不出文件。

**测试**（`server/report-budget.test.mjs` 扩到 14 条 `handleChat` 集成，仍是 4s 预算 / 1.2s 预留 / 1.6s 单调用）：
- 慢 401 / 慢 500 / 慢断流 + 预算不足 → 修复前：`reportCalls=1`、有 `report.file`、无 `run.error`（真实错误被吞）；修复后：`run.error` = `UPSTREAM_FAILED`、文案含 401/500/提前中断、无文件、无 `model.fallback`。
- 真超时 + 预算不足 → 仍降级进报告、草稿为空（守住「只有自家超时才降级」）。
- 慢搜索（第二次检索 3.6s）→ 修复前：检索跑满 3.6s、`reportCalls=0`、报告整理被挤掉；修复后：检索在 `剩余-预留` 处被取消、报告整理仍在预留内开始、文件照出。
- 唯一一次检索被预算取消 → 正文是「检索没有在剩余时间内跑完」，不再是「没有检索到可确认的资料」。
- `server/search.test.mjs` 4 条：检索自身上限取消、Bing 回退同样受限、预算为 0 不发请求、外部中止单独标记；`server/turn-budget.test.mjs` 增 1 条；`server/report-build.test.mjs` 增 1 条（`reportSearchOutcome` 四种结果）。
- 快照：只有 `route-fallback-event` 的 3 处正文文案变化（该场景根本没执行检索，改成「没有真正执行检索」），事件序列与 `modelRequests` 未变。

**报告质量：已知限制（本轮只记录，未修）**：`server/report-quality.test.mjs` 固定了「资料[1] 说新能源汽车、正文写新能源行业」这个案例——现有 `assessPointSupport` 只核对数值/年份/字面重合/方向，**不核对主语范围**，因此该说法会原样进入摘要、要点和下载文件，`uncertain` 为空。改进方案按代价排序写在 `docs/README.md`「报告质量：已知限制」：词族规则 → 提示词要求保留资料主语 → 结构化 `scope` 字段 → 小规模标注集度量。在此之前对外只能说「字面可追溯」，不能说「事实核查」。

### 5.2 第三期：真实生成 Word / Excel / PPT 并可下载

- **做法**：在服务端用 `docx`、`exceljs`、`pptxgenjs` 生成文件，存到 Vercel Blob（Hobby 有免费额度，开工前核对当时的额度），返回下载链接；替换前端现在本地 mock 的产物下载。覆盖已有文件的操作登记为 `dangerous`，走 1C 的审批流程（这是审批机制第一次接入真实业务）。
- **待确认问题**：
  1. 有没有公司模板（字体、配色、Logo）？
  2. 文件保存多久？要不要按用户隔离？产品目前**没有真实登录**，按什么区分用户？
  3. 生成 PPT 的现有前端流程（`src/app/ppt/`）是否要改成调用真实生成服务？

### 5.3 第四期：自动化任务真的按计划在后台执行

- **做法**：自动化任务的配置从浏览器 localStorage 迁到 Postgres；由一个定时触发器定期调用受保护的 `/api/automation-tick` 接口，接口找出到期任务，用同一张图在无界面模式下执行；运行记录写库，前端拉取展示。
- **零预算限制**：Vercel Hobby 的 Cron **每天只能触发一次**，而且时间误差最多 59 分钟，满足不了「每天 9:00 执行」这种需求。免费的替代方案要在开工前评估：GitHub Actions 定时任务（最短每 5 分钟一次，私有仓库每月有免费分钟数上限，而且经常延迟）、cron-job.org 这类免费外部定时服务（可以每分钟一次，接口要用密钥保护）。
- **待确认问题**：
  1. **用户身份**：任务存到服务端就必须知道是谁的任务。产品现在是本地随机身份。要先做登录（微软 / 谷歌？）吗？这是第四、五期的硬前提。
  2. 后台执行时遇到高危操作怎么办：直接跳过并记录？暂停，等用户下次打开时确认？还是发通知？
  3. 后台执行用谁的模型额度？密码开关在后台执行时怎么处理？
  4. 执行失败要不要重试？要不要通知用户？用什么渠道通知？
  5. 定时触发器用哪种免费方案？可以接受的执行时间误差是多少（准点、5 分钟内，还是 1 小时内）？

### 5.4 第五期：资料库上传、检索、引用

- **做法**：文件上传到 Vercel Blob；服务端解析 PDF / Word / Excel / PPT，切块后生成向量（智谱 embedding），存到同一个 Postgres 的 pgvector；新增只读工具 `search_library`，返回带出处的片段；删除文件登记为 `dangerous`。
- **待确认问题**：
  1. 同 5.3 的用户身份问题。
  2. 单个文件、单个用户的大小上限？
  3. 向量化费用预算？
  4. 是否需要支持扫描件（OCR）？

---

## 6. 验收流程（给验收 AI）

每个 PR 按下面的顺序验收。任何一步不通过，就停下来，把问题写成 PR 评论（或交给产品负责人转达），不要自己改代码。

1. **确认范围**：PR 只做了当前阶段的事。`git diff origin/main --stat` 里不能出现本阶段「文件总表」以外的文件（`pnpm-lock.yaml` 除外）。
2. **拉取代码**（在仓库外新建 worktree，不要动主目录）：
   ```bash
   git fetch origin
   git worktree add <仓库外的目录> origin/<分支名>
   cd <该目录> && corepack pnpm@10.34.3 install --frozen-lockfile
   ```
3. **跑自动检查**：`pnpm check`、`pnpm test:browser`。确认 GitHub 上 CI 全绿。
4. **逐条核对当前阶段的验收清单**。每一条都要写出结论，并附上证据（命令输出、代码行号）。
5. **读核心改动**：重点看「容易踩的坑」表里的每一项有没有处理。
6. **人工冒烟**：在 PR 对应的 Vercel Preview 部署上按清单操作。验收 AI 做不了浏览器操作时，把冒烟步骤列给产品负责人代做，并把结果记进验收结论。
7. **输出验收结论**，格式：
   ```text
   阶段：1X
   结论：通过 / 不通过
   清单逐条结果：
   - [x] … （证据）
   - [ ] … （问题描述 + 文件:行号 + 期望怎么改）
   需要产品负责人决定的问题：…
   ```
8. 结论为通过后，由产品负责人合并（squash）。合并后验收 AI 清理自己的 worktree。

**通用打回标准**（出现任何一条直接不通过）：已有测试的断言被修改；快照出现解释不了的差异；引入清单外的依赖；状态或事件里出现密钥；生产环境可能注册测试工具；演示模式不可用；SSE 已有事件的名字、字段或顺序变了。

## 7. 待产品负责人确认（不影响第一期开工）

1. ~~1B 的模型名和降级情况要不要在界面上显示？~~ 已确认：不显示（见第 2 节）。
2. 快 / 强模型的默认分档：快 = 智谱 `glm-4-flash`，强 = DeepSeek。两个其实都是 flash 档，「强」只是相对的。如果希望有一个真正的强模型（例如智谱的旗舰版），需要你确认费用后再改 `ZHIPU_MODEL` 或新增配置。
3. 第二至五期各自的「待确认问题」（第 5 节）。
4. **免费版的使用条款风险**：Vercel 官方规定 Hobby 只能用于个人、非商业用途。如果这个产品要正式对外商用，按条款需要升级 Pro，或者迁到自己的服务器（仓库里已有 `deploy/` Docker 配置，但目前只打包了前端静态文件，后端 Node 服务需要另外部署）。开发和演示阶段不受影响。
