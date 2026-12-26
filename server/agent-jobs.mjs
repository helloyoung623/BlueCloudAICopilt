import { authenticatedChatOwner } from './cloud-conversations.mjs'
import { loadModelSwitch } from './env.mjs'
import { jobPool, jobStore } from './agent-job-store.mjs'
import { createJobNotifier, vercelQueueEnabled } from './agent-job-queue.mjs'

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)
const text = (s, max) => typeof s === 'string' && s.trim() && s.length <= max && s.isWellFormed() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(s)
const list = (items, max) => Array.isArray(items) && items.length > 0 && items.length <= max

// Build a fresh payload in stable key order. Never persist request headers or arbitrary metadata.
export function reportPayload(body) {
  const { conversationId, runId, formats, title, sections, sources } = body ?? {}
  if (!Number.isSafeInteger(conversationId) || conversationId <= 0 || !Number.isSafeInteger(runId) || runId < 0) return
  if (!list(formats,3) || new Set(formats).size !== formats.length || !formats.every(f => ['md','pdf','docx'].includes(f))) return
  if (!text(title,60) || !list(sections,30) || !list(sources,50)) return
  const refs = []
  for (const source of sources) {
    if (!text(source?.title,200) || !text(source.url,1500) || !URL.canParse(source.url)) return
    const url = new URL(source.url)
    if (url.protocol !== 'https:' || url.username || url.password) return
    refs.push({ index: refs.length+1, title: source.title, url: url.href })
  }
  const content = []
  for (const section of sections) {
    if (!text(section?.heading,150) || !list(section.points,50)) return
    const points = []
    for (const point of section.points) {
      if (!text(point?.text,2000) || !list(point.sources,10) ||
          !point.sources.every(i => Number.isInteger(i) && i >= 1 && i <= refs.length)) return
      points.push({ text: point.text, sources: point.sources })
    }
    content.push({ heading: section.heading, points })
  }
  return { conversationId, runId, formats, report: { title, sections: content }, sources: refs }
}

async function readPayload(req) {
  const limit = 96 * 1024
  if (req.body !== undefined) {
    if (Buffer.byteLength(JSON.stringify(req.body)) > limit) throw Error()
    return reportPayload(req.body)
  }
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += Buffer.byteLength(chunk)
    if (size > limit) throw Error()
    chunks.push(Buffer.from(chunk))
  }
  return reportPayload(JSON.parse(Buffer.concat(chunks).toString()))
}

function configuredStore() {
  try {
    const pool = jobPool()
    return pool && jobStore(pool, { queueDispatch: vercelQueueEnabled() })
  } catch { return null }
}

export function createAgentJobsHandler({ secret = loadModelSwitch().secret, store = configuredStore(), notify = store && vercelQueueEnabled() ? createJobNotifier(store) : null, productEnabled = process.env.AGENT_REPORT_JOBS === '1' && vercelQueueEnabled() } = {}) {
  return async (req,res) => {
    function reply(status,job,delivery) {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify({ ok: status < 400, job, ...(delivery ? {delivery} : {}) }))
    }
    async function notifyAndReply(status,owner,job) {
      if (!notify || !job) return reply(status,job)
      try { return reply(status,job,await notify(owner,job)) }
      catch {
        // The job was already committed. Return its ID for a safe, explicit
        // recovery instead of reporting a successful background dispatch.
        return reply(503,job,'pending')
      }
    }
    try {
      const auth = req.headers.authorization
      const owner = authenticatedChatOwner(typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : null, secret)
      if (!owner) return reply(401)
      const params = new URL(req.url, 'http://localhost').searchParams
      const id = params.get('id')
      if (req.method === 'GET' && id === null && params.has('conversationId')) {
        const conversationId = Number(params.get('conversationId'))
        if (!Number.isSafeInteger(conversationId) || conversationId <= 0) return reply(400)
        if (productEnabled && !store?.listProduct) return reply(503)
        const jobs = productEnabled ? await store.listProduct(owner.toLowerCase(),conversationId) : []
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        return res.end(JSON.stringify({ ok: true, enabled: productEnabled, jobs }))
      }
      if (!store) return reply(503)
      if (req.method === 'POST' && id === null && !params.has('action')) {
        const key = req.headers['idempotency-key']
        if (!uuid(key)) return reply(400)
        let payload
        try { payload = await readPayload(req) } catch { return reply(400) }
        if (!payload) return reply(400)
        const { status, job } = await store.enqueue(owner.toLowerCase(),key,payload)
        return status ? reply(status,job) : await notifyAndReply(202,owner,job)
      }
      if (!uuid(id)) return reply(400)
      if (req.method === 'GET') {
        const job = await store.get(owner,id)
        return reply(job ? 200 : 404,job)
      }
      const action = params.get('action')
      if (req.method !== 'POST' || !['cancel','retry','wake'].includes(action)) return reply(405)
      if (action === 'wake') {
        if (!notify) return reply(405)
        const job = await store.get(owner,id)
        if (!job) return reply(404)
        if (!['queued','running'].includes(job.state)) return reply(409,job)
        return await notifyAndReply(202,owner,job)
      }
      const job = await store[action](owner,id)
      if (job) return action === 'retry' ? await notifyAndReply(200,owner,job) : reply(200,job)
      return reply(await store.get(owner,id) ? 409 : 404)
    } catch {
      return reply(503)
    }
  }
}
