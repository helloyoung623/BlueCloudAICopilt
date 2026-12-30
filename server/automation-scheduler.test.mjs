import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {Readable} from 'node:stream'
import {randomUUID} from 'node:crypto'
process.env.ZHIPU_API_KEY='zhipu-scheduler-test-key-000000000000000'
process.env.ZHIPU_BASE_URL='https://zhipu.test'
process.env.DEEPSEEK_API_KEY='deepseek-scheduler-test-key-000000000000'
process.env.DEEPSEEK_BASE_URL='https://deepseek.test'
process.env.MODEL_SWITCH_PASSWORD='483927'
process.env.MODEL_SWITCH_SECRET='test-secret-for-scheduled-execution-0123456789'
const {executeScheduledTask,createSchedulerHandler,runScheduledTick,scheduledMessages}=await import('./automation-scheduler.mjs')
const {handleChat}=await import('./index.mjs')
const {schedulerPool}=await import('./automation-scheduler-store.mjs')
const {issueModelToken}=await import('./model-access.mjs')
const {authenticatedChatOwner}=await import('./cloud-conversations.mjs')
const owner=randomUUID(), secret=process.env.MODEL_SWITCH_SECRET
const job={id:randomUUID(),owner_id:owner,task:{prompt:'今天是星期几？'}}
const request=async(handler,{method='POST',token,body}={})=>{
 const req=Readable.from([Buffer.from(JSON.stringify(body??{}))]);req.method=method;req.headers=token?{authorization:'Bearer '+token}:{};req.url='/api/automation?scheduler=tick';req.socket={remoteAddress:'127.0.0.1'}
 const res=Object.assign(new EventEmitter(),{status:0,data:'',headers:{},setHeader(k,v){this.headers[k]=v},writeHead(status,headers){this.status=status;Object.assign(this.headers,headers)},write(s){this.data+=s;return true},end(s=''){this.data+=s}})
 await handler(req,res);return res
}
const event=(res,type,payload)=>res.write('event: '+type+'\ndata: '+JSON.stringify(payload)+'\n\n')

