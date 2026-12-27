import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { authenticatedChatOwner } from './cloud-conversations.mjs'
import { loadModelSwitch, parseEnvFile } from './env.mjs'
import { applyMemoryCommand, createMemoryState, memorySettingsSnapshot } from './memory-contract.mjs'

const personal = owner => ({ mode:'account',subjectId:owner,kind:'personal' })
const MAX_REQUEST = 1024
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
function json(res,status,body){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(body))}
async function readBody(req) {
  if (req.body && typeof req.body==='object' && !Buffer.isBuffer(req.body)) {
    if (Buffer.byteLength(JSON.stringify(req.body)) > MAX_REQUEST) throw Error('invalid')
    return req.body
  }
  const chunks=[];let n=0
  for await (const chunk of req) {n+=Buffer.byteLength(chunk);if(n>MAX_REQUEST)throw Error('invalid');chunks.push(Buffer.from(chunk))}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}
function validBody(body) {
  return body && typeof body==='object' && Object.keys(body).length===3 && Object.hasOwn(body,'command') && Object.hasOwn(body,'confirmationId') && Object.hasOwn(body,'expectedRevision')
    && typeof body.command==='string' && body.command.length<=100 && typeof body.confirmationId==='string' && uuid.test(body.confirmationId)
    && Number.isSafeInteger(body.expectedRevision) && body.expectedRevision>=0
}
export function createMemoryStore({client}={}) {
  if (!client) {
    const env=parseEnvFile(),url=process.env.SUPABASE_URL||env.SUPABASE_URL,key=process.env.SUPABASE_SERVER_SECRET_KEY||env.SUPABASE_SERVER_SECRET_KEY
    if (!url || !key || !key.startsWith('sb_secret_')) return null
    client=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{fetch:(url,init)=>fetch(url,{...init,signal:AbortSignal.timeout(3000)})}})
  }
  return {
    async readConversation(owner,conversationId) {
      const {data,error}=await client.from('bluecloud_conversations').select('payload').eq('owner_id',owner).eq('conversation_id',conversationId).maybeSingle()
      if(error)throw Error('memory conversation read failed')
      return data?.payload??null
    },
    async read(owner) {
      const {data,error}=await client.from('bluecloud_personal_memory').select('revision,payload').eq('owner_id',owner).maybeSingle()
      if(error)throw Error('memory read failed')
      if(!data)return null
      if(data.revision!==data.payload?.revision)throw Error('invalid memory revision')
      return data.payload
    },
    async write(owner,expectedRevision,state) {
      if(expectedRevision===0){
        const {error}=await client.from('bluecloud_personal_memory').insert({owner_id:owner,revision:state.revision,payload:state})
        if(error?.code==='23505')return false
        if(error)throw Error('memory insert failed')
        return true
      }
      const {data,error}=await client.from('bluecloud_personal_memory').update({revision:state.revision,payload:state}).eq('owner_id',owner).eq('revision',expectedRevision).select('revision').maybeSingle()
      if(error)throw Error('memory update failed')
      return data?.revision===state.revision
    },
  }
}
export function createCloudMemoryHandler({enabled=process.env.PERSONAL_MEMORY==='1',secret=loadModelSwitch().secret,now=Date.now,store=enabled?createMemoryStore():null,newId=randomUUID}={}){
  return async(req,res)=>{
    const auth=req.headers.authorization, owner=authenticatedChatOwner(typeof auth==='string'&&auth.startsWith('Bearer ')?auth.slice(7):null,secret,now())?.toLowerCase()
    if(!owner)return json(res,401,{ok:false,code:'AUTH_REQUIRED'})
    if(!['GET','PUT'].includes(req.method))return json(res,405,{ok:false,code:'METHOD_NOT_ALLOWED'})
    if(!enabled||!store)return json(res,503,{ok:false,code:'MEMORY_UNAVAILABLE'})
    const scope=personal(owner)
    try{
      // No GET creates a row; opt-in comes from an explicit action.
      const state=(await store.read(owner))??createMemoryState(scope).state
      const snapshot=memorySettingsSnapshot(state,scope)
      if(!snapshot)return json(res,503,{ok:false,code:'MEMORY_UNAVAILABLE'})
      if(req.method==='GET')return json(res,200,{ok:true,...snapshot})
      let body;try{body=await readBody(req)}catch{return json(res,400,{ok:false,code:'INVALID_ACTION'})}
      if(!validBody(body))return json(res,400,{ok:false,code:'INVALID_ACTION'})
      const result=applyMemoryCommand(state,scope,{...body,newId:newId()})
      if(!result.ok)return json(res,result.code==='REVISION_CONFLICT'?409:400,{ok:false,code:result.code})
      if(!await store.write(owner,state.revision,result.state))return json(res,409,{ok:false,code:'REVISION_CONFLICT'})
      return json(res,200,{ok:true,...memorySettingsSnapshot(result.state,scope)})
    }catch{return json(res,503,{ok:false,code:'MEMORY_UNAVAILABLE'})}
  }
}
