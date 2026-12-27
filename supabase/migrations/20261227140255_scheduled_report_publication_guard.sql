-- LOCAL DRAFT: no registration, activation, or production application.
-- Scheduler report extension reuses the existing fenced run and job queue.
-- Ordinary scheduler runs and generated reports keep NULL/default fields.
alter table bluecloud_scheduler.runs
  add column report_phase text check(report_phase in ('researching','export_pending')),
  add column report_research_started boolean not null default false,
  add column report_deadline timestamptz,
  add column report_prepared jsonb check(octet_length(report_prepared::text)<=96*1024),
  add column report_job_id uuid,
  add column report_conversation_created_at bigint,
  add column report_project_id bigint;
-- Explicit marker is never a foreign key to runs. A task deleted via CAS
-- cascades its run; late publication must not silently become ordinary.
alter table public.bluecloud_generated_reports add column scheduled_run_id uuid;
alter table public.bluecloud_generated_reports add constraint scheduled_report_request_binding
  check(scheduled_run_id is null or (report_request_key is not null and report_request_key=scheduled_run_id));

-- Guard only the initial visibility transition of an internal scheduled
-- file. Private row lookups require the migration owner's authority; the
-- trigger function is not a callable public RPC and has no dynamic SQL.
-- A temporary fence conflict raises instead of returning NULL: generic
-- storage put's zero-row cleanup must not delete a legitimate shared upload.
create function bluecloud_scheduler.guard_report_publication()
returns trigger language plpgsql security definer set search_path='' as $$
declare r bluecloud_scheduler.runs%rowtype; t jsonb; armed timestamptz;
  c jsonb; j bluecloud_jobs.runs%rowtype; activation timestamptz; p jsonb;
