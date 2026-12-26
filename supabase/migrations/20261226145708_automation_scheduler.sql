-- Additive; existing task status remains unchanged and schedules stay unarmed until administrator activation.
-- No extension install or live cron registration is included in this migration.
alter table public.bluecloud_automation_tasks add column scheduler_armed_at timestamptz;
create schema bluecloud_scheduler;
revoke all on schema bluecloud_scheduler from public,anon,authenticated;
grant usage on schema bluecloud_scheduler to service_role;
-- The migration is safe to deploy without activating anything. A separate
-- administrator-only activation at Cron registration defines the first future slot.
create table bluecloud_scheduler.settings (
  singleton boolean primary key default true check(singleton),
  activated_at timestamptz
);
insert into bluecloud_scheduler.settings(singleton) values(true);
alter table bluecloud_scheduler.settings enable row level security;
revoke all on bluecloud_scheduler.settings from public,anon,authenticated;
grant select on bluecloud_scheduler.settings to service_role;
create table bluecloud_scheduler.runs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  task_id text not null,
  scheduled_at timestamptz not null,
  slot_key text not null,
  definition jsonb not null,
  state text not null default 'queued' check (state in ('queued','running','succeeded','failed','cancelled')),
  attempts integer not null default 0,
  available_at timestamptz not null default now(),
  lease uuid,
  result_code text,
  result_conversation_id bigint check(result_conversation_id>0),
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique(owner_id,task_id,slot_key),
  foreign key(owner_id,task_id) references public.bluecloud_automation_tasks(owner_id,task_id) on delete cascade
);
alter table bluecloud_scheduler.runs enable row level security;
revoke all on bluecloud_scheduler.runs from public,anon,authenticated;
grant select,insert,update,delete on bluecloud_scheduler.runs to service_role;
create index bluecloud_scheduler_pending on bluecloud_scheduler.runs(available_at) where state in ('queued','running');

create function bluecloud_scheduler.definition(p jsonb) returns jsonb language sql immutable security invoker set search_path='' as $$
 select p - 'records' - 'triggered' - 'description' - 'icon' - 'iconUrl';
$$;
create function bluecloud_scheduler.zone(p jsonb) returns text language sql immutable security invoker set search_path='' as $$
 select case split_part(coalesce(p->>'timezone','UTC+08:00'),'•',1)
   when 'UTC+08:00' then 'Asia/Shanghai' when 'UTC+09:00' then 'Asia/Tokyo'
   when 'UTC+00:00' then 'UTC' when 'UTC-08:00' then 'America/Los_Angeles' else null end;
