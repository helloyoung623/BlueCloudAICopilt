import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {issueModelToken} from './model-access.mjs'
import {createCloudProjectsHandler,validProjectChange} from './cloud-projects.mjs'
const now=1700000000000,secret='local-projects-test-signing-secret'
const A='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',B='bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb'
const token=(owner,scope)=>issueModelToken({secret,now,userId:owner,scope})
const p=(name='测试项目')=>({id:1,name,instruction:'严格区分账号',description:'description',archived:false,pinned:true,members:[{id:'a',name:'A',role:'管理员',color:'#000'}],files:{sources:[],artifacts:[]}})
function store(){
 const rows=new Map()
 return {async read(owner){return rows.get(owner)??{revision:0,projects:[],next:null}},async write(owner,{revision,upserts,deletes}){
 const old=await this.read(owner)
 if(old.revision!==revision)return null
 const projects=new Map(old.projects.map(p=>[p.id,p]))
 deletes.forEach(id=>projects.delete(id));upserts.forEach(p=>projects.set(p.id,p))
 rows.set(owner,{revision:revision+1,projects:[...projects.values()],next:null});return revision+1
 }}
}
async function call(handler,method,credential,body){
 const req=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]);req.method=method;req.url='/api/projects';req.headers=credential?{authorization:'Bearer '+credential}:{}
 let status,result
 await handler(req,{writeHead(s){status=s},end(v){result=JSON.parse(v)}})
 return {status,result}
}
test('Google projects isolate owners, preserve settings, reject stale updates, and support delete',async()=>{
 const api=createCloudProjectsHandler({secret,now:()=>now,store:store()})
 assert.equal((await call(api,'PUT',token(A,'demo'),{revision:0,upserts:[p()],deletes:[]})).status,401)
 assert.equal((await call(api,'PUT',token(A),{owner:B,revision:0,upserts:[p()],deletes:[]})).status,200)
 assert.deepEqual((await call(api,'GET',token(A))).result.projects,[p()])
 assert.deepEqual((await call(api,'GET',token(B))).result.projects,[])
 assert.equal((await call(api,'PUT',token(A),{revision:1,upserts:[p('改名')],deletes:[]})).status,200)
 assert.equal((await call(api,'PUT',token(A),{revision:1,upserts:[p('旧版本')],deletes:[]})).status,409)
 assert.equal((await call(api,'PUT',token(A),{revision:2,upserts:[],deletes:[1]})).status,200)
 assert.deepEqual((await call(api,'GET',token(A))).result.projects,[])
})
test('Invalid or browser-only file payloads are rejected; cloud and real URL references retain metadata',()=>{
 const file={id:'cccccccc-cccc-4ccc-cccc-cccccccccccc',name:'示例.pdf',owner:'我',createdAt:now,size:100,status:'enabled'}
 const check=(f)=>validProjectChange({revision:0,upserts:[{...p(),files:{sources:[f],artifacts:[]}}],deletes:[]})
 assert.equal(check({...file,kind:'cloud'}),true)
 assert.equal(check({...file,kind:'url',url:'https://example.com/file.pdf'}),true)
 assert.equal(check({...file,kind:'idb'}),false)
 assert.equal(check({...file,kind:'data',dataUrl:'data:text/plain;base64,abc'}),false)
 assert.equal(check({...file,kind:'url',url:'blob:localhost/abc'}),false)
 assert.equal(check({...file,kind:'cloud',blob:{}}),false)
})
