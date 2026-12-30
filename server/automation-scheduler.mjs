import { historyTurns, packTurns } from '../src/app/chat/turn-context.mjs'
import { bindTaskAdapter, observeEvent, taskOutcomeOf } from './agent-metrics.mjs'
import { createTaskOutcome } from './task-outcome.mjs'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { issueModelToken, safeEqual } from './model-access.mjs'
import { loadModelSwitch } from './env.mjs'
import { detectReportRequest,resolveReportPlan } from './report-intent.mjs'
import { preparedReportPayload,reportJobProductEnabled } from './report-job-product.mjs'
import { durableResearchEnabled } from './durable-research.mjs'
import { jobPool,jobStore } from './agent-job-store.mjs'
import { createJobNotifier,sweepResearchOutbox } from './agent-job-queue.mjs'
import { recoverScheduledReport } from './scheduled-report-orchestration.mjs'
import { assessWorkbenchRequest } from './workbench-clarify.mjs'
import { schedulerPool,schedulerStore } from './automation-scheduler-store.mjs'
import { SCHEDULED_EXECUTION_DEADLINE_MS,SCHEDULED_CAPTURE_RESERVE_MS,SCHEDULED_MIN_EXECUTE_MS } from './turn-budget.mjs'

// Existing tool execution is real; unattended mode is intentionally restricted
// to read-only tools. Files, interactive workbenches and external side effects
// do not currently have autonomous contracts and must never report fake success.
export function scheduledContext(job) {
  const { task, conversation } = job
  const scope = { owner: job.owner_id, demo: false, projectId: conversation?.projectId ?? null, conversationId: conversation?.id ?? null }
  const ids = [task.targetConversationId, task.sourceConversationId].filter(Number.isSafeInteger)
  const usable = !task.newSessionEachRun && (!ids.length || ids.includes(scope.conversationId))
    && (task.projectId == null || task.projectId === scope.projectId)
  const turns = historyTurns(usable ? conversation?.messages ?? [] : [], scope, true)
  const { messages, summary } = packTurns(turns, String(task.prompt ?? ''))
  return { messages, ...(summary ? { turnContext: { ...scope, summary } } : {}) }
}
export function scheduledMessages(job) {
  return scheduledContext(job).messages
}
// Stronger entry discipline for the new explicit report lane. Historical
// format replies cannot silently turn an unattended task into a report.
export function explicitScheduledReport(job,messages) {
  const text=String(job.task.prompt??'')
  const plan=detectReportRequest(text)
  if(!text.trim()||text.length>20000||job.task.attachments?.length||!plan.wants||!plan.formats?.length||
    plan.formatChoice==='needs-choice'||assessWorkbenchRequest(messages,{explicitWorkbench:false}).mode!=='none')return false
  return !/(?:发送|发给|发出|转发|回复|删除|修改|上传|预订|购买|创建).{0,15}(?:邮件|短信|消息|订单|会议|日历)|(?:删除|修改|上传).{0,15}(?:文件|文档)|\b(?:send|delete|purchase|book|upload)\b.{0,20}\b(?:email|file|message|meeting|ticket)\b/i.test(text)
}
export function unsupportedScheduledTask(job,messages) {
  const text=String(job.task.prompt??'')
  if(!text.trim()||text.length>20000||job.task.attachments?.length)return true
  if(resolveReportPlan(text,messages).wants || resolveReportPlan(text,messages).needsFormatChoice)return true
  if(assessWorkbenchRequest(messages,{explicitWorkbench:false}).mode!=='none')return true
  // A conservative boundary for known unimplemented external action or file
  // generation requests; model is also instructed to acknowledge its limits.
  return /(?:发送|发出|转发|回复|删除|修改|上传|预订|购买|创建).{0,15}(?:邮件|短信|消息|订单|会议|文件|日历)|(?:生成|导出|制作).{0,15}(?:Word|Excel|PDF|PPT|文件|幻灯片)|\b(?:send|delete|purchase|book|upload)\b.{0,20}\b(?:email|file|message|meeting|ticket)\b/i.test(text)
}

