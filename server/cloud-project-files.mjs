import { PROJECT_STORAGE_MAX_BYTES, materialFileByteLimit } from "../src/app/chat/material-capacity.mjs";
import { createClient } from '@supabase/supabase-js'
import { createHash } from 'node:crypto'
import { authenticatedChatOwner } from './cloud-conversations.mjs'
import { loadModelSwitch, parseEnvFile } from './env.mjs'

const MAX_BYTES = PROJECT_STORAGE_MAX_BYTES
const MAX_BODY = 3_400_000
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const BUCKET = 'bluecloud-project-files'
export function validProjectFile(body) {
  if (!body || typeof body.id !== 'string' || !UUID.test(body.id) || !Number.isSafeInteger(body.projectId) || body.projectId <= 0) return null
  const {id,projectId,base64}=body
  if (typeof base64 !== 'string' || base64.length > Math.ceil(MAX_BYTES/3)*4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return null
  const bytes=Buffer.from(base64,'base64')
  if (!bytes.length || bytes.length > MAX_BYTES || bytes.toString('base64') !== base64) return null
  const mime=typeof body.mime==='string' && /^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/.test(body.mime) && body.mime.length<128 ? body.mime : 'application/octet-stream'
  return {id,projectId,bytes,mime,digest:createHash('sha256').update(bytes).digest('hex')}
}
function json(res,status,body) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})
  res.end(JSON.stringify(body))
}
async function bodyOf(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    if (Buffer.byteLength(JSON.stringify(req.body)) > MAX_BODY) throw Error('too large')
    return req.body
  }
  let n=0; const chunks=[]
  for await(const chunk of req) { n+=Buffer.byteLength(chunk); if(n>MAX_BODY) throw Error('too large');chunks.push(Buffer.from(chunk)) }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}
// 聊天读取必须与该账号云端项目的当前启用条目一致。一般下载保留既有规则。
export function readableProjectFile(project, row, id, scope) {
  const files = project?.files
  if (!files) return false
  const matches = file => file.id === id && file.kind === 'cloud'
  if (!scope) return [...(files.sources ?? []), ...(files.artifacts ?? [])].some(matches)
  if (project.archived || Number(row.project_id) !== scope.projectId || Number(row.size_bytes) > MAX_BYTES) return false
  return files[scope.group]?.some(file => matches(file) && !file.isFolder && file.status === 'enabled' && (scope.preview || Number(row.size_bytes) <= materialFileByteLimit(file.name))) === true
}
function supabaseStore() {
  const env=parseEnvFile()
  const url=process.env.SUPABASE_URL || env.SUPABASE_URL
  const key=process.env.SUPABASE_SERVER_SECRET_KEY || env.SUPABASE_SERVER_SECRET_KEY
  if(!url || !key?.startsWith('sb_secret_')) return null
  const client=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{fetch:(url,init)=>fetch(url,{...init,signal:AbortSignal.timeout(12000)})}})
  const table=()=>client.from('bluecloud_project_files')
  async function row(owner,id) {
    const {data,error}=await table().select('*').eq('owner_id',owner).eq('file_id',id).maybeSingle()
    if(error) throw Error('metadata unavailable')
    return data
  }
  return {
    async put(owner,file) {
      // Require a real cloud project belonging to this account before reserving bytes.
      const {data:project,error:projectErr}=await client.from('bluecloud_projects').select('project_id').eq('owner_id',owner).eq('project_id',file.projectId).maybeSingle()
      if(projectErr) throw Error('project unavailable')
      if(!project) return false
      const record={owner_id:owner,file_id:file.id,project_id:file.projectId,mime:file.mime,sha256:file.digest,size_bytes:file.bytes.length}
      const {error}=await table().upsert(record,{onConflict:'owner_id,file_id',ignoreDuplicates:true})
      if(error) throw Error('reserve failed')
      const old=await row(owner,file.id)
      if(!old || Object.entries(record).some(([k,v])=>String(old[k])!==String(v))) return false
      if(old.ready) return true
      const {error:uploadErr}=await client.storage.from(BUCKET).upload(owner+'/'+file.id,file.bytes,{contentType:'application/octet-stream',upsert:true})
      if(uploadErr) throw Error('upload unavailable')
      const {error:readyErr}=await table().update({ready:true}).eq('owner_id',owner).eq('file_id',file.id).eq('sha256',file.digest)
      if(readyErr) throw Error('finalize failed')
      return true
    },
    async get(owner,id,scope) {
      const old=await row(owner,id)
      if(!old?.ready) return null
      // Deleted source or project must no longer be downloadable using guessed/old file ID.
      const {data:project,error:projectErr}=await client.from('bluecloud_projects').select('payload').eq('owner_id',owner).eq('project_id',old.project_id).maybeSingle()
      if(projectErr) throw Error('project read failed')
      if (!readableProjectFile(project?.payload, old, id, scope)) return null
      const {data,error}=await client.storage.from(BUCKET).download(owner+'/'+id)
      if(error || !data) throw Error('storage unavailable')
      const bytes=Buffer.from(await data.arrayBuffer())
      if(bytes.length!==Number(old.size_bytes) || bytes.length>MAX_BYTES || createHash('sha256').update(bytes).digest('hex')!==old.sha256) throw Error('integrity failed')
      return {bytes,mime:old.mime}
    },
  }
}
export function createCloudProjectFilesHandler({secret=loadModelSwitch().secret,now=Date.now,store=supabaseStore()}={}) {
  return async(req,res)=>{
    const auth=req.headers.authorization
    const owner=authenticatedChatOwner(typeof auth==='string' && auth.startsWith('Bearer ')?auth.slice(7):null,secret,now())
    if(!owner) return json(res,401,{ok:false})
    if(!store) return json(res,503,{ok:false})
    try {
      if(req.method==='GET') {
        const params = new URL(req.url||'/','http://localhost').searchParams
        const id = params.get('id')
        if(!id || !UUID.test(id)) return json(res,400,{ok:false})
        let scope
        if (params.has('projectId') || params.has('group')) {
          const projectId = Number(params.get('projectId')), group = params.get('group')
          if (!Number.isSafeInteger(projectId) || projectId < 1 || !['sources', 'artifacts'].includes(group)) return json(res,400,{ok:false})
          scope = { projectId, group, ...(params.get("preview") === "1" ? {preview:true} : {}) }
        }
        const file=await store.get(owner,id,scope)
        if(!file) return json(res,404,{ok:false})
        res.writeHead(200,{'Content-Type':file.mime,'Content-Length':file.bytes.length,'Content-Disposition':'attachment','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})
        return res.end(file.bytes)
      }
      if(req.method!=='PUT') return json(res,405,{ok:false})
      let body
      try{body=await bodyOf(req)}catch{return json(res,413,{ok:false})}
      const file=validProjectFile(body)
      if(!file) return json(res,400,{ok:false})
      if(!await store.put(owner,file)) return json(res,409,{ok:false})
      return json(res,200,{ok:true})
    } catch { return json(res,503,{ok:false}) }
  }
}
