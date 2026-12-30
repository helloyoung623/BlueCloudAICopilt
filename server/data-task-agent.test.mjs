import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {EventEmitter} from 'node:events'
import {randomUUID,createHash} from 'node:crypto'
import {issueModelToken} from './model-access.mjs'
import {dataTaskLocalEnabled} from './data-task-policy.mjs'
import {selectToolSchemas,executeTool,validToolArgs} from './tools.mjs'
import {parseSseBuffer} from '../src/app/chat/agent-events.ts'

process.env.MODEL_SWITCH_SECRET='local-data-task-agent-synthetic-only'
process.env.MODEL_SWITCH_PASSWORD='483927'
process.env.ZHIPU_API_KEY='offline-data-agent-key'
process.env.ZHIPU_BASE_URL='https://data-agent.test'
process.env.DEEPSEEK_API_KEY=''
process.env.AGENT_APPROVAL_PERSISTENCE='0'
process.env.AGENT_REPORT_JOBS='0'
process.env.AGENT_DATA_TASK_LOCAL='1'
process.env.AGENT_METRICS='0'
process.env.SUPABASE_URL='https://data-agent-history.test'
process.env.SUPABASE_SERVER_SECRET_KEY='sb_secret_synthetic_data_history'
const {handleChat}=await import('./index.mjs')
const owner='123e4567-e89b-42d3-a456-426614174000'
const token=issueModelToken({secret:process.env.MODEL_SWITCH_SECRET,userId:owner})
const body=(question,entries=[],extra={})=>({messages:[{role:'user',content:question}],model:'zhipu',modelToken:token,
  ...(entries.length?{materials:{owner,demo:false,entries}}:{}),...extra})
const csv=(name,text)=>({name,source:'attachment',text})
const call=(code,inputIds=['d1'])=>({id:'data-'+randomUUID(),type:'function',index:0,
  function:{name:'data_compute',arguments:JSON.stringify({code,inputIds})}})
