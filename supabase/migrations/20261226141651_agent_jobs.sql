-- Server-only. Do not add this schema to PostgREST exposed schemas.
create schema bluecloud_jobs;
revoke all on schema bluecloud_jobs from public, anon, authenticated;
create table bluecloud_jobs.runs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  request_key uuid not null,
  fingerprint text not null,
  payload jsonb,
  files jsonb not null default '[]',
  pending jsonb,
  state text not null default 'queued' check (state in ('queued','running','failed','cancelled','succeeded')),
  attempts int not null default 0 check (attempts between 0 and 3),
  lease uuid,
  available_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique(owner_id, request_key),
  check ((state = 'running') = (lease is not null)),
  check ((state in ('cancelled','succeeded')) = (payload is null)),
  check (pending is null or payload is not null)
);
alter table bluecloud_jobs.runs enable row level security;
revoke all on bluecloud_jobs.runs from public, anon, authenticated;
create index runs_available on bluecloud_jobs.runs(available_at, id) where state in ('queued','running');
create index runs_retention on bluecloud_jobs.runs(updated_at) where state in ('failed','cancelled','succeeded');
