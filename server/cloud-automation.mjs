import { createClient } from '@supabase/supabase-js'
import { authenticatedChatOwner } from './cloud-conversations.mjs'
import { loadModelSwitch, parseEnvFile } from './env.mjs'

const MAX_BODY_BYTES = 3 * 1024 * 1024
export const MAX_AUTOMATION_BYTES = 700 * 1024
const isId = id => typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id)
const isRevision = n => Number.isSafeInteger(n) && n >= 0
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

export function validAutomationChange(body) {
  if (!body || !isRevision(body.revision) || !Array.isArray(body.upserts) || !Array.isArray(body.deletes)) return false
  if (!body.upserts.length && !body.deletes.length) return false
  const ids = new Set()
  for (const c of body.upserts) {
    if (!c || !isId(c.id) || ids.has(c.id) || typeof c.title !== 'string' || typeof c.prompt !== 'string' || typeof c.description !== 'string' || typeof c.cycle !== 'string' || typeof c.icon !== 'string' || !['已启用','已暂停','已结束'].includes(c.status) || !c.schedule || typeof c.schedule.cycle !== 'string' || !Array.isArray(c.schedule.weekdays) || !Array.isArray(c.schedule.monthDays) || !Array.isArray(c.schedule.customMonthDays) || typeof c.schedule.time !== 'string') return false
    if (c.schedule.cycle === "仅一次" && c.schedule.onceYear !== undefined) {
      const { onceYear, yearMonth, yearDay, time } = c.schedule
      const dayMatch = /^(\d{1,2})号$/.exec(yearDay ?? "")
      if (!Number.isInteger(onceYear) || onceYear < 1000 || onceYear > 9999 ||
          !Number.isInteger(yearMonth) || yearMonth < 1 || yearMonth > 12 ||
          !dayMatch || !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(time)) return false
      const day = Number(dayMatch[1])
      const date = new Date(Date.UTC(onceYear, yearMonth - 1, day))
      if (date.getUTCFullYear() !== onceYear || date.getUTCMonth() + 1 !== yearMonth || date.getUTCDate() !== day) return false
    }
    if (Buffer.byteLength(JSON.stringify(c)) > MAX_AUTOMATION_BYTES) return false
    if (c.records !== undefined && (!Array.isArray(c.records) || !c.records.every(m => m && isId(m.id) && ['成功','失败','未执行'].includes(m.status) && typeof m.text === 'string' && typeof m.time === 'string' && (m.conversationId === undefined || Number.isSafeInteger(m.conversationId)) && (m.messageIndex === undefined || (Number.isSafeInteger(m.messageIndex) && m.messageIndex >= 0))))) return false
    for (const k of ['sourceConversationId','targetConversationId']) if (c[k] !== undefined && (!Number.isSafeInteger(c[k]) || c[k] <= 0)) return false
    if (c.attachments !== undefined && (!Array.isArray(c.attachments) || !c.attachments.every(a => a && typeof a.id === 'string' && typeof a.name === 'string' && !('file' in a) && !('previewUrl' in a)))) return false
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
      const { data, error } = await client.rpc('bluecloud_read_automation_history', { p_owner: owner, p_after: after })
      if (error) throw new Error('read failed')
      return data
    },
    async write(owner, { revision, upserts, deletes }) {
      const { data, error } = await client.rpc('bluecloud_write_automation_history', {
        p_owner: owner, p_revision: revision, p_upserts: upserts, p_deletes: deletes,
      })
      if (error) throw new Error('write failed')
      return data
    },
  }
}

export function createCloudAutomationHandler({ secret = loadModelSwitch().secret, now = Date.now, store = supabaseStore() } = {}) {
  return async (req, res) => {
    if (["tick","research-sweep"].includes(new URL(req.url || "/", "http://localhost").searchParams.get("scheduler"))) {
      const { createSchedulerHandler } = await import("./automation-scheduler.mjs");
      return createSchedulerHandler()(req,res);
    }
    const auth = req.headers.authorization
    const owner = authenticatedChatOwner(typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : null, secret, now())
    if (!owner) return response(res, 401, { ok: false, error: '请重新登录 Google 账号' })
    if (!['GET', 'PUT'].includes(req.method)) return response(res, 405, { ok: false, error: 'method not allowed' })
    if (!store) return response(res, 503, { ok: false, error: '云端自动化任务存储尚未配置' })
    try {
      if (req.method === 'GET') {
        const after = new URL(req.url || '/', 'http://localhost').searchParams.get('after') ?? ''
        if (after !== '' && !isId(after)) return response(res, 400, { ok: false, error: 'invalid cursor' })
        return response(res, 200, { ok: true, ...(await store.read(owner, after)) })
      }
      let body
      try { body = await readBody(req) } catch { return response(res, 413, { ok: false, error: '自动化任务数据过大或无效' }) }
      if (!validAutomationChange(body)) return response(res, 400, { ok: false, error: '自动化任务数据过大或无效' })
      const revision = await store.write(owner, body)
      if (revision === null) return response(res, 409, { ok: false, error: '其他设备已更新自动化任务；未覆盖云端版本' })
      return response(res, 200, { ok: true, revision })
    } catch {
      return response(res, 503, { ok: false, error: '自动化任务云端存储暂不可用，请重试' })
    }
  }
}
