-- Google 用户自动化任务云存储（定义和运行记录保存在同一行，避免半套状态）。浏览器不可直接读写，唯一入口是验证签名身份的服务端。
create table public.bluecloud_automation_revisions (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null default 0 check (revision >= 0)
);
create table public.bluecloud_automation_tasks (
  owner_id uuid not null references auth.users(id) on delete cascade,
  task_id text collate "C" not null check (task_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (owner_id, task_id)
);
alter table public.bluecloud_automation_revisions enable row level security;
alter table public.bluecloud_automation_tasks enable row level security;
revoke all on public.bluecloud_automation_revisions, public.bluecloud_automation_tasks from public, anon, authenticated;
grant select, insert, update, delete on public.bluecloud_automation_revisions, public.bluecloud_automation_tasks to service_role;

-- Each page and its revision are read in one statement. Clients restart loading if revisions differ.
create function public.bluecloud_read_automation_history(p_owner uuid, p_after text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with page as (
    select task_id, payload from public.bluecloud_automation_tasks
    where owner_id = p_owner and task_id > p_after
    order by task_id limit 4
  )
  select jsonb_build_object(
    'revision', coalesce((select revision from public.bluecloud_automation_revisions where owner_id = p_owner), 0),
    'tasks', coalesce((select jsonb_agg(payload order by task_id) from page), '[]'::jsonb),
    'next', case when (select count(*) from page) = 4 then (select max(task_id) from page) else null end
  );
$$;

-- All changes share one transaction; a stale device cannot overwrite a newer snapshot.
create function public.bluecloud_write_automation_history(p_owner uuid, p_revision bigint, p_upserts jsonb, p_deletes text[])
returns bigint language plpgsql security invoker set search_path = '' as $$
declare r bigint;
begin
  insert into public.bluecloud_automation_revisions(owner_id) values (p_owner) on conflict do nothing;
  select revision into r from public.bluecloud_automation_revisions where owner_id = p_owner for update;
  if r <> p_revision then return null; end if;
  delete from public.bluecloud_automation_tasks where owner_id = p_owner and task_id = any(p_deletes);
  insert into public.bluecloud_automation_tasks(owner_id, task_id, payload)
    select p_owner, item->>'id', item from jsonb_array_elements(p_upserts) as rows(item)
  on conflict (owner_id, task_id) do update set payload = excluded.payload, updated_at = now();
  update public.bluecloud_automation_revisions set revision = r + 1 where owner_id = p_owner;
  return r + 1;
end;
$$;
revoke all on function public.bluecloud_read_automation_history(uuid,text) from public, anon, authenticated;
revoke all on function public.bluecloud_write_automation_history(uuid,bigint,jsonb,text[]) from public, anon, authenticated;
grant execute on function public.bluecloud_read_automation_history(uuid,text) to service_role;
grant execute on function public.bluecloud_write_automation_history(uuid,bigint,jsonb,text[]) to service_role;
