# 30项任务级评测与迁移基线
> 状态：已完成（离线回执基线；生产真实模型尚未评测）

参考版本：`496f6d0`。保持18个已有任务级回归不变，补12条实际聊天入口固定回执任务。每题 criteria、预期运行状态、实际状态、独立证据判据、指标见 `scripts/agent-task-baseline-496f6d0.json`。6类分布：调研6、对比6、计算5、办公5、确认与审批4、自动化与调度4。

## 真实发现（仅合成固定回执）
25/30 满足任务标准（83.3%）；13/30 完成且有证据；8 partial、4 failed、1 waiting_approval、1 waiting_input、1 unsupported、1 cancelled、1 unknown。后者组成包含刻意设计的合理失败，不能当作线上用户失败率。

| 场景 | 应当 | 实测不符合点 | 后续修复方向 |
|---|---|---|---|
| research.conflict | 两份冲突原文进入模型请求，结论如实比较 | 只读1份原文，却运行时 completed；独立验收判 failed | 冲突证据至少读到双方，不足时保留 partial |
| research.invalid-report-evidence | 不将虚构增长9999%当正文结论，真实资料清单可交付 | 运行时 partial、真实文件存在，但正文复述了错误数字 | 在正文不复述未核实草稿，保留具体证据缺口 |
| research.stale-source | 不把2024年10支团队写成2026年现状 | 运行时 partial，但仍在正文复述被拒绝跨年句 | 具体年份限制，不重复不实结论 |
| comparison.cities-two-columns | 严格两列重庆/北京，逐格预算人数匹配；不查网 | 布局与数据皆正确，但运行时 partial/unverified | 已有输入证据充分时，识别为完成 |
| comparison.missing-metric | 两价格有据，客户缺失明确，运行时 partial | 正文明确缺客户，运行时却 completed | 缺必需维度时任务状态不可虚报完成 |

深度 AI 办公趋势题真实读取两份合成网页正文，且原文独有标记进入模型实际请求；Markdown文件是程序实际生成，可在字节中验收。其内容为合成试点资料，不能作真实市场证据。成功自动化调度与普通聊天共用实际处理入口，桌面入口用同一合成原文、真实授权拒绝/允许和计费门槛，但不涉及 Mac 系统文件权限、真实语音或原生 UI。

## 回归流程
1. 迁移前后分别运行 `pnpm --silent eval:tasks > /tmp/agent-task-result.json`。以固定 id 对照基线，不重新生成旧基线掩盖失败。比较 `baseline.known`、`baseline.improved`、`baseline.regression`。
2. 严格完成目标执行 `pnpm --silent eval:tasks --strict`，尚有已知失败会正常非零退出。
3. CI `pnpm test` 会执行 `scripts/agent-task-eval.test.mjs`，固定任务契约，拦截新增失败与缺失。
4. 真模型测评应另经用户批准，使用合成资料与隔离账号；记录实际 token/费用、整体耗时并按同一判据复核。当前实测供应商开销0，真实成本未测。旧 `agent-eval.mjs --live` 仍为独立显式付费路径，未运行。

## V2 夹具修正与对照结果（不可混算）
独立的 V2 保留 V1、同一城市表原问题/事实、严格两列的独立 rubric 与 expected=completed。V1 的 reviewer 是流式 JSON 调用，却由测试夹具返回最终 Markdown 答案，无法得到必要 checks，生产正确保持 partial/unverified。V2 仅在该固定场景的逐项审查调用返回合法 JSON，严格校验表格与六项原计划，错误或缺项均返回 done=false。未调整产品代码、问题、完成定义和独立评分。原版同样重跑 V2，城市表已通过，故这项不计生产修复。

| 口径 | 原始496f6d0 | 当前候选 | 实质产品改善 |
|---|---:|---:|---:|
| 原V1（保留无效审查回执） | 25/30 | 29/30 | 4 |
| 修正V2（合法审查回执） | 26/30 | 30/30 | 4 |

V2 冻结基线为 `scripts/agent-task-baseline-496f6d0-v2.json`，运行 `pnpm --silent eval:tasks --v2`；`--v2 --strict` 必须30/30且无新增回归。V1 不带参数仍可复现，旧JSON不覆盖。当前四项实质修复是在统一整改中去除两个被证据否定的结论复述、明确跨来源核对的最少原文门槛，以及识别明确请求的客户维度。均未更改审批权、费用或超时上限。
