import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {issueModelToken} from './model-access.mjs'
import {createCloudGeneratedReportsHandler, validatedReport, MAX_GENERATED_FILE_BYTES, generatedReportStore} from './cloud-generated-reports.mjs'

const now=1_700_000_000_000, secret='report-storage-isolation-test-secret'
const A='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa', B='bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb'
const id='cccccccc-cccc-4ccc-cccc-cccccccccccc'
const token=(owner,scope)=>issueModelToken({secret,now,userId:owner,scope})
const report={id,conversationId:1,runId:2,name:'报告.pdf',format:'pdf',base64:Buffer.from('%PDF-1.7 example').toString('base64')}
function store() {
 const rows=new Map()
 return {
  rows,
  async put(owner,file) {
    const key=owner+'/'+file.id
    if(rows.has(key)) return !rows.get(key).deleted_at && rows.get(key).digest===file.digest
    rows.set(key,file);return true
  },
  async get(owner,id){const row=rows.get(owner+'/'+id);return row?.deleted_at?null:row},
  async remove(owner,id){const row=rows.get(owner+'/'+id);if(!row)return false;row.deleted_at='deleted';return true},
  async list(owner){return {files:[...rows.entries()].filter(([k])=>k.startsWith(owner+"/")).map(([,v])=>({file_id:v.id,name:v.name,deleted_at:v.deleted_at})),next:null}}
 }
}
async function call(handler,method,credential,body,url='/api/generated-reports?id='+id) {
 const req=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[])
 req.method=method;req.url=url;req.headers=credential?{authorization:'Bearer '+credential}:{}
 let status, headers, result
 const res={writeHead(s,h){status=s;headers=h},end(raw){result=raw}}
 await handler(req,res)
 return {status,headers,result}
}

test('Google-only authenticated routes isolate file content and metadata; same id across owners remains isolated',async()=>{
 const data=store()
 const h=createCloudGeneratedReportsHandler({secret,now:()=>now,store:data})
 assert.equal((await call(h,'PUT',token(A,'demo'),report)).status,401)
 assert.equal((await call(h,'PUT',token(A),{...report,owner:B})).status,200)
 assert.equal(data.rows.size,1)
 assert.equal(JSON.parse((await call(h,"GET",token(A),null,"/api/generated-reports")).result).files.length,1)
 assert.equal(JSON.parse((await call(h,"GET",token(B),null,"/api/generated-reports")).result).files.length,0)
 assert.equal((await call(h,'GET',token(B))).status,404)
 const download=await call(h,'GET',token(A))
 assert.equal(download.status,200)
 assert.equal(download.headers['Cache-Control'],'no-store')
 assert.deepEqual(download.result,Buffer.from(report.base64,'base64'))
 assert.equal((await call(h,'GET',token(A)+'tamper')).status,401)
 assert.equal((await call(h,'PUT',token(B),report)).status,200)
 assert.equal(data.rows.size,2)
})
test('immutable id supports idempotent retry; oversized, malicious path, unsupported formats rejected',async()=>{
 const data=store()
 const h=createCloudGeneratedReportsHandler({secret,now:()=>now,store:data})
 assert.equal((await call(h,'PUT',token(A),report)).status,200)
 assert.equal((await call(h,'PUT',token(A),report)).status,200)
 assert.equal(data.rows.size,1)
 assert.equal((await call(h,'PUT',token(A),{...report,base64:Buffer.from('%PDF-different').toString('base64')})).status,409)
 for(const body of [{...report,id:'../other'},{...report,name:'../report.pdf'},{...report,format:'xlsx',name:'a.xlsx'},{...report,base64:'invalid'},{...report,base64:Buffer.from('not pdf').toString('base64')},{...report,conversationId:0},{...report,base64:Buffer.alloc(MAX_GENERATED_FILE_BYTES+1).toString('base64')}]) assert.equal(validatedReport(body),null)
 assert.equal((await call(h,'GET',token(A),null,'/api/generated-reports?id=../foo')).status,400)
})
test('Cloud failure is explicit and does not return successful empty files',async()=>{
 const h=createCloudGeneratedReportsHandler({secret,now:()=>now,store:{async put(){throw Error('down')},async get(){throw Error('down')}}})
 assert.equal((await call(h,'PUT',token(A),report)).status,503)
 assert.equal((await call(h,'GET',token(A))).status,503)
})

