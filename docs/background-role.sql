-- OPTIONAL administrator-only provisioning, after all jobs/scheduler migrations.
-- Not a migration; does not set any credential or activate a scheduler.
-- Admin must separately set a random password and LOGIN via a secure channel.
create role bluecloud_background nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
grant usage on schema public,bluecloud_jobs,bluecloud_scheduler to bluecloud_background;

-- RLS remains enabled. A trusted cross-account server worker must locate jobs
-- belonging to all accounts, but this role can access only these tables and
-- columns; customer-facing API identity checks still scope each request.
grant select on bluecloud_jobs.runs to bluecloud_background;
grant insert(owner_id,request_key,fingerprint,payload,product_context) on bluecloud_jobs.runs to bluecloud_background;
grant update(state,payload,files,pending,attempts,lease,available_at,updated_at,dispatch_id,dispatch_sent_at,product_context) on bluecloud_jobs.runs to bluecloud_background;
grant delete on bluecloud_jobs.runs to bluecloud_background;
-- #181 product index reads only ready report metadata, never file body/hash.
grant select(owner_id,file_id,ready,name,format,size_bytes,created_at) on public.bluecloud_generated_reports to bluecloud_background;
create policy bg_report_index_read on public.bluecloud_generated_reports for select to bluecloud_background using (ready is true);
create policy bg_jobs_read on bluecloud_jobs.runs for select to bluecloud_background using (true);
create policy bg_jobs_insert on bluecloud_jobs.runs for insert to bluecloud_background with check (true);
create policy bg_jobs_update on bluecloud_jobs.runs for update to bluecloud_background using (true) with check (true);
create policy bg_jobs_purge on bluecloud_jobs.runs for delete to bluecloud_background
 using (state in ('failed','cancelled','succeeded') and updated_at<now()-interval '7 days');

-- SCHEDULER-ONLY GRANTS START (existing report-only role: also GRANT USAGE on public,bluecloud_scheduler).
grant select on bluecloud_scheduler.settings,bluecloud_scheduler.runs to bluecloud_background;
grant insert(owner_id,task_id,scheduled_at,slot_key,definition) on bluecloud_scheduler.runs to bluecloud_background;
grant update(state,attempts,available_at,lease,definition,result_code,finished_at) on bluecloud_scheduler.runs to bluecloud_background;
create policy bg_scheduler_settings_read on bluecloud_scheduler.settings for select to bluecloud_background using (true);
create policy bg_scheduler_runs_read on bluecloud_scheduler.runs for select to bluecloud_background using (true);
create policy bg_scheduler_runs_insert on bluecloud_scheduler.runs for insert to bluecloud_background with check (true);
create policy bg_scheduler_runs_update on bluecloud_scheduler.runs for update to bluecloud_background using (true) with check (true);

