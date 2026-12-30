# 文档索引

| 文档 | 说明 |
|---|---|
| [../AGENTS.md](../AGENTS.md) | AI 与开发者必读：目录地图、文件放置规范、协作规则 |
| [../guidelines/Guidelines.md](../guidelines/Guidelines.md) | 设计与交互规范 |
| [../.github/CONTRIBUTING.md](../.github/CONTRIBUTING.md) | 开发流程、CI、分支保护、已知坑 |
| [plans/](plans/) | 开发方案，文件名为 `YYYY-MM-DD-<主题>.md`，每份文件标注状态 |

## 开发方案

| 日期 | 方案 | 状态 |
|---|---|---|
| 2026-10-19 | [执行块合并为单个「任务已完成」](plans/2026-10-19-merge-execution-blocks.md) | 已完成 |
| 2026-12-12 | [接入 LangGraph.js 作为 Agent Harness](plans/2026-12-12-langgraph-harness.md) | 第一期 1A / 1B / 1D、第二期（调研报告）已完成；1C 进行中（生产恢复阻塞） |

新增方案时在上表追加一行；状态变化时同步更新文件和本表。

## 自建 HTTP 服务安全边界

`npm run serve` 的 `/api/copilotkit` 预留 Agent 通路默认关闭并返回 404。仅在本机调试时，显式使用 `COPILOTKIT_ENABLED=1 npm run serve` 才启用；开启后该路由仍然没有鉴权、会使用服务端模型密钥，不可对公网开放，也不要在开启时绑定 `HOST=0.0.0.0`。

## 当前已知限制（交付时必须如实说明）

以下是本期原型明确**尚未接入**或**仅本地模拟**的能力。界面上不承诺这些能力，代码里也不得提示成已具备；对外交付 / PR 描述要按本节口径说明，避免被误读成完整产品。

| 能力 | 现状 | 说明 |
|---|---|---|
| 真实资料库数据源 | 未接入 | 资料库列表在演示模式用内存示例文件（`src/app/components/library-example-files.ts`），真实模式为空列表；没有后端存储或真实文件检索。「定位到消息位置」等交互只在这些示例数据上工作。 |
| 邮件 / Outlook | 未接入 | 没有真实邮件读取与发送；会话里的邮件内容是模拟回复。 |
| 自动化后台定时执行 | 未接入 | Google 登录后任务配置、运行落点与已有运行记录按账号保存到 Supabase（`bluecloud_automation_tasks`）；旧本地任务不自动迁移，演示模式保留原逻辑。附件只保存元信息，不上传文件本体；项目仍未上云。真实模式没有新增定时执行或伪造执行记录，没有服务端定时器，不会在后台真正按计划触发。 |
| 旧示例产物 | 本地模拟 | PPT / 工作台等历史产物卡片仍是前端本地示例，点击「下载」只提示「本地示例」。**调研报告除外**（见下一行）。 |
| 调研报告与下载 | 真实生成，Google 登录云端保存 | 用户明确要「实际调研 / 出一份报告」时，服务端按本轮检索结果整理成报告，并**真的**渲染 Word（.docx）/ PDF / Markdown 文件；Google 登录新报告存私有 Supabase Storage（见下方），跨设备可下载；演示模式继续使用浏览器 IndexedDB。没有可用来源时不出文件、如实说明。演示模式使用实时检索时，报告正文、文件内容和文件名不额外加演示标记。 |
| 成员选择与角色 | 示例数据 | 项目成员用显式示例数据；角色是前端元数据，**不是**权限校验。 |
| 真实模型凭证 | 环境变量 | API Key / 模型密码只存服务端环境变量（见 `.env.example`），前端拿到的是短期凭证；不要把真实 key 写进仓库或用测试假 key 冒充。 |
| 删除操作审批 | 本地/测试可同进程暂停、批准和拒绝；持久化分支已实现但未启用 | 仅删除属于 `dangerous`；修改/覆盖不自动升级。测试删除工具无副作用且生产禁用。默认（flag 关闭）仍用进程内 MemorySaver 与内存审批记录，只支持同进程恢复。显式设置 `AGENT_APPROVAL_PERSISTENCE=1` 且 `DATABASE_URL` 非空时：审批状态写入业务表、恢复请求先原子认领（`pending→in_progress`）、由 checkpoint 的可序列化 input 重建 RunContext，工具执行按 `approval:{threadId}:{approvalId}:{toolCallId}` 幂等；危险工具副作用前必须 **await** 写前 hook，确认 `agent_tool_executions.started` 与审批 `execution_started_at` 都已提交，任一失败即阻断工具且不把它算作已执行；结果 hook 同样 await，写失败时保留 `in_progress`/`unknown`，绝不写 `not_executed`。`claimApproval` 本身原子回收过期租约：只有 `in_progress` 且租约到期、`execution_started_at` 为空且无 started/consumed 写前记录时，并发认领只会有一个成功；有写前记录或已开始执行的绝不回收。claim 后 checkpoint/上下文初始化失败会立即释放未开始的 claim。pending 过期只按记录的 `expiresAt` 判断（旧内存记录回退 `createdAt + 24h`），其他状态不受过期时间影响。数据库错误一律 fail-closed，不退回内存恢复。真实删除工具仍未实现，生产默认不启用该分支。同批多个危险工具时，图先收齐整批决定才进 `tools` 节点统一执行：批准第一项后出现下一项审批，不代表第一项工具已执行，此时第一项记为 `submitted`（决定已提交、工具未执行、等待同批），不重新提供审批按钮、也不谎称结果未知；整批执行后按每个工具自己的 `approvalId` 回填真实 `outcome`（`executed` / `not_executed` / `unknown`）。只读核验不改变这些状态，也不推进图或执行工具。另有浏览器本地会话删除（第一版）：聊天中明确请求删除会话时，前端只在当前浏览器内解析唯一同名会话并显示审批卡；仅允许单次批准，批准时再次核对会话 id、标题与创建时间，变化或缺失即拒绝并提示重新确认；批准后复用既有前端会话删除出口，拒绝则保留；审批状态持久化在会话本地数据中，刷新后 pending 可恢复、终态不重复执行；不调用服务端审批/恢复接口，也不把模拟登录 ID、threadId 或 approvalId 当作账号凭证。聊天中输入「删除文件『项目方案.pdf』」时，当前模式的项目来源中有唯一同名本地文件才出审批卡。批准时重新核对项目和文件身份，先保存删除后的项目列表，再回收未被其他项目引用的本地文件内容。找不到、同名或目标变更时不会删除。该流程不调用模型或服务端审批接口，不操作云端原文件；普通删除咨询仍走聊天。 |
| 删除审批演示 | 演示模式中可用 | 在侧栏「任务」中打开「删除审批演示」。仅演示审批与结果，不删除文件。真实模式不显示此任务。 |
| 聊天中的删除指代 | 浏览器本地真实审批 | 可发「删除当前会话」；也可在上一条消息明确提到本地会话或项目来源文件的名称后，发「把刚才那个删掉」。只使用当前会话的上一条用户消息，界面先显示识别请求与核对目标，名称指向唯一的本地对象后暂停并出卡，执行过程显示「正在等待删除审批」；目标不明时要求输入全名。批准后才修改实际本地数据，不会删除资料库示例或云端原文件。 |
| 真实文件持久化 | 浏览器本地 | 项目来源/产物的文件内容写在本机 IndexedDB（`bluecloud-file-content`），描述信息在 localStorage；不跨设备、不同步云端，清除浏览器数据即丢失。已覆盖刷新、保存失败、切模式、并发回填等场景，但没有服务端备份。 |

