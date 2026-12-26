import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { issueModelToken } from './model-access.mjs'
import { createAgentJobsHandler, reportPayload } from './agent-jobs.mjs'
import { runStep } from './agent-job-runner.mjs'
import { jobPool } from './agent-job-store.mjs'

const secret = 'local-job-tests-only'
const owner = randomUUID()
const key = randomUUID()
const token = issueModelToken({ secret, userId: owner })
const body = {
  conversationId: 1, runId: 0, title: '行业调研', formats: ['md','docx','pdf'],
  sections: [{ heading: '主要发现', points: [{ text: '交付周期缩短', sources: [1] }] }],
  sources: [{ title: '交付记录', url: 'https://example.org/' }],
}

async function call(store, { credential = token, data = body, url = '/', method = 'POST', requestKey = key, notify = null } = {}) {
  const req = Object.assign(Readable.from([JSON.stringify(data)]), {
    headers: { authorization: 'Bearer ' + credential, 'idempotency-key': requestKey }, url, method,
  })
  let status, result
  await createAgentJobsHandler({ secret, store, notify })(req, {
    writeHead(code,headers) { status = code; assert.equal(headers['Cache-Control'],'no-store') },
    end(json) { result = JSON.parse(json) },
  })
  return { status, result }
}

test('job API requires full account, fails closed without persistence, never accepts owner or extra fields', async () => {
  assert.equal(jobPool({ DATABASE_URL: 'unused' }), null)
  assert.equal(jobPool({ AGENT_JOBS: '1' }), null)
  for (const credential of ['bad', issueModelToken({ secret }), issueModelToken({ secret, scope:'demo', userId:owner }),
    issueModelToken({ secret, userId:owner, ttlMs:-1 })]) {
    assert.equal((await call(null,{credential})).status,401)
  }
  assert.equal((await call(null)).status,503)
  let args
  const store = { enqueue(...values) { args = values; return { job:{ id:key } } } }
  assert.equal((await call(store,{data:{ ...body,owner:randomUUID(),token }})).status,202)
  assert.deepEqual(args,[owner,key,reportPayload(body)])
  assert.doesNotMatch(JSON.stringify(args),/token|owner/)
  assert.equal((await call(store,{requestKey:'bad'})).status,400)
  for (const override of [{ formats:['md','md'] }, { title:'a'.repeat(100000) }, { sources:[] },
    { sources:[{ title:'x',url:'javascript:alert(1)' }] }, { sections:[{heading:'x', points:[{text:'x',sources:[2]}]}] }]) {
    assert.equal((await call(store,{data:{...body,...override}})).status,400)
  }
  const failed = await call({ enqueue() { throw Error('secret') } })
  assert.deepEqual(failed,{status:503,result:{ok:false}})
})

test('status, cancellation and retry use authenticated owner and hide foreign jobs', async () => {
  const url = '/?id=' + key
  const missing = (account,id) => { assert.deepEqual([account,id],[owner,key]) }
  const store = { get: missing, retry: missing, cancel: missing }
  assert.equal((await call(store,{url,method:'GET'})).status,404)
  for (const action of ['retry','cancel']) {
    const request = { url: url+'&action='+action }
    assert.equal((await call(store,request)).status,404)
    assert.equal((await call({...store,get:()=>({})},request)).status,409)
    assert.equal((await call({...store,[action]:()=>({})},request)).status,200)
  }
})

test('real MD, DOCX and PDF renderers checkpoint before publication, reusing the same digest on retry', async () => {
  const job = { owner_id:owner, payload:reportPayload(body), files:[], created_at:new Date() }
  const store = {
    claim: () => job,
    checkpoint(_,file) { job.pending = file; return true },
    published() { job.files.push(job.pending.id); job.pending = null; return true },
    fail: () => true,
  }
  const seen = new Map()
  const reports = { put(account,file) {
    assert.equal(account,owner)
    assert.equal(file.format,body.formats[job.files.length])
    if (!seen.has(file.id)) { seen.set(file.id,file.digest); throw Error('lost response') }
    assert.equal(seen.get(file.id),file.digest)
    return true
  } }
  for (const format of body.formats) {
    assert.equal(await runStep(store,reports),'rendered')
    assert.equal(job.pending.format,format)
    assert.equal(await runStep(store,reports),'attempt_failed')
    assert.equal(await runStep(store,reports),'published')
  }
  assert.equal(seen.size,3)
})


test('queue failure returns committed job and explicit pending delivery; same-key retry and owner wake recover', async () => {
  const job = {id:key,state:'queued'}
  let committed = false, calls = 0
  const store = {
    async enqueue(account, requestKey) {
      assert.equal(account,owner); assert.equal(requestKey,key)
      committed=true
      return {job}
    },
    get(account,id) { return account===owner && id===key ? job : undefined },
  }
  const notify = async (account,target) => {
    assert.ok(committed, 'notify must follow commit')
    assert.deepEqual([account,target],[owner,job])
    if (++calls===1) throw Error('response lost')
    return 'accepted'
  }
  assert.deepEqual(await call(store,{notify}),{status:503,result:{ok:false,job,delivery:'pending'}})
  assert.deepEqual(await call(store,{notify}),{status:202,result:{ok:true,job,delivery:'accepted'}})
  const wake={url:'/?id='+key+'&action=wake',notify}
  assert.equal((await call(store,{...wake,credential:issueModelToken({secret,userId:randomUUID()})})).status,404)
  assert.equal(calls,2)
  assert.equal((await call(store,wake)).status,202)
  assert.equal(calls,3)
  assert.equal((await call(store,{...wake,notify:null})).status,405)
})

test('optional official database CA enforces certificate verification without URI SSL overrides',async()=>{
  const url='postgresql://background@localhost/db'
  const legacy=jobPool({AGENT_JOBS:'1',DATABASE_URL:url})
  assert.equal(legacy.options.ssl,undefined)
  await legacy.end()
  const ca='-----BEGIN CERTIFICATE-----\nexample\n-----END CERTIFICATE-----'
  const verified=jobPool({AGENT_JOBS:'1',DATABASE_URL:url,DATABASE_CA_CERT:ca})
  assert.deepEqual(verified.options.ssl,{ca,rejectUnauthorized:true})
  await verified.end()
  for(const option of ['sslmode=disable','sslrootcert=anything','ssl=true','uselibpqcompat=true']){
    assert.throws(()=>jobPool({AGENT_JOBS:'1',DATABASE_URL:url+'?'+option,DATABASE_CA_CERT:ca}),/omit SSL parameters/)
  }
})

test('explicit report tombstone prevents publication and advances the queue without resurrecting the bytes', async () => {
  const job={owner_id:owner,payload:reportPayload(body),files:[],created_at:new Date(),product_context:{conversationId:1},request_key:key};
  let failures=0;
  const store={claim:()=>job,checkpoint(_,file){job.pending=file;return true},published(){job.files.push(job.pending.id);job.pending=null;return true},fail(){failures++;return true}};
  let deleted=false;
  const reports={put(account,file){assert.equal(account,owner);assert.equal(file.reportRequestKey,key);return false},isDeleted(account,id){assert.equal(account,owner);assert.equal(id,job.pending.id);return deleted}};
  assert.equal(await runStep(store,reports),'rendered');
  assert.equal(await runStep(store,reports),'attempt_failed');
  assert.equal(failures,1);
  deleted=true;
  assert.equal(await runStep(store,reports),'published');
  assert.equal(job.files.length,1);
  assert.equal(failures,1);
});