class Capture extends EventEmitter {
  headers={}; statusCode=200; headersSent=false; writableEnded=false; buffer=''; answer=null; error=null; task=createTaskOutcome({scheduled:true})
  constructor(){super();this.once('close',()=>this.task.event('close'))}
  setHeader(k,v){this.headers[k]=v}
  writeHead(status,headers={}){this.statusCode=status;Object.assign(this.headers,headers);this.headersSent=true}
  write(chunk){this.buffer+=String(chunk);this.drain();return true}
  end(chunk){if(chunk)this.write(chunk);this.writableEnded=true}
  drain(){
    for(let i;(i=this.buffer.indexOf('\n\n'))>=0;){
      const block=this.buffer.slice(0,i);this.buffer=this.buffer.slice(i+2)
      const lines=block.split('\n')
      const event=lines.find(l=>l.startsWith('event: '))?.slice(7)
      const data=lines.find(l=>l.startsWith('data: '))?.slice(6)
      if(!data)continue
      try {
        const d=JSON.parse(data)
        if(event==='run.error')this.error=d.code??'MODEL_ERROR'
        this.task.event(event,d)
        if(event==='run.end'){
          if(typeof d.plainText==='string'&&d.plainText.trim()&&typeof d.text==='string')this.answer=d
        }
      } catch {this.error='INVALID_EVENT';this.task.event('run.error')}
    }
    if(this.buffer.length>4*1024*1024){this.error='EVENT_LIMIT';this.buffer='';this.emit('close')}
  }
}

// 已经写入或无法确认写入结果时，任何传输错误都不得重放任务。
const unsafeToRetry = outcome => outcome?.status === 'unknown' || outcome?.reason === 'effect_executed'

