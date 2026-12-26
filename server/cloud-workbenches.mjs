import { isDeepStrictEqual } from 'node:util'
import { createClient } from '@supabase/supabase-js'
import { authenticatedChatOwner } from './cloud-conversations.mjs'
import { loadModelSwitch, parseEnvFile } from './env.mjs'
const ID=/^artifact-[a-zA-Z0-9-]{1,100}$/
const MAX=700*1024
const int=n=>Number.isSafeInteger(n)&&n>=0
export function validWorkbench(a) {
  return a && typeof a==='object' && ID.test(a.id) && a.schemaVersion===1 && a.visibility==='private' &&
    typeof a.title==='string' && a.title.trim().length>0 && a.title.length<=240 && ['dashboard','app'].includes(a.mode) &&
    typeof a.createdAt==='string' && typeof a.updatedAt==='string' && a.source && int(a.source.conversationId) && a.source.conversationId>0 &&
    (a.source.taskTitle===undefined || (typeof a.source.taskTitle==='string' && a.source.taskTitle.length<=240)) &&
    int(a.currentVersion) && a.currentVersion>0 && Array.isArray(a.versions) && a.versions.length>0 &&
    a.versions.every(v=>v&&int(v.version)&&Array.isArray(v.ops)) && a.versions.some(v=>v.version===a.currentVersion) &&
    !Object.hasOwn(a,'ownerId') && Buffer.byteLength(JSON.stringify(a))<=MAX
}
function json(res,status,data){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data))}
async function body(req){
  if(req.body && typeof req.body==='object' && !Buffer.isBuffer(req.body)){if(Buffer.byteLength(JSON.stringify(req.body))>MAX+1024)throw Error('large');return req.body}
  let length=0;const chunks=[];for await(const chunk of req){length+=Buffer.byteLength(chunk);if(length>MAX+1024)throw Error('large');chunks.push(Buffer.from(chunk))}return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}
function supabaseStore(){
  const env=parseEnvFile(),url=process.env.SUPABASE_URL||env.SUPABASE_URL,key=process.env.SUPABASE_SERVER_SECRET_KEY||env.SUPABASE_SERVER_SECRET_KEY
  if(!url||!key?.startsWith('sb_secret_'))return null
  const client=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{fetch:(url,init)=>fetch(url,{...init,signal:AbortSignal.timeout(12000)})}})
  const table=()=>client.from('bluecloud_workbenches')
  const get=async(owner,id)=>{const {data,error}=await table().select('artifact_id,revision,payload,deleted').eq('owner_id',owner).eq('artifact_id',id).maybeSingle();if(error)throw Error('read failed');return data}
  return {
    get,
    async list(owner,after){let q=table().select('artifact_id,revision,payload,deleted').eq('owner_id',owner).order('artifact_id').limit(3);if(after)q=q.gt('artifact_id',after);const {data,error}=await q;if(error)throw Error('read failed');return {rows:data.slice(0,2),next:data.length>2?data[1].artifact_id:null}},
    async put(owner,artifact,revision){
      if(revision===null){const {data,error}=await table().insert({owner_id:owner,artifact_id:artifact.id,payload:artifact}).select('revision').maybeSingle();if(error){if(error.code==='23505')return null;throw Error('create failed')}return data?.revision??null}
      const {data,error}=await table().update({payload:artifact,revision:revision+1}).eq('owner_id',owner).eq('artifact_id',artifact.id).eq('revision',revision).eq('deleted',false).select('revision').maybeSingle();if(error)throw Error('update failed');return data?.revision??null
    },
    async remove(owner,id){const {data,error}=await table().update({deleted:true,payload:null}).eq('owner_id',owner).eq('artifact_id',id).select('artifact_id').maybeSingle();if(error)throw Error('delete failed');return !!data}
  }
}
export function createCloudWorkbenchesHandler({secret=loadModelSwitch().secret,now=Date.now,store=supabaseStore()}={}){
  return async(req,res)=>{
    const a=req.headers.authorization,owner=authenticatedChatOwner(typeof a==='string'&&a.startsWith('Bearer ')?a.slice(7):null,secret,now());if(!owner)return json(res,401,{ok:false});if(!store)return json(res,503,{ok:false})
    const params=new URL(req.url||'/','http://localhost').searchParams,id=params.get('id'),after=params.get('after');if((id!==null&&!ID.test(id))||(after!==null&&!ID.test(after)))return json(res,400,{ok:false})
    try{
      if(req.method==='GET'){
        if(!id)return json(res,200,{ok:true,...await store.list(owner,after)})
        const row=await store.get(owner,id);return row&&!row.deleted?json(res,200,{ok:true,row}):json(res,row?.deleted?410:404,{ok:false})
      }
      if(req.method==='DELETE')return id&&await store.remove(owner,id)?json(res,200,{ok:true}):json(res,404,{ok:false})
      if(req.method!=='PUT')return json(res,405,{ok:false})
      let b;try{b=await body(req)}catch{return json(res,413,{ok:false})}
      if(!b||!validWorkbench(b.artifact)||!(b.revision===null||int(b.revision)))return json(res,400,{ok:false})
      const old=await store.get(owner,b.artifact.id);if(old?.deleted)return json(res,410,{ok:false})
      if(old && isDeepStrictEqual(old.payload,b.artifact) && (b.revision===null || old.revision===b.revision+1))return json(res,200,{ok:true,revision:old.revision})
      // Source ownership is immutable; the row is independent of task deletion.
      if(old && (old.payload.source.conversationId!==b.artifact.source.conversationId || old.payload.source.taskTitle!==b.artifact.source.taskTitle))return json(res,409,{ok:false})
      const revision=await store.put(owner,b.artifact,b.revision);return revision===null?json(res,409,{ok:false}):json(res,200,{ok:true,revision})
    }catch{return json(res,503,{ok:false})}
  }
}