test('Explicit report delete is owner-scoped and delayed publication cannot revive tombstone',async()=>{
const h=createCloudGeneratedReportsHandler({secret,now:()=>now,store:store()});
assert.equal((await call(h,'PUT',token(A),report)).status,200);assert.equal((await call(h,'DELETE',token(B))).status,404);assert.equal((await call(h,'GET',token(A))).status,200);
assert.equal((await call(h,'DELETE',token(A))).status,200);assert.equal((await call(h,'GET',token(A))).status,404);assert.equal((await call(h,'PUT',token(A),report)).status,409);
assert.equal((await call(h,'DELETE',token(A))).status,200);assert.equal((await call(h,'PUT',token(B),report)).status,200);
});

test('Queue retry after explicit artifact deletion does not publish deleted file again',async()=>{
 const {runStep}=await import('./agent-job-runner.mjs');
 const data=store(),h=createCloudGeneratedReportsHandler({secret,now:()=>now,store:data});
 assert.equal((await call(h,'PUT',token(A),report)).status,200);
 assert.equal((await call(h,'DELETE',token(A))).status,200);
 let failed=0,published=0;
 const result=await runStep({claim:async()=>({owner_id:A,pending:report}),published:async()=>{published++;return true;},fail:async()=>{failed++;return true;}},data);
 assert.equal(result,'attempt_failed');assert.equal(failed,1);assert.equal(published,0);assert.equal((await call(h,'GET',token(A))).status,404);
});

// In-memory PostgREST-compatible adapter exercising the real store predicates,
// rather than reimplementing rename/put policy in the handler's injected store.
function isolatedReportClient() {
  const rows=new Map(), objects=new Map()
  let uploads=0, beforeUpdate=null
  const client={
    from(table) {
      assert.equal(table,'bluecloud_generated_reports')
      let op='read', value, predicates=[]
      const run=()=>{
        if(op==='upsert') {
          const key=value.owner_id+'/'+value.file_id
          if(!rows.has(key)) rows.set(key,{...value,ready:false,deleted_at:null})
          return {data:null,error:null}
        }
        if(op==='update'&&beforeUpdate) {const hook=beforeUpdate;beforeUpdate=null;const result=hook();if(result&&Object.hasOwn(result,'error'))return result}
        const row=[...rows.values()].find(row=>predicates.every(fn=>fn(row)))
        if(op==='update'&&row) Object.assign(row,value)
        return {data:row?{...row}:null,error:null}
      }
      const query={select(){return query},eq(k,v){predicates.push(row=>row[k]===v);return query},is(k,v){return query.eq(k,v)},
        upsert(v){op='upsert';value=v;return query},update(v){op='update';value=v;return query},
        maybeSingle:async()=>run(),then(resolve,reject){return Promise.resolve(run()).then(resolve,reject)}}
      return query
    },
    storage:{from(bucket){assert.equal(bucket,'bluecloud-generated-reports');return {
      async upload(path,bytes){uploads++;objects.set(path,Buffer.from(bytes));return {error:null}},
      async download(path){return {data:new Blob([objects.get(path)]),error:null}},
      async remove(paths){paths.forEach(path=>objects.delete(path));return {error:null}}
    }}}
  }
  return {client,rows,objects,uploads:()=>uploads,interleaveUpdate:fn=>{beforeUpdate=fn}}
}

