-- Google 用户项目云存储。浏览器不可直接读写，唯一入口是验证签名身份的服务端。
create table public.bluecloud_project_revisions (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null default 0 check (revision >= 0)
);
create table public.bluecloud_projects (
  owner_id uuid not null references auth.users(id) on delete cascade,
  project_id bigint not null check (project_id > 0),
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (owner_id, project_id)
);
alter table public.bluecloud_project_revisions enable row level security;
alter table public.bluecloud_projects enable row level security;
revoke all on public.bluecloud_project_revisions, public.bluecloud_projects from public, anon, authenticated;
grant select, insert, update, delete on public.bluecloud_project_revisions, public.bluecloud_projects to service_role;

-- Each page and its revision are read in one statement. Clients restart loading if revisions differ.
create function public.bluecloud_read_projects(p_owner uuid, p_after bigint)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with page as (
    select project_id, payload from public.bluecloud_projects
    where owner_id = p_owner and project_id > p_after
    order by project_id limit 4
  )
  select jsonb_build_object(
    'revision', coalesce((select revision from public.bluecloud_project_revisions where owner_id = p_owner), 0),
    'projects', coalesce((select jsonb_agg(payload order by project_id) from page), '[]'::jsonb),
    'next', case when (select count(*) from page) = 4 then (select max(project_id) from page) else null end
  );
$$;

-- All changes share one transaction; a stale device cannot overwrite a newer snapshot.
create function public.bluecloud_write_projects(p_owner uuid, p_revision bigint, p_upserts jsonb, p_deletes bigint[])
returns bigint language plpgsql security invoker set search_path = '' as $$
declare r bigint;
begin
  insert into public.bluecloud_project_revisions(owner_id) values (p_owner) on conflict do nothing;
  select revision into r from public.bluecloud_project_revisions where owner_id = p_owner for update;
  if r <> p_revision then return null; end if;
  delete from public.bluecloud_projects where owner_id = p_owner and project_id = any(p_deletes);
  insert into public.bluecloud_projects(owner_id, project_id, payload)
    select p_owner, (item->>'id')::bigint, item from jsonb_array_elements(p_upserts) as rows(item)
  on conflict (owner_id, project_id) do update set payload = excluded.payload, updated_at = now();
  update public.bluecloud_project_revisions set revision = r + 1 where owner_id = p_owner;
  return r + 1;
end;
$$;
revoke all on function public.bluecloud_read_projects(uuid,bigint) from public, anon, authenticated;
revoke all on function public.bluecloud_write_projects(uuid,bigint,jsonb,bigint[]) from public, anon, authenticated;
grant execute on function public.bluecloud_read_projects(uuid,bigint) to service_role;
grant execute on function public.bluecloud_write_projects(uuid,bigint,jsonb,bigint[]) to service_role;

-- Project source documents use a distinct private bucket. New file bodies are not copied to browser storage.
insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('bluecloud-project-files','bluecloud-project-files',false,2500000,array['application/octet-stream'])
on conflict (id) do nothing;
create table public.bluecloud_project_files (
  owner_id uuid not null references auth.users(id) on delete cascade,
  file_id uuid not null,
  project_id bigint not null check(project_id > 0),
  mime text not null check(length(mime) <= 128),
  sha256 text not null check(sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes integer not null check(size_bytes between 1 and 2500000),
  ready boolean not null default false,
  created_at timestamptz not null default now(),
  primary key(owner_id,file_id)
);
create index bluecloud_project_files_project_idx on public.bluecloud_project_files(owner_id,project_id);
alter table public.bluecloud_project_files enable row level security;
revoke all on public.bluecloud_project_files from public,anon,authenticated;
grant select,insert,update on public.bluecloud_project_files to service_role;
create policy bluecloud_project_files_private on storage.objects as restrictive for all to anon,authenticated
using (bucket_id <> 'bluecloud-project-files') with check (bucket_id <> 'bluecloud-project-files');
