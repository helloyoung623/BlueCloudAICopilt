import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {Readable} from 'node:stream'
import {issueModelToken} from './model-access.mjs'
import {createAgentJobsHandler} from './agent-jobs.mjs'
import {createCloudAutomationHandler} from './cloud-automation.mjs'
import {createAutomationApiRouter} from './automation-api-router.mjs'

const secret='router-test-secret'
const owner=randomUUID(), other=randomUUID(), id=randomUUID(), key=randomUUID()
const token=issueModelToken({secret,userId:owner})
const credentials={authorization:'Bearer '+token,'idempotency-key':key}
const report={conversationId:1,runId:0,title:'test',formats:['md'],sources:[{title:'source',url:'https://example.org'}],
  sections:[{heading:'facts',points:[{text:'point',sources:[1]}]}]}
const job={id,state:'queued'}

test('shared Vercel route preserves original URL, rewritten query/body/method, separate owner checks and status semantics',async()=>{
  const calls=[]
  const automation=createCloudAutomationHandler({secret,store:{
    read(account,after){calls.push(['automation',account,after]);return {revision:0,tasks:[],next:null}}
  }})
  const jobs=createAgentJobsHandler({secret,notify:null,store:{
    get(account,jobId){calls.push(['get',account,jobId]);return account===owner&&jobId===id?job:undefined},
    cancel(account,jobId){calls.push(['cancel',account,jobId]);return account===owner&&jobId===id?{...job,state:'cancelled'}:undefined},
    enqueue(account,requestKey,payload){calls.push(['enqueue',account,requestKey,payload]);return {job}},
  }})
  const handle=createAutomationApiRouter({automation,jobs})
  async function call(url,method='GET',headers=credentials,body,query) {
    const req=Object.assign(Readable.from(body===undefined?[]:[Buffer.from(JSON.stringify(body))]),{url,method,headers,query})
    let status, result
    await handle(req,{writeHead(code){status=code},end(json){result=JSON.parse(json)}})
    return {status,result}
  }
  assert.equal((await call('/api/automation?after=abc','GET',{})).status,401)
  assert.equal((await call('/api/automation?__bluecloud_agent_jobs=1&id='+id,'GET',{})).status,401)
  assert.equal((await call('/api/agent-jobs?id='+id,'GET',{authorization:'Bearer '+issueModelToken({secret,userId:owner,scope:'demo'})})).status,401)
  assert.equal((await call('/api/automation?after=abc')).status,200)
  assert.deepEqual(calls.at(-1),['automation',owner,'abc'])
  assert.equal((await call('/api/agent-jobs?id='+id)).result.job.id,id)
  assert.deepEqual(calls.at(-1),['get',owner,id])
  assert.equal((await call('/api/automation?__bluecloud_agent_jobs=1&id='+id)).result.job.id,id)
  assert.equal((await call('/api/automation','GET',credentials,undefined,{__bluecloud_agent_jobs:'1',id})).result.job.id,id)
  assert.equal((await call('/api/automation?__bluecloud_agent_jobs=1&id='+id,'GET',{authorization:'Bearer '+issueModelToken({secret,userId:other})})).status,404)
  assert.equal((await call('/api/automation?__bluecloud_agent_jobs=1','POST',credentials,report)).status,202)
  assert.equal(calls.at(-1)[0],'enqueue')
  assert.equal(calls.at(-1)[2],key)
  assert.equal(calls.at(-1)[3].conversationId,report.conversationId)
  assert.equal((await call('/api/automation?__bluecloud_agent_jobs=1&id='+id+'&action=cancel','POST')).result.job.state,'cancelled')
  assert.deepEqual(calls.at(-1),['cancel',owner,id])
  assert.equal((await call('/api/automation?__bluecloud_agent_jobs=1&id='+id,'DELETE')).status,405)
  assert.equal((await call('/api/automation','POST')).status,405)
})