async function run(t,payload,reply,{address='127.0.0.1',cancel=false,saved=null}={}){
  const requests=[],historyReads=[]
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    const parsed=new URL(url)
    if(parsed.hostname==='data-agent-history.test'){
      assert.equal(parsed.pathname,'/rest/v1/bluecloud_conversations')
      assert.equal(parsed.searchParams.get('owner_id'),'eq.'+owner)
      assert.equal(parsed.searchParams.get('conversation_id'),'eq.'+payload.dataTaskExport?.conversationId)
      historyReads.push(parsed.pathname)
      return Response.json(saved?{payload:saved}:null)
    }
    assert.equal(parsed.hostname,'data-agent.test','no external model/source network')
    const request=JSON.parse(init.body);requests.push(request)
    const delta=typeof reply==='function'?reply(request,requests.length):reply
    if(delta instanceof Response)return delta
    return new Response('data: '+JSON.stringify({choices:[{delta,finish_reason:delta.tool_calls?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n')
  })
  const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(payload))]),{headers:{},method:'POST',socket:{remoteAddress:address}})
  const res=new EventEmitter()
  const chunks=[]
  res.writeHead=(status)=>{res.statusCode=status};res.write=chunk=>{chunks.push(String(chunk));if(cancel&&String(chunk).includes('event: tool.call'))setImmediate(()=>res.emit('close'))};res.end=chunk=>{if(chunk)chunks.push(String(chunk))};res.setHeader=()=>{}
  await handleChat(req,res)
  const raw=chunks.join('')
  return {requests,historyReads,events:parseSseBuffer(raw).events,raw,status:res.statusCode}
}
test('自然销售分析真实handleChat→真实WASM工具→宿主表格；原始行/结果/程序不进下一模型或公开工具回执',async t=>{
  const question='用销售表按地区汇总收入，找异常值，生成一份可读汇总'
  const code=`const m={};for(const row of inputs[0].rows){m[row[0]]=(m[row[0]]||0)+Number(row[1])}return {tables:[{headers:['地区','收入'],rows:Object.entries(m)}],text:'异常收入大于100：'+inputs[0].rows.filter(r=>Number(r[1])>100).length+'条'}`
  const result=await run(t,body(question,[csv('机密文件.csv','地区,收入,备注\n区域乙,12,PRIVATE_ROW_MARKER\n区域甲,120,PRIVATE_ROW_MARKER\n区域乙,8,PRIVATE_ROW_MARKER')]),{tool_calls:[call(code)]})
  assert.equal(result.status,200,result.raw)
  assert.equal(result.requests.length,1)
  assert.deepEqual(result.requests[0].tools.map(t=>t.function.name),['data_compute'])
  assert.match(JSON.stringify(result.requests[0].messages),/地区/)
  assert.doesNotMatch(JSON.stringify(result.requests[0]),/PRIVATE_ROW_MARKER|机密文件\.csv|区域乙/)
  const toolCall=result.events.find(e=>e.type==='tool.call')
  assert.ok(toolCall,JSON.stringify(result.events))
  assert.deepEqual(toolCall.data.args,{inputIds:['d1']})
  const receipt=result.events.find(e=>e.type==='tool.result')
  assert.equal(receipt.data.ok,true,JSON.stringify(receipt))
  assert.equal(receipt.data.output.status,'completed')
  assert.doesNotMatch(JSON.stringify(receipt),/PRIVATE_ROW_MARKER|区域乙|120/)
  const end=result.events.find(e=>e.type==='run.end')
  assert.match(end.data.text,/区域乙/)
  assert.match(end.data.text,/>20<|>20<\/span>/)
  assert.match(end.data.text,/异常收入大于100：1条/)
  assert.ok(!result.events.some(e=>e.type==='report.file'))
})
test('自然多表关联去重生成明确 Markdown：授权身份+稳定请求键，真实字节和hash，下一模型不读原行',async t=>{
  const question='把这两份数据按编号去重关联并统计，输出 Markdown 报告'
  const context={owner,demo:false,conversationId:17,projectId:null}
  const operationId=randomUUID()
  const code=`const left=new Map(inputs[0].rows.map(r=>[r[0],Number(r[1])]));const right=new Map(inputs[1].rows.map(r=>[r[0],Number(r[1])]));return {tables:[{headers:['编号','金额'],rows:[...left.keys()].filter(k=>right.has(k)).map(k=>[k,left.get(k)+right.get(k)])}]}`
  const payload=body(question,[csv('甲.csv','编号,金额\nK1,3\nK1,3\nK2,7'),csv('乙.csv','编号,金额\nK1,5\nK3,9')],
    {turnContext:context,dataTaskExport:{conversationId:17,operationId},runId:23})
  const saved={id:17,messages:[{role:'user',operationId,text:question,contextScope:context}]}
  const result=await run(t,payload,{tool_calls:[call(code,['d1','d2'])]},{saved})
  assert.equal(result.historyReads.length,1)
  assert.equal(result.requests.length,1)
  const receipt=result.events.find(e=>e.type==='tool.result')
  assert.equal(receipt?.data.ok,true,result.raw)
  const file=result.events.find(e=>e.type==='report.file')?.data
  assert.ok(file,result.raw)
  assert.equal(file.format,'md')
  const bytes=Buffer.from(file.base64,'base64')
  assert.equal(createHash('sha256').update(bytes).digest('hex'),file.sha256)
  assert.match(bytes.toString(),/\| K1 \| 8 \|/)
  assert.doesNotMatch(bytes.toString(),/K2|K3/)
  assert.doesNotMatch(JSON.stringify(result.requests[0]),/K1|K2|K3/)
  assert.ok(!result.events.some(e=>e.type==='report.file'&&e.data.id!==file.id))
})
test('纯用户本轮数组计算，无项目或文件；真实工具输入[]，仅一次调用',async t=>{
  const result=await run(t,body('请计算数组 [2,4,6,8] 的方差'),{tool_calls:[call('return {text:String([2,4,6,8].reduce((s,x)=>s+(x-5)**2,0)/4)}',[])]})
  assert.equal(result.requests.length,1)
  assert.equal(result.events.find(e=>e.type==='tool.result')?.data.ok,true,result.raw)
  assert.match(result.events.find(e=>e.type==='run.end').data.plainText,/5/)
  assert.ok(!result.events.some(e=>e.type==='report.file'))
})
test('选材越权、伪造工具组合及漏选：拒绝执行或成功声明，不产出文件',async t=>{
  const entries=[csv('数据.csv','列,值\n甲,3\n乙,4')]
  const question='按列分组并分析异常值'
  for(const delta of [{tool_calls:[call('return {text:"伪造结果"}',['d2'])]},
      {tool_calls:[call('return {text:"伪造结果"}',[])]},
      {tool_calls:[call('return {text:"伪造结果"}'),{index:1,id:'other',type:'function',function:{name:'calculate',arguments:'{"expression":"2+2"}'}}]},
      {content:'data_compute {"code":"return {text:1}","inputIds":["d1"]}'}]){
    const result=await run(t,body(question,entries),delta)
    assert.ok(!result.events.some(e=>e.type==='tool.result'&&e.data.ok),result.raw)
    assert.ok(!result.events.some(e=>e.type==='report.file'))
    assert.doesNotMatch(result.events.find(e=>e.type==='run.end')?.data.plainText??'',/伪造结果/)
    t.mock.restoreAll()
  }
  const unauthorized=body(question,entries);unauthorized.materials.owner=randomUUID()
  const result=await run(t,unauthorized,{tool_calls:[call('return {text:"bad"}')]})
  assert.equal(result.status,400)
  assert.equal(result.requests.length,0)
})
test('资源终止、结果格式不合法、缺保存上下文：不虚构文件；默认生产关闭并拒绝独立工具',async t=>{
  for(const code of ['return {text:123}','while(true){}']){
    const result=await run(t,body('请计算数组 [2,4,6] 的方差'),{tool_calls:[call(code,[])]})
    assert.equal(result.requests.length,1)
    assert.equal(result.events.find(e=>e.type==='tool.result')?.data.ok,false,result.raw)
    assert.ok(!result.events.some(e=>e.type==='report.file'))
    t.mock.restoreAll()
  }
  const result=await run(t,body('把这两份数据按编号去重关联并统计，输出 Markdown 报告',
    [csv('a.csv','编号,值\n1,2'),csv('b.csv','编号,值\n1,3')]),{tool_calls:[call('return {text:"结果5"}',['d1','d2'])]})
  assert.equal(result.events.find(e=>e.type==='tool.result')?.data.ok,true,result.raw)
  assert.match(result.events.find(e=>e.type==='run.end').data.plainText,/未提供下载文件/)
  assert.ok(!result.events.some(e=>e.type==='report.file'))
  assert.equal(dataTaskLocalEnabled({AGENT_DATA_TASK_LOCAL:'1',VERCEL_ENV:'production'}),false)
  assert.equal(dataTaskLocalEnabled({AGENT_DATA_TASK_LOCAL:'1',NODE_ENV:'production'}),false)
  assert.ok(!selectToolSchemas({},false).some(t=>t.function.name==='data_compute'))
  assert.equal((await executeTool('data_compute',{code:'return {text:"NO"}',inputIds:[]})).ok,false)
  assert.equal(validToolArgs('data_compute',{code:'return {}',inputIds:[],limits:{timeoutMs:90000}}),false)
})