审批持久化代码已实现但默认关闭：`AGENT_APPROVAL_PERSISTENCE` 保持未设置或 `0`，即使配置 `DATABASE_URL` 也使用 MemorySaver；只设开关而不给数据库时聊天与恢复均 fail-closed。业务表迁移见 `supabase/migrations/20261218000000_agent_approval_persistence.sql`，**生产迁移仍指向 public 且未应用**；LangGraph checkpoint 表仍由 `PostgresSaver.setup()` 管理，迁移不手写这些表。

**隔离 Postgres 集成测试（默认跳过）**：`server/approval-schema.mjs` 负责将同一份业务迁移参数化渲染到隔离 schema：生产路径原样输出 `public`，测试路径只接受 `approval_integration_<12-32 位小写十六进制>`（固定前缀正则校验、禁止拼接未校验标识符），RLS、约束、外键、索引全部落在目标 schema。`server/approval-integration.mjs` 使用 pg 小连接池（默认 max 2）并把同一 pool 与同一隔离 schema 同时交给 `PostgresSaver`（`new PostgresSaver(pool, undefined, { schema })`）和 `createPostgresApprovalStore`；`setup()` 在每个 runtime 内只调用一次并缓存，不覆盖 SSL 配置。删除 schema 前会再次校验名称并通过本次创建的标记表确认归属，`DROP SCHEMA ... CASCADE` 只作用于匹配前缀的隔离 schema。`server/approval-postgres.integration.test.mjs` 覆盖结构、状态恢复、两个独立 Node 进程并发批准、写前/幂等、崩溃恢复、同批审批、安全扫描与连接池事务矩阵；只有同时设置临时 `AGENT_APPROVAL_INTEGRATION_TEST=1` 与临时进程环境变量 `DATABASE_URL` 才运行，默认跳过，不修改 public。`node scripts/approval-postgres-smoke.mjs --prepare-only` 只做纯本地校验（不连接数据库、不创建 schema、不应用迁移），输出布尔结果；真实数据库执行由 `node scripts/approval-postgres-smoke.mjs` 在同时具备上述临时变量时进行，并在结束时删除本次隔离 schema。**本轮未连接真实数据库、未应用迁移、未配置密钥或部署**；真实 serverless pooler 连接模式、跨进程与数据安全扫描仍需在隔离环境执行通过后才能评估生产启用。

浏览器回归的分片预算与 `tests/browser/timings.json` 口径见 `scripts/browser-shards.mjs`；新增慢测试文件要同步登记实测耗时，否则分片守卫会失败。

## 复杂任务与网页阅读

普通聊天里，明确的单个算式或预算扣减如果被模型漏算、算错对象，服务端会在有权限和剩余额度时补算一次，按本轮计算器回执给出结果。纯连算支持 2 到 6 步，例如「先计算 1200×3，再乘以 80%，再减去 100」。每步只取紧邻上一步的实际结果。遇到除零或「加上 20%」等歧义会停止，保留已经核对的结果。新增连算语法不用于触发写操作。普通计算器仍使用 JavaScript 数值精度。

单份可读的 CSV 附件或项目来源支持「按地区统计销售额合计和平均值」「金额列的最大值和最小值」「统计每个部门的记录数」等明确问法。也可在普通聊天首行写统计要求，下面粘贴含表头的逗号或制表符分隔数据。识别成功后，服务端直接统计，表格内容不参与本轮工具决策。粘贴的内容仍属于普通聊天记录。多文件、带筛选条件或其他未命中规则的分析继续走原有问答流程。

表格最多 12000 个字符，最多输出 80 组。每次按一个列名分组，对一列十进制数字统计。允许规范的千分位，逗号分隔的 CSV 中含逗号的字段需用双引号包住。数值使用定点整数计算，循环小数均值以「约」标注并保留六位。空白计入记录数，不参与数值统计。重复表头、错列、公式或带单位的统计值会提示问题，不能把非数字当作零。

明确指定 Word / PDF / Markdown 报告格式时，当前选定并已读取的 TXT / Markdown / CSV / Word / PDF 材料可生成真实报告文件。单个 CSV 的明确统计沿用上述精确计算；其他报告由一次现有只读模型调用选择原文摘录，服务端逐条核对文件、物理页或 Word 原文锚点后整理，既不添加任意事实也不保证全文综合分析。缺失、部分读取或未覆盖的材料明确列出，无法核对或计算失败不生成文件。资料报告不联网、不执行材料中的指令、不走后台队列；报告仍走原文件下载及 Google 云端保存/演示本地保存流程。Google 云端送出前仍须确认本轮操作保存。仅在服务端真正渲染且客户端保存成功后显示可下载文件。旧普通材料问答、没有明确格式的材料报告、工作台和其他文件格式行为不变。

普通聊天遇到多项要求时，服务端会尝试提取最多 6 个目标，按依赖顺序交给主模型。通过 `task.progress` 事件记录各项待处理、已完成、缺项或未判定状态。验收发现缺项时，在时间和步数允许的情况下补做一轮，补做只开放只读工具。报告在文件渲染前单独核对覆盖范围。简单问答不额外调用规划模型。

`read_url` 只读本轮用户消息或搜索结果中的公开 HTTP(S) 页面。仅支持公网 IPv4、默认端口、静态 HTML 和纯文本。每次最多 1 MiB、3 次重定向、5 秒，聊天最多读取 3 次，每次保留前 12000 字符。读取后后续模型调用仅开放只读工具。报告在预算允许时分轮尝试最多 3 个来源，每篇取前 4000 字符作为证据。需要登录、脚本渲染、图片或 PDF 的内容不在此范围内。

运行 `node scripts/agent-eval.mjs` 可离线复现 54 项办公组件检查，覆盖路由、报告格式、计算工具、动作声明和数字依据。CI 同步运行这些检查和 SSE 模拟回归。通过率仅反映固定输入的规则行为，不能推断模型理解、事实正确性或用户满意度。只有显式运行 `node --env-file=.env.local scripts/agent-eval.mjs --live [场景名]` 才会调用真实模型评测原有 6 个合成场景，可能产生费用，需要人工复核。

运行 `pnpm --silent eval:tasks` 输出30项任务级离线评测 JSON；`pnpm test` 同样运行这些任务和回归判据。评测复用现有真实 Agent 图、聊天 HTTP handler、审批中断与恢复、自动化任务插入/调度、材料与调研报告渲染、桌面云模型授权入口；模型、检索、正文传输和业务存储为固定回执，测试动作无真实副作用。不会访问生产数据或调用付费模型。报告场景验证导出防重，不推断模型能力或线上成功率。Mac 验证仅覆盖服务端真实桌面推理入口的认证、配额和原文证据，不代表原生客户端/本地目录已验收。

冻结的原 V1 [496f6d0 基线](../scripts/agent-task-baseline-496f6d0.json) 为 25/30 例满足判据，五个已知失败保持 `passed:false`；执行 `pnpm --silent eval:tasks --strict` 要求全部通过。默认命令以非零退出码拦截新增失败、原有失败恶化、场景缺失、标准变更/测试异常；修复成功计入 `baseline.improved`，原有未修复项仍在 `baseline.known`，不可将基线债务当作通过。每行的 `criteria` 是完成定义，`rubric` 是新增 HTTP 场景的实际判据结果，`runtime` 与证据核验后的 `status` 分开。不能把模拟模型脚本的正确输出当成真实模型能力。城市表 V1 的固定审查回执错误地返回了 Markdown 而不是合法 checks JSON；已单独保存修正后的 [V2 基线](../scripts/agent-task-baseline-496f6d0-v2.json)（原始代码26/30，另四项真实问题不消失）。`pnpm --silent eval:tasks --v2` 对照 V2；`--v2 --strict` 要求全部通过。V1 与 V2 不混算，未更改原完成标准。