$$;
create function bluecloud_scheduler.arm_task() returns trigger language plpgsql security invoker set search_path='' as $$
declare old_records jsonb; new_records jsonb; rec jsonb; related text;
begin
  -- The dedicated worker can persist run records/status, not edit a user's
  -- chosen task references. Otherwise a compromised worker could make an
  -- unrelated conversation appear associated just by changing the payload.
  if TG_OP='UPDATE' and current_user='bluecloud_background' then
    if (new.payload - 'records' - 'triggered' - 'status') is distinct from (old.payload - 'records' - 'triggered' - 'status')
       or ((new.payload->>'status') is distinct from (old.payload->>'status')
           and not coalesce(old.payload->>'status'='已启用' and new.payload->>'status' in ('已暂停','已结束'),false))
       or ((new.payload->'triggered') is distinct from (old.payload->'triggered') and new.payload->'triggered' is distinct from 'true'::jsonb)
    then raise insufficient_privilege using message='background worker cannot change task definition'; end if;
    old_records:=coalesce(old.payload->'records','[]'::jsonb);
    new_records:=coalesce(new.payload->'records','[]'::jsonb);
    if new_records is distinct from old_records then
      if jsonb_typeof(old_records) is distinct from 'array' or jsonb_typeof(new_records) is distinct from 'array'
      then raise insufficient_privilege using message='invalid background run records'; end if;
      if jsonb_array_length(new_records)<>jsonb_array_length(old_records)+1 or new_records-0 is distinct from old_records
      then raise insufficient_privilege using message='background records are append-only'; end if;
      rec:=new_records->0;
      related:=rec->>'conversationId';
      if related is null and rec->>'status'='成功' then raise insufficient_privilege using message='successful run must reference related result'; end if;
      if related is not null and not coalesce(related in (old.payload->>'targetConversationId',old.payload->>'sourceConversationId'),false)
         and not exists(select 1 from bluecloud_scheduler.runs r where r.owner_id=old.owner_id and r.task_id=old.task_id
             and r.id::text=rec->>'id' and r.state='running' and r.result_conversation_id::text=related)
      then raise insufficient_privilege using message='background run unrelated conversation'; end if;
    end if;
  end if;
  if not exists(select 1 from bluecloud_scheduler.settings where singleton and activated_at is not null) then
    new.scheduler_armed_at=null;
    return new;
  end if;
  if TG_OP='INSERT' then
    if new.payload->>'status'='已启用' then new.scheduler_armed_at=clock_timestamp(); end if;
  elsif new.payload->>'status'='已启用' and bluecloud_scheduler.definition(old.payload) is distinct from bluecloud_scheduler.definition(new.payload) then
    new.scheduler_armed_at=clock_timestamp();
  end if;
  return new;
end;
$$;
create trigger bluecloud_arm_task before insert or update on public.bluecloud_automation_tasks
 for each row execute function bluecloud_scheduler.arm_task();

-- Return a stable slot key (calendar schedules deduplicate a repeated DST hour;
-- elapsed minute/hour schedules run at actual elapsed UTC minutes).
create function bluecloud_scheduler.slot(p jsonb, armed timestamptz, slot_at timestamptz)
returns text language plpgsql stable security invoker set search_path='' as $$
declare
 s jsonb:=p->'schedule'; e jsonb:=p->'endConfig'; z text:=bluecloud_scheduler.zone(p);
 t timestamp; a timestamp; c text:=s->>'cycle'; u text:=s->>'customUnit'; n integer;
 weekday text; dayname text; gap integer; months integer; weeks integer;
 local_end timestamp; executed integer;
