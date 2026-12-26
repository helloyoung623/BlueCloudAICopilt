-- Workbenches belong to their signed account, independently of source tasks.
-- Tombstones prevent delayed retries/old devices from resurrecting deleted outputs.
create table public.bluecloud_workbenches (
  owner_id uuid not null references auth.users(id) on delete cascade,
  artifact_id text not null check (artifact_id ~ '^artifact-[a-zA-Z0-9-]{1,100}$'),
  revision bigint not null default 0 check (revision >= 0),
  payload jsonb check (payload is null or jsonb_typeof(payload) = 'object'),
  deleted boolean not null default false,
  primary key(owner_id,artifact_id),
  check ((deleted and payload is null) or (not deleted and payload is not null))
);
alter table public.bluecloud_workbenches enable row level security;
revoke all on public.bluecloud_workbenches from public,anon,authenticated;
grant select,insert,update on public.bluecloud_workbenches to service_role;
-- No FK on conversation: deleting a task must not remove its generated files.
alter table public.bluecloud_generated_reports add column deleted_at timestamptz;