test('真实入口停止长计算，不渲染或发布任何文件',async t=>{
  const result=await run(t,body('请计算数组 [2,4,6] 的方差'),{tool_calls:[call('while(true){}',[])]},{cancel:true})
  assert.equal(result.requests.length,1)
  assert.ok(result.events.some(e=>e.type==='tool.call'))
  assert.ok(!result.events.some(e=>e.type==='report.file'||e.type==='run.end'||e.type==='answer.start'),result.raw)
})

test('默认关闭及非loopback均不可从请求伪造data_compute；旧成熟CSV统计照常走确定性路线',async t=>{
  const prompt='请计算数组 [2,4,6] 的方差'
  const prior=process.env.AGENT_DATA_TASK_LOCAL
  process.env.AGENT_DATA_TASK_LOCAL='0'
  try{
    const result=await run(t,body(prompt,[],{dataTask:true}),{content:'<p>未进行受限计算。</p>'})
    assert.ok(result.requests.every(b=>!(b.tools??[]).some(t=>t.function.name==='data_compute')))
    assert.ok(!result.events.some(e=>e.type==='tool.call'&&e.data.name==='data_compute'))
  }finally{process.env.AGENT_DATA_TASK_LOCAL=prior;t.mock.restoreAll()}
  const remote=await run(t,body(prompt,[],{dataTask:true}),{content:'<p>未进行受限计算。</p>'},{address:'192.0.2.10'})
  assert.ok(remote.requests.every(b=>!(b.tools??[]).some(t=>t.function.name==='data_compute')))
  assert.ok(!remote.events.some(e=>e.type==='tool.call'&&e.data.name==='data_compute'))
  t.mock.restoreAll()
  const mature=await run(t,body('统计销售额合计',[csv('销售.csv','销售额\n2\n3')]),{content:'不应调用模型'})
  assert.equal(mature.requests.length,0,mature.raw)
  assert.match(mature.events.find(e=>e.type==='run.end').data.plainText,/合计 5/)
})
test('未支持 XLSX 文件交付只如实给出计算正文，不挂伪产物',async t=>{
  const result=await run(t,body('把这两份表按编号去重并统计，输出 XLSX 文件',
    [csv('a.csv','编号,值\n1,2'),csv('b.csv','编号,值\n1,3')]),{tool_calls:[call('return {tables:[{headers:["编号","汇总"],rows:[[1,5]]}]}',['d1','d2'])]})
  assert.equal(result.events.find(e=>e.type==='tool.result')?.data.ok,true,result.raw)
  assert.match(result.events.find(e=>e.type==='run.end').data.plainText,/本轮未生成用户要求的其他文件格式/)
  assert.ok(!result.events.some(e=>e.type==='report.file'))
})
test('Excel自然分析保留可见值和公式缓存限制，未知/隐藏不冒充全量；模型只看结构',async t=>{
  const book={name:'私有客户表.xlsx',source:'project',xlsx:{
    coverage:'visible_cells_only',formulaPolicy:'stored_cache_may_be_stale_no_recalculation',excludedHiddenSheets:1,
    sheets:[{name:'私有Sheet',excludedHidden:{rows:1,columnRanges:0,cells:0},cells:[
      {address:'A1',kind:'text',value:'PRIVATE_COLUMN'},{address:'B2',kind:'number',value:'12',formulaCache:'stored'},
      {address:'B3',kind:'number',value:'18'},{address:'B4',kind:'unknown',formulaCache:'missing'},
    ]}]}}
  const code='const cells=inputs[0].sheets[0].cells;return {text:"可用数值合计："+cells.filter(c=>c.kind==="number").reduce((a,c)=>a+Number(c.value),0)+"；未知值："+cells.filter(c=>c.kind==="unknown").length}'
  const result=await run(t,body('对这份表的可见记录做汇总并说明缺失值',[book]),{tool_calls:[call(code)]})
  assert.equal(result.requests.length,1)
  assert.doesNotMatch(JSON.stringify(result.requests[0]),/PRIVATE_COLUMN|私有Sheet|私有客户表/)
  const receipt=result.events.find(e=>e.type==='tool.result')
  assert.equal(receipt?.data.ok,true,result.raw);assert.equal(receipt?.data.output.partial,true)
  const answer=result.events.find(e=>e.type==='run.end').data.plainText
  assert.match(answer,/可用数值合计：30/);assert.match(answer,/未知值：1/)
  assert.match(answer,/隐藏的表格、行或列未纳入/)
  assert.match(answer,/公式仅采用已保存的缓存值/)
  assert.ok(!result.events.some(e=>e.type==='report.file'))
})
test('全部材料解析失败不调用模型或运行计算；云操作未确认不能开启计算授权',async t=>{
  const result=await run(t,body('请清洗并统计数据',[csv('坏数据.csv','表头1,表头2\n数据')]),{tool_calls:[call('return {text:"伪造"}')]})
  assert.equal(result.requests.length,0,result.raw)
  assert.match(result.events.find(e=>e.type==='run.end').data.plainText,/未执行计算/)
  assert.ok(!result.events.some(e=>e.type==='report.file'))
  assert.ok(!selectToolSchemas({dataTaskMode:true,operationUnconfirmed:true},false).some(t=>t.function.name==='data_compute'))
})