begin
  if TG_OP='UPDATE' and old.scheduled_run_id is distinct from new.scheduled_run_id then
    raise check_violation using message='immutable report schedule binding';
  end if;
  if new.scheduled_run_id is null then return new; end if;
  if TG_OP='UPDATE' and (old.owner_id,old.file_id,old.conversation_id,old.run_id,old.report_request_key,old.sha256,old.size_bytes,old.format)
    is distinct from (new.owner_id,new.file_id,new.conversation_id,new.run_id,new.report_request_key,new.sha256,new.size_bytes,new.format)
  then raise check_violation using message='immutable report scope'; end if;
  if not new.ready or (TG_OP='UPDATE' and old.ready) then return new; end if;
  if new.report_request_key is distinct from new.scheduled_run_id then
    raise check_violation using message='invalid scheduled report request';
  end if;

  select * into r from bluecloud_scheduler.runs where id=new.scheduled_run_id;
  if not found then return null; end if; -- permanent: deleted scheduler run
  if r.owner_id is distinct from new.owner_id then
    raise check_violation using message='scheduled report owner mismatch';
  end if;

  -- SHARE blocks actual row UPDATE/DELETE. NOWAIT avoids deadlocks with
  -- browser CAS, cancellation and scheduler finish (which have existing
  -- lock ordering). PostgreSQL rolls this statement back on conflict.
  select activated_at into activation from bluecloud_scheduler.settings where singleton for share nowait;
  select payload,scheduler_armed_at into t,armed from public.bluecloud_automation_tasks
    where owner_id=r.owner_id and task_id=r.task_id for share nowait;
  if not found then return null; end if;
  select * into r from bluecloud_scheduler.runs where id=new.scheduled_run_id for share nowait;
  if not found or r.state in ('failed','cancelled','succeeded') or activation is null
    or (r.report_deadline is not null and r.report_deadline<=clock_timestamp()) then return null; end if;
  if r.report_phase is distinct from 'export_pending' or r.report_prepared is null
    or r.report_job_id is null or r.result_conversation_id is distinct from new.conversation_id
    or r.report_conversation_created_at is null
  then raise serialization_failure using message='scheduled report preparation not confirmed'; end if;
  if armed is null or armed>r.scheduled_at or bluecloud_scheduler.definition(t) is distinct from r.definition
    or not bluecloud_scheduler.is_active(r.owner_id,t)
  then raise serialization_failure using message='scheduled report scope changed'; end if;

  select payload into c from public.bluecloud_conversations
    where owner_id=r.owner_id and conversation_id=new.conversation_id for share nowait;
  if not found then raise serialization_failure using message='scheduled report target unavailable'; end if;
  if c->>'archived'='true' or c->>'createdAt' is distinct from r.report_conversation_created_at::text
     or c->>'projectId' is distinct from r.report_project_id::text
     or not exists(
       select 1 from jsonb_array_elements(c->'messages') with ordinality as u(m,i)
       join jsonb_array_elements(c->'messages') with ordinality as a(m,i) on a.i=u.i+1
       where u.m->>'role'='user' and u.m->>'text'=t->>'prompt' and u.m->>'operationId'=r.id::text and u.m->>'reportExportKey'=r.id::text
         and a.m->>'role'='ai' and a.m->>'reportJobKey'=r.id::text and a.m->>'replyToOperationId'=r.id::text
         and u.m#>>'{contextScope,owner}'=r.owner_id::text and a.m#>>'{contextScope,owner}'=r.owner_id::text
         and u.m#>>'{contextScope,conversationId}'=new.conversation_id::text
         and a.m#>>'{contextScope,conversationId}'=new.conversation_id::text
     ) then raise serialization_failure using message='scheduled report source no longer associated'; end if;
  if r.report_project_id is not null then
    select payload into p from public.bluecloud_projects where owner_id=r.owner_id and project_id=r.report_project_id for share nowait;
    if not found or p->>'archived'='true' then raise serialization_failure using message='scheduled report project unavailable'; end if;
  end if;

  select * into j from bluecloud_jobs.runs where id=r.report_job_id for share nowait;
  if not found or j.owner_id is distinct from r.owner_id or j.request_key is distinct from r.id
    or j.product_context->>'scheduledRunId' is distinct from r.id::text
    or j.product_context->>'conversationId' is distinct from new.conversation_id::text
    or j.state is distinct from 'running' or j.available_at<=clock_timestamp()
    or j.pending->>'id' is distinct from new.file_id::text
    or j.pending->>'format' is distinct from new.format
    or j.pending->>'conversationId' is distinct from new.conversation_id::text
    or j.pending->>'runId' is distinct from new.run_id::text
  then raise serialization_failure using message='scheduled report queue checkpoint unconfirmed'; end if;
  return new;
end
$$;
revoke all on function bluecloud_scheduler.guard_report_publication() from public,anon,authenticated,service_role;
create trigger bluecloud_guard_scheduled_report_publication
 before insert or update on public.bluecloud_generated_reports
 for each row execute function bluecloud_scheduler.guard_report_publication();

-- Fenced preparation binds a result operation before scheduling any export.
-- Only the scheduler service may call this narrow internal function. It
-- derives account and target from the existing private run/task, never the
-- JSON request's owner or arbitrary conversation id.
create function bluecloud_scheduler.prepare_report(p_run uuid,p_lease uuid,p_report jsonb,p_text text,p_plain text,p_sources jsonb,
  p_selected_id bigint,p_selected_created bigint,p_selected_project bigint)
returns boolean language plpgsql security definer set search_path='' as $$
declare r bluecloud_scheduler.runs%rowtype; t jsonb; c jsonb; p jsonb; target bigint; cid bigint;
  stamp bigint; pid bigint; at_ms bigint; scope jsonb; messages jsonb; prepared jsonb;
