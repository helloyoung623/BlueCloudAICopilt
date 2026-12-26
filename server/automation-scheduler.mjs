import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { issueModelToken, safeEqual } from './model-access.mjs'
import { loadModelSwitch } from './env.mjs'
import { resolveReportPlan } from './report-intent.mjs'
import { assessWorkbenchRequest } from './workbench-clarify.mjs'
import { schedulerPool,schedulerStore } from './automation-scheduler-store.mjs'

// Existing tool execution is real; unattended mode is intentionally restricted
// to read-only tools. Files, interactive workbenches and external side effects
// do not currently have autonomous contracts and must never report fake success.
const sourceText=message=>typeof message.plainText==='string'?message.plainText:typeof message.text==='string'?message.text:''
export function scheduledMessages(job) {
  const context=(job.conversation?.messages??[]).filter(m=>['user','ai'].includes(m.role)&&!m.hidden&&!m.sendState&&!m.streaming)
    .map(m=>({role:m.role==='ai'?'assistant':'user',content:sourceText(m).slice(0,20000)})).filter(m=>m.content.trim()).slice(-19)
  return [...context,{role:'user',content:String(job.task.prompt??'').slice(0,20000)}]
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
  headers={}; statusCode=200; headersSent=false; writableEnded=false; buffer=''; answer=null; error=null; question=false; paused=false; toolFailures=0; unsupported=false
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
        if(event==='run.paused'||event==='approval.required')this.paused=true
        if(event==='tool.result'&&d.ok===false)this.toolFailures++
        if(event==='report.file'||event==='workbench.spec'||event==='workbench.ready')this.unsupported=true
        if(event==='run.end'){
          if(d.questionRequired)this.question=true
          if(typeof d.plainText==='string'&&d.plainText.trim()&&typeof d.text==='string')this.answer=d
        }
      } catch {this.error='INVALID_EVENT'}
    }
    if(this.buffer.length>4*1024*1024){this.error='EVENT_LIMIT';this.buffer='';this.emit('close')}
  }
}

export async function executeScheduledTask(job,{
  handle=async(req,res,owner)=>(await import('./index.mjs')).handleScheduledChat(req,res,owner),
  secret=loadModelSwitch().secret,
  timeoutMs=75000,
}={}) {
  const start=Date.now()
  const result=(code,detail={})=>({code,durationMs:Date.now()-start,...detail})
  const messages=scheduledMessages(job)
  if(unsupportedScheduledTask(job,messages))return result('unsupported')
  if(!secret)return result('model_error')
  const modelToken=issueModelToken({secret,scope:'scheduled',userId:job.owner_id,ttlMs:120000})
  const req=Readable.from([Buffer.from(JSON.stringify({messages,modelToken,automationRun:true,runId:Date.now()}))])
  req.headers={};req.socket={remoteAddress:'127.0.0.1'};req.method='POST';req.url='/api/chat'
  const res=new Capture()
  let timedOut=false
  const timer=setTimeout(()=>{timedOut=true;res.emit('close')},timeoutMs)
  try {await handle(req,res,job.owner_id)}
  catch {return result('model_error',{retryable:true})}
  finally{clearTimeout(timer)}
  if(timedOut)return result('timeout',{retryable:true})
  if(res.statusCode===429)return result('quota')
  if(res.statusCode>=400)return result('model_error',{retryable:res.statusCode>=500})
  if(res.paused)return result('approval_required')
  if(res.question)return result('question_required')
  if(res.unsupported)return result('unsupported')
  if(res.error||res.toolFailures||!res.answer)return result('model_error',{retryable:Boolean(res.error)})
  const {text,plainText,sources,followUps}=res.answer
  return result('completed',{text,plainText,sources:Array.isArray(sources)?sources:[],followUps:Array.isArray(followUps)?followUps:[]})
}

export async function runScheduledTick(store,execute=executeScheduledTask) {
  await store.discover()
  const job=await store.claim()
  if(!job)return false
  let result
  try {result=job.blocked?{code:job.blocked,durationMs:0}:await execute(job)}
  catch {result={code:'model_error',retryable:true,durationMs:0}}
  if(result.retryable&&await store.retry(job))return true
  return await store.finish(job,result)
}

let store
export function createSchedulerHandler({env=process.env,makeStore=()=>{
  if(store)return store
  const pool=schedulerPool(env)
  if(!pool)return null
  store=schedulerStore(pool);return store
},execute=executeScheduledTask}={}) {
  const respond=(res,status,payload)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(payload))}
  return async(req,res)=>{
    if(env.AUTOMATION_SCHEDULER!=='1'||!env.AUTOMATION_SCHEDULER_SECRET||env.AUTOMATION_SCHEDULER_SECRET.length<32)return respond(res,404,{ok:false})
    const supplied=req.headers.authorization
    if(typeof supplied!=='string'||!safeEqual(supplied,'Bearer '+env.AUTOMATION_SCHEDULER_SECRET))return respond(res,401,{ok:false})
    if(req.method!=='POST')return respond(res,405,{ok:false})
    const current=makeStore()
    if(!current)return respond(res,503,{ok:false})
    try {return respond(res,200,{ok:true,worked:await runScheduledTick(current,execute)})}
    catch {return respond(res,503,{ok:false})}
  }
}