export async function executeScheduledTask(job,{
  handle=async(req,res,owner,options)=>(await import('./index.mjs')).handleScheduledChat(req,res,owner,options),
  prepareScheduledReport=false,
  secret=loadModelSwitch().secret,
  timeoutMs=SCHEDULED_EXECUTION_DEADLINE_MS,
}={}) {
  const start=Date.now()
  const captureMs=Math.max(1,Math.min(SCHEDULED_EXECUTION_DEADLINE_MS,Number.isFinite(timeoutMs)?timeoutMs:SCHEDULED_EXECUTION_DEADLINE_MS))
  const res=new Capture()
  const currentOutcome=()=>{
    const captured=res.task.finish(res.statusCode)
    const observed=taskOutcomeOf(res)
    if(captured.reason==='unconfirmed_effect'||observed?.reason==='unconfirmed_effect')
      return observed?.reason==='unconfirmed_effect'?observed:captured
    return observed??captured
  }
  const result=(code,detail={})=>{
    const taskOutcome=currentOutcome()
    return {code,durationMs:Date.now()-start,...detail,taskOutcome,
      ...(unsafeToRetry(taskOutcome)?{retryable:false}:{})}
  }
  const context=scheduledContext(job)
  const {messages}=context
  const reportLane=prepareScheduledReport===true&&explicitScheduledReport(job,messages)
  if(!reportLane&&unsupportedScheduledTask(job,messages)){
    res.task.event('task.signal','unsupported')
    const reportPlan=resolveReportPlan(String(job.task.prompt??''),messages)
    return result('unsupported',{...((reportPlan.wants||reportPlan.needsFormatChoice)?{reportUnsupported:true}:{})})
  }
  if(!secret){res.task.event('run.error');return result('model_error')}
  const modelToken=issueModelToken({secret,scope:'scheduled',userId:job.owner_id,ttlMs:120000})
  const runId=Date.now()
  const req=Readable.from([Buffer.from(JSON.stringify({...context,modelToken,automationRun:true,runId}))])
  let prepared=null
  const prepareReport=reportLane?(value)=>{
    if(prepared||value.report?.complete!==true||JSON.stringify(value.formats)!==JSON.stringify(detectReportRequest(job.task.prompt).formats))return false
    const payload=preparedReportPayload({conversationId:1,runId},value)
    if(!payload)return false
    // Real conversation id is bound only by the fenced store prepare transaction.
    const {conversationId:_,...safe}=payload
    prepared=safe;return true
  }:undefined
  req.headers={};req.socket={remoteAddress:'127.0.0.1'};req.method='POST';req.url='/api/chat'
  const unbind=bindTaskAdapter(res,res.task)
  let timedOut=false
  const timer=setTimeout(()=>{
    timedOut=true
    observeEvent(res,'task.signal','timeout')
    res.emit('close')
  },Math.max(1,captureMs-(Date.now()-start)))
  const scheduledGuardDeadlineMs=start+captureMs-SCHEDULED_CAPTURE_RESERVE_MS
  const scheduledGuardLimitMs=Math.max(1,scheduledGuardDeadlineMs-Date.now())
  try {await handle(req,res,job.owner_id,{scheduledGuardLimitMs,scheduledGuardDeadlineMs,...(prepareReport?{prepareReport}:{})})}
  catch {
    res.task.event('run.error')
    if(!timedOut)return result('model_error',{retryable:true})
  }
  finally{clearTimeout(timer);unbind()}
  if(timedOut)return result('timeout',{retryable:true})
  if(res.statusCode===429)return result('quota')
  if(res.statusCode>=400)return result('model_error',{retryable:res.statusCode>=500})
  // 真正的 handler 还知道未上屏的能力/预算信号。独立 SSE 适配器走同一判定。
  const taskOutcome=currentOutcome()
  if(reportLane){
    const blocked={waiting_approval:'approval_required',waiting_input:'question_required',cancelled:'cancelled'}[taskOutcome.status]
    if(blocked)return result(blocked)
    if(res.error||!res.answer||!prepared)return result('unverified',{retryable:false})
    // A normalized report is merely a private preparation receipt. The
    // scheduler may persist/enqueue it; public task success remains false.
    const {text,plainText,sources}=res.answer
    return result('prepared_report',{prepared,text,plainText,sources:Array.isArray(sources)?sources:[],retryable:false})
  }
  const code={waiting_approval:'approval_required',waiting_input:'question_required',
    unsupported:'unsupported',cancelled:'cancelled'}[taskOutcome.status]
  if(code)return result(code)
  // A completed transport is not proof that the requested work was verified.
  if(!res.error&&taskOutcome.status==='partial'&&taskOutcome.reason==='unverified')return result('unverified')
  if(res.error||taskOutcome.status!=='completed'||!res.answer)
    return result('model_error',{retryable:Boolean(res.error)})
  const {text,plainText,sources,followUps}=res.answer
  return result('completed',{text,plainText,sources:Array.isArray(sources)?sources:[],followUps:Array.isArray(followUps)?followUps:[]})
}