test('数据产物定位符不授予保存：错账号、错操作、已失效、旧reportExport均不发布文件',async t=>{
  const question='把这两份数据按编号去重关联并统计，输出 Markdown 报告'
  const operationId=randomUUID(),context={owner,demo:false,conversationId:17,projectId:null}
  const entries=[csv('a.csv','编号,值\n1,2'),csv('b.csv','编号,值\n1,3')]
  const current={role:'user',operationId,text:question,contextScope:context}
  for(const invalid of [
    {id:17,messages:[{...current,contextScope:{...context,owner:randomUUID()}}]},
    {id:17,messages:[{...current,operationId:randomUUID()}]},
    {id:17,messages:[current,{...current,operationId:randomUUID(),text:'下一次任务'}]},
    {id:17,messages:[current],archived:true},
  ]){
    const result=await run(t,body(question,entries,{dataTaskExport:{conversationId:17,operationId},runId:1}),
      {tool_calls:[call('return {text:"结果5"}',['d1','d2'])]},{saved:invalid})
    assert.equal(result.historyReads.length,1)
    assert.equal(result.events.find(e=>e.type==='tool.result')?.data.ok,true,result.raw)
    assert.ok(!result.events.some(e=>e.type==='report.file'))
    assert.match(result.events.find(e=>e.type==='run.end').data.plainText,/未提供下载文件/)
    t.mock.restoreAll()
  }
  const result=await run(t,body(question,entries,{reportExport:{conversationId:17,key:operationId},runId:1}),
    {tool_calls:[call('return {text:"结果5"}',['d1','d2'])]},{saved:{id:17,messages:[current]}})
  assert.equal(result.historyReads.length,0)
  assert.ok(!result.events.some(e=>e.type==='report.file'))
})

