-- PROPOSAL ONLY: not applied to production; create an official numbered
-- migration using the Supabase CLI after separate owner approval.
-- Independent private table, no queue categories, code, input, result, hashes
-- of data, model credentials, or file contents.
create table bluecloud_jobs.data_compute_leases (
  owner_id uuid not null references auth.users(id) on delete cascade,
  conversation_id bigint check (conversation_id is null or conversation_id > 0),
  operation_id uuid not null,
  state text not null check (state in ('running','completed','failed','cancelled','expired')),
  lease_token uuid,
  lease_until timestamptz not null,
  quota_day date not null,
  charged_points smallint not null check (charged_points in (1,5)),
  reserved_model_requests smallint not null check (reserved_model_requests = 1),
  created_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz,
  primary key (owner_id,operation_id),
  foreign key (owner_id,conversation_id) references public.bluecloud_conversations(owner_id,conversation_id) on delete set null (conversation_id),
  check ((state = 'running') = (lease_token is not null)),
  check ((state = 'running') = (finished_at is null))
);
alter table bluecloud_jobs.data_compute_leases enable row level security;
revoke all on bluecloud_jobs.data_compute_leases from public, anon, authenticated;
create index data_compute_active on bluecloud_jobs.data_compute_leases(lease_until,owner_id) where state='running';
create index data_compute_account_day on bluecloud_jobs.data_compute_leases(owner_id,quota_day,created_at) ;
-- Deleted tasks cannot reset the account quota; their task ID is nulled so
-- completion fencing fails. Account deletion cascades all metadata.
-- Terminal orphan rows remain seven Beijing days and are pruned on the next admission; active tasks retain a minimal operation tombstone for idempotency.

-- Rollback ONLY after disabling production data compute, draining all leases
-- and explicit approval: drop table bluecloud_jobs.data_compute_leases;
-- No existing tables, jobs, permissions or records are changed.

-- Only the existing trusted server background role; never expose to public,
-- anon/authenticated, or grant any additional access to conversation tables.
-- Column-specific privileges prevent mutation of owner, operation and charge.
grant select on bluecloud_jobs.data_compute_leases to bluecloud_background;
grant insert(owner_id,conversation_id,operation_id,state,lease_token,lease_until,quota_day,charged_points,reserved_model_requests) on bluecloud_jobs.data_compute_leases to bluecloud_background;
grant update(state,lease_token,finished_at) on bluecloud_jobs.data_compute_leases to bluecloud_background;
grant delete on bluecloud_jobs.data_compute_leases to bluecloud_background;
create policy data_compute_background_read on bluecloud_jobs.data_compute_leases for select to bluecloud_background using (true);
create policy data_compute_background_insert on bluecloud_jobs.data_compute_leases for insert to bluecloud_background with check (state='running' and conversation_id is not null);
create policy data_compute_background_finish on bluecloud_jobs.data_compute_leases for update to bluecloud_background using (state='running') with check (state in ('completed','failed','cancelled','expired'));
create policy data_compute_background_prune on bluecloud_jobs.data_compute_leases for delete to bluecloud_background using (conversation_id is null and state<>'running' and quota_day<(clock_timestamp() at time zone 'Asia/Shanghai')::date-7);
