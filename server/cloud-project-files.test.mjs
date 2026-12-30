import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {issueModelToken} from './model-access.mjs'
import {createCloudProjectFilesHandler,readableProjectFile,validProjectFile} from './cloud-project-files.mjs'
const now=1700000000000,secret='local-project-file-test-signing-secret'
const A='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',B='bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',id='cccccccc-cccc-4ccc-cccc-cccccccccccc'
const auth=(o,scope)=>issueModelToken({secret,now,userId:o,scope})
const payload={id,projectId:1,base64:Buffer.from('project source file').toString('base64'),mime:'text/plain'}
async function call(handler,method,credential,body,url='/api/project-files?id='+id){
 const req=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]);req.method=method;req.url=url;req.headers=credential?{authorization:'Bearer '+credential}:{}
 let status,result
 await handler(req,{writeHead(s){status=s},end(v){result=v}})
 return {status,result}
}
test('Project files require Google token, separate owners, preserve bytes and support idempotent retry',async()=>{
 const rows=new Map()
 const handler=createCloudProjectFilesHandler({secret,now:()=>now,store:{
 async put(owner,file){if(owner!==A)return false;const k=owner+'/'+file.id; if(rows.has(k))return rows.get(k).digest===file.digest;rows.set(k,file);return true},
 async get(owner,id){return rows.get(owner+'/'+id)}
 }})
 assert.equal((await call(handler,'PUT',auth(A,'demo'),payload)).status,401)
 assert.equal((await call(handler,'PUT',auth(A),payload)).status,200)
 assert.equal((await call(handler,'PUT',auth(A),payload)).status,200)
 assert.equal(rows.size,1)
 assert.deepEqual((await call(handler,'GET',auth(A))).result,Buffer.from(payload.base64,'base64'))
 assert.equal((await call(handler,'GET',auth(B))).status,404)
 assert.equal((await call(handler,'PUT',auth(B),payload)).status,409)
 assert.equal((await call(handler,'PUT',auth(A),{...payload,base64:Buffer.from('different').toString('base64')})).status,409)
})
test('Project files reject invalid ids and over-budget content',()=>{
 assert.equal(validProjectFile({...payload,id:'../a'}),null)
 assert.equal(validProjectFile({...payload,projectId:0}),null)
 assert.equal(validProjectFile({...payload,base64:Buffer.alloc(2_500_001).toString('base64')}),null)
})

test('Scoped preview and expanded chat read retain project and group checks', () => {
  const file = {id, name:'test.pdf', kind: 'cloud', status: 'enabled'}
  const project = {files: {sources: [file], artifacts: []}}
  const row = {project_id: 1, size_bytes: 2_500_000}
  const scope = {projectId: 1, group: 'sources', preview: true}
  assert.equal(readableProjectFile(project, row, id, scope), true)
  assert.equal(readableProjectFile(project, row, id, {...scope, preview: false}), true)
  assert.equal(readableProjectFile(project, {...row, size_bytes: 2_500_001}, id, {...scope, preview: false}), false)
  assert.equal(readableProjectFile({...project,files:{sources:[{...file,name:'file.txt'}]}},row,id,{...scope,preview:false}),false)
  assert.equal(readableProjectFile(project, row, id, {...scope, projectId: 2}), false)
  assert.equal(readableProjectFile(project, row, id, {...scope, group: 'artifacts'}), false)
  assert.equal(readableProjectFile(project, {...row, size_bytes: 2_500_001}, id, scope), false)
  assert.equal(readableProjectFile({...project, archived: true}, row, id, scope), false)
  assert.equal(readableProjectFile(project, row, B, scope), false)
  file.status = 'disabled'
  assert.equal(readableProjectFile(project, row, id, scope), false)
})