test('private cron route authenticates scheduler secret, disabled default, method, no owner body',async()=>{
 let discover=0,claim=0
 const store={discover:async()=>{discover++},claim:async()=>{claim++;return null}}
 const token='a'.repeat(48)
 const enabled=createSchedulerHandler({env:{AUTOMATION_SCHEDULER:'1',AUTOMATION_SCHEDULER_SECRET:token},makeStore:()=>store})
 assert.equal((await request(enabled)).status,401)
 assert.equal((await request(enabled,{token:'x'})).status,401)
 assert.equal((await request(enabled,{token,method:'GET'})).status,405)
 assert.equal(discover,0)
 const ok=await request(enabled,{token,body:{owner_id:randomUUID()}})
 assert.equal(ok.status,200);assert.equal(claim,1)
 assert.equal((await request(createSchedulerHandler({env:{}}),{token})).status,404)
})
test('result classifier requires real final answer; errors, approvals, questions, unsupported file and pending retry never success',async()=>{
 const handle=(events)=>(req,res)=>{res.writeHead(200);for(const [type,d] of events)event(res,type,d);res.end()}
 const finish=['run.end',{text:'<p>真实结果</p>',plainText:'真实结果',sources:[]}]
 assert.equal((await executeScheduledTask(job,{secret,handle:handle([finish])})).code,'completed')
 for(const [events,code] of [
  [[['run.error',{code:'UPSTREAM_TIMEOUT'}],finish],'model_error'],
  [[['run.paused',{}],finish],'approval_required'],
  [[['run.end',{questionRequired:{id:'x'}}],finish],'question_required'],
  [[['tool.result',{ok:false}],finish],'model_error'],
  [[['message.delta',{text:'partial'}]],'model_error'],
 ])assert.equal((await executeScheduledTask(job,{secret,handle:handle(events)})).code,code)
 let calls=0
 const unexpected=()=>{calls++;throw Error('must not call')}
 assert.equal((await executeScheduledTask({...job,task:{prompt:'生成一份 PDF 调研报告'}},{secret,handle:unexpected})).code,'unsupported')
 assert.equal((await executeScheduledTask({...job,task:{prompt:'读取附件',attachments:[{name:'file'}]}},{secret,handle:unexpected})).code,'unsupported')
 assert.equal(calls,0)
 const fake={discover:async()=>{},claim:async()=>job,retry:async()=>true,finish:async()=>{throw Error('unexpected finish')}}
 assert.equal(await runScheduledTick(fake,async()=>({code:'timeout',retryable:true})),true)
 // 正常回放需要真实的提问与回答关联。无来源的存量数据另测，不能推断是普通回答。
 const contextScope={owner,demo:false,conversationId:9,projectId:null}
 const operationId=randomUUID()
 const context=scheduledMessages({...job,conversation:{id:9,messages:[
   {role:'user',text:'上次内容',contextScope,operationId},
   {role:'ai',text:'回复',plainText:'答复',contextScope,replyToOperationId:operationId},
   {role:'process',text:'secret process'}]}})
 assert.deepEqual(context.map(m=>m.content),['上次内容','答复',job.task.prompt])
})
test('actual internal Agent runs using only read-only tools and temporary server-scoped credential; public chat rejects scope',async()=>{
 const previous=globalThis.fetch,originalTimeout=globalThis.setTimeout
 const timerDelays=[]
 globalThis.setTimeout=(callback,ms,...args)=>{
   if(ms>=55_000)timerDelays.push(ms)
   return originalTimeout(callback,ms,...args)
 }
 const calls=[]
 let sawToolResult=false
 globalThis.fetch=async(url,init)=>{
   assert.match(String(url),/^https:\/\/(?:zhipu|deepseek)\.test/)
   const body=JSON.parse(init.body);calls.push(body)
   if(body.stream!==true) {
     const prompt=String(body.messages?.[0]?.content??'')
     const content=prompt.startsWith('你是「意图确认」判定器')?'{"needClarification":false}':'{"questions":[]}'
     return Response.json({choices:[{message:{content},finish_reason:'stop'}]})
   }
   const toolMessage=body.messages?.find(m=>m.role==='tool'&&String(m.content).includes('42'))
   if(!toolMessage&&!sawToolResult) {
     const call={index:0,id:'scheduled-calc',type:'function',function:{name:'calculate',arguments:JSON.stringify({expression:'6*7'})}}
     return new Response('data: '+JSON.stringify({choices:[{delta:{tool_calls:[call]},finish_reason:'tool_calls'}]})+'\n\ndata: [DONE]\n\n')
   }
   if(toolMessage)sawToolResult=true
   return new Response('data: '+JSON.stringify({choices:[{delta:{content:'<p>定时任务实际完成：42</p>'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n')
 }
 try{
   const result=await executeScheduledTask({...job,task:{prompt:'精确计算 6*7'}},{secret})
   assert.equal(result.code,'completed',JSON.stringify(result))
   assert.match(result.plainText,/定时任务实际完成/)
   assert.ok(calls.some(c=>c.stream===true));assert.ok(sawToolResult,'实际执行已有 calculate 工具，不是直接伪造答案')
   assert.ok(timerDelays.some(ms=>ms>96_000&&ms<=98_000),'真实内部 Agent 启用新保护时限：'+JSON.stringify(timerDelays))
   assert.ok(timerDelays.some(ms=>ms>104_000&&ms<=105_000),'真实调度 Capture 启用新的外层保护时限')

   for(const body of calls)if(Array.isArray(body.tools))for(const tool of body.tools)assert.ok(['get_current_time','calculate','get_weather','web_search','read_url','stock_quote'].includes(tool.function.name),tool.function.name)
   const token=issueModelToken({secret,scope:'scheduled',userId:owner})
   assert.equal(authenticatedChatOwner(token,secret),null)
   assert.equal(authenticatedChatOwner(token,secret,Date.now(),'scheduled'),owner)
   const publicCall=await request(handleChat,{body:{messages:[{role:'user',content:'你好'}],modelToken:token,automationRun:true}})
   assert.equal(publicCall.status,403)
 }finally{globalThis.fetch=previous;globalThis.setTimeout=originalTimeout}
})

test('explicit database CA verifies peer and rejects URL parameters which could override it',async()=>{
 const url='postgresql://role:dummy@localhost:5432/local'
 const ca='-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----'
 const pool=schedulerPool({AUTOMATION_SCHEDULER:'1',DATABASE_URL:url,DATABASE_CA_CERT:ca})
 assert.deepEqual(pool.options.ssl,{ca,rejectUnauthorized:true})
 await pool.end()
 const legacy=schedulerPool({AUTOMATION_SCHEDULER:'1',DATABASE_URL:url})
 assert.equal(legacy.options.ssl,undefined)
 await legacy.end()
 assert.throws(()=>schedulerPool({AUTOMATION_SCHEDULER:'1',DATABASE_URL:url+'?sslmode=require',DATABASE_CA_CERT:ca}),/without SSL query/)
})

test('口语定时报告明确未支持，与已执行但未通过验证分别失败',async()=>{
 const {planTurn}=await import('./chat/plan-turn.mjs')
 const {isBroadTodayNewsRequest}=await import('./tools.mjs')
 const input='今天发生了什么大事，分析研究形成报告'
 const messages=[{role:'user',content:input}]
 const options={messages,lastUserMessageIndex:0,rawLastUserText:input}
 const plan=planTurn({...options,body:{}})
 assert.equal(plan.intent.mode,'research')
 assert.equal(plan.reportRound,true)
 assert.deepEqual(plan.reportFormats,['docx'])
 assert.equal(isBroadTodayNewsRequest(input),true)
 assert.equal(isBroadTodayNewsRequest('今天新能源汽车发生了什么大事，分析研究形成报告'),false)
 let calls=0
 const blocked=await executeScheduledTask({...job,task:{prompt:input}},{secret,handle:()=>{calls++;throw Error('unexpected model call')}})
 assert.equal(blocked.code,'unsupported')
 assert.equal(blocked.reportUnsupported,true)
 assert.equal(calls,0)
 assert.equal(blocked.text,undefined)
 const failure=await executeScheduledTask(job,{secret,handle:(req,res)=>{
   res.writeHead(200)
   event(res,'verify.result',{ok:false})
   event(res,'run.end',{text:'<p>未经验证</p>',plainText:'未经验证'})
   res.end()
 }})
 assert.deepEqual(failure.taskOutcome,{status:'partial',reason:'unverified'})
 assert.equal(failure.code,'unverified');assert.equal(failure.retryable,undefined);assert.equal(failure.text,undefined)
})

test('trusted scheduled report lane returns private prepared receipt, never completed, and default disabled is unchanged',async()=>{
 const prompt='今天发生了什么大事，分析研究形成报告'
 const input={...job,task:{prompt}}
 let invoked=0
 const handle=(req,res,ownerId,options)=>{
   invoked++;assert.equal(ownerId,owner)
   assert.equal(typeof options?.prepareReport,'function')
   const report={title:'报告',summary:'依据资料',sections:[{heading:'测试',points:[{text:'依据资料',sources:[1]}]}],uncertain:[],limitations:[],complete:true}
   assert.equal(options.prepareReport({report,sources:[{index:1,title:'source',url:'https://example.test',snippet:'private raw body'}],formats:['docx']}),true)
   res.writeHead(200);event(res,'run.end',{text:'<p>已整理</p>',plainText:'已整理',sources:[]});res.end()
 }
 assert.equal((await executeScheduledTask(input,{secret,handle})).code,'unsupported')
 assert.equal(invoked,0)
 const result=await executeScheduledTask(input,{secret,handle,prepareScheduledReport:true})
 assert.equal(result.code,'prepared_report');assert.equal(result.retryable,false)
 assert.equal(result.prepared.conversationId,undefined)
 assert.equal(result.prepared.sources[0].snippet,undefined)
 assert.equal(invoked,1)
 const unsupported=await executeScheduledTask({...job,task:{prompt:prompt+'并发送邮件'}},{secret,handle,prepareScheduledReport:true})
 assert.equal(unsupported.code,'unsupported');assert.equal(invoked,1)
})


test('领任务、研究开始标记和执行共享105秒预算，剩余不足不调用模型',async()=>{
 let clock=0,retried=0,finished=0,executed=0,marked=0
 const store={
  discover:async()=>{clock+=12_000},claim:async()=>{clock+=9_000;return job},
  retry:async()=>{retried++;return true},finish:async(_job,result)=>{finished++;return result},
 }
 const done=await runScheduledTick(store,async(_job,options)=>{
  executed++
  assert.equal(options.timeoutMs,84_000)
  const adapted=await executeScheduledTask(job,{secret,timeoutMs:options.timeoutMs,handle:(_req,res,_owner,internal)=>{
    assert.ok(internal.scheduledGuardLimitMs<=79_000&&internal.scheduledGuardLimitMs>=78_900)
    assert.ok(internal.scheduledGuardDeadlineMs-Date.now()<=internal.scheduledGuardLimitMs)
    res.writeHead(200);event(res,'run.end',{text:'<p>实际测试结果</p>',plainText:'实际测试结果'});res.end()
  }})
  assert.equal(adapted.code,'completed')
  return adapted
 },{deadlineMs:105_000,now:()=>clock})
 assert.equal(done.code,'completed');assert.equal(executed,1);assert.equal(finished,1);assert.equal(retried,0)

 // Nearly exhausted admission budget: return to the bounded retry path before
 // model execution or report-research fencing.
 clock=89_000
 assert.equal(await runScheduledTick(store,()=>{executed++;throw Error('unexpected execution')},{deadlineMs:124_000,now:()=>clock}),true)
 assert.equal(retried,1);assert.equal(executed,1)

 const reportJob={...job,report_phase:null,task:{prompt:'今天发生了什么大事，分析研究形成Markdown报告'}}
 const reportStore={...store,scheduledReports:true,claim:async()=>reportJob,
  markReportResearch:async()=>{marked++;clock+=24_000;return true}}
 clock=0
 const expired=await runScheduledTick(reportStore,()=>{executed++;throw Error('unexpected report execution')},{deadlineMs:48_000,now:()=>clock})
 assert.equal(expired.code,'timeout');assert.equal(expired.retryable,false)
 assert.equal(marked,1);assert.equal(retried,1,'started report never retries');assert.equal(executed,1)
})


test('受信调度的绝对执行截止时间在冷启动时已经过去，不再发起模型调用',async()=>{
 const {handleScheduledChat}=await import('./index.mjs')
 let fetches=0
 const previous=globalThis.fetch
 globalThis.fetch=async()=>{fetches++;throw Error('must not call')}
 try{
  const result=await executeScheduledTask(job,{secret,handle:(req,res,owner,options)=>
    handleScheduledChat(req,res,owner,{...options,scheduledGuardDeadlineMs:Date.now()-1})})
  assert.equal(result.code,'model_error')
  assert.equal(result.retryable,true)
  assert.equal(fetches,0)
 }finally{globalThis.fetch=previous}
})

test('authenticated research-only sweep never executes scheduled tasks or model; bounded and fail-closed',async()=>{
  const token='a'.repeat(48),env={AUTOMATION_SCHEDULER:'1',AUTOMATION_SCHEDULER_SECRET:token,AGENT_LONG_RESEARCH:'1',
    AGENT_REPORT_JOBS:'1',AGENT_JOBS:'1',AGENT_JOB_QUEUE:'vercel'}
  let called=0
  const handler=createSchedulerHandler({env,makeStore:()=>{throw Error('unexpected scheduled tick')},
    makeResearchStore:()=>({}),sweepResearch:async()=>{called++;return {accepted:1,unresolved:0}}})
  async function sweep(h,authorization=token){
    const req=Object.assign(Readable.from([]),{url:'/api/automation?scheduler=research-sweep',method:'POST',headers:{authorization:'Bearer '+authorization}})
    const res={status:0,data:'',writeHead(s){this.status=s},end(s){this.data=s}}
    await h(req,res);return res
  }
  assert.equal((await sweep(handler,'invalid')).status,401)
  assert.equal(called,0)
  assert.equal((await sweep(handler)).status,200)
  assert.equal(called,1)
  const disabled=createSchedulerHandler({env:{...env,AGENT_LONG_RESEARCH:'0'},makeResearchStore:()=>{throw Error('disabled')}})
  assert.equal((await sweep(disabled)).status,404)
})