begin
 select * into r from bluecloud_scheduler.runs where id=p_run and lease=p_lease and state='running'
   and available_at>clock_timestamp() and report_phase='researching' and report_research_started and report_prepared is null
   for update;
 if not found or not exists(select 1 from bluecloud_scheduler.settings where singleton and activated_at is not null) then return false; end if;
 insert into public.bluecloud_automation_revisions(owner_id) values(r.owner_id) on conflict do nothing;
 perform revision from public.bluecloud_automation_revisions where owner_id=r.owner_id for update;
 select payload into t from public.bluecloud_automation_tasks where owner_id=r.owner_id and task_id=r.task_id
   and scheduler_armed_at<=r.scheduled_at and bluecloud_scheduler.definition(payload)=r.definition
   and bluecloud_scheduler.is_active(owner_id,payload) for update;
 if not found then return false; end if;
 if p_report is null or p_text is null or length(trim(p_text))=0 or p_plain is null or length(trim(p_plain))=0
   or p_report#>>'{report,complete}' is distinct from 'true'
   or jsonb_typeof(p_report->'formats') is distinct from 'array' or jsonb_array_length(p_report->'formats') not between 1 and 3
   or exists(select 1 from jsonb_array_elements_text(p_report->'formats') f where f not in ('docx','pdf','md'))
   or (select count(distinct f) from jsonb_array_elements_text(p_report->'formats') f)<>jsonb_array_length(p_report->'formats')
   or jsonb_typeof(p_report->'sources') is distinct from 'array' or jsonb_array_length(p_report->'sources')=0
   or jsonb_typeof(p_sources) is distinct from 'array'
   or coalesce(p_report->>'runId','') !~ '^\d+$' or octet_length(p_report::text)>96*1024 then return false; end if;
 if not coalesce((t->>'newSessionEachRun')::boolean,false) then
   target:=coalesce((t->>'targetConversationId')::bigint,(t->>'sourceConversationId')::bigint);
 end if;
 if target is distinct from p_selected_id then return false; end if;
 insert into public.bluecloud_chat_revisions(owner_id) values(r.owner_id) on conflict do nothing;
 perform revision from public.bluecloud_chat_revisions where owner_id=r.owner_id for update;
 at_ms:=floor(extract(epoch from clock_timestamp())*1000)::bigint;
 if target is not null then
   select payload into c from public.bluecloud_conversations where owner_id=r.owner_id and conversation_id=target for update;
   if not found or c->>'archived'='true' or p_selected_created is null or c->>'createdAt' is distinct from p_selected_created::text then return false; end if;
   pid:=(c->>'projectId')::bigint;
   if pid is distinct from p_selected_project or ((t->>'projectId') is not null and (t->>'projectId')::bigint is distinct from pid) then return false; end if;
   cid:=target; stamp:=p_selected_created;
 else
   if p_selected_created is not null or p_selected_project is distinct from (t->>'projectId')::bigint then return false; end if;
   pid:=(t->>'projectId')::bigint;
   select greatest(at_ms,coalesce(max(conversation_id),0)+1) into cid from public.bluecloud_conversations where owner_id=r.owner_id;
   stamp:=at_ms;
   c:=jsonb_build_object('id',cid,'title',left(coalesce(t->>'title','任务'),20),'createdAt',stamp,'messages','[]'::jsonb);
   if pid is not null then c:=c||jsonb_build_object('projectId',pid); end if;
 end if;
 if cid>9007199254740991 or jsonb_typeof(c->'messages') is distinct from 'array' then return false; end if;
 if pid is not null then
   select payload into p from public.bluecloud_projects where owner_id=r.owner_id and project_id=pid for share nowait;
   if not found or p->>'archived'='true' then return false; end if;
 end if;
 scope:=jsonb_build_object('owner',r.owner_id::text,'demo',false,'projectId',pid,'conversationId',cid);
 messages:=jsonb_build_array(
   jsonb_build_object('role','user','text',t->>'prompt','at',at_ms,'instant',true,'operationId',r.id::text,'reportExportKey',r.id::text,'contextScope',scope),
   jsonb_build_object('role','ai','text',p_text,'plainText',p_plain,'at',at_ms,'instant',true,'bodyDone',true,
     'runId',(p_report->>'runId')::bigint,'replyToOperationId',r.id::text,'reportJobKey',r.id::text,'materialTurn',false,'contextScope',scope,'sources',p_sources));
 c:=jsonb_set(c,'{messages}',c->'messages'||messages);
 prepared:=p_report||jsonb_build_object('conversationId',cid);
 if octet_length(c::text)>700*1024 or octet_length(prepared::text)>96*1024 then return false; end if;
 if target is null then insert into public.bluecloud_conversations(owner_id,conversation_id,payload) values(r.owner_id,cid,c);
 else update public.bluecloud_conversations set payload=c,updated_at=now() where owner_id=r.owner_id and conversation_id=cid; end if;
 update public.bluecloud_chat_revisions set revision=revision+1 where owner_id=r.owner_id;
 update bluecloud_scheduler.runs set result_conversation_id=cid,report_conversation_created_at=stamp,report_project_id=pid,
  report_prepared=prepared,report_phase='export_pending',report_deadline=clock_timestamp()+interval '15 minutes',
  available_at=clock_timestamp() where id=r.id;
 -- Expired processing lease is deliberate: another Cron can recover the
 -- now-durable checkpoint. No model call is admitted in export_pending.
 return true;
