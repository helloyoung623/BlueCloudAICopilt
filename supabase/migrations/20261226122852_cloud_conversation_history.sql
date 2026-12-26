-- Google 用户会话云存储。浏览器不可直接读写，唯一入口是验证签名身份的服务端。
create table public.bluecloud_chat_revisions (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null default 0 check (revision >= 0)
);
create table public.bluecloud_conversations (
  owner_id uuid not null references auth.users(id) on delete cascade,
  conversation_id bigint not null check (conversation_id > 0),
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (owner_id, conversation_id)
);
alter table public.bluecloud_chat_revisions enable row level security;
alter table public.bluecloud_conversations enable row level security;
revoke all on public.bluecloud_chat_revisions, public.bluecloud_conversations from public, anon, authenticated;
grant select, insert, update, delete on public.bluecloud_chat_revisions, public.bluecloud_conversations to service_role;

-- Each page and its revision are read in one statement. Clients restart loading if revisions differ.
create function public.bluecloud_read_chat_history(p_owner uuid, p_after bigint)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with page as (
    select conversation_id, payload from public.bluecloud_conversations
    where owner_id = p_owner and conversation_id > p_after
    order by conversation_id limit 4
  )
  select jsonb_build_object(
    'revision', coalesce((select revision from public.bluecloud_chat_revisions where owner_id = p_owner), 0),
    'conversations', coalesce((select jsonb_agg(payload order by conversation_id) from page), '[]'::jsonb),
    'next', case when (select count(*) from page) = 4 then (select max(conversation_id) from page) else null end
  );
$$;

-- All changes share one transaction; a stale device cannot overwrite a newer snapshot.
create function public.bluecloud_write_chat_history(p_owner uuid, p_revision bigint, p_upserts jsonb, p_deletes bigint[])
returns bigint language plpgsql security invoker set search_path = '' as $$
declare r bigint;
begin
  insert into public.bluecloud_chat_revisions(owner_id) values (p_owner) on conflict do nothing;
  select revision into r from public.bluecloud_chat_revisions where owner_id = p_owner for update;
  if r <> p_revision then return null; end if;
  delete from public.bluecloud_conversations where owner_id = p_owner and conversation_id = any(p_deletes);
  insert into public.bluecloud_conversations(owner_id, conversation_id, payload)
    select p_owner, (item->>'id')::bigint, item from jsonb_array_elements(p_upserts) as rows(item)
  on conflict (owner_id, conversation_id) do update set payload = excluded.payload, updated_at = now();
  update public.bluecloud_chat_revisions set revision = r + 1 where owner_id = p_owner;
  return r + 1;
end;
$$;
revoke all on function public.bluecloud_read_chat_history(uuid,bigint) from public, anon, authenticated;
revoke all on function public.bluecloud_write_chat_history(uuid,bigint,jsonb,bigint[]) from public, anon, authenticated;
grant execute on function public.bluecloud_read_chat_history(uuid,bigint) to service_role;
grant execute on function public.bluecloud_write_chat_history(uuid,bigint,jsonb,bigint[]) to service_role;