export async function runScheduledTick(store,execute=executeScheduledTask,{
  deadlineMs=Date.now()+SCHEDULED_EXECUTION_DEADLINE_MS,now=Date.now,
}={}) {
  await store.discover()
  const job=await store.claim()
  if(!job)return false
  if(job.blocked)return await store.finish(job,{code:job.blocked,durationMs:0})
  if(job.report_phase==='export_pending'){
    if(!store.scheduledReports)return await store.finish(job,{code:'cancelled',durationMs:0})
    return await recoverScheduledReport(store,job)
  }
  if(job.report_research_started===true)return await store.finish(job,{code:'report_preparation_unknown',durationMs:0})
  const reportLane=store.scheduledReports===true&&Object.hasOwn(job,'report_phase')&&explicitScheduledReport(job,scheduledMessages(job))
  // Claim/discover and research admission consume the same function deadline.
  // Avoid starting another expensive model run if database admission itself
  // has taken almost all of this invocation. Before research-start fencing a
  // regular retry is safe; afterwards this attempt is never replayed.
  if(deadlineMs-now()<SCHEDULED_MIN_EXECUTE_MS){
    if(await store.retry(job))return true
    return await store.finish(job,{code:'timeout',durationMs:0,retryable:false})
  }
  if(reportLane&&!await store.markReportResearch(job))return false
  const timeoutMs=deadlineMs-now()
  let result
  if(timeoutMs<SCHEDULED_MIN_EXECUTE_MS)result={code:'timeout',durationMs:0,retryable:!reportLane}
  else try {result=await execute(job,{timeoutMs,...(reportLane?{prepareScheduledReport:true}:{})})}
  catch(error) {result={code:'model_error',retryable:true,durationMs:0,taskOutcome:error?.taskOutcome}}
  if(reportLane){
    if(result.code==='prepared_report'){
      try {if(await store.prepareReport(job,result))return true} catch {}
      return await store.finish(job,{code:'report_preparation_unknown',durationMs:result.durationMs??0})
    }
    // A report's research attempt is never replayed after uncertain failure.
    return await store.finish(job,{...result,retryable:false})
  }
  if(unsafeToRetry(result.taskOutcome))result={...result,retryable:false}
  if(result.retryable&&await store.retry(job))return true
  return await store.finish(job,result)
}

let store,researchStore
function makeResearchOutboxStore(env){
  if(!durableResearchEnabled(env))return null
  if(researchStore)return researchStore
  const pool=jobPool(env)
  if(pool)researchStore=jobStore(pool,{queueDispatch:true})
  return researchStore??null
}
export function createSchedulerHandler({env=process.env,makeStore=()=>{
  if(store)return store
  const pool=schedulerPool(env)
  if(!pool)return null
  const scheduledReports=env.AUTOMATION_REPORTS==='1'&&env.AGENT_JOBS==='1'&&reportJobProductEnabled(env)
  const reports=scheduledReports?jobStore(pool,{queueDispatch:true}):null
  store=schedulerStore(pool,{scheduledReports,reportJobs:reports,notifyReport:reports?createJobNotifier(reports):null});return store
},execute=executeScheduledTask,makeResearchStore=()=>makeResearchOutboxStore(env),sweepResearch=sweepResearchOutbox}={}) {
  const respond=(res,status,payload)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(payload))}
  return async(req,res)=>{
    const deadlineMs=Date.now()+SCHEDULED_EXECUTION_DEADLINE_MS
    if(env.AUTOMATION_SCHEDULER!=='1'||!env.AUTOMATION_SCHEDULER_SECRET||env.AUTOMATION_SCHEDULER_SECRET.length<32)return respond(res,404,{ok:false})
    const supplied=req.headers.authorization
    if(typeof supplied!=='string'||!safeEqual(supplied,'Bearer '+env.AUTOMATION_SCHEDULER_SECRET))return respond(res,401,{ok:false})
    if(req.method!=='POST')return respond(res,405,{ok:false})
    if(new URL(req.url||'/', 'http://localhost').searchParams.get('scheduler')==='research-sweep'){
      if(!durableResearchEnabled(env))return respond(res,404,{ok:false})
      try{
        const current=makeResearchStore()
        if(!current)return respond(res,503,{ok:false})
        const result=await sweepResearch(current)
        return respond(res,result.unresolved?503:200,{ok:!result.unresolved,...result})
      }catch{return respond(res,503,{ok:false})}
    }
    const current=makeStore()
    if(!current)return respond(res,503,{ok:false})
    try {return respond(res,200,{ok:true,worked:await runScheduledTick(current,execute,{deadlineMs})})}
    catch {return respond(res,503,{ok:false})}
  }
}
