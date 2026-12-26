import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {issueModelToken} from './model-access.mjs'
import {createCloudGeneratedReportsHandler, validatedReport, MAX_GENERATED_FILE_BYTES} from './cloud-generated-reports.mjs'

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