grant select on public.bluecloud_automation_tasks,public.bluecloud_automation_revisions,public.bluecloud_conversations,public.bluecloud_chat_revisions to bluecloud_background;
grant select on bluecloud_scheduler.project_archive_flags to bluecloud_background;
grant insert(owner_id) on public.bluecloud_automation_revisions,public.bluecloud_chat_revisions to bluecloud_background;
grant update(revision) on public.bluecloud_automation_revisions,public.bluecloud_chat_revisions to bluecloud_background;
grant update(payload,updated_at) on public.bluecloud_automation_tasks to bluecloud_background;
grant update(payload,updated_at) on public.bluecloud_conversations to bluecloud_background;
create policy bg_automation_tasks_read on public.bluecloud_automation_tasks for select to bluecloud_background using (true);
create policy bg_automation_tasks_update on public.bluecloud_automation_tasks for update to bluecloud_background using (true) with check (true);
create policy bg_automation_revision_read on public.bluecloud_automation_revisions for select to bluecloud_background using (true);
create policy bg_automation_revision_insert on public.bluecloud_automation_revisions for insert to bluecloud_background with check (true);
create policy bg_automation_revision_update on public.bluecloud_automation_revisions for update to bluecloud_background using (true) with check (true);
-- Only associated task context/result is readable. Existing sources/targets
-- may be updated; new result insertion and ID allocation go through the fenced
-- private function instead of direct INSERT or an unrelated max(id) scan.
create policy bg_conversation_read on public.bluecloud_conversations for select to bluecloud_background using (
  exists(select 1 from public.bluecloud_automation_tasks t where t.owner_id=bluecloud_conversations.owner_id
    and (t.payload->>'sourceConversationId'=bluecloud_conversations.conversation_id::text
      or t.payload->>'targetConversationId'=bluecloud_conversations.conversation_id::text
      or exists(select 1 from jsonb_array_elements(case when jsonb_typeof(t.payload->'records')='array' then t.payload->'records' else '[]'::jsonb end) rec
        where rec->>'conversationId'=bluecloud_conversations.conversation_id::text)))
  or exists(select 1 from bluecloud_scheduler.runs r where r.owner_id=bluecloud_conversations.owner_id and r.result_conversation_id=bluecloud_conversations.conversation_id)
);
create policy bg_conversation_update on public.bluecloud_conversations for update to bluecloud_background using (
  exists(select 1 from public.bluecloud_automation_tasks t where t.owner_id=bluecloud_conversations.owner_id
    and (t.payload->>'sourceConversationId'=bluecloud_conversations.conversation_id::text or t.payload->>'targetConversationId'=bluecloud_conversations.conversation_id::text))
) with check (
  exists(select 1 from public.bluecloud_automation_tasks t where t.owner_id=bluecloud_conversations.owner_id
    and (t.payload->>'sourceConversationId'=bluecloud_conversations.conversation_id::text or t.payload->>'targetConversationId'=bluecloud_conversations.conversation_id::text))
);
create policy bg_chat_revision_read on public.bluecloud_chat_revisions for select to bluecloud_background using (true);
create policy bg_chat_revision_insert on public.bluecloud_chat_revisions for insert to bluecloud_background with check (true);
create policy bg_chat_revision_update on public.bluecloud_chat_revisions for update to bluecloud_background using (true) with check (true);
-- No grant or policy on public.bluecloud_projects: only the archive projection is readable.

grant execute on function bluecloud_scheduler.definition(jsonb),
 bluecloud_scheduler.zone(jsonb),bluecloud_scheduler.slot(jsonb,timestamptz,timestamptz),
 bluecloud_scheduler.is_active(uuid,jsonb),bluecloud_scheduler.expired(jsonb,timestamptz,timestamptz),
 bluecloud_scheduler.once_slot(jsonb,timestamptz),
 bluecloud_scheduler.close_inactive(timestamptz),bluecloud_scheduler.discover(timestamptz),
 bluecloud_scheduler.arm_task(),bluecloud_scheduler.guard_conversation_update(),bluecloud_scheduler.create_result_conversation(uuid,uuid,jsonb) to bluecloud_background;

-- No privileges on auth/storage/vault/net/cron, activation/deactivation,
-- schema creation or approval/checkpoint tables are granted here.

-- Optional scheduled-report extension, only when its migration exists.
do $$
begin
 if to_regprocedure('bluecloud_scheduler.prepare_report(uuid,uuid,jsonb,text,text,jsonb,bigint,bigint,bigint)') is not null then
  grant execute on function bluecloud_scheduler.prepare_report(uuid,uuid,jsonb,text,text,jsonb,bigint,bigint,bigint),
   bluecloud_scheduler.bind_report_job(uuid,uuid,uuid),bluecloud_scheduler.report_delivery(uuid,uuid) to bluecloud_background;
  grant execute on function bluecloud_scheduler.start_report_research(uuid,uuid) to bluecloud_background;
  grant execute on function bluecloud_scheduler.can_render_report_job(uuid) to bluecloud_background;
 end if;
end
$$;
