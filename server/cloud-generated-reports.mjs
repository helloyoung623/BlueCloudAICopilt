import {isDataTaskFileId,verifyDataTaskFileReceipt,dataTaskFileCurrent} from './data-task-file-receipt.mjs'
import { createClient } from '@supabase/supabase-js'
import { createHash } from 'node:crypto'
import { authenticatedChatOwner } from './cloud-conversations.mjs'
import { loadModelSwitch, parseEnvFile } from './env.mjs'

export const MAX_GENERATED_FILE_BYTES = 2_500_000
const MAX_JSON_BYTES = 3_400_000
const BUCKET = 'bluecloud-generated-reports'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MIMES = {docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', pdf: 'application/pdf', md: 'text/markdown'}

function validReportName(name, format) {
  return Object.hasOwn(MIMES, format) && typeof name === 'string' && name.endsWith('.' + format) &&
    Boolean(name.slice(0, -(format.length+1)).trim()) && name.length <= 240 && !/[\\/\x00-\x1f\x7f]/.test(name)
}

export function validatedReport(body, { reportRequestKey = null, scheduledRunId = null } = {}) {
  if (scheduledRunId !== null && (typeof scheduledRunId !== 'string' || !UUID.test(scheduledRunId) || scheduledRunId !== reportRequestKey)) return null
  if (reportRequestKey !== null && (typeof reportRequestKey !== 'string' || !UUID.test(reportRequestKey))) return null
  if (!body || typeof body.id !== 'string' || !UUID.test(body.id) || !Number.isSafeInteger(body.conversationId) || body.conversationId <= 0 || !Number.isSafeInteger(body.runId) || body.runId < 0) return null
  const {id, name, format, conversationId, runId, base64} = body
  if (!Object.hasOwn(MIMES, format) || typeof name !== 'string' || !name.endsWith('.' + format) || !name.trim() || name.length > 240 || /[\\/\x00-\x1f\x7f]/.test(name)) return null
  if (typeof base64 !== 'string' || base64.length > Math.ceil(MAX_GENERATED_FILE_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return null
  const bytes = Buffer.from(base64, 'base64')
  if (!bytes.length || bytes.length > MAX_GENERATED_FILE_BYTES || bytes.toString('base64') !== base64) return null
  if (format === 'pdf' && !bytes.subarray(0,5).equals(Buffer.from('%PDF-'))) return null
  if (format === 'docx' && !bytes.subarray(0,4).equals(Buffer.from([80,75,3,4]))) return null
  const digest = createHash('sha256').update(bytes).digest('hex')
  return {id, name, format, conversationId, runId, bytes, digest, mime: MIMES[format], ...(reportRequestKey ? {reportRequestKey} : {}), ...(scheduledRunId ? {scheduledRunId} : {})}
}

function json(res, status, body) {
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})
  res.end(JSON.stringify(body))
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    if (Buffer.byteLength(JSON.stringify(req.body)) > MAX_JSON_BYTES) throw new Error('large')
    return req.body
  }
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += Buffer.byteLength(chunk)
    if (size > MAX_JSON_BYTES) throw new Error('large')
    chunks.push(Buffer.from(chunk))
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function supabaseStore(client) {
  if (!client) {
    const env = parseEnvFile()
    const url = process.env.SUPABASE_URL || env.SUPABASE_URL
    const key = process.env.SUPABASE_SERVER_SECRET_KEY || env.SUPABASE_SERVER_SECRET_KEY
    if (!url || !key?.startsWith('sb_secret_')) return null
    client = createClient(url, key, { auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{fetch:(url,init)=>fetch(url,{...init,signal:AbortSignal.timeout(12000)})} })
  }
  const table = () => client.from('bluecloud_generated_reports')
  const read = async (owner,id) => {
    const {data,error} = await table().select('*').eq('owner_id',owner).eq('file_id',id).maybeSingle()
    if (error) throw Error('metadata read failed')
    return data
  }
  return {
    async put(owner,file,{current}={}) {
      const scoped=typeof current==='function'
      if(scoped&&!await current())return false
      const row = {owner_id:owner,file_id:file.id,conversation_id:file.conversationId,run_id:file.runId,name:file.name,format:file.format,sha256:file.digest,size_bytes:file.bytes.length,...(file.reportRequestKey?{report_request_key:file.reportRequestKey}:{}),...(file.scheduledRunId?{scheduled_run_id:file.scheduledRunId}:{})}
      // Reserve immutable metadata first. A retry can repair a pending upload without overwriting another file.
      const {error} = await table().upsert(row,{onConflict:'owner_id,file_id',ignoreDuplicates:true})
      if (error) throw Error('metadata reserve failed')
      const old = await read(owner,file.id)
      // A published filename is mutable metadata. A retry must still match all
      // immutable fields and cannot change the current name, bytes or source.
      if (!old || old.deleted_at || (old.scheduled_run_id??null)!==(file.scheduledRunId??null) || Object.entries(row).some(([k,v]) => (k !== 'name' || !old.ready) && String(old[k]) !== String(v))) return false
      if (old.ready) return !scoped||await current()
      const object = owner + '/' + file.id
      // Scoped data files are new, immutable and unpublished. Tombstone only a
      // pending reservation before cleanup so another already-ready file is
      // never removed by an old request. A failed verification is no write grant.
      const abandon = async ready => {
        const {data,error}=await table().update({ready:false,deleted_at:new Date().toISOString()})
          .eq('owner_id',owner).eq('file_id',file.id).eq('sha256',file.digest).eq('ready',ready).is('deleted_at',null).select('file_id').maybeSingle()
        if(error)throw Error('data file cleanup metadata failed')
        if(data){const {error:cleanup}=await client.storage.from(BUCKET).remove([object]);if(cleanup)throw Error('data file cleanup failed')}
        return false
      }
      if(scoped&&!await current())return abandon(false)
      const {error: uploadError} = await client.storage.from(BUCKET).upload(object,file.bytes,{contentType:file.mime,upsert:true})
      if (uploadError) throw Error('storage unavailable')
      if(scoped&&!await current())return abandon(false)
      let finalize=table().update({ready:true}).eq('owner_id',owner).eq('file_id',file.id).eq('sha256',file.digest).is('deleted_at',null)
      if(scoped)finalize=finalize.eq('ready',false)
      const {data: finalized,error: updateError} = await finalize.select('file_id').maybeSingle()
      if (updateError) throw Error('metadata finalize failed')
      if(scoped){
        if(!finalized){const same=await read(owner,file.id);return !!same?.ready&&!same.deleted_at&&same.sha256===file.digest&&await current()}
        // This request alone performed pending→ready. Never clean a prior
        // ready artifact on a retry, even if the task is subsequently deleted.
        if(!await current())return abandon(true)
      }
      if (!finalized) {
        const {error:cleanup} = await client.storage.from(BUCKET).remove([object])
        if(file.scheduledRunId&&cleanup)throw Error('scheduled upload cleanup failed')
        return false
      }
      return true
    },
    async list(owner, after) {
      const readList = async includeRequestKey => {
        let query = table().select('file_id,conversation_id,name,format,size_bytes,created_at,deleted_at' +
          (includeRequestKey ? ',report_request_key' : '')).eq('owner_id',owner).or('ready.eq.true,deleted_at.not.is.null').order('file_id').limit(101)
        if (after) query = query.gt('file_id',after)
        return await query
      }
      let {data,error}=await readList(true)
      // Before this optional product migration is applied, preserve existing
      // synchronous files. Never guess a background source on an enabled system.
      if (error?.code === '42703' && process.env.AGENT_REPORT_JOBS !== '1') ({data,error}=await readList(false))
      if (error) throw Error('metadata unavailable')
      const files=data.slice(0,100)
      return {files,next:data.length>100 ? files.at(-1).file_id : null}
    },
    async rename(owner,id,name) {
      const row=await read(owner,id)
      if (!row?.ready || row.deleted_at) return {status:404}
      if (!validReportName(name,row.format)) return {status:400}
      const {data,error}=await table().update({name}).eq('owner_id',owner).eq('file_id',id)
        .eq('format',row.format).eq('ready',true).is('deleted_at',null).select('name').maybeSingle()
      if(error) throw Error('rename metadata failed')
      return data ? {status:200,name:data.name} : {status:404}
    },
    async isDeleted(owner,id) { return Boolean((await read(owner,id))?.deleted_at) },
    async get(owner,id) {
      const row = await read(owner,id)
      if (!row?.ready || row.deleted_at || !Object.hasOwn(MIMES,row.format)) return null
      const {data,error} = await client.storage.from(BUCKET).download(owner + '/' + id)
      if (error || !data) throw Error('storage unavailable')
      const bytes = Buffer.from(await data.arrayBuffer())
      if (bytes.length !== Number(row.size_bytes) || bytes.length > MAX_GENERATED_FILE_BYTES || createHash('sha256').update(bytes).digest('hex') !== row.sha256) throw Error('storage integrity failure')
      return {bytes,mime:MIMES[row.format]}
    },
    async remove(owner,id) {
      const row=await read(owner,id); if(!row)return false
      // Keep tombstone even if cleanup fails or delayed publisher retries.
      const {error}=await table().update({deleted_at:row.deleted_at??new Date().toISOString(),ready:false}).eq('owner_id',owner).eq('file_id',id)
      if(error)throw Error('delete metadata failed')
      const {error:cleanup}=await client.storage.from(BUCKET).remove([owner+'/'+id]);if(cleanup)throw Error('file cleanup failed');return true
    }
  }
}

export function createCloudGeneratedReportsHandler({secret=loadModelSwitch().secret,now=Date.now,store=supabaseStore(),verifyDataFile=dataTaskFileCurrent}={}) {
  return async (req,res) => {
    const auth = req.headers.authorization
    const owner = authenticatedChatOwner(typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : null,secret,now())
    if (!owner) return json(res,401,{ok:false})
    if (!store) return json(res,503,{ok:false})
    try {
      if (req.method === 'GET') {
        const params = new URL(req.url || '/', 'http://localhost').searchParams
        const id=params.get('id')
        if (id === null) {
          const after=params.get('after')
          if (after && !UUID.test(after)) return json(res,400,{ok:false})
          return json(res,200,{ok:true,...await store.list(owner,after)})
        }
        if (!UUID.test(id)) return json(res,400,{ok:false})
        const file = await store.get(owner,id)
        if (!file) return json(res,404,{ok:false})
        res.writeHead(200,{'Content-Type':file.mime,'Content-Length':file.bytes.length,'Content-Disposition':'attachment','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})
        return res.end(file.bytes)
      }
      if (req.method === 'DELETE') {
        const id=new URL(req.url||'/', 'http://localhost').searchParams.get('id');
        if(!id||!UUID.test(id))return json(res,400,{ok:false})
        return await store.remove(owner,id)?json(res,200,{ok:true}):json(res,404,{ok:false})
      }
      if (req.method === 'PATCH') {
        const id=new URL(req.url||'/', 'http://localhost').searchParams.get('id')
        if (!id || !UUID.test(id)) return json(res,400,{ok:false})
        let body
        try { body=await readBody(req) } catch { return json(res,413,{ok:false}) }
        if (!body || Object.keys(body).length!==1 || typeof body.name!=='string' ||
            !Object.keys(MIMES).some(format=>validReportName(body.name,format))) return json(res,400,{ok:false})
        const result=await store.rename(owner,id,body.name)
        return json(res,result.status,result.status===200?{ok:true,name:result.name}:{ok:false})
      }
      if (req.method !== 'PUT') return json(res,405,{ok:false})
      let body
      try { body=await readBody(req) } catch { return json(res,413,{ok:false}) }
      const file=validatedReport(body)
      if (!file) return json(res,400,{ok:false})
      let options
      if(isDataTaskFileId(file.id)||Object.hasOwn(body,'dataTaskReceipt')){
        const proof=verifyDataTaskFileReceipt(body.dataTaskReceipt,owner,file,{secret,now:now()})
        if(!proof)return json(res,409,{ok:false})
        const current=async()=>await verifyDataFile(proof,{now:now()})===true
        if(!await current())return json(res,409,{ok:false})
        options={current}
      }
      if (!await store.put(owner,file,options)) return json(res,409,{ok:false})
      return json(res,200,{ok:true})
    } catch { return json(res,503,{ok:false}) }
  }
}

export { supabaseStore as generatedReportStore }
