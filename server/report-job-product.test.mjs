import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { issueModelToken } from './model-access.mjs'
import { createAgentJobsHandler } from './agent-jobs.mjs'
import { reportExportContext, reportJobProductEnabled, preparedReportPayload, enqueuePreparedReport, findExistingPreparedReport } from './report-job-product.mjs'
import { renderReportFile } from './report-file.mjs'
import { jobStore } from './agent-job-store.mjs'

const secret='product-tests'
const owner=randomUUID(), foreign=randomUUID(), key=randomUUID()
const token=issueModelToken({secret,userId:owner})
const ctx={owner,key,conversationId:9,runId:1}
const prepared={
  report:{title:'报告',summary:'同一份摘要',sections:[{heading:'交付',points:[{text:'按期完成',sources:[1]}]}],
    uncertain:['未核实'],limitations:['范围有限'],complete:true},
  sources:[{index:1,title:'引用资料',url:'https://example.org',body:'不要储存这份原文'}],
  formats:['md','docx','pdf'],
}

test('report product is explicitly opt-in and strictly uses signed full-account identity',()=>{
  const enabled={AGENT_JOBS:'1',AGENT_JOB_QUEUE:'vercel',AGENT_REPORT_JOBS:'1'}
  assert.equal(reportJobProductEnabled({}),false)
  assert.equal(reportJobProductEnabled({...enabled,AGENT_REPORT_JOBS:'0'}),false)
  assert.equal(reportJobProductEnabled(enabled),true)
  const body={modelToken:token,runId:ctx.runId,reportExport:{conversationId:ctx.conversationId,key,owner:foreign}}
  assert.equal(reportExportContext(body,{enabled:false,secret}),null)
  assert.deepEqual(reportExportContext(body,{enabled:true,secret}),ctx)
  for(const modelToken of ['bad',issueModelToken({secret,userId:owner,scope:'demo'}),issueModelToken({secret})]){
    assert.equal(reportExportContext({...body,modelToken},{enabled:true,secret}),null)
  }
})

test('prepared payload preserves exact rendered report content while omitting source bodies and credentials',async()=>{
  const payload=preparedReportPayload(ctx,prepared)
  assert.deepEqual(payload.report,prepared.report)
  assert.deepEqual(payload.sources,[{index:1,title:'引用资料',url:'https://example.org',body:true}])
  assert.doesNotMatch(JSON.stringify(payload),/不要储存这份原文|modelToken|token/)
  const generatedAt=new Date('2026-12-26T00:00:00Z')
  const sync=await renderReportFile(prepared.report,{sources:prepared.sources,format:'md',generatedAt})
  const background=await renderReportFile(payload.report,{sources:payload.sources,format:'md',generatedAt})
  assert.deepEqual(background.bytes,sync.bytes)
  assert.match(background.bytes.toString(),/同一份摘要/)
  assert.match(background.bytes.toString(),/未核实/)
  assert.match(background.bytes.toString(),/范围有限/)
})

test('queue notification follows durable commit and uncertain outcome never creates synchronous fallback',async()=>{
  const id=randomUUID();let count=0
  const store={async enqueue(account,requestKey,payload,metadata){
    assert.equal(account,owner);assert.equal(requestKey,key)
    assert.deepEqual(metadata,{conversationId:9,title:'报告',formats:prepared.formats})
    assert.deepEqual(payload,preparedReportPayload(ctx,prepared))
    count++;return {job:{id,state:'queued'}}
  }}
  const pending=await enqueuePreparedReport(ctx,prepared,{store,notify:async()=>{assert.equal(count,1);throw Error('lost ack')}})
  assert.deepEqual(pending,{accepted:true,jobId:id,delivery:'pending'})
  const accepted=await enqueuePreparedReport(ctx,prepared,{store,notify:async()=> 'accepted'})
  assert.deepEqual(accepted,{accepted:true,jobId:id,delivery:'accepted'})
  assert.deepEqual(await enqueuePreparedReport(ctx,prepared,{store:{enqueue(){throw Error('unknown commit')}},notify:async()=>{throw Error('no')}}),{accepted:false,uncertain:true})
  assert.deepEqual(await enqueuePreparedReport(ctx,prepared,{store:{enqueue:()=>({status:429})},notify:async()=>{throw Error('no')}}),{accepted:false})
})

test('retry lookup binds the stable user send key and conversation to the same owner',async()=>{
  const store={findProductByKey(account,requestKey,conversationId){
    assert.equal(account,owner);assert.equal(requestKey,key);assert.equal(conversationId,9);return {id:key,state:'queued'}
  }}
  assert.deepEqual(await findExistingPreparedReport(ctx,store),{id:key,state:'queued'})
  assert.equal(await findExistingPreparedReport(null,store),null)
})

test('account-scoped product list is closed by default and exposes only requested owner conversation',async()=>{
  async function call(credential,opts,conversation='9'){
    const req=Object.assign(Readable.from([]),{url:'/?conversationId='+conversation,method:'GET',headers:{authorization:'Bearer '+credential}})
    let status,body
    await createAgentJobsHandler({secret,notify:null,...opts})(req,{writeHead(code){status=code},end(raw){body=JSON.parse(raw)}})
    return {status,body}
  }
  const store={listProduct(account,conversation){assert.equal(conversation,9);return account===owner?[{id:key,state:'running'}]:[]}}
  assert.deepEqual(await call(token,{store:null,productEnabled:false}),{status:200,body:{ok:true,enabled:false,jobs:[]}})
  assert.equal((await call('bad',{store,productEnabled:true})).status,401)
  assert.equal((await call(token,{store,productEnabled:true},'-1')).status,400)
  assert.deepEqual((await call(token,{store,productEnabled:true})).body.jobs,[{id:key,state:'running'}])
  assert.deepEqual((await call(issueModelToken({secret,userId:foreign}),{store,productEnabled:true})).body.jobs,[])
})

test('报告结果清单只派生已处理格式，不返回删除文件 ID 或改变原全删过滤', async () => {
  const formats = ['md','docx','pdf']
  const ready = { file_id: randomUUID(), name: '保留.md', format: 'md', size_bytes: 128 }
  const rows = [
    { state:'failed', formats, completed_count:2, files:[ready] },
    { state:'succeeded', formats, completed_count:3, files:[] },
    { state:'running', formats, completed_count:1, files:[] },
    { state:'failed', formats, files:[] },
    { state:'failed', formats, completed_count:99, files:[] },
  ]
  const store = jobStore({ query(sql,args) {
    assert.match(sql,/jsonb_array_length\(r.files\) end as completed_count/)
    assert.match(sql,/f.owner_id=r.owner_id and f.ready=true/)
    assert.deepEqual(args,[owner,'9'])
    return { rows }
  } })
  const actual = await store.listProduct(owner,9)
  assert.equal(actual.length,4)
  assert.deepEqual(actual[0].completed_formats,['md','docx'])
  assert.deepEqual(actual[0].files,[ready])
  assert.deepEqual(actual[1].completed_formats,['md'])
  assert.equal(actual[2].completed_formats,undefined)
  assert.equal(actual[3].completed_formats,undefined)
  assert.ok(actual.every(row=>!('completed_count' in row)))
})
