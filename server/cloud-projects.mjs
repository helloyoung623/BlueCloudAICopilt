import { createClient } from '@supabase/supabase-js'
import { authenticatedChatOwner } from './cloud-conversations.mjs'
import { loadModelSwitch, parseEnvFile } from './env.mjs'

const MAX_BODY_BYTES = 3 * 1024 * 1024
export const MAX_PROJECT_BYTES = 700 * 1024
const isId = n => Number.isSafeInteger(n) && n > 0
const isRevision = n => Number.isSafeInteger(n) && n >= 0
function response(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(data))
}

async function readBody(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
    if (Buffer.byteLength(JSON.stringify(req.body)) > MAX_BODY_BYTES) throw Error("too large");
    return req.body;
  }
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += Buffer.byteLength(chunk)
    if (size > MAX_BODY_BYTES) throw new Error('too large')
    chunks.push(Buffer.from(chunk))
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function validFile(file, depth=0) {
  if (!file || depth > 8 || typeof file.id !== 'string' || typeof file.name !== 'string' || typeof file.owner !== 'string' || !Number.isFinite(file.createdAt) || !Number.isSafeInteger(file.size) || file.size < 0 || !['enabled','disabled'].includes(file.status)) return false
  if (!['url','cloud','meta'].includes(file.kind)) return false
  if (file.kind === 'url' && (typeof file.url !== 'string' || !/^https?:\/\//i.test(file.url))) return false
  if (file.kind === 'cloud' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(file.id)) return false
  if (file.children !== undefined && (!Array.isArray(file.children) || !file.children.every(child => child?.kind !== 'cloud' && validFile(child, depth+1)))) return false
  return !('blob' in file || 'dataUrl' in file || 'inlineDataUrl' in file)
}
export function validProjectChange(body) {
  if (!body || !isRevision(body.revision) || !Array.isArray(body.upserts) || !Array.isArray(body.deletes)) return false
  if (!body.upserts.length && !body.deletes.length) return false
  const ids=new Set()
  for (const p of body.upserts) {
    if (!p || !isId(p.id) || ids.has(p.id) || typeof p.name !== 'string' || !p.name.trim() || typeof p.instruction !== 'string') return false
    if (Buffer.byteLength(JSON.stringify(p)) > MAX_PROJECT_BYTES) return false
    if (p.files && (!Array.isArray(p.files.sources) || !Array.isArray(p.files.artifacts) || ![...p.files.sources,...p.files.artifacts].every(file=>validFile(file)))) return false
    ids.add(p.id)
  }
  for (const id of body.deletes) {
    if (!isId(id) || ids.has(id)) return false
    ids.add(id)
  }
  return true
}

function supabaseStore() {
  const env = parseEnvFile()
  const url = process.env.SUPABASE_URL || env.SUPABASE_URL
  const key = process.env.SUPABASE_SERVER_SECRET_KEY || env.SUPABASE_SERVER_SECRET_KEY
  if (!url || !key || !key.startsWith("sb_secret_")) return null
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(12000) }) },
  })
  return {
    async read(owner, after) {
      const { data, error } = await client.rpc('bluecloud_read_projects', { p_owner: owner, p_after: after })
      if (error) throw new Error('read failed')
      return data
    },
    async write(owner, { revision, upserts, deletes }) {
      for(const project of upserts) {
        const cloudFiles=[...(project.files?.sources??[]),...(project.files?.artifacts??[])].filter(f=>f.kind==='cloud');
        const ids=[...new Set(cloudFiles.map(f=>f.id))];
        for(let i=0;i<ids.length;i+=100) {
          const batch=ids.slice(i,i+100);
          const {data:files,error:fileErr}=await client.from('bluecloud_project_files').select('file_id,size_bytes').eq('owner_id',owner).eq('project_id',project.id).eq('ready',true).in('file_id',batch);
          if(fileErr || files.length!==batch.length || files.some(row=>cloudFiles.some(f=>f.id===row.file_id && f.size!==Number(row.size_bytes)))) throw Error('project file not ready')
        }
      }
      const { data, error } = await client.rpc('bluecloud_write_projects', {
        p_owner: owner, p_revision: revision, p_upserts: upserts, p_deletes: deletes,
      })
      if (error) throw new Error('write failed')
      return data
    },
  }
}

export function createCloudProjectsHandler({ secret = loadModelSwitch().secret, now = Date.now, store = supabaseStore() } = {}) {
  return async (req, res) => {
    const auth = req.headers.authorization
    const owner = authenticatedChatOwner(typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : null, secret, now())
    if (!owner) return response(res, 401, { ok: false, error: '请重新登录 Google 账号' })
    if (!['GET', 'PUT'].includes(req.method)) return response(res, 405, { ok: false, error: 'method not allowed' })
    if (!store) return response(res, 503, { ok: false, error: '云端项目存储尚未配置' })
    try {
      if (req.method === 'GET') {
        const after = Number(new URL(req.url || '/', 'http://localhost').searchParams.get('after') ?? 0)
        if (!isRevision(after)) return response(res, 400, { ok: false, error: 'invalid cursor' })
        return response(res, 200, { ok: true, ...(await store.read(owner, after)) })
      }
      let body
      try { body = await readBody(req) } catch { return response(res, 413, { ok: false, error: '项目数据过大或无效' }) }
      if (!validProjectChange(body)) return response(res, 400, { ok: false, error: '项目数据过大或无效' })
      const revision = await store.write(owner, body)
      if (revision === null) return response(res, 409, { ok: false, error: '其他设备已更新项目数据；未覆盖云端版本' })
      return response(res, 200, { ok: true, revision })
    } catch {
      return response(res, 503, { ok: false, error: '项目数据云端存储暂不可用，请重试' })
    }
  }
}
