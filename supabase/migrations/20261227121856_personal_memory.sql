-- Draft personal-only memory. Apply only after separate production approval.
-- Existing signed-account server handler is the sole caller; no browser grants.
create table public.bluecloud_personal_memory (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null check (revision between 1 and 9007199254740990),
  payload jsonb not null,
  check (octet_length(payload::text) <= 100000),
  check ((jsonb_typeof(payload) = 'object' and
    payload->'scope'->>'mode' = 'account' and payload->'scope'->>'kind' = 'personal' and
    payload->'scope'->>'subjectId' = owner_id::text and
    payload->'revision' = to_jsonb(revision) and
    jsonb_typeof(payload->'enabled') = 'boolean' and
    jsonb_typeof(payload->'records') = 'array' and jsonb_typeof(payload->'retiredIds') = 'array') is true),
  check (jsonb_array_length(payload->'records') <= 5 and
    jsonb_array_length(payload->'records') + jsonb_array_length(payload->'retiredIds') <= 2048)
);
alter table public.bluecloud_personal_memory enable row level security;
revoke all on public.bluecloud_personal_memory from public, anon, authenticated;
grant select, insert, update on public.bluecloud_personal_memory to service_role;
