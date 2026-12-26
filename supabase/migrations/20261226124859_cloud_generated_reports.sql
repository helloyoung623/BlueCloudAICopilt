-- Private file content is stored once. Metadata binds the immutable object to its owner and source task/run.
insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('bluecloud-generated-reports','bluecloud-generated-reports',false,2500000,
array['application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/pdf','text/markdown'])
on conflict (id) do nothing;
create table public.bluecloud_generated_reports (
  owner_id uuid not null references auth.users(id) on delete cascade,
  file_id uuid not null,
  conversation_id bigint not null check (conversation_id > 0),
  run_id bigint not null check (run_id >= 0),
  name text not null check (length(name) between 1 and 240),
  format text not null check (format in ('pdf','docx','md')),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes integer not null check (size_bytes between 1 and 2500000),
  ready boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (owner_id,file_id)
);
create index bluecloud_generated_reports_conversation_idx on public.bluecloud_generated_reports(owner_id,conversation_id);
alter table public.bluecloud_generated_reports enable row level security;
revoke all on public.bluecloud_generated_reports from public, anon, authenticated;
grant select, insert, update on public.bluecloud_generated_reports to service_role;
-- No direct browser storage policies are granted. Restrictive policy also denies pre-existing broad permissive policies.
create policy bluecloud_generated_reports_private on storage.objects as restrictive for all to anon, authenticated
using (bucket_id <> 'bluecloud-generated-reports') with check (bucket_id <> 'bluecloud-generated-reports');