test('rename mutates only the ready owned metadata; legitimate publication retry preserves name and bytes',async()=>{
  const mock=isolatedReportClient(), data=generatedReportStore(mock.client)
  const h=createCloudGeneratedReportsHandler({secret,now:()=>now,store:data})
  const key=A+'/'+id, requestKey='dddddddd-dddd-4ddd-addd-dddddddddddd'
  const file=validatedReport(report,{reportRequestKey:requestKey})
  assert.equal(await data.put(A,file),true)
  assert.equal(await data.put(B,file),true)
  const original={...mock.rows.get(key)}
  assert.equal((await call(h,'PATCH',token(A,'demo'),{name:'新报告.pdf'})).status,401)
  assert.equal((await call(h,'PATCH',token(A),{name:'../新报告.pdf'})).status,400)
  assert.equal((await call(h,'PATCH',token(A),{name:'新报告.docx'})).status,400)
  assert.equal((await call(h,'PATCH',token(A),{name:' .pdf'})).status,400)
  assert.equal((await call(h,'PATCH',token(A),{name:'新报告.pdf',owner:B})).status,400)
  const renamed=await call(h,'PATCH',token(A),{name:'新报告.pdf'})
  assert.equal(renamed.status,200);assert.equal(JSON.parse(renamed.result).name,'新报告.pdf')
  assert.deepEqual(mock.rows.get(key),{...original,name:'新报告.pdf'})
  assert.equal(mock.rows.get(B+'/'+id).name,report.name)
  assert.equal(await data.put(A,file),true)
  assert.equal(await data.put(A,{...file,digest:'other'}),false)
  assert.equal(await data.put(A,{...file,runId:33}),false)
  assert.equal(await data.put(A,{...file,reportRequestKey:'eeeeeeee-eeee-4eee-aeee-eeeeeeeeeeee'}),false)
  assert.equal(mock.rows.get(key).name,'新报告.pdf')
  assert.equal(mock.uploads(),2,'rename and idempotent retry do not upload bytes')
  assert.deepEqual((await call(h,'GET',token(A))).result,Buffer.from(report.base64,'base64'))
})

test('rename refuses pending and absent files and cannot win against a tombstone',async()=>{
  const mock=isolatedReportClient(), data=generatedReportStore(mock.client)
  const h=createCloudGeneratedReportsHandler({secret,now:()=>now,store:data})
  const key=A+'/'+id, file=validatedReport(report)
  assert.equal(await data.put(A,file),true)
  assert.equal((await call(h,'PATCH',token(B),{name:'新报告.pdf'})).status,404)
  mock.rows.get(key).ready=false
  assert.equal((await call(h,'PATCH',token(A),{name:'新报告.pdf'})).status,404)
  mock.rows.get(key).ready=true
  mock.interleaveUpdate(()=>Object.assign(mock.rows.get(key),{ready:false,deleted_at:'deleted'}))
  assert.equal((await call(h,'PATCH',token(A),{name:'新报告.pdf'})).status,404)
  assert.equal(mock.rows.get(key).name,report.name)
  assert.equal(await data.put(A,file),false)
  assert.equal((await call(h,'GET',token(A))).status,404)
})

test('scheduled publication marker is internal only; transient ready conflict cannot erase same uploaded object',async()=>{
 const mock=isolatedReportClient(),data=generatedReportStore(mock.client)
 const h=createCloudGeneratedReportsHandler({secret,now:()=>now,store:data})
 const marker='dddddddd-dddd-4ddd-addd-dddddddddddd', key=A+'/'+id
 const marked=validatedReport(report,{reportRequestKey:marker,scheduledRunId:marker})
 assert.equal(validatedReport({...report,scheduledRunId:marker}).scheduledRunId,undefined)
 assert.equal(validatedReport(report,{reportRequestKey:marker,scheduledRunId:id}),null)
 mock.interleaveUpdate(()=>({data:null,error:{code:'55P03'}}))
 await assert.rejects(data.put(A,marked),/metadata finalize failed/)
 assert.equal(mock.rows.get(key).ready,false)
 assert.ok(mock.objects.has(key),'transient conflict must not remove pending bytes')
 assert.equal((await call(h,'PUT',token(A),{...report,scheduledRunId:marker})).status,409)
 assert.equal((await call(h,'GET',token(A))).status,404)
 assert.equal(await data.put(A,marked),true)
 assert.equal(mock.rows.get(key).scheduled_run_id,marker)
 assert.deepEqual((await call(h,'GET',token(A))).result,Buffer.from(report.base64,'base64'))
 const stale={...report,id:'eeeeeeee-eeee-4eee-aeee-eeeeeeeeeeee'}
 mock.interleaveUpdate(()=>({data:null,error:null}))
 assert.equal(await data.put(A,validatedReport(stale,{reportRequestKey:marker,scheduledRunId:marker})),false)
 assert.equal(mock.objects.has(A+'/'+stale.id),false,'permanent guard rejection removes only unpublished object')
 assert.ok(mock.objects.has(key),'other finalized file remains')
})