test('租约终态未知时即便真实WASM计算成功也不发布正文或文件；准入不明时不启动worker',async()=>{
  const {bindDataTask}=await import('./data-task-agent.mjs')
  const events=[]
  const ctx={isClosed:()=>false,signal:new AbortController().signal,toolRemainingMs:()=>20000,
    emit:(type,data)=>events.push({type,data}),taskSignal:()=>{}}
  const turn={question:'计算合成数据',production:true,prepared:{ok:true,snapshots:[],metadata:[],limitations:[],unavailableCount:0}}
  const leaseSession={ok:true,ready:async()=>({ok:true}),track:p=>p,finish:async()=>({ok:false,status:'unavailable'})}
  bindDataTask(ctx,turn,{leaseSession})
  const receipt=await ctx.runAuthorizedDataTask({code:'return {text:"PRIVATE_RESULT_123"}',inputIds:[]},{signal:ctx.signal,timeoutMs:1000})
  assert.equal(receipt.ok,true)
  await ctx.finishDataTask(receipt)
  assert.ok(!events.some(e=>e.type==='report.file'))
  assert.doesNotMatch(JSON.stringify(events),/PRIVATE_RESULT_123/)
  assert.match(events.find(e=>e.type==='run.end').data.plainText,/不可用/)
  let executions=0
  const deniedCtx={...ctx}
  bindDataTask(deniedCtx,turn,{leaseSession:{...leaseSession,ready:async()=>({ok:false,status:'unavailable'})},runtime:async()=>{executions++;return {ok:true}}})
  assert.equal((await deniedCtx.runAuthorizedDataTask({code:'return {}',inputIds:[]},{signal:ctx.signal})).ok,false)
  assert.equal(executions,0)
})

test('数据任务模型额度固定一个真实请求，429不自动回退或二次调用',async t=>{
  const result=await run(t,body('请计算数组 [2,4,6] 的方差'),()=>new Response('synthetic limit',{status:429,headers:{'Retry-After':'1'}}))
  assert.equal(result.requests.length,1)
  assert.ok(!result.events.some(e=>e.type==='tool.call'||e.type==='report.file'))
  assert.match(result.events.find(e=>e.type==='run.end').data.plainText,/不可用/)
})

test('persisted same-run stopped marker denies saved-operation proof even if user message remains newest',async()=>{
 const {verifiedDataTaskOperation}=await import('./data-task-operation.mjs')
 const scope={owner,conversationId:17,operationId:randomUUID(),runId:23,demo:false},question='测试计算'
 const user={role:'user',operationId:scope.operationId,text:question,contextScope:{owner,demo:false,conversationId:17,projectId:null}}
 assert.equal(verifiedDataTaskOperation({id:17,messages:[user,{role:'process',runId:22,stopped:true}]},scope,question),true)
 assert.equal(verifiedDataTaskOperation({id:17,messages:[user,{role:'process',runId:23,stopped:true}]},scope,question),false)
 assert.equal(verifiedDataTaskOperation({id:17,messages:[user,{role:'ai',runId:23,stopped:true}]},scope,question),false)
});