begin
 if armed is null or z is null or p->>'status'<>'已启用' or slot_at<=armed then return null; end if;
 t:=slot_at at time zone z; a:=armed at time zone z;
 if e->>'mode'='指定时间' then
   local_end:=make_date((e#>>'{date,year}')::integer,(e#>>'{date,month}')::integer,(e#>>'{date,day}')::integer)+(e->>'time')::time;
   if t>=local_end then return null; end if;
 elsif e->>'mode'='重复' then
   select count(*) into executed from jsonb_array_elements(coalesce(p->'records','[]'::jsonb)) x where x->>'status' in ('成功','失败');
   if greatest(0,executed-coalesce((p->>'repeatRunBase')::integer,0))>= (e->>'repeatTimes')::integer then return null; end if;
 end if;
 if c='自定义' then
   n:=(s->>'customInterval')::integer;
   if n<1 or n>10000 then return null; end if;
   if u in ('分','小时') then
     gap:=floor(extract(epoch from slot_at-date_trunc('minute',armed))/60)::integer;
     if gap >= n*(case when u='小时' then 60 else 1 end) and gap % (n*(case when u='小时' then 60 else 1 end))=0
       then return 'elapsed:'||extract(epoch from slot_at)::bigint::text; end if;
     return null;
   end if;
 end if;
 if (s->>'time') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or to_char(t,'HH24:MI')<>s->>'time' then return null; end if;
 weekday:=(array['周一','周二','周三','周四','周五','周六','周日'])[extract(isodow from t)::integer];
 dayname:=extract(day from t)::integer::text||'号';
 case c
 when '每天' then null;
 when '每周' then if not coalesce((s->'weekdays') ? weekday,false) then return null; end if;
 when '每月' then if not coalesce((s->'monthDays') ? dayname,false) then return null; end if;
 when '每年' then if extract(month from t)::integer<>(s->>'yearMonth')::integer or dayname<>s->>'yearDay' then return null; end if;
 when '仅一次' then
   if extract(year from t)<>extract(year from a) or extract(month from t)::integer<>(s->>'yearMonth')::integer or dayname<>s->>'yearDay' then return null; end if;
 when '自定义' then
   if u='天' then gap:=t::date-a::date;
   elsif u='周' then gap:=(date_trunc('week',t)::date-date_trunc('week',a)::date)/7; if not coalesce((s->'weekdays') ? weekday,false) then return null; end if;
   elsif u='月' then gap:=(extract(year from t)-extract(year from a))*12+extract(month from t)-extract(month from a); if not coalesce((s->'customMonthDays') ? dayname,false) then return null; end if;
   else return null; end if;
   if gap<0 or gap % n<>0 then return null; end if;
 else return null;
 end case;
 return 'wall:'||to_char(t,'YYYY-MM-DD"T"HH24:MI');
exception when data_exception then return null;
end;
$$;

-- The private worker only needs the archive flag, never project payload.
-- This owner-backed projection intentionally evaluates the necessary
-- metadata while RLS/grants still forbid access to the underlying table.
create view bluecloud_scheduler.project_archive_flags with (security_barrier=true) as
 select owner_id,project_id,coalesce(payload->>'archived'='true',false) as archived
 from public.bluecloud_projects;
revoke all on bluecloud_scheduler.project_archive_flags from public,anon,authenticated;
grant select on bluecloud_scheduler.project_archive_flags to service_role;

-- Public task status and owner-scoped archived project/target determine eligibility.
create function bluecloud_scheduler.is_active(o uuid,p jsonb) returns boolean language plpgsql stable security invoker set search_path='' as $$
declare pid bigint; cid bigint;
begin
 if p->>'status'<>'已启用' then return false; end if;
 if coalesce((p->>'newSessionEachRun')::boolean,false) then pid:=(p->>'projectId')::bigint;
 else
   cid:=(p->>'targetConversationId')::bigint;
   if not exists(select 1 from public.bluecloud_conversations where owner_id=o and conversation_id=cid) then cid:=(p->>'sourceConversationId')::bigint; end if;
   select (payload->>'projectId')::bigint into pid from public.bluecloud_conversations where owner_id=o and conversation_id=cid;
   if exists(select 1 from public.bluecloud_conversations where owner_id=o and conversation_id=cid and payload->>'archived'='true') then return false; end if;
   pid:=coalesce(pid,(p->>'projectId')::bigint);
 end if;
 return not exists(select 1 from bluecloud_scheduler.project_archive_flags where owner_id=o and project_id=pid and archived);
exception when data_exception then return false;
end;
$$;

-- Distinguish a newly missed one-time slot from a date which was already
-- historical when the owner deliberately activated backend execution.
create function bluecloud_scheduler.once_slot(p jsonb,armed timestamptz)
returns timestamptz language plpgsql stable security invoker set search_path='' as $$
declare s jsonb:=p->'schedule'; z text:=bluecloud_scheduler.zone(p);
begin
 if armed is null or z is null or s->>'cycle'<>'仅一次' then return null; end if;
 return (make_date(extract(year from armed at time zone z)::integer,(s->>'yearMonth')::integer,regexp_replace(s->>'yearDay','号$','')::integer)+(s->>'time')::time) at time zone z;
exception when data_exception then return null;
end;
$$;

-- Terminal schedule conditions also close the UI task when no further slot is due.
create function bluecloud_scheduler.expired(p jsonb,armed timestamptz,p_now timestamptz)
returns boolean language plpgsql stable security invoker set search_path='' as $$
declare e jsonb:=p->'endConfig'; s jsonb:=p->'schedule'; z text:=bluecloud_scheduler.zone(p); t timestamp; n integer;
begin
 if z is null or armed is null then return false; end if;
 t:=p_now at time zone z;
 if e->>'mode'='指定时间' and t>=make_date((e#>>'{date,year}')::integer,(e#>>'{date,month}')::integer,(e#>>'{date,day}')::integer)+(e->>'time')::time then return true; end if;
 if e->>'mode'='重复' then
   select count(*) into n from jsonb_array_elements(coalesce(p->'records','[]'::jsonb)) x where x->>'status' in ('成功','失败');
   if greatest(0,n-coalesce((p->>'repeatRunBase')::integer,0))>=(e->>'repeatTimes')::integer then return true; end if;
 end if;
 -- One-time tasks with a missed window cannot run indefinitely as an enabled task.
 if s->>'cycle'='仅一次' then
   if t>=make_date(extract(year from armed at time zone z)::integer,(s->>'yearMonth')::integer,regexp_replace(s->>'yearDay','号$','')::integer)+(s->>'time')::time+interval '5 minutes' then return true; end if;
 end if;
 return false;
exception when data_exception then return false;
end;
$$;

-- Reuse the same account revision lock as the browser's CAS. Status transitions
-- caused by expiry or archived project/target are visible, not silently skipped.
create function bluecloud_scheduler.close_inactive(p_now timestamptz)
returns void language plpgsql security invoker set search_path='' as $$
declare o uuid; changes integer;
begin
 for o in select distinct t.owner_id from public.bluecloud_automation_tasks t
  where t.scheduler_armed_at is not null and t.payload->>'status'='已启用'
  and (not bluecloud_scheduler.is_active(t.owner_id,t.payload) or bluecloud_scheduler.expired(t.payload,t.scheduler_armed_at,p_now))
 loop
  insert into public.bluecloud_automation_revisions(owner_id) values(o) on conflict do nothing;
  perform revision from public.bluecloud_automation_revisions where owner_id=o for update;
  update public.bluecloud_automation_tasks t set payload=jsonb_set(
    case when t.payload#>>'{schedule,cycle}'='仅一次' and bluecloud_scheduler.is_active(t.owner_id,t.payload)
      and bluecloud_scheduler.once_slot(t.payload,t.scheduler_armed_at)>t.scheduler_armed_at
      and not exists(select 1 from bluecloud_scheduler.runs r where r.owner_id=t.owner_id and r.task_id=t.task_id)
      and octet_length(t.payload::text)<690*1024 then jsonb_set(t.payload,'{records}',jsonb_build_array(jsonb_build_object(
         'id',gen_random_uuid(),'time',t.payload#>>'{schedule,time}','status','未执行','text','定时服务未在允许窗口触发，本次未执行'))||coalesce(t.payload->'records','[]'::jsonb))
    else t.payload end,
    '{status}',to_jsonb(case when not bluecloud_scheduler.is_active(t.owner_id,t.payload) then '已暂停'::text else '已结束'::text end)),updated_at=clock_timestamp()
  where owner_id=o and scheduler_armed_at is not null and payload->>'status'='已启用'
  and (not bluecloud_scheduler.is_active(t.owner_id,t.payload) or
       (bluecloud_scheduler.expired(t.payload,t.scheduler_armed_at,p_now) and not exists(select 1 from bluecloud_scheduler.runs r where r.owner_id=t.owner_id and r.task_id=t.task_id and r.state in ('queued','running'))));
  get diagnostics changes=row_count;
  if changes>0 then update public.bluecloud_automation_revisions set revision=revision+1 where owner_id=o; end if;
 end loop;
end;
$$;

-- Cron calls this before HTTP; durable due rows exist before notification.
-- Five-minute lookback tolerates brief outages; a long outage does not replay an unbounded backlog.
create function bluecloud_scheduler.discover(p_now timestamptz default clock_timestamp())
returns integer language plpgsql security invoker set search_path='' as $$
declare count_due integer;
begin
 if not exists(select 1 from bluecloud_scheduler.settings where singleton and activated_at is not null) then return 0; end if;
 insert into bluecloud_scheduler.runs(owner_id,task_id,scheduled_at,slot_key,definition)
 select t.owner_id,t.task_id,m.slot_at,v.key,bluecloud_scheduler.definition(t.payload)
 from public.bluecloud_automation_tasks t
 cross join lateral generate_series(date_trunc('minute',p_now)-interval '4 minutes',date_trunc('minute',p_now),interval '1 minute') m(slot_at)
 cross join lateral (select bluecloud_scheduler.slot(t.payload,t.scheduler_armed_at,m.slot_at) as key) v
 where t.scheduler_armed_at is not null and t.payload->>'status'='已启用' and v.key is not null and bluecloud_scheduler.is_active(t.owner_id,t.payload)
 on conflict(owner_id,task_id,slot_key) do nothing;
 get diagnostics count_due=row_count;
 perform bluecloud_scheduler.close_inactive(p_now);
 return count_due;
end;
$$;
-- Even a related existing conversation is append-only for the background
-- worker: it cannot overwrite a user's prior messages or other metadata.
create function bluecloud_scheduler.guard_conversation_update()
returns trigger language plpgsql security invoker set search_path='' as $$
declare n integer; old_messages jsonb; new_messages jsonb; prompt text;
begin
 if current_user<>'bluecloud_background' then return new; end if;
 old_messages:=old.payload->'messages';new_messages:=new.payload->'messages';
 if jsonb_typeof(old_messages) is distinct from 'array' or jsonb_typeof(new_messages) is distinct from 'array'
    or (new.payload-'messages') is distinct from (old.payload-'messages')
 then raise insufficient_privilege using message='background conversation updates are append-only'; end if;
 n:=jsonb_array_length(old_messages);
 if jsonb_array_length(new_messages)<>n+2 or (new_messages-(n+1)-n) is distinct from old_messages
    or (new_messages->n->>'role') is distinct from 'user' or (new_messages->(n+1)->>'role') is distinct from 'ai'
    or coalesce(new_messages->(n+1)->>'text','')=''
 then raise insufficient_privilege using message='background conversation append must be a completed turn'; end if;
 prompt:=new_messages->n->>'text';
 if not exists(select 1 from public.bluecloud_automation_tasks t join bluecloud_scheduler.runs r
   on r.owner_id=t.owner_id and r.task_id=t.task_id
   where t.owner_id=old.owner_id and prompt=t.payload->>'prompt'
   and old.conversation_id::text in(t.payload->>'targetConversationId',t.payload->>'sourceConversationId')
   and r.state='running' and r.available_at>clock_timestamp() and r.definition=bluecloud_scheduler.definition(t.payload))
 then raise insufficient_privilege using message='background conversation has no active related run'; end if;
 return new;
end;
$$;
create trigger bluecloud_guard_background_chat before update on public.bluecloud_conversations
 for each row execute function bluecloud_scheduler.guard_conversation_update();

-- The worker never reads unrelated conversation payloads or chooses an ID
-- itself. This narrow private definer routine derives owner and settings from
-- the live fenced job, locks the same owner chat revision as browser writes,
-- then allocates and inserts only that job's complete new result conversation.
-- No owner/target/id can be supplied, and no partially inserted result is exposed.
create function bluecloud_scheduler.create_result_conversation(p_job uuid,p_lease uuid,p_messages jsonb)
returns bigint language plpgsql security definer set search_path='' as $$
declare r bluecloud_scheduler.runs%rowtype; t jsonb; cid bigint; at_ms bigint; result jsonb;
begin
 select * into r from bluecloud_scheduler.runs where id=p_job and lease=p_lease and state='running'
   and available_at>clock_timestamp() and result_conversation_id is null for update;
 if not found or not exists(select 1 from bluecloud_scheduler.settings where singleton and activated_at is not null) then return null; end if;
 select payload into t from public.bluecloud_automation_tasks where owner_id=r.owner_id and task_id=r.task_id
   and scheduler_armed_at<=r.scheduled_at and bluecloud_scheduler.definition(payload)=r.definition
   and bluecloud_scheduler.is_active(owner_id,payload);
 if not found then return null; end if;
 if jsonb_typeof(p_messages) is distinct from 'array' then return null; end if;
 if jsonb_array_length(p_messages)<>2 or p_messages#>>'{0,role}' is distinct from 'user' or p_messages#>>'{0,text}' is distinct from t->>'prompt'
   or p_messages#>>'{1,role}' is distinct from 'ai' or coalesce(p_messages#>>'{1,text}','')='' then return null; end if;
 insert into public.bluecloud_chat_revisions(owner_id) values(r.owner_id) on conflict do nothing;
 perform revision from public.bluecloud_chat_revisions where owner_id=r.owner_id for update;
 at_ms:=floor(extract(epoch from clock_timestamp())*1000)::bigint;
 select greatest(at_ms,coalesce(max(conversation_id),0)+1) into cid from public.bluecloud_conversations where owner_id=r.owner_id;
 if cid>9007199254740991 then return null; end if;
 result:=jsonb_build_object('id',cid,'title',left(coalesce(t->>'title','任务'),20),'createdAt',at_ms,'messages',p_messages);
 if jsonb_typeof(t->'projectId')='number' then result:=result||jsonb_build_object('projectId',t->'projectId'); end if;
 if octet_length(result::text)>700*1024 then return null; end if;
 insert into public.bluecloud_conversations(owner_id,conversation_id,payload) values(r.owner_id,cid,result);
 update public.bluecloud_chat_revisions set revision=revision+1 where owner_id=r.owner_id;
 update bluecloud_scheduler.runs set result_conversation_id=cid where id=r.id;
 return cid;
end;
$$;

-- Deliberate administrator operation, not part of a migration or deployment.
-- Idempotent while enabled. A later re-enable never resumes old pending slots.
create function bluecloud_scheduler.activate()
returns timestamptz language plpgsql security invoker set search_path='' as $$
declare activated timestamptz;
begin
 select activated_at into activated from bluecloud_scheduler.settings where singleton for update;
 if activated is not null then return activated; end if;
 activated:=clock_timestamp();
 update bluecloud_scheduler.settings set activated_at=activated where singleton;
 update public.bluecloud_automation_tasks set scheduler_armed_at=case when payload->>'status'='已启用' then activated else null end;
 update bluecloud_scheduler.runs set state='cancelled',lease=null,definition='{}'::jsonb,result_code='cancelled',finished_at=clock_timestamp()
 where state in ('queued','running');
 return activated;
end;
$$;
create function bluecloud_scheduler.deactivate()
returns void language plpgsql security invoker set search_path='' as $$
begin
 update bluecloud_scheduler.settings set activated_at=null where singleton;
 update bluecloud_scheduler.runs set state='cancelled',lease=null,definition='{}'::jsonb,result_code='cancelled',finished_at=clock_timestamp()
 where state in ('queued','running');
end;
$$;

-- All functions are internal; no anon/authenticated access even if schemas are exposed later.
revoke execute on all functions in schema bluecloud_scheduler from public,anon,authenticated;
grant execute on all functions in schema bluecloud_scheduler to service_role;
revoke execute on function bluecloud_scheduler.activate(),bluecloud_scheduler.deactivate(),bluecloud_scheduler.create_result_conversation(uuid,uuid,jsonb) from service_role;