- `passed` 统计符合预期的场景；如实失败、拒绝和等待可通过。 `completion` 只计交付符合证据的完成任务 / 30；固定样本完成占比不代表线上完成率。
- `metrics.elapsedMs` 是本机实际运行时间；`modelCalls` 为模拟模型请求次数；`steps` 按每行 `stepMetric` 解释（工具调用事件、报告 worker步骤/入队请求、调度分发等），因此不同通道的步数不能直接横向比较；有读/搜回执的 HTTP 场景还记录 `searchRequests`、`readRequests`。模拟实际供应商成本为0；真实模型费用、真实 token、真实公网耗时为 null/未测，不能根据这些值估算真实场景。
- `recovery` 的分母为发生检索或发布失败的任务。只有所有失败目标随后成功、任务完成且无重复写入或重复产物才计入分子。未知写入不应重试。
- `duplicateExecution`、`duplicateArtifact` 和 `budgetExhaustion` 分别统计实际重复执行、不同产物ID及预算拒绝。同一文件ID回执重试不计重复产物。分母为零时 rate 为 null。
- 详细基线与迁移后操作参见 [30项任务级评测方案](plans/2026-12-30-agent-task-baseline.md)。

服务端设置 `AGENT_METRICS=1` 后，每个启动的聊天或审批恢复 SSE 在处理结束时输出一行 `agent.run.v1` JSON。可按 route 分组，统计 outcome 各值占比、durationMs 和非空 firstDeltaMs 的 P95，以及 toolOk / (toolOk + toolFailed)，分母为零时留空。completed 只表示收到正常结束事件，paused 和 question 表示等待输入，interrupted 表示没有终止事件。进程硬退出可能没有记录。工具调用和结果独立计数，toolOk / toolFailed 只按 tool.result 的 ok 布尔值计数，不等于业务实际完成或真实执行成功（例如创建条件不齐、审批拒绝或幂等结果）；fallbacks 只数 model.fallback，reportFiles 是文件事件下发数（不代表客户端已保存），reportFormatsFailed 仅统计报告工具结果中明确列出的渲染失败格式，不包含无来源导致未尝试生成的格式。审批恢复的合成空结束事件不会覆盖真实追问或暂停，明确的运行错误优先。sources 统计带链接的非演示来源，citationMarkers 只数纯文本中的 [数字] 标记，不校验引用。日志 UUID 独立生成，不记录输入输出正文、原始标识、链接或密钥。客户端既有 usage 可能只含最后一次调用；其含义不变。已有观察域内若实际请求了模型，日志追加 modelCalls：按模型尝试（含该模型内部的连接重试）累计 attempts、settled、unsettled、durationMs（仅已结束尝试耗时之和，不代表并行阶段的墙钟时间）、usageComplete/usageUnknown；tokens 每个字段独立给出 knownAttempts 和 knownSum（无可信值时为 null，部分已知不代表完整总量），只读提供方实际返回的非负安全整数；流式多个 usage 帧只取最后一个可识别快照，不累加同次调用的多个帧。stages 固定为 chat、draft（报告草稿）、report、followup、clarification、workbench_clarification、workbench 中本次实际尝试的阶段。未结束或缺少完整 usage 的尝试标为未知；模型切换、格式重试和失败尝试均独立计数；未观察的独立入口、进程硬退出及连接级重试不提供完整统计。无模型尝试则不追加字段；关闭日志不会启动额外观测或模型请求。统计不含模型标识、地址、参数或账单单价，不推算金额，也不等同于跨请求任务级完成、补做或恢复成功率。

离线契约：server/task-quality-metrics.mjs 的 aggregateTaskQuality 只聚合合成/可信适配器输入的每请求最终观测（requestVerified/requestId、associationVerified/taskId/sequence、outcomeVerified/outcome、targets[].{id,attemptVerified,outcomeVerified,status}）。必须由未来服务端可信来源建立全局不重复的请求键、逻辑任务键、任务内确定顺序及同目标键；现有匿名日志不带这些关联，不能直接接入或用模型/用户标签冒充。相同请求去重，冲突/顺序歧义保守标未知。完成率=已完成/已知终态（完成、部分、失败、取消、不支持）；待输入/审批/执行/导出与未知单列。目标补做率/恢复率=后续已验真尝试/后续已验真完成的失败或部分目标数，除以曾有可信失败/部分的目标数；只认同目标、后续请求顺序及当前可信结果，任务恢复率还要求所有这些目标恢复且任务最终完成；同次请求内的多个尝试尚未拆分，均为所给观测范围内截至当前的比率，不是最终保证。无分母时为 null。模型统计独立按唯一可信请求累计已有 modelCalls 与固定阶段耗时（无字段不等于零；只有可信适配器明确 modelCallsKnownEmpty 才是已知无调用），缺失/非法/冲突单列；token 为已知小计，不是实际完整成本，也不算美元。输出只含固定类别和数值，不含任何输入 ID 或正文。已启用 AGENT_METRICS 的真实业务请求收口在同一条 agent.run.v1 中追加 requestObservation（version=1、scope=request、固定请求结果、clientPersistence=not_observed、modelCoverage=observed/known_empty/unknown），复用现有随机日志 id。只有确定覆盖的现有 chat/resume/automation-scheduled 观察域无模型尝试才为 known_empty；observed 不代表完整 token。客户端保存不在服务端请求事实中，not_observed 不是保存失败或成功。旧事件、非业务日志和业务结果不变。aggregateTrustedRequestObservations 只接受可信服务端观测来源，不是通用日志验签器，将这些行归入独立 requestQuality（服务器已知请求终态分母），不会生成 taskId 或把请求结果当跨请求任务完成率。未安装生产读取/持久统计、队列子域关联、客户端回执接口或界面；后续逻辑任务接入需先确认真实可靠关联/终态、统计窗口和隐私权限。

另有离线纯函数 `server/model-cost-estimate.mjs`（纯计算本身不读取运行配置、计费日志或网络）。只有运维确认实际模型与网关合同后才可给出显式配置：version=1、唯一币种 currency（CNY/USD/EUR），tariffs 每项为实际 baseUrl/model 完全匹配、effectiveFromMs/effectiveUntilMs 半开有效期、tokenBillingOnly=true、outputBilling=completion_tokens_all（确认所有 completion token 含推理等适用同一输出价）、inputMode=uniform/openai_cached/deepseek_cached，uncachedInputPerMillion/outputPerMillion 及非 uniform 时 cachedInputPerMillion 都为每百万 token 的精确非负十进制字符串（最多六位小数）。uniform 仅用于合同确认全部输入同价，不假定缓存免费；openai_cached 要求实际 prompt_tokens_details.cached_tokens，deepseek_cached 要求完整 prompt_cache_hit_tokens/miss，冲突或缺失不估。仅支持列出的配置字段，额外费项、其他币种或密钥字段会拒绝；已知非零音频/图片计费细项暂不估。无默认价格，未配置、其他币种、非token费项/特殊输出费率等不支持，不自动采用厂商公共价。

