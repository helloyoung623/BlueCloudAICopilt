-- 审批状态 + 原子认领 + 工具执行幂等（本轮只新增迁移，不应用）
--
-- 重要：LangGraph 的 checkpoint 表由 PostgresSaver.setup() 自己创建/维护，
-- 这里不要、也没有手写 checkpoint 表。本迁移只包含业务表。
-- 时间字段统一用 BIGINT 毫秒（与 JS Date.now() 一致）。
-- RLS 开启但不创建任何浏览器可访问策略：只允许受控服务端连接访问。

create table if not exists public.agent_approval_records (
  approval_id text primary key,
  thread_id uuid not null,
  tool_name text not null default '',
  target_name text not null default '',
  label text not null default '',
  summary text not null default '',
  risk text not null default 'dangerous',
  state text not null default 'pending',
  decision text,
  outcome text,
  created_at bigint not null,
  updated_at bigint not null,
  expires_at bigint not null,
  lease_owner text,
  lease_expires_at bigint,
  checkpoint_namespace text,
  execution_started_at bigint,
  completed_at bigint,
  metadata jsonb not null default '{}'::jsonb,
  constraint agent_approval_state_check
    check (state in ('pending', 'submitted', 'in_progress', 'consumed', 'expired')),
  constraint agent_approval_decision_check
    check (decision is null or decision in ('approve', 'reject')),
  constraint agent_approval_outcome_check
    check (outcome is null or outcome in ('executed', 'not_executed', 'unknown')),
  constraint agent_approval_consumed_has_outcome
    check (state <> 'consumed' or outcome is not null),
  constraint agent_approval_pending_submitted_not_executed
    check (state not in ('pending', 'submitted') or outcome is distinct from 'executed'),
  constraint agent_approval_expired_not_executed
    check (state <> 'expired' or outcome = 'not_executed'),
  constraint agent_approval_lease_pair_check
    check ((lease_owner is null) = (lease_expires_at is null))
);

create index if not exists agent_approval_records_thread_id_idx
  on public.agent_approval_records (thread_id);
create index if not exists agent_approval_records_state_idx
  on public.agent_approval_records (state);
create index if not exists agent_approval_records_expires_at_idx
  on public.agent_approval_records (expires_at);
create index if not exists agent_approval_records_lease_expires_at_idx
  on public.agent_approval_records (lease_expires_at);
create index if not exists agent_approval_records_thread_state_idx
  on public.agent_approval_records (thread_id, state);

create table if not exists public.agent_tool_executions (
  idempotency_key text primary key,
  approval_id text not null references public.agent_approval_records (approval_id) on delete restrict,
  thread_id uuid not null,
  tool_call_id text not null default '',
  state text not null default 'started',
  started_at bigint not null,
  completed_at bigint,
  outcome text,
  constraint agent_tool_execution_state_check
    check (state in ('started', 'consumed')),
  constraint agent_tool_execution_outcome_check
    check (outcome is null or outcome in ('executed', 'not_executed', 'unknown')),
  constraint agent_tool_execution_consumed_has_outcome
    check (state <> 'consumed' or outcome is not null)
);

create index if not exists agent_tool_executions_approval_id_idx
  on public.agent_tool_executions (approval_id);
create index if not exists agent_tool_executions_approval_state_idx
  on public.agent_tool_executions (approval_id, state);

alter table public.agent_approval_records enable row level security;
alter table public.agent_tool_executions enable row level security;

-- 故意不创建 policy：浏览器没有任何直接读写通道，服务端用受控数据库连接访问。
-- metadata 禁止写入 model token / conversationKey / API Key / base URL 凭据 / MODEL_SWITCH_SECRET；
-- 约束由服务端写入路径保证，不把敏感值放进本迁移或日志。
