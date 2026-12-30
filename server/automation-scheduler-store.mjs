import pg from 'pg'
import { randomUUID } from 'node:crypto'
import { classifyScheduledReportDelivery } from './scheduled-report-lifecycle.mjs'
import { htmlToPlain } from './chat-text.mjs'

export function schedulerPool(env=process.env) {
  if (env.AUTOMATION_SCHEDULER !== '1' || !env.DATABASE_URL?.trim()) return null
  const ca=String(env.DATABASE_CA_CERT??'').trim().replace(/\\n/g,'\n')
  // pg parses URL ssl parameters after the explicit SSL object; reject a
  // conflicting URL rather than risk silently losing CA verification.
  if(ca && ['ssl','sslmode','sslcert','sslkey','sslrootcert'].some(key=>new URL(env.DATABASE_URL).searchParams.has(key))) {
    throw Error('DATABASE_CA_CERT requires DATABASE_URL without SSL query parameters')
  }
  const pool=new pg.Pool({connectionString:env.DATABASE_URL,max:2,connectionTimeoutMillis:5000,query_timeout:10000,...(ca?{ssl:{ca,rejectUnauthorized:true}}:{})})
  pool.on('error',()=>console.error('automation.scheduler.connection_failed'))
  return pool
}

const terminalResultCodes=new Set(['completed','approval_required','question_required','unsupported','quota','model_error','unverified','report_preparation_unknown','report_export_unknown','report_export_partial','report_export_failed','timeout','capacity','cancelled','storage_limit'])
const statusOf=code=>code==='completed'?'成功':code==='cancelled'?'未执行':'失败'
const durationText=ms=>Math.max(1,Math.round(ms/1000))+' 秒'
const safeResultText={
 approval_required:'需要人工批准，本次未自动执行危险操作。',
 question_required:'需要补充信息，无法无人值守完成。',
 unsupported:'当前后台 Agent 不支持此任务要求的文件、工作台或外部操作。',
 quota:'模型额度不足，本次未完成。',
 model_error:'模型服务或执行工具未完成本次任务。',
 unverified:'本次执行结果未通过完整性或证据验证，任务未完成。',
 report_preparation_unknown:'未能确认本次调研的准备结果，没有重新执行研究。',
 report_export_unknown:'未能确认全部报告文件已交付，本次未完成。',
 report_export_partial:'部分报告文件已交付，但所需格式未全部完成。',
 report_export_failed:'调研已整理，报告文件导出失败。',
 timeout:'后台任务超时，本次未完成。',
 capacity:'今日后台执行容量已用完。',
 cancelled:'任务已暂停、结束、归档或设置已改变，本次未执行。',
 storage_limit:'会话或任务记录达到存储限制，结果未写入。',
}
const terminalStates=new Set(['succeeded','failed','cancelled'])