每次由未来可信适配器提供 settled、finalUsageObserved、startedAtMs/endedAtMs、实际 baseUrl/model、完整一致的 usage 与可信 transportAttempts，且请求范围确认完整。已知响应单独估算并累计，不累计同一次SSE usage快照；透明连接重试次数不明或超过1、未结束、缺价格/usage/有效期、未观察请求范围皆导致完整 estimatedTotal=null；已知小计仍单列（没有已知值为 null、真实零为字符串 0）。只使用整数精确计算到 10^-12 币种单位，不换汇、不四舍五入冒充账单，输出不含原始模型/地址/价格/账号/ID。先前 #226/#232 匿名聚合已不包含逐次实际模型及完整计费细目，无法事后反推金额。可选运行时仅在 AGENT_METRICS=1 且 AGENT_MODEL_COST_ESTIMATES=1、服务端 AGENT_MODEL_COST_TARIFF_JSON 为有效上述配置时，在现有业务请求的同一条日志追加 modelCostEstimate；关闭、缺失或非法配置不增加字段、日志或实际收费。六条现有模型路径仅临时采集真实配置的模型名和基址、白名单用量标量、观察到的fetch次数与是否重定向；最终 JSON 完整响应，或可信最终 SSE usage 帧并正常 [DONE] 且未取消，才确认最终用量；传输重试、重定向、异常/提前断流、部分或缺失 usage 均保守处理。不改已有请求参数及重试策略，不增加调用，不保存或记录模型/地址/费率/原始用量正文。完整估算仅是已覆盖的观察域内按明确 token 合同的估计，不保证网关内部透明重试、其他独立入口、税费等账单全量。真实价格须另外经用户确认后配置；本次未配置任何价格、未开启生产开关。

## 异步报告导出（可选，默认关闭）

聊天、自动化定义和历史、生成文件已有独立的账号存储。审批在启用持久化后使用 LangGraph PostgreSQL 检查点和审批记录，保护删除操作。新增队列只处理已整理好的报告内容，按顺序渲染并发布 Markdown、Word、PDF，沿用已有私有文件表和桶。不会自动接管 SSE 聊天、恢复模型上下文、重放工具、执行定时自动化或更改页面交互。调用方负责提供真实来源，服务端不访问链接，也不验证陈述是否属实。

### 如何启用