test('reserved data artifact receipt: exact owner/operation/run/hash/type/expiry, current operation, idempotence and legacy v4 unchanged',async()=>{
 const {renderDataTaskArtifact}=await import('./data-task-contract.mjs')
 const {issueDataTaskFileReceipt}=await import('./data-task-file-receipt.mjs')
 const scope={owner:A,conversationId:5,operationId:'eeeeeeee-eeee-4eee-aeee-eeeeeeeeeeee',runId:8,demo:false}
 const artifact=renderDataTaskArtifact({...scope,result:{text:'合成计算为5'}}).file
 assert.equal(artifact.id[14],'8')
 const receipt=issueDataTaskFileReceipt({file:artifact,scope,question:'测试计算',secret,now})
 const body={...artifact,conversationId:scope.conversationId,runId:scope.runId,dataTaskReceipt:receipt}
 const mock=isolatedReportClient();let fresh=true,time=now
 const handler=createCloudGeneratedReportsHandler({secret,now:()=>time,store:generatedReportStore(mock.client),verifyDataFile:async proof=>{assert.equal(proof.owner,A);assert.equal(proof.operationId,scope.operationId);return fresh}})
 for(const bad of [{...body,dataTaskReceipt:undefined},{...body,dataTaskReceipt:receipt+'tamper'},{...body,runId:9},{...body,conversationId:6},{...body,base64:Buffer.from('wrong').toString('base64')},{...body,name:'other.md'}])assert.equal((await call(handler,'PUT',token(A),bad)).status,409)
 assert.equal((await call(handler,'PUT',token(B),body)).status,409)
 time=now+120_001;assert.equal((await call(handler,'PUT',issueModelToken({secret,now:time,userId:A}),body)).status,409);time=now
 fresh=false;assert.equal((await call(handler,'PUT',token(A),body)).status,409);assert.equal(mock.uploads(),0);assert.equal(mock.rows.size,0)
 fresh=true;assert.equal((await call(handler,'PUT',token(A),body)).status,200);assert.equal((await call(handler,'PUT',token(A),body)).status,200);assert.equal(mock.uploads(),1)
 fresh=false;assert.equal((await call(handler,'PUT',token(A),body)).status,409);assert.equal(mock.rows.get(A+'/'+artifact.id).ready,true);assert.equal(mock.objects.has(A+'/'+artifact.id),true)
 assert.equal((await call(handler,'PUT',token(A),report)).status,200,'legacy v4 unchanged')
});

test('data operation replaced during first upload or final ready transition: no stale ready or bytes, previously ready data retained',async()=>{
 const {renderDataTaskArtifact}=await import('./data-task-contract.mjs')
 const {issueDataTaskFileReceipt}=await import('./data-task-file-receipt.mjs')
 for(const stage of ['upload','finalize']){
   const scope={owner:A,conversationId:5,operationId:'eeeeeeee-eeee-4eee-aeee-eeeeeeeeeeee',runId:8,demo:false}
   const file=renderDataTaskArtifact({...scope,result:{text:'虚构结果'}}).file
   const body={...file,conversationId:scope.conversationId,runId:scope.runId,dataTaskReceipt:issueDataTaskFileReceipt({file,scope,question:'测试',secret,now})}
   const mock=isolatedReportClient();let fresh=true
   if(stage==='finalize')mock.interleaveUpdate(()=>{fresh=false})
   const handler=createCloudGeneratedReportsHandler({secret,now:()=>now,store:generatedReportStore(mock.client),verifyDataFile:async()=>fresh&&(stage!=='upload'||mock.uploads()===0)})
   assert.equal((await call(handler,'PUT',token(A),body)).status,409)
   assert.equal(mock.uploads(),1);assert.equal(mock.objects.has(A+'/'+file.id),false)
   assert.equal(mock.rows.get(A+'/'+file.id).ready,false);assert.ok(mock.rows.get(A+'/'+file.id).deleted_at)
   assert.equal((await call(handler,'GET',token(A),null,'/api/generated-reports?id='+file.id)).status,404)
 }
});
