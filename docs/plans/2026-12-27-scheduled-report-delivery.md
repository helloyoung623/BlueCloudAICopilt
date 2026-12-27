# 定时调研报告真实交付
> 状态：进行中（独立本地实现，生产未启用）

现有定时 Agent 仅可靠交付普通文本。口语报告识别修复独立提交；此处不是将失败改写成成功。定时报告须显式要求、无歧义格式，暂不支持附件、本地文件、外部写操作、工作台、交互审批或问答。沿用每轮、模型、搜索、时间及日容量预算，未准备成功禁止另起研究。报告导出只交给已存在 Vercel 队列。

## 服务端绑定与最小持久化草案
- 现有 scheduler runs 的唯一 owner/task/slot 及 fenced lease 是根。保持其外层 running 状态以复用现有租约和触发器，内部增加 phase、一次性 research_started 标志、已核验报告 prepare checkpoint、目标 conversation/operation 绑定、固定终结 deadline。run UUID 作 export request_key 和 operationId。匿名/已认证普通用户不得访问内部字段；不新增公开 API。
- 在启动研究前原子写一次 research_started。进程失联且尚无持久 prepare 视为无法确认，不能再执行模型。定时报告只使用内部 handleScheduledChat 传入可信执行上下文，前端 JSON 即使伪造也不能选择该路径。
- 原报告引擎严格按现有预算生成、验证来源及完整性。只有资料可验证、真实非演示且最终完整报告允许 prepare。保留所有旧验证条件；资料不全、fallback、未验证不入队为成功。
- prepare 事务校验最新任务定义、按原目标（不可猜另一会话）、账户、租约与主动取消。以同一可信 run UUID 绑定真实报告 operation，必要时通过现有私有分配机制创建目标会话，原始对话仅追加与该 operation 关联的两条真实消息，不新造视觉控件；禁止复活已删除目标。暂存的结构化报告最大 96KiB，已有导出队列也采用同一上限，不再保存原始检索正文。
- 已 prepare 后恢复只按 owner/唯一 run key 查询及幂等 enqueue 相同 payload/导出通知，不重复研究。队列无确认与不可确认查询分别处理；长期未知明确终结失败。已 prepare 的行不得卡在 running forever；每次有界轮询只使用实际已存在的 job，不重复计入模型尝试。
- 需要新 migration 草案：私有 scheduler 表新增内部 phase/绑定/有界 checkpoint；现有专用 worker 不扩大为任意会话/Storage 写权限。旧激活、关闭、清理和任务记录限制需同步验证；移除完成或取消行的临时 report payload，不保留重复原文。
- 导出 worker 要防止暂停/定义改动/目标删除与发布并发。现有 cancel 无法取消已持久 pending bytes，因为可能已真正上传；因此不能把取消 job 的成功当作撤回已交付产物。新 scheduler 绑定需在实际 publish 前及最终 ready 提交处验证；尚未交付不能在删除、暂停或改变 scope 后成为可见的成果；已合法交付的文件依照用户的资料库独立保存规则保留。Supabase Storage 上传与 Postgres 元数据不是同一事务，实际 ready 可见性必须用可信元数据操作处理竞态，不能声称外部 HTTP 和 DB 存在原子提交。
- 成功记录只在同 owner/run/operation/会话、全部要求的格式都有真实非空 ready 且非墓碑文件、合法结果关联持久化之后写入。队列 accepted、pending、单纯模型回答、succeeded 字符串或缓存不能证明交付。部分格式已实际交付时保留真实文件并明确未全部完成；不补造缺失文件。
- 用户已授权本地开发与迁移草案，正式数据库、生产 flag、额外成本或期限改变需另行批准。当前 60s worker / 报告研究55s / scheduler75s的旧预算均不提高。

## 独立合同及后续验收
纯模块 scheduled-report-lifecycle.mjs 只判定已经可信取得的事实，不授予权限或执行 IO。单测覆盖一次研究、丢失回执不得重跑、scope 失效、deadline、pending/unknown/partial/failed、已确认缺少 job 与查询未知不混淆、全部 ready 文件要求、其他账号/任务/会话/重复格式/删除墓碑/无实际存储回执均不得成功。之后需连接真实内部 handler、隔离 PostgreSQL 及 mock RSS/模型/队列/Storage；并发两个租约、投递丢失、cancel/暂停/删除/归档、跨账号、只出一种格式及真实下载和资料库可见性都须端到端验证，再跑完整 pnpm check。该合同本身不代表已经支持生产定时报告。

## 当前候选验收范围
- 实际内部调度、真实RSS/报告管线与现有55秒预算，全部使用合成响应；逐项目标复核不通过不产生准备回执，可信准备不生成同步SSE文件、不显示“可下载”。
- 临时PG执行真实迁移草案、专用role权限、一次研究、原子准备与入队绑定、通知回执丢失、真实Word/Markdown渲染/ready、部分导出、最后checkpoint确认丢失与合法迟到ack、过期、暂停/归档/删除、已有/新会话、其他账号同数字ID、下一槽互斥、feature关闭和管理员停用；原普通报告retry不变。
- 实际Storage适配器隔离mock验证同对象并发发布/待发布清理边界；真实上传至生产从未执行。现有浏览器报告卡/资料库行为由服务器消息的reportExportKey/reportJobKey复用；未新增UI控件或样式。正式迁移、角色授权、flag和部署另等确认。