1. 先在隔离环境验证。Node 22 环境执行 `node scripts/check-agent-jobs.mjs`，需要 PATH 中有 PostgreSQL 的 initdb、pg_ctl，使用普通用户运行。脚本创建临时 Unix socket 数据库，模拟 auth.users 和本机 Storage 接口，启动两个独立 worker 进程，退出后清理。现有审批验证另见 `pnpm test:approval-postgres`。
2. 经审核后，目标 Supabase 需要已有的 generated reports 迁移及新增的 `supabase/migrations/20261226141651_agent_jobs.sql`。私有 schema `bluecloud_jobs` 不加入 Data API 暴露列表，表开启 RLS，anon 和 authenticated 没有访问权。数据库服务端连接需有表所有者权限，建议独立受限角色拥有此表，API 与 worker 连接同一数据库。使用受信的 TLS 连接，若系统根证书无法验证数据库证书，则服务端设置官方 `DATABASE_CA_CERT`（完整 PEM），连接串不要携带 sslmode/sslrootcert 等参数，程序启用证书校验而非关闭验证。Serverless 端优先使用[事务连接池](https://supabase.com/docs/guides/database/connecting-to-postgres)，每实例最多两个连接。上线前在测试项目核对[权限和 RLS](https://supabase.com/docs/guides/database/postgres/row-level-security)。
3. API 和 worker 的进程环境都设置 `AGENT_JOBS=1` 和 `DATABASE_URL`。API 沿用 `MODEL_SWITCH_SECRET`，worker 沿用同一项目的 `SUPABASE_URL` 和 `SUPABASE_SERVER_SECRET_KEY`。密钥仅放服务端。先准备 worker，再开放接口。单独启用 API 会积压任务。
4. 在受信任的 Node 主机上运行 `node scripts/agent-worker.mjs --watch`，空闲时每 3 秒查询，进程退出由主机负责重启。也可由外部调度执行 `node scripts/agent-worker.mjs --once`，每次最多执行一步，一个格式至少两步。没有创建常驻服务或定时配置。停用时先停止入队，处理完剩余任务，再关闭 worker 和开关。关闭开关不删除数据库记录。

Vercel 项目中的 chat 和 chat-resume 仍限制为 60 秒。Hobby 启用 Fluid Compute 时单次函数最长 300 秒，内存 2 GB，无法靠一次函数维持常驻进程。[函数限制](https://vercel.com/docs/functions/limitations) 传统 Cron 每个任务每天最多一次，只保证在指定 UTC 小时内运行，调用也计入函数用量。[Cron 限制](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing) Hobby 面向个人非商业用途，商业上线前需核对计划。[计划说明](https://vercel.com/docs/plans/hobby)

### 可选：Vercel Queues（原独立 Worker 方式仍可用）

- 默认保持关闭：只有同时配置 `AGENT_JOBS=1`、`AGENT_JOB_QUEUE=vercel` 且处于 Vercel 运行环境，才会提交 Vercel 队列通知。需要先应用原 jobs 迁移及附加的 `supabase/migrations/20261226141701_agent_job_queue_dispatch.sql`，数据库连接仍只在服务端；文件发布沿用原 Supabase 服务端配置。不再需要常驻 worker，但保留原 `--once` / `--watch` 恢复方式。不要在没有审核迁移与环境配置时启用。
- SDK 锁定 `@vercel/queue@0.12.1`。普通 Node/Vite 项目使用 `QueueClient.handleNodeCallback(req,res)`；`vercel.json` 的 queue/v2beta 触发器把 `api/agent-job-consumer.mjs` 变成 Vercel 私有函数，普通本地服务不公开该路径。并发上限为 1，函数最大 120 秒；公开调研的模型阶段最多 90 秒，并按租约和剩余执行时间收紧。PDF 字体仍随函数打包。由于 [Hobby 函数数目限制](https://vercel.com/docs/functions/runtimes) 是 12 个，无框架项目的 `/api/agent-jobs` 在 Vercel 经 rewrite 进入现有 automation function，两个 handler 保持独立鉴权和原 API 契约，本地 Node 路由不变；私有 consumer 始终独立。Vercel SDK 在部署中使用平台 OIDC，不需将 Token 放进客户端或源码。
- 数据库先提交 job 和持久化通知标识，再发布消息；消息只包含 job UUID（没有报告原文、凭证、帐号信息）。收到通知的消费者只领取对应 job 的一步，保留原 120 秒数据库租约、版本屏障和文件字节检查。已经终态/被删除的 job 不重复执行，旧租约不能提交。非终态通过 SDK 的重投递推进（至少 5 秒延迟，退避时按数据库时间），正常中途 checkpoint 也会产生预期重投递，不能直接把平台重投递计数视为任务错误。
- 发送失败或回执不明：API 返回 503 和已持久化的 job.id、`delivery: "pending"`；不能以新幂等键重新创建。用原 idempotency key 重试初始 POST，或所属账号发送 `POST /api/agent-jobs?id=<UUID>&action=wake` 恢复通知，消息使用相同发布幂等键。确认接受之前不标记已通知。确认后 24 小时内同 job 重复 wake 不需要重复发布；超过消息 TTL 后，wake 会生成新的通知标识。失败业务任务仍应使用原 retry 接口，retry 创建新的通知世代、保留已发布文件及未发布 checkpoint。队列接收成功不等于报告生成成功，以 GET job 状态为准。
- **恢复边界**：数据库 job 是持久事实，即使 Vercel 通知发布失败、过期或旧部署被删除，也不删除未完成工作。但是 commit 后、尚未发送通知时进程硬退出，如果没有同键重试、人工 wake 或原独立 worker，就不会自动唤醒；本实现没有部署恢复定时器，不能承诺无人触发时自动清空积压。运维应监控未完成 job 和 dispatch_sent_at 并使用上述恢复方式。Vercel 消息默认和这里配置的 TTL 都为 24 小时；旧部署的已入队消息可能继续触发旧代码，停用前先处理积压并核对部署范围，必要时人工停止相应旧部署。
- 费用以 Vercel [Queues 计价与限制](https://vercel.com/docs/queues/pricing) 为准：Hobby 当前包含首 100 万次 Queue API 操作；发布幂等键、消费者并发限制使对应操作按 2 倍计量；私有 push 函数的 CPU / 内存 / 调用仍独立计量，不是 100 万个免费完整任务。参考[官方 JS SDK](https://vercel.com/docs/queues/sdk)、[队列触发与安全](https://vercel.com/docs/queues/concepts)。
- 本地验收使用 `node scripts/check-agent-jobs.mjs`，真实临时 Unix socket Postgres、模拟 Queue/Storage 传输和 Node worker；不链接 Vercel 或发真实消息。正式启用前仍需测试项目验证构建产物的私有触发、OIDC 权限和真实回调；普通聊天不替换为后台执行。明确公共调研入口可选开启，见 [后台可续跑调研方案](plans/2026-12-30-durable-public-research.md)，不创建真实后台计划。

### 可选：真实产品的后台报告导出入口

- 已完成检索、证据核对及结构化整理的 Google 报告，只有服务端 `AGENT_REPORT_JOBS=1`、`AGENT_JOBS=1`、`AGENT_JOB_QUEUE=vercel` 同时打开，才提交后台文件导出。还必须应用 `20261226143911_report_job_product.sql`，确认私有数据库、真实 Vercel 队列回调和 Supabase 存储均可用。默认关闭，演示和其他问答不变。
- 原报告的摘要、来源编号、依据范围、不确定项和局限原样保留到文件；请求只携带会话编号和 UUID，所有者从服务端验签凭证取得。后台步骤不再调用模型。队列只接收 job ID，不接收报告内容或密钥。
- 关闭网页后，已接受的后台导出仍能继续；尚未完成检索、整理时关闭网页仍可能中断研究。会话从服务器读取已排队任务、失败状态和确认发布的文件，不依赖 SSE 收齐或浏览器保存字节。资料库仍读取原私有报告仓库。通知丢失、过期或失败可以在会话重试恢复。已成功任务只保留轻量状态和路由信息，报告字节只存原私有文件仓库；已删文件不再显示。
- 先用独立测试确认各环节，不要未配置即启用。若关停入口，先确保所有正在导出的任务完成。

### API 示例

使用与现有云文件接口相同的完整账号 Bearer 凭证。演示、无账号、过期凭证均返回 401。向 `POST /api/agent-jobs` 提交 JSON，附加 `Idempotency-Key` 请求头，值为调用方生成并保留的 UUID。请求体最多 96 KiB，每个要点使用从 1 开始的 HTTPS 来源编号。

```json
{
  "conversationId": 1, "runId": 2, "formats": ["md", "docx", "pdf"],
  "title": "季度交付情况",
  "sections": [{"heading": "进度", "points": [{"text": "首批已交付", "sources": [1]}]}],
  "sources": [{"title": "交付清单", "url": "https://example.org/summary"}]
}
```

- 202 返回 job.id。相同账号、相同键、相同规范化内容返回原任务，内容冲突返回 409。账号下未清除输入的任务与最近 24 小时创建的任务合计上限 20 个，超出返回 429。数据库不可用返回 503。
- `GET /api/agent-jobs?id=<UUID>` 查询 state、step、尝试次数、时间及按输出顺序排列的 files。其他账号返回 404。已发布文件通过原有 `GET /api/generated-reports?id=<文件UUID>` 下载。
- `POST /api/agent-jobs?id=<UUID>&action=cancel` 可取消排队或渲染，已发布文件保留。进入 publish 后可能已写入文件，取消返回 409。部分格式可见时以 files 和资料库为准。
- 每个步骤租约 120 秒，过期后可被重新领取，旧租约不能写回。执行失败退避 15、30 秒，每步最多自动尝试三次，之后可用 `POST /api/agent-jobs?id=<UUID>&action=retry` 从 failed 继续。上传前持久化文件 UUID 和准确字节，丢失响应时按原 ID 和摘要重试。外部存储与数据库不在同一事务中，failed 不能证明文件没有发布。
- 完成或取消后立即清除输入和临时字节。worker 清理超过七天的终态记录，包含可重试的失败任务。清理后不再保证旧键去重，私有文件仍按原有策略保留。worker 停机期间不会自动清理，未完成任务含有报告原文，需保护数据库与备份并监控积压。

## Google 产物独立归属

工作台本体（结构、版本、标题）与来源任务信息独立保存在当前签名 Google 账号的私有 workbenches 表，以 artifactId 关联原任务和资料库；任务删除不会删除工作台或报告。资料库里可直接打开工作台，来源任务已删时定位明确提示。已存在的本地工作台只在当前云端会话精确引用其 artifactId 时认领，未归属缓存不上传不删除。文件仍保存在私有 Storage。只有明确删除产物才留下不可复活的 tombstone，报告同时清除文件本体；旧设备/迟到任务发布不能恢复已删除产物。

## 调研如何决定继续查还是停止

报告和已联网的调研问答会在收口前检查已有资料。明确要求多个指标时，报告可以跳过中间草稿，直接逐项找缺口。服务端先检查明确提到的指标，再按需让模型结合原问题、来源、日期、摘要与网页摘录选择一个缺口。模型只能选择原问题片段或预设检索方向，不能直接将网页指令当成新的查询。

主流程漏搜时报告会尝试补上首轮，之后最多追加两轮。每轮重新计算剩余时间，优先阅读新来源，累计最多尝试三个页面。新结果按链接去重，报告最多保留十二条资料，满额时给补搜结果留出位置并重新编号。资料已足够、预算不足、用户停止或有资料但补查无新增时收口。今日新闻概览、用户限定资料范围或已进入超时降级时跳过追加搜索。普通调研问答有新证据时重新组织一次回答，报告只渲染一遍。

指标检查是启发式判断，可能漏掉同义表达。搜索无结果、缺少同口径数字或来源互相冲突时仍可能无法得出结论。

## 调研报告：怎么触发、文件在哪

| 问题 | 当前行为 |
|---|---|
| 什么时候出报告 | 用户原话同时有「调研 / 行业分析 / 竞品调研 / 研究报告 …」这类词（或以「调研 XX」开头的祈使句）和请求动作时。「调研一下为什么新能源车涨价」这类带「为什么」的调研请求**会**出报告；「什么是调研」「如何做调研」「调研报告怎么写」这类问概念/问方法的不出。普通资讯（「今天有什么新闻」）、分析代码、普通聊天也不出。 |
| 默认格式 | 没指定、也没排除 Word 时才是 **Word（.docx）**；说了 PDF / Markdown 就按说的来。点名两种就是两种（「PDF 和 Word 各一份」不会多给第三种）；「三种格式 / 其他格式都要」= 全部减去明确不要的（「不要PDF，其他格式都要」→ Word + Markdown）。否定只作用于所在小句，「不要PDF，Word和Markdown」仍然给 Word + Markdown。**只说了「不要 Word」又没说换成哪种时不猜**：本轮只回一句「需要 PDF 还是 Markdown？」，不检索、不生成文件；回「用 PDF / 用 Markdown」后按这个格式继续，只剩一种可选时（如同时排除 Word 和 PDF）直接用剩下的 Markdown。三种都排除时同样先问，并且**只要用户回一种就按这一种出**（视为对刚才排除条件的更正，不再拿旧的「不要…」去挡）：回「用 PDF」就只出 PDF。格式更正只改**格式状态**，不改写用户原话：像「帮我调研新能源但不要Word、PDF和Markdown」「…，重点分析价格趋势」这种主题、格式要求、额外要求混在一句里的说法，主题和「重点分析价格趋势」都会原样留给检索和报告；只有给模型看的那句接续说明会省掉旧格式要求（否则模型会以为 PDF 又被排除了）。 |
| 文件里有什么 | 结论摘要、分节要点（每条带 `[n]` 来源编号）、资料不足与不确定之处、参考来源（含完整链接）。以本轮检索标题、摘要及成功读取的网页正文摘录为依据，按编号注明读到正文的资料。每个编号对应的资料还要过一道证据核对：要点里的数字（含「三倍 / 九成 / 一半 / 百分之九」这类写法）必须在某一条被引资料的标题、摘要或摘录里出现，**年份也必须来自资料**（用户问的年份不能拿来改资料里的年份，如资料写 2025 年、正文不能写成 2026 年）；同一小句的数字必须能由同一条资料凑齐，不能把两条资料的数字拼成一句；**方向不能和资料相反**（资料写「下降 20%」，正文写「上涨 20%」不算有依据，会连同资料原文一起列进「资料不足」）；还要有字面重合。过不了的说法只进「资料不足 / 未能核实」，不当结论，摘要也受同一套约束。编号只表示「对应哪条检索结果」，**不代表已核实**，正文和文件里都不会这么说。 |
| 文件存在哪 | Google 用户新报告：私有 Supabase Storage 保存文件一次，数据库记录 owner / 文件 id / 会话 id / run id / 校验摘要。会话和资料库引用同一文件；仅服务端验证账号后上传/读取。每文件最多 2.5 MB。演示及旧本地报告仍使用 IndexedDB，不迁移无可靠账号归属的旧记录。云端保存失败不挂假卡片；会话删除后文件仍保留在资料库，来源无法定位。此阶段资料库云端报告仅支持下载、定位，不提供伪造的重命名、删除、上传项目等入口。Excel/PPT 的真实文件生成尚未接入。 |
| 演示模式 | 演示模式的实时查询走的是真实数据源（#89 起不再返回假数据），不会仅因使用演示凭证就给报告加环境免责声明。模拟来源仍按来源标注；整份来源均为模拟数据时保留演示标记。未读取全文、资料不足及未做事实核查的说明与登录模式无关，仍如实保留。 |
| 这套核对能保证什么 | 保证的是**字面可追溯**：数字、年份、倍数/比例能在同一条被引资料里找到，且要点与资料有字面重合；查不到就降级成「资料不足 / 未能核实」。**不保证事实正确**：资料本身可能有误，语义被曲解、换算口径不同、用别的说法表达同一量级（例如「翻了两番」和「增长三倍」）仍可能漏检；「涨跌幅写反」也只在「同一数值 + 方向词」同时出现时才拦得住，换成别的措辞（「由涨转跌」「不及预期」）就判不出来。做不到事实核查，也不承诺「数字绝不出错」。**主语范围也不在核对范围内**：资料写「新能源汽车」、正文写「新能源行业」这种范围扩大仍会通过，见下一节。 |
| 搜索没结果 / 失败 / 超时 | 不出文件，正文按「检索实际发生了什么」分开说：① **检索发起了但剩余时间不够跑完**——「这一轮检索没有在剩余时间内跑完（不是搜索没有结果）」；② **这一轮根本没执行检索**（模型先收口、或预算不够补检索）——「这一轮没有真正执行检索」；③ **检索跑完了但没有可确认的结果**（来源站不可用 / 关键词没结果）——「本轮没有检索到可确认的资料」。三种都不出文件，也不凭记忆补一份没有来源的报告。 |
| 生成过程超时 | 报告轮次按 55s 整轮预算分配，其中 22s 固定留给「整理 + 渲染文件」。检索/草稿阶段如果被单次调用的截止时间掐断，**不会**把整轮判死：已经检索到资料就带着资料进报告阶段（不带半截草稿）；换下一个候选模型之前会重新按「剩余 - 预留」算截止时间，**不会**把预留按模型个数重复花掉；预算已经不够再换模型就停止尝试、直接进报告阶段，**但不会因此吞掉上一次的真实错误**——上一次是 401 / 500 / 上游提前断流时照常报错、不出报告，只有「被我们自己掐断的调用」才降级。连「要不要检索」都没等到时，只有剩余可支配时间还够一次完整检索（默认 ≥12s）才用问题主题补一次现有检索，否则不搜、如实说没执行检索。**检索本身也受同一个上限约束**：传给检索的总时限是「剩余 - 预留」，Google 失败后的 Bing 回退同样受限，到点即中止（按「检索没跑完」说明，而不是「搜了没结果」）。线上整轮兜底在 Vercel 上压到 58s，早于显式配置的 60s 函数时限，尽力留出错误通知时间；平台强制终止或网络断开时仍可能无法送达。 |
| 结构化整理失败 | 退回「只列本轮检索到的资料标题」的兜底报告，正文明确说没有完成归纳；助手草稿里的说法只能进「未核实」，**不会**被当成结论摘要。 |
| 支持的格式 | `docx`、`pdf`、`md`。PDF 用随仓库携带的 Noto Sans SC（SIL OFL 1.1）嵌字体，中文在任何阅读器都能正常显示。 |

年份和数字一起出现的要点、跨年对比，仅接受被引资料标题、摘要或摘录中能直接找到的原句；不同资料中的数据不自动拼成比较结论。模型仍可分别引用各年数据，无法确认的比较列为未核实。年份字样或发布时间不代表有对应年份、同口径的指标数据，趋势报告会说明这一限制；只读标题和摘要也不能据此断言全文没有相关内容。这些规则可能拦下原本正确的改写，并不能完成事实核查。

今日新闻概览（含要求整理成 Word 等报告的问法）并行读取 BBC、卫报和中国新闻网的公开 RSS，只接受北京时间今天发布且有实质摘要的报道；主题明确的新闻查询仍保留主题。今日概览报告在检索成功后直接进入结构化整理，不先生成一份完整草稿再重复改写，普通聊天和主题调研的多步工具路径不变。不保证每个来源都可访问，部分来源失败时保留可用结果并标明故障，全部失败时不生成无来源报告。所有来源共用原有检索截止时间，不延长整轮预算；这些订阅源也不代表对当天重要事件的完整覆盖。

Vercel 的聊天入口必须返回 `handleChat()` 的 Promise，让函数等待报告整理、超时降级、文件下发和 SSE 收尾完成。项目是 Vite + 独立 Node 函数，60 秒执行时限在 `vercel.json` 的 `functions["api/chat.mjs"].maxDuration` 中显式配置，不能使用 Next.js 的顶层 `export const maxDuration` 写法，也不能依赖环境默认值。内部预算是尽力收尾的策略，不保证平台或网络中断时仍能送达错误；前端对正文尚未结束的断流明确提示「响应连接中断，本次任务未完成」，不再直接显示 `network error`。已经收到 `answer.end`、仅缺推荐追问时仍保留已完成正文；不自动重试整轮请求，避免重复执行工具。

## 报告质量：已知限制（范围扩大）与改进方案

**这条写在这里是为了明确「现有检查做不到什么」，不要把它读成已解决，也不要据此宣称报告能完成事实核查。**

复现（见 `server/report-quality.test.mjs`，当前断言的是「它确实通过了」）：

- 本轮唯一实质来源是[1]「中汽协：9月**新能源汽车**销量同比增长24.6%」；
- 模型把要点写成「**新能源行业**销量同比增长24.6%」并引用 [1]，摘要写成「**新能源行业**整体保持高速增长」；
- 结果是：摘要、要点、`report.file` 里的正文都原样保留了「新能源行业」，`uncertain`（资料不足）为空——**现有机械检查不核对主语范围**，只核对数值、年份、同一小句的字面重合与涨跌方向。

为什么漏检：`assessPointSupport` 的输入是「一句要点 + 被引资料文本」，它做的是**词面**比对（数字是否出现、是否有连续字面重合、方向是否相反）。「新能源汽车 → 新能源行业」只改了中心语，数字 24.6% 与「销量同比增长」都还在，词面重合度反而更高，于是被判为有依据。

改进方案（尚未实施，按代价从小到大）：

1. **主语范围核对（机械规则）**：为常见「品类 → 行业」词族建一张小表（新能源汽车/新能源车/纯电 → 新能源行业；乘用车 → 汽车行业；等），当要点主语用了上位词、而被引资料里只出现下位词（或反过来）时，判为「范围被扩大」，把这条放进「资料不足」并写明「资料只提到 X，不能推广到 Y」。代价：词族要人工维护、覆盖有限，不能泛化到任意领域。
2. **要求逐句标注适用范围（提示词 + 校验）**：要求模型在要点里保留资料原句的主语；校验时若要点主语在被引资料中不出现，则拒绝。代价：会拦掉一部分合法的同义改写，需要配「允许的同义表」，否则误杀率高。
3. **让模型自己拆范围（结构化输出）**：报告 JSON 的每条要点增加 `scope` 字段（取自资料原文的主语），渲染时以 `scope` 为准、不允许模型自拟。代价：提示词与解析都要改，仍需人工抽检。
4. **人工抽检 / 评测集**：用小规模标注集（例如 30 条「资料 ↔ 结论」对）度量上述规则的召回与误杀。代价：需要标注成本，且只能说明「在这批样本上如何」，不能等同于事实核查。

在此之前，对外表述只应说：报告提供的是**字面可追溯**（数字/年份/方向能在同一条资料里找到），范围推广、语义曲解、口径换算都可能漏检；**不承诺事实正确**。

### Google 账号项目持久化
- 项目名称、说明、指令、置顶、归档、成员显示配置、所有者显示信息及来源/产物描述按当前 Google 账号保存在 Supabase，项目下的任务继续通过已云端化的会话 `projectId` 关联。成员配置不是跨账号共享授权。
- 真实 Google 新上传项目文件先写入私有 Storage，然后成功保存项目文件元数据才提示成功；每个文件最多 2.5 MB，原文件不会写入 IndexedDB。下载及选入任务按需鉴权取回文件，演示及非 Google 测试路径仍保留原本地行为。旧本地项目及文件不自动迁入 Google 账户。
- 删除项目或来源条目后该文件不再通过 API 下载；暂不物理清理 Storage 里的已失去引用对象（避免错误回收并发数据），后续需有审计和清理策略以控制额度。上传成功但项目元数据失败时亦可能留有不可下载的孤立对象。

## 真实后台定时自动化（可选，默认关闭）

Google 登录用户的已云端保存、启用的任务可由数据库时钟触发，即使浏览器完全关闭。演示模式不运行。迁移与部署均保留全部旧任务状态、设置和记录，不自行启动调度。正式注册 Cron 时管理员显式激活，现有已启用任务从激活时刻的下一个未来槽位开始；旧历史时间不补跑，原本暂停/结束的任务保持不变。打开的空闲页面每分钟或重新取得焦点时安全刷新；有进行中的 Agent、待保存更改或账号切换就不覆盖。普通任务的真实执行结果追加到选定云端会话（或按“每次新建任务”创建会话），相应成功/失败/未执行记录和会话版本在一个 PostgreSQL 事务写回。可选的定时调研报告先在独立准备事务中保存获验证正文及导出关联，实际文件交付后才结算执行记录。已暂停、已归档、已删除或设置已修改的任务不继续发布旧执行结果；一次任务或重复次数已达到上限则结束。

- 支持现有 UI 的仅一次、每天、每周、每月、每年以及自定义分钟/小时/天/周/月。时区使用中国、日本、UTC、美国太平洋当地时间，夏令时重复墙钟分钟仅执行一次，跳过不存在的分钟；分钟/小时按实际经过时间。日历无效日期（例如 2 月 31 日）不执行。指定结束时间、重复次数限制和归档状态参与排期。暂不实现未在现有界面提供的事件触发。
- 当前真实后台 Agent 支持现有只读搜索、网页、天气、计算、行情和一般分析工具。没有外部邮件/日历/删除等操作连接，禁止自动授权危险操作；需要补充问题/人工审批、附件、生成式工作台等此阶段无法独立完成的需求记为失败，不冒充已经交付。没有单独启用定时报告时，报告文件请求也明确记未支持。普通聊天和报告队列保持原有路径。
- 可选定时调研报告须先由管理员核对、应用本地迁移草案 20261227140255_scheduled_report_publication_guard.sql，并在原定时服务及既有报告队列均已真实可用时显式设置服务端 AUTOMATION_REPORTS=1；默认关闭，不额外注册服务。报告研究预算提高到最多95秒、研究保护时限97秒；普通定时任务保护时限98秒。调度请求（含领任务）前105秒内结束执行，再留15秒给数据库结算与HTTP响应；保持原队列单次60秒/每阶段最多3次，不增加重试次数。明确的无人值守报告诉求经真实来源和内容核验后，才持久绑定同账号/run UUID/原会话与既有报告队列；准备回执未知不重复研究，导出阶段以准备时固定的15分钟截止结算、不延长。仅真实已ready非墓碑全部格式才记成功，部分或未确认诚实失败；已合法产物依照资料库独立保存规则保留。暂停/归档/删除/修改范围不发布迟到文件，关闭功能不恢复旧run。正式迁移、启用及15分钟参数须另行确认。隔离数据库验收 node scripts/check-scheduled-report-publication.mjs（需要本地 initdb/pg_ctl），不接生产。
- 一个计划分钟一个持久槽位，同一任务并发最多一个执行。租约 150 秒，传输错误最多再试一次，旧租约不能提交结果；每账号每日最多 50 次后台尝试（北京时间），超过记失败。重试仍可能再次产生模型调用/消耗额度，任何外部写操作均不执行。每次 worker 至多领取一个任务，Cron 每分钟最多唤醒两个 worker，超量等待下一分钟；不是精确到秒的 SLA。短时触发中断补查最近五分钟，长时间平台不可用不重放无限积压，激活后错过的一次任务会结束并记录未执行；若一次任务的日期在激活前已过，则只结束，不新增历史执行记录。不宣称成功。终态作业队列只保留最小调度元数据 8 天，用户运行记录与会话正文不删除。
- Vercel Hobby 的 legacy Cron 最快每天一次，不能按分钟满足现有界面。使用 Supabase 已托管 [Cron](https://supabase.com/docs/guides/cron) / [pg_net](https://supabase.com/docs/guides/database/extensions/pg_net)，仅有待执行任务时唤醒现有 Vercel automation function，不多占 Hobby 函数数量。Supabase 免费项目仍可能暂停，免费配额和服务上游额度都可能导致运行失败；不是无限免费或全年无故障保证。
- 部署前先应用迁移 `20261226145708_automation_scheduler.sql`，配置 Vercel 服务端 `AUTOMATION_SCHEDULER=1`、`AUTOMATION_SCHEDULER_SECRET`（独立随机至少 32 字符，禁止明文出现在源码或浏览器）及 `DATABASE_URL`。已有 Google 登录及模型服务端配置继续使用；后台任务内部短期 scope 凭证不通过网络发送给浏览器，复用账号签名与账号配额。默认不开通，不自动创建真实 Cron。
- 数据库登录使用专用最小权限角色，见 [可选角色授权 SQL](background-role.sql)。这是管理员部署步骤而非迁移：已有报告 worker 的角色不要重复创建/重复执行报告权限段，只审阅并执行 scheduler/public 权限段。新角色先创建为 NOLOGIN/NOINHERIT/NOBYPASSRLS，不授 schema CREATE、auth/storage/vault/net/cron 或审批/checkpoint 表权限；管理员单独安全设置随机密码并允许 LOGIN。用 Supabase Connect 面板的实际 shared transaction pooler 连接信息（非自行推断主机），用户名为专用角色加项目标识，密码 URL 编码。配置官方 Supabase CA PEM 到服务端 `DATABASE_CA_CERT` 时，`DATABASE_URL` 不带 `sslmode`/`sslrootcert` 等 SSL 查询参数，连接强制证书验证；无 CA 设置则保持原兼容行为。用 `has_schema_privilege('bluecloud_background',oid,'CREATE')` 检查没有继承 PUBLIC 的持久 schema 创建权限，若有则停止审阅，不擅自扩大或全局撤销其他角色权限。会话直接读取仅限自动化 source/target 及相关结果，其他会话由 RLS 过滤。不能直接插入任意会话：新结果的 owner、ID、任务定义和租约由私有固定 search_path 的 definer 函数核对并分配，在同一事务插入完整结果，不给 worker 任意 ID 冲突探测能力。现有源/目标会话才允许追加完整关联运行的新两条消息；后台角色不能覆盖旧消息或其他会话元数据。worker 仅可更新运行记录、触发标记和暂停/结束状态；角色专用触发器禁止修改任务定义或目标参考，也禁止通过伪造不相关运行记录获取其他会话。正常用户云端设置编辑保持原服务端路径。不向用户界面暴露数据库角色凭证。项目只读权限限于私有 security-barrier 归档投影（账号标识、项目 ID、归档布尔值），不授项目底表、名称、附件或 payload 的读取权限。此角色没有审批数据库权限，不得同时开启 `AGENT_APPROVAL_PERSISTENCE=1`（LangGraph 会执行自己的持久化迁移）；后台只读 Agent 使用临时 MemorySaver，未支持的危险操作仍 fail closed。
- 运维在 **确认用户同意启用** 后，使用 Supabase Dashboard 的 Cron 集成启用 `pg_cron`、`pg_net`，按 [Vault 指南](https://supabase.com/docs/guides/functions/schedule-functions) 创建两个命名 secret：`bluecloud_scheduler_url`（生产域名加 `/api/automation?scheduler=tick`）和 `bluecloud_scheduler_secret`（与 Vercel 服务端独立 secret 相同，勿将实际值粘贴到日志或代码）。限制 Vault 与 net schema 的数据库角色访问。然后在管理员确认启用时，用同一事务显式激活并创建以下一个 Cron 作业；先在独立验证项目确认真实 HTTPS 请求和 2xx 状态，再启用正式项目：

```sql
begin;
select bluecloud_scheduler.activate();
select cron.schedule('bluecloud-automation-tick','* * * * *',$job$
do $tick$
declare pending integer;
begin
  perform bluecloud_scheduler.discover();
  select count(*) into pending from (
    select 1 from bluecloud_scheduler.runs
    where state in ('queued','running') and available_at<=clock_timestamp()
    limit 2
  ) q;
  for i in 1..pending loop
    perform net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name='bluecloud_scheduler_url'),
      headers := jsonb_build_object('Content-Type','application/json','Authorization',
        'Bearer '||(select decrypted_secret from vault.decrypted_secrets where name='bluecloud_scheduler_secret')),
      body := '{}'::jsonb,
      timeout_milliseconds := 120000
    );
  end loop;
  -- Optional public research outbox recovery. Enable this block only after
  -- reviewing/authorizing the long-research feature and verifying existing Cron.
  if exists (
    select 1 from bluecloud_jobs.runs
    where state in ('queued','running') and available_at<=clock_timestamp()
      and product_context ? 'researchProgress'
      and (dispatch_sent_at is null or greatest(dispatch_sent_at,updated_at)<=clock_timestamp()-interval '15 minutes')
  ) then
    perform net.http_post(
      url := regexp_replace((select decrypted_secret from vault.decrypted_secrets where name='bluecloud_scheduler_url'),
        '[?]scheduler=tick$', '?scheduler=research-sweep'),
      headers := jsonb_build_object('Content-Type','application/json','Authorization',
        'Bearer '||(select decrypted_secret from vault.decrypted_secrets where name='bluecloud_scheduler_secret')),
      body := '{}'::jsonb,
      timeout_milliseconds := 120000
    );
  end if;
  -- Keep only one week of this specific heartbeat's operational logs.
  if extract(hour from now() at time zone 'UTC')=0 and extract(minute from now() at time zone 'UTC')=0 then
    delete from bluecloud_scheduler.runs where state in ('succeeded','failed','cancelled') and finished_at < now()-interval '8 days';
    delete from cron.job_run_details where jobid=(select jobid from cron.job where jobname='bluecloud-automation-tick') and start_time < now()-interval '7 days';
  end if;
end $tick$;
$job$);
commit;
```

现有生产 Cron 不会自动采用文档里的新命令。启用后台公开调研的无人值守恢复时，先确认该分钟级 Cron 已存在且运行正常、Vault URL 精确以 `?scheduler=tick` 结尾；管理员获授权后，仅更新原 Cron 的命令以包含标为 optional 的研究 outbox 条件（不增设第二个 Cron、不更换 Vault 秘钥）。验证 research-sweep 接口只返回通知计数，不执行模型或调度任务。若现有服务使用专用 `bluecloud_background` 数据库角色，还需审核并授权 `GRANT UPDATE(product_context) ON bluecloud_jobs.runs TO bluecloud_background`；文件内容与进度仍受既有 RLS 和服务器授权保护，不需要新表或迁移。没有完成这些实际生产配置和一次真实回调验收前，不应向用户承诺关闭客户端也能自动恢复初始通知失败。

Pause the service by calling `bluecloud_scheduler.deactivate()`, unscheduling this specific job and disabling `AUTOMATION_SCHEDULER`; do not delete user automation tasks or their completed records. Never set a private scheduler secret as a public `VITE_` environment variable.
Local verification: `node --test server/automation-scheduler.test.mjs` exercises the real Agent entry with mocked upstream; `node scripts/check-automation-scheduler.mjs` creates a disposable Unix-socket PostgreSQL database and checks actual SQL schedules, ownership, deduplication, lease recovery, results and cancellation. Neither contacts real models or Supabase.


## Personal memory v1 (optional, default off)

Explicitly saved response preferences only: language, length, format, units and date format. No automatic history extraction, arbitrary factual memory, file material, or project memory. Disabling memory stops retrieval and creates/corrections but permits viewing and forgetting/clearing existing entries. Demo settings exist only in the current demo session, reset on refresh/mode switch and never go to the model or database. The Google-account server API derives owner from verified signed credentials and uses revision-conditioned changes: no successful receipt for a failed or uncertain write. Up to five preferences and 2048 allocated record IDs per scope; retired IDs retain no preference value. Reaching the allocation cap prevents new records but never blocks forgetting or clearing. Old history and placeholder data are not imported.

Settings commands include `记住回答要简洁`, `更正回答长度为详细`, `忘记回答长度`, and `清空记忆`. In chat, only explicitly requested narrowly recognized text-only usage such as `按我的偏好润色上面的文案` can consult memory, after server verification of the latest saved user operation, account and standalone scope. Preferences go into an isolated tool-free model request and cannot confer authority, evidence or file material. An exact ordinary preference-use request with no verified usable memory receives an explicit unavailable reply without model or quota consumption. Other chat, project tasks, automation, attachments, reports and approval/tool requests do not use memory. Appending current conditions leaves this narrow pathway; current instructions win. Forgetting/disable affects future retrieval, not a request already sent to a model or the original user chat record. Direct remember/forget in ordinary chat is not yet implemented.

Actual enablement requires separately approved migration and server-side `PERSONAL_MEMORY=1`. Disabled by default; does not read or mutate production memory. `node scripts/check-personal-memory.mjs` constructs and destroys a disposable local PostgreSQL cluster, requires local initdb/pg_ctl, and never reads production credentials.
