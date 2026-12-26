import { createClient } from '@supabase/supabase-js'
import { decodeModelToken } from './model-access.mjs'
import { loadModelSwitch, parseEnvFile } from './env.mjs'

const MAX_BODY_BYTES = 3 * 1024 * 1024
export const MAX_CONVERSATION_BYTES = 700 * 1024
const isId = n => Number.isSafeInteger(n) && n > 0
const isRevision = n => Number.isSafeInteger(n) && n >= 0
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function authenticatedChatOwner(token, secret, now = Date.now(), scope = null) {
  const checked = decodeModelToken(token, { secret, now })
  if (!checked.ok || checked.scope !== scope) return null
  try {
    const { sub } = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8'))
    return typeof sub === 'string' && uuid.test(sub) ? sub : null
  } catch { return null }
}

function response(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(data))
}

async function readBody(req) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += Buffer.byteLength(chunk)
    if (size > MAX_BODY_BYTES) throw new Error('too large')
    chunks.push(Buffer.from(chunk))
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export function validChatChange(body) {
  if (!body || !isRevision(body.revision) || !Array.isArray(body.upserts) || !Array.isArray(body.deletes)) return false
  if (!body.upserts.length && !body.deletes.length) return false
  const ids = new Set()
  for (const c of body.upserts) {
    if (!c || !isId(c.id) || ids.has(c.id) || typeof c.title !== 'string' || !Array.isArray(c.messages)) return false
    if (Buffer.byteLength(JSON.stringify(c)) > MAX_CONVERSATION_BYTES) return false
    if (!c.messages.every(m => m && ['user', 'ai', 'process', 'result'].includes(m.role) && typeof m.text === 'string')) return false
    ids.add(c.id)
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
      const { data, error } = await client.rpc('bluecloud_read_chat_history', { p_owner: owner, p_after: after })
      if (error) throw new Error('read failed')
      return data
    },
    async write(owner, { revision, upserts, deletes }) {
      const { data, error } = await client.rpc('bluecloud_write_chat_history', {
        p_owner: owner, p_revision: revision, p_upserts: upserts, p_deletes: deletes,
      })
      if (error) throw new Error('write failed')
      return data
    },
  }
}

export function createCloudConversationsHandler({ secret = loadModelSwitch().secret, now = Date.now, store = supabaseStore() } = {}) {
  return async (req, res) => {
    const auth = req.headers.authorization
    const owner = authenticatedChatOwner(typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : null, secret, now())
    if (!owner) return response(res, 401, { ok: false, error: '请重新登录 Google 账号' })
    if (!['GET', 'PUT'].includes(req.method)) return response(res, 405, { ok: false, error: 'method not allowed' })
    if (!store) return response(res, 503, { ok: false, error: '云端聊天存储尚未配置' })
    try {
      if (req.method === 'GET') {
        const after = Number(new URL(req.url || '/', 'http://localhost').searchParams.get('after') ?? 0)
        if (!isRevision(after)) return response(res, 400, { ok: false, error: 'invalid cursor' })
        return response(res, 200, { ok: true, ...(await store.read(owner, after)) })
      }
      let body
      try { body = await readBody(req) } catch { return response(res, 413, { ok: false, error: '聊天数据过大或无效' }) }
      if (!validChatChange(body)) return response(res, 400, { ok: false, error: '聊天数据过大或无效' })
      const revision = await store.write(owner, body)
      if (revision === null) return response(res, 409, { ok: false, error: '其他设备已更新聊天记录；未覆盖云端版本' })
      return response(res, 200, { ok: true, revision })
    } catch {
      return response(res, 503, { ok: false, error: '聊天记录云端存储暂不可用，请重试' })
    }
  }
}