exception when data_exception then return false;
end
$$;

-- Only an actual matching pre-existing queue job can be bound. Its
-- notification is issued after this transaction, never before.
create function bluecloud_scheduler.bind_report_job(p_run uuid,p_lease uuid,p_job uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare r bluecloud_scheduler.runs%rowtype;
begin
 select * into r from bluecloud_scheduler.runs where id=p_run and lease=p_lease and state='running'
   and available_at>clock_timestamp() and report_phase='export_pending' and report_deadline>clock_timestamp()
   for update;
 if not found or (r.report_job_id is not null and r.report_job_id<>p_job)
   or not exists(select 1 from bluecloud_jobs.runs j where j.id=p_job and j.owner_id=r.owner_id and j.request_key=r.id
     and j.product_context->>'scheduledRunId'=r.id::text and j.product_context->>'conversationId'=r.result_conversation_id::text
     and j.product_context->'formats'=r.report_prepared->'formats')
 then return false; end if;
 update bluecloud_scheduler.runs set report_job_id=p_job where id=p_run;
 return true;
end
$$;

-- Narrow factual result check; no arbitrary report metadata SELECT added
-- for the restricted scheduler role. Return actual file metadata only for
-- the current immutable run/job/operation scope and existing READY rows.
create function bluecloud_scheduler.report_delivery(p_run uuid,p_lease uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r bluecloud_scheduler.runs%rowtype; t jsonb; c jsonb; j bluecloud_jobs.runs%rowtype; p jsonb; file_rows jsonb; message_index integer;
begin
 select * into r from bluecloud_scheduler.runs where id=p_run and lease=p_lease and state='running'
   and available_at>clock_timestamp() and report_phase='export_pending'
   for share;
 if not found then return null; end if;
 select payload into t from public.bluecloud_automation_tasks where owner_id=r.owner_id and task_id=r.task_id
   and scheduler_armed_at<=r.scheduled_at and bluecloud_scheduler.definition(payload)=r.definition
   and bluecloud_scheduler.is_active(owner_id,payload) for share nowait;
 if not found or not exists(select 1 from bluecloud_scheduler.settings where singleton and activated_at is not null)
 then return jsonb_build_object('active',false); end if;
 select payload into c from public.bluecloud_conversations where owner_id=r.owner_id and conversation_id=r.result_conversation_id for share nowait;
 if not found or c->>'archived'='true' or c->>'createdAt' is distinct from r.report_conversation_created_at::text
   or c->>'projectId' is distinct from r.report_project_id::text then return jsonb_build_object('active',true,'sourceIntact',false); end if;
 if r.report_project_id is not null then
   select payload into p from public.bluecloud_projects where owner_id=r.owner_id and project_id=r.report_project_id for share nowait;
   if not found or p->>'archived'='true' then return jsonb_build_object('active',true,'sourceIntact',false); end if;
 end if;
 select (a.i-1)::integer into message_index from jsonb_array_elements(c->'messages') with ordinality as u(m,i)
   join jsonb_array_elements(c->'messages') with ordinality as a(m,i) on a.i=u.i+1
   where u.m->>'role'='user' and u.m->>'text'=t->>'prompt' and u.m->>'operationId'=r.id::text and u.m->>'reportExportKey'=r.id::text
     and a.m->>'role'='ai' and a.m->>'reportJobKey'=r.id::text and a.m->>'replyToOperationId'=r.id::text
     and u.m#>>'{contextScope,owner}'=r.owner_id::text and a.m#>>'{contextScope,owner}'=r.owner_id::text
     and u.m#>>'{contextScope,conversationId}'=r.result_conversation_id::text
     and a.m#>>'{contextScope,conversationId}'=r.result_conversation_id::text
   limit 1;
 if not found then return jsonb_build_object('active',true,'sourceIntact',false); end if;
 select * into j from bluecloud_jobs.runs where owner_id=r.owner_id and request_key=r.id for share nowait;
 if not found then return jsonb_build_object('active',true,'sourceIntact',true,'messageIndex',message_index,'job',null,'files','[]'::jsonb); end if;
 -- Before notify, the scheduler must bind and recheck this exact job.
 perform f.file_id from public.bluecloud_generated_reports f
   where f.owner_id=r.owner_id and f.scheduled_run_id=r.id and f.report_request_key=r.id
     and f.conversation_id=r.result_conversation_id and f.ready and f.deleted_at is null and (j.files ? f.file_id::text or j.pending->>'id'=f.file_id::text) for share nowait;
 select coalesce(jsonb_agg(jsonb_build_object('id',f.file_id,'owner',f.owner_id,'requestKey',f.report_request_key,
   'conversationId',f.conversation_id,'format',f.format,'ready',f.ready,'deletedAt',f.deleted_at,'size',f.size_bytes)),'[]'::jsonb)
   into file_rows from public.bluecloud_generated_reports f
   where f.owner_id=r.owner_id and f.scheduled_run_id=r.id and f.report_request_key=r.id
     and f.conversation_id=r.result_conversation_id and f.ready and f.deleted_at is null and (j.files ? f.file_id::text or j.pending->>'id'=f.file_id::text);
 return jsonb_build_object('active',true,'sourceIntact',true,'messageIndex',message_index,
   'job',jsonb_build_object('id',j.id,'owner',j.owner_id,'requestKey',j.request_key,'conversationId',(j.product_context->>'conversationId')::bigint,
     'formats',j.product_context->'formats','state',j.state,'bound',coalesce(r.report_job_id=j.id,false),
     'scheduled',coalesce(j.product_context->>'scheduledRunId'=r.id::text,false),
     'pendingAcknowledgement',coalesce(j.pending is not null
       and jsonb_array_length(j.files)+1=jsonb_array_length(j.product_context->'formats')
       and exists(select 1 from jsonb_array_elements(file_rows) f where f->>'id'=j.pending->>'id'),false)),'files',file_rows);
end
$$;
revoke all on function bluecloud_scheduler.prepare_report(uuid,uuid,jsonb,text,text,jsonb,bigint,bigint,bigint),
 bluecloud_scheduler.bind_report_job(uuid,uuid,uuid), bluecloud_scheduler.report_delivery(uuid,uuid) from public,anon,authenticated,service_role;
DO $$
begin
 if exists(select 1 from pg_roles where rolname='bluecloud_background') then
  grant execute on function bluecloud_scheduler.prepare_report(uuid,uuid,jsonb,text,text,jsonb,bigint,bigint,bigint),
    bluecloud_scheduler.bind_report_job(uuid,uuid,uuid), bluecloud_scheduler.report_delivery(uuid,uuid) to bluecloud_background;

 end if;
end
$$;

-- Cheap render preflight for the tagged queue only. The stronger locked
-- ready guard remains necessary if cancellation races a render/upload.
create function bluecloud_scheduler.can_render_report_job(p_job uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(
   select 1 from bluecloud_jobs.runs j join bluecloud_scheduler.runs r
    on r.id=j.request_key and r.owner_id=j.owner_id and r.report_job_id=j.id
   join public.bluecloud_automation_tasks t on t.owner_id=r.owner_id and t.task_id=r.task_id
   join public.bluecloud_conversations c on c.owner_id=r.owner_id and c.conversation_id=r.result_conversation_id
   where j.id=p_job and j.product_context->>'scheduledRunId'=r.id::text
    and j.product_context->>'conversationId'=r.result_conversation_id::text
    and r.state='running' and r.report_phase='export_pending' and r.report_deadline>clock_timestamp()
    and exists(select 1 from bluecloud_scheduler.settings where singleton and activated_at is not null)
    and t.scheduler_armed_at<=r.scheduled_at and bluecloud_scheduler.definition(t.payload)=r.definition
    and bluecloud_scheduler.is_active(t.owner_id,t.payload)
    and coalesce(c.payload->>'archived','false')<>'true'
    and c.payload->>'createdAt'=r.report_conversation_created_at::text
    and c.payload->>'projectId' is not distinct from r.report_project_id::text
    and (r.report_project_id is null or exists(select 1 from public.bluecloud_projects p
      where p.owner_id=r.owner_id and p.project_id=r.report_project_id and coalesce(p.payload->>'archived','false')<>'true'))
    and exists(
       select 1 from jsonb_array_elements(c.payload->'messages') with ordinality as u(m,i)
       join jsonb_array_elements(c.payload->'messages') with ordinality as a(m,i) on a.i=u.i+1
       where u.m->>'role'='user' and u.m->>'text'=t.payload->>'prompt' and u.m->>'operationId'=r.id::text and u.m->>'reportExportKey'=r.id::text
         and a.m->>'role'='ai' and a.m->>'reportJobKey'=r.id::text and a.m->>'replyToOperationId'=r.id::text
         and u.m#>>'{contextScope,owner}'=r.owner_id::text and a.m#>>'{contextScope,owner}'=r.owner_id::text
         and u.m#>>'{contextScope,conversationId}'=r.result_conversation_id::text
         and a.m#>>'{contextScope,conversationId}'=r.result_conversation_id::text)
 );
$$;
revoke all on function bluecloud_scheduler.can_render_report_job(uuid) from public,anon,authenticated,service_role;
DO $$
begin
 if exists(select 1 from pg_roles where rolname='bluecloud_background') then
  grant execute on function bluecloud_scheduler.can_render_report_job(uuid) to bluecloud_background;
 end if;
end
$$;

-- No direct new scheduler-column UPDATE grants. Research admission and
-- checkpoint cleanup use only the current active fenced run.
create function bluecloud_scheduler.start_report_research(p_run uuid,p_lease uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare marked uuid;
begin
 update bluecloud_scheduler.runs r set report_phase='researching',report_research_started=true
   where r.id=p_run and r.lease=p_lease and r.state='running' and r.available_at>clock_timestamp()
    and r.report_phase is null and not r.report_research_started
    and exists(select 1 from bluecloud_scheduler.settings where singleton and activated_at is not null)
    and exists(select 1 from public.bluecloud_automation_tasks t where t.owner_id=r.owner_id and t.task_id=r.task_id
      and t.scheduler_armed_at<=r.scheduled_at and bluecloud_scheduler.definition(t.payload)=r.definition
      and bluecloud_scheduler.is_active(t.owner_id,t.payload))
   returning r.id into marked;
 return marked is not null;
end
$$;
-- Every terminal transition (including existing administrator deactivate/
-- activate, not just ordinary finish) removes temporary prepared content.
create function bluecloud_scheduler.clear_terminal_report_checkpoint()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if new.state in ('succeeded','failed','cancelled') then new.report_prepared:=null; end if;
 return new;
end
$$;
revoke all on function bluecloud_scheduler.clear_terminal_report_checkpoint() from public,anon,authenticated,service_role;
create trigger bluecloud_clear_terminal_report_checkpoint before update of state on bluecloud_scheduler.runs
 for each row execute function bluecloud_scheduler.clear_terminal_report_checkpoint();
revoke all on function bluecloud_scheduler.start_report_research(uuid,uuid) from public,anon,authenticated,service_role;
DO $$
begin
 if exists(select 1 from pg_roles where rolname='bluecloud_background') then
  grant execute on function bluecloud_scheduler.start_report_research(uuid,uuid)
   to bluecloud_background;
 end if;
end
$$;