export function schedulerStore(pool,{dailyLimit=50,scheduledReports=false,reportJobs=null,notifyReport=null}={}) {
  async function tx(fn) {
    const client=await pool.connect()
    try {
      await client.query('begin')
      const result=await fn(client)
      await client.query('commit');return result
    } catch(error) { await client.query('rollback').catch(()=>{});throw error }
    finally {client.release()}
  }
  const one=async(client,q,p)=> (await client.query(q,p)).rows[0]
  const reportFacts=async(client,job)=> (await one(client,'select bluecloud_scheduler.report_delivery($1,$2) as value',[job.id,job.lease]))?.value
  return {
    scheduledReports:scheduledReports===true&&Boolean(reportJobs&&notifyReport),reportJobs,notifyReport,
    discover:()=>pool.query('select bluecloud_scheduler.discover()'),
    async claim() {
      return tx(async client=>{
        // Only one job per task can run at a time; all state transitions are
        // durable and a killed function cannot leave a permanent running state.
        const job=await one(client,`select r.* from bluecloud_scheduler.runs r
          where r.state in ('queued','running') and r.available_at<=clock_timestamp()
          and exists(select 1 from bluecloud_scheduler.settings where singleton and activated_at is not null)
          and not exists(select 1 from bluecloud_scheduler.runs x where x.owner_id=r.owner_id and x.task_id=r.task_id and x.id<>r.id and x.state='running' and (x.available_at>clock_timestamp()${scheduledReports?" or to_jsonb(x)->>'report_phase'='export_pending'":''}))
          order by r.scheduled_at,r.id for update skip locked limit 1`,[])
        if(!job)return null
        await client.query('select pg_advisory_xact_lock(hashtextextended($1,1))',[job.owner_id])
        const task=await one(client,`select payload,bluecloud_scheduler.is_active(owner_id,payload) as active,
          bluecloud_scheduler.definition(payload)=$3::jsonb and scheduler_armed_at<=$4::timestamptz as same
          from public.bluecloud_automation_tasks where owner_id=$1 and task_id=$2`,[job.owner_id,job.task_id,JSON.stringify(job.definition),job.scheduled_at])
        if(!task)return null
        const other=await one(client,`select x.id from bluecloud_scheduler.runs x where x.owner_id=$1 and x.task_id=$2 and x.id<>$3 and x.state='running' and (x.available_at>clock_timestamp()${scheduledReports?" or to_jsonb(x)->>'report_phase'='export_pending'":''}) limit 1`,[job.owner_id,job.task_id,job.id])
        if(other)return null
        // A hard timeout allows one recovery; admission and every retry are
        // bounded across instances by this account's durable daily attempts.
        const count=await one(client,`select coalesce(sum(attempts),0)::int as used from bluecloud_scheduler.runs
          where owner_id=$1 and created_at>=date_trunc('day',now() at time zone 'Asia/Shanghai') at time zone 'Asia/Shanghai'`,[job.owner_id])
        const settling=job.report_phase==='export_pending'||job.report_research_started===true
        const blocked=!task.active||!task.same||(!scheduledReports&&job.report_phase)?'cancelled':Buffer.byteLength(JSON.stringify(task.payload))>690*1024?'storage_limit':!settling&&job.attempts>=2?'timeout':!settling&&count.used>=dailyLimit?'capacity':null
        const lease=randomUUID()
        await client.query(`update bluecloud_scheduler.runs set state='running',lease=$2,
         available_at=clock_timestamp()+interval '150 seconds',attempts=attempts+case when $3::boolean then 0 else 1 end where id=$1`,[job.id,lease,Boolean(blocked)||settling])
        let conversation=null
        if(!task.payload.newSessionEachRun) {
          for(const cid of [task.payload.targetConversationId,task.payload.sourceConversationId]) {
            if(!Number.isSafeInteger(cid))continue
            conversation=await one(client,'select payload from public.bluecloud_conversations where owner_id=$1 and conversation_id=$2',[job.owner_id,cid])
            if(conversation)break
          }
        }
        return {...job,lease,task:task.payload,conversation:conversation?.payload??null,blocked}
      })
    },
    async markReportResearch(job) {
      return Boolean((await one(pool,'select bluecloud_scheduler.start_report_research($1,$2) as ok',[job.id,job.lease]))?.ok)
    },
    async prepareReport(job,result) {
      const selected=job.conversation
      const selectedProject=selected?.projectId??job.task.projectId??null
      return Boolean((await one(pool,'select bluecloud_scheduler.prepare_report($1,$2,$3::jsonb,$4,$5,$6::jsonb,$7,$8,$9) as ok',
        [job.id,job.lease,JSON.stringify(result.prepared),result.text,result.plainText,JSON.stringify(result.sources??[]),
         selected?.id??null,selected?.createdAt??null,selectedProject]))?.ok)
    },
    reportDelivery:job=>reportFacts(pool,job),
    async bindReportJob(job,id) {
      return tx(async client=>{
        const facts=await reportFacts(client,job)
        if(!facts?.active||!facts.sourceIntact||facts.job?.id!==id||facts.job.scheduled!==true)return false
        return Boolean((await one(client,'select bluecloud_scheduler.bind_report_job($1,$2,$3) as ok',[job.id,job.lease,id]))?.ok)
      })
    },
    async enqueueReport(job) {
      return tx(async client=>{
        const facts=await reportFacts(client,job)
        if(!facts?.active||!facts.sourceIntact||facts.job)return null
        const payload=job.report_prepared
        if(!payload||payload.conversationId!==Number(job.result_conversation_id))return null
        const queued=await reportJobs.enqueueInTransaction(client,job.owner_id,job.id,payload,
          {conversationId:payload.conversationId,title:payload.report.title,formats:payload.formats,scheduledRunId:job.id})
        if(!queued?.job||queued.status)return null
        const accepted=await one(client,'select bluecloud_scheduler.bind_report_job($1,$2,$3) as ok',[job.id,job.lease,queued.job.id])
        if(!accepted?.ok)throw Error('report export binding changed')
        return queued.job
      })
    },
    async deferReport(job) {
      return Boolean(await one(pool,`update bluecloud_scheduler.runs set lease=null,
        available_at=least(clock_timestamp()+interval '1 minute',report_deadline)
        where id=$1 and lease=$2 and state='running' and available_at>clock_timestamp() and report_phase='export_pending' returning id`,[job.id,job.lease]))
    },
    async retry(job) {
      // No external write tools are allowed in unattended execution.
      // Only transient transport/model failures retry; new owner settings
      // will be checked again before the next lease.
      return Boolean(await one(pool,`update bluecloud_scheduler.runs set state='queued',lease=null,available_at=clock_timestamp()+interval '1 minute'
       where id=$1 and lease=$2 and state='running' and available_at>clock_timestamp() and attempts<2 returning id`,[job.id,job.lease]))
    },
    async finish(job,result) {
      return tx(async client=>{
        const current=await one(client,`select * from bluecloud_scheduler.runs where id=$1 and lease=$2 and state='running' and available_at>clock_timestamp() for update`,[job.id,job.lease])
        if(!current||terminalStates.has(current.state))return false
        // Lock in the same order as each browser CAS function before editing its row.
        await client.query('insert into public.bluecloud_automation_revisions(owner_id) values($1) on conflict do nothing',[job.owner_id])
        await client.query('select revision from public.bluecloud_automation_revisions where owner_id=$1 for update',[job.owner_id])
        const taskRow=await one(client,`select payload,bluecloud_scheduler.is_active(owner_id,payload) as active,
          bluecloud_scheduler.definition(payload)=$3::jsonb and scheduler_armed_at<=$4::timestamptz as same
          from public.bluecloud_automation_tasks where owner_id=$1 and task_id=$2 for update`,[job.owner_id,job.task_id,JSON.stringify(job.definition),job.scheduled_at])
        if(!taskRow)return false
        const task=taskRow.payload
        let code=terminalResultCodes.has(result.code)?result.code:'model_error'
        if(!taskRow.active||!taskRow.same)code='cancelled'
        else if(Buffer.byteLength(JSON.stringify(task))>690*1024)code='storage_limit'
        let conversationId,messageIndex
        const at=Date.now()
        if(current.report_phase==='export_pending'&&code!=='cancelled'){
          // Read again inside the record transaction. Actual file rows and
          // live operation scope, not the scheduler's earlier observation,
          // determine whether a record could honestly claim success.
          const facts=await reportFacts(client,job)
          if(!facts)code='report_export_unknown'
          else if(!facts.active||!facts.sourceIntact)code='cancelled'
          else {
            conversationId=current.result_conversation_id?Number(current.result_conversation_id):undefined
            messageIndex=facts.messageIndex
            if(['completed','report_export_unknown','report_export_partial','report_export_failed'].includes(code)){
              const verified=classifyScheduledReportDelivery({expected:{owner:job.owner_id,runId:job.id,
                conversationId,formats:current.report_prepared.formats},job:facts.job,files:facts.files,
                active:facts.active,sourceIntact:facts.sourceIntact,jobLookupConfirmed:true,storageConfirmed:true})
              if(verified.action==='finish_success')code='completed'
              else if(verified.action==='finish_partial')code='report_export_partial'
              else if(verified.action==='finish_failed')code='report_export_failed'
              else if(code==='completed')code='report_export_unknown'
            }
          }
        } else if(code==='completed') {
          await client.query('insert into public.bluecloud_chat_revisions(owner_id) values($1) on conflict do nothing',[job.owner_id])
          await client.query('select revision from public.bluecloud_chat_revisions where owner_id=$1 for update',[job.owner_id])
          const messages=[{role:'user',text:task.prompt,at,instant:true},{role:'ai',text:result.text,plainText:result.plainText,at,instant:true,bodyDone:true,...(result.sources?.length?{sources:result.sources}:{}),...(result.followUps?.length?{followUps:result.followUps,followUpsReady:true}:{})}]
          if(job.conversation) {
            const row=await one(client,'select payload from public.bluecloud_conversations where owner_id=$1 and conversation_id=$2 for update',[job.owner_id,job.conversation.id])
            // A deleted target must not be resurrected by a delayed worker.
            if(!row || row.payload.archived)code='cancelled'
            else {
              const conv=row.payload
              conversationId=conv.id;messageIndex=conv.messages.length+1
              conv.messages=[...conv.messages,...messages]
              if(Buffer.byteLength(JSON.stringify(conv))>700*1024) {code='storage_limit';conversationId=undefined;messageIndex=undefined}
              else {
                await client.query('update public.bluecloud_conversations set payload=$3,updated_at=now() where owner_id=$1 and conversation_id=$2',[job.owner_id,conv.id,JSON.stringify(conv)])
                await client.query('update public.bluecloud_chat_revisions set revision=revision+1 where owner_id=$1',[job.owner_id])
              }
            }
          } else {
            // Owner/ID allocation is inside the narrow definer function. The
            // worker never scans unrelated conversations or inserts arbitrary IDs.
            const created=await one(client,'select bluecloud_scheduler.create_result_conversation($1,$2,$3::jsonb) as id',[job.id,job.lease,JSON.stringify(messages)])
            if(!created?.id)code='storage_limit'
            else {conversationId=Number(created.id);messageIndex=1}
          }
        }
        const zone=task.timezone?.startsWith('UTC-08:00')?'America/Los_Angeles':task.timezone?.startsWith('UTC+09:00')?'Asia/Tokyo':task.timezone?.startsWith('UTC+00:00')?'UTC':'Asia/Shanghai'
        const time=new Intl.DateTimeFormat('en-GB',{timeZone:zone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(job.scheduled_at))
        const record={id:job.id,time,status:statusOf(code),text:code==='completed'?String(result.plainText||htmlToPlain(result.text)).slice(0,500):code==='unsupported'&&result.reportUnsupported===true?'当前定时任务暂不支持生成可下载的调研报告，本次未执行。':safeResultText[code],...(code!=='cancelled'?{duration:durationText(result.durationMs||0)}:{}),...(conversationId?{conversationId,messageIndex}:{})}
        const previousRecords=task.records??[]
        task.records=[record,...previousRecords]
        if(code!=='cancelled') {
          task.triggered=true
          if(code==='storage_limit')task.status='已暂停'
          const executed=task.records.filter(r=>r.status==='成功'||r.status==='失败').length
          if(task.schedule.cycle==='仅一次'||(task.endConfig?.mode==='重复'&&executed-(task.repeatRunBase??0)>=task.endConfig.repeatTimes))task.status='已结束'
        }
        if(Buffer.byteLength(JSON.stringify(task))>700*1024) {
          // A legacy row could already be full. Preserve every prior record,
          // pause the task, and retain the explicit failure in the ledger.
          task.records=previousRecords
          task.status='已暂停'
          code='storage_limit'
        }
        await client.query('update public.bluecloud_automation_tasks set payload=$3,updated_at=now() where owner_id=$1 and task_id=$2',[job.owner_id,job.task_id,JSON.stringify(task)])
        await client.query('update public.bluecloud_automation_revisions set revision=revision+1 where owner_id=$1',[job.owner_id])
        await client.query(`update bluecloud_scheduler.runs set state=$2,lease=null,finished_at=now(),result_code=$3,definition='{}'::jsonb where id=$1`,[job.id,code==='completed'?'succeeded':code==='cancelled'?'cancelled':'failed',code])
        return true
      })
    },
  }
}
