-- Account-scoped navigation metadata only; workbench content remains in its own account storage.
create table public.bluecloud_navigation_preferences (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null default 0 check (revision >= 0),
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  updated_at timestamptz not null default now()
);
alter table public.bluecloud_navigation_preferences enable row level security;
revoke all on public.bluecloud_navigation_preferences from public, anon, authenticated;
grant select, insert, update on public.bluecloud_navigation_preferences to service_role;
