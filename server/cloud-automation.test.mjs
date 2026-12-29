import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { issueModelToken } from './model-access.mjs'
import { validAutomationChange, createCloudAutomationHandler } from './cloud-automation.mjs'

const SECRET = 'test-signing-secret-for-cloud-history'
const A = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'
const B = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb'
const now = 1_700_000_000_000
const token = (userId, scope) => issueModelToken({ secret: SECRET, now, userId, scope })
const c = (id, text = 'hello') => ({ id: String(id), title: text, prompt: text, description: "每天", cycle: "每日", status: "已启用", icon: "calendar", schedule: {cycle: "每天", weekdays: [], monthDays: [], customMonthDays: [], time: "08:00"}, sourceConversationId: 12, records: [{id: "run-1", status: "成功", time: "08:01", text, conversationId: 12, messageIndex: 2}] })

function memoryStore() {
  const rows = new Map()
  return {
    async read(owner) {
      return rows.get(owner) ?? { revision: 0, tasks: [], next: null }
    },
    async write(owner, body) {
      const row = await this.read(owner)
      if (row.revision !== body.revision) return null
      const index = new Map(row.tasks.map(c => [c.id, c]))
      body.deletes.forEach(id => index.delete(id))
      body.upserts.forEach(c => index.set(c.id, c))
      const result = { revision: row.revision + 1, tasks: [...index.values()], next: null }
      rows.set(owner, result)
      return result.revision
    },
  }
}

async function call(handler, method, credential, body, url = '/api/automation') {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  req.method = method; req.url = url; req.headers = credential ? { authorization: 'Bearer ' + credential } : {}
  let status, result
  const res = { writeHead(code) { status = code }, end(raw) { result = JSON.parse(raw) } }
  await handler(req, res)
  return { status, result }
}

test('Cloud automation isolate accounts and reject payload owner spoofing', async () => {
  const store = memoryStore()
  const api = createCloudAutomationHandler({ secret: SECRET, now: () => now, store })
  assert.equal((await call(api, 'GET', token(A, 'demo'))).status, 401)
  assert.equal((await call(api, 'GET', token(A) + 'x')).status, 401)
  assert.equal((await call(api, 'PUT', token(A, 'demo'), {revision: 0, upserts: [c(1)], deletes: []})).status, 401)
  assert.equal((await call(api, 'PUT', token(A), {owner: B, revision: 0, upserts: [c(1, 'A only')], deletes: []})).status, 200)
  assert.deepEqual((await call(api, 'GET', token(B))).result.tasks, [])
  assert.equal((await call(api, 'PUT', token(B), {revision: 0, upserts: [c(1, 'B only')], deletes: []})).status, 200)
  assert.deepEqual((await call(api, 'GET', token(A))).result.tasks[0], c(1, 'A only'))
  assert.equal((await call(api, 'GET', token(B))).result.tasks[0].title, 'B only')
})

test('Stale device cannot overwrite a newer revision; deletion is owner-scoped', async () => {
  const api = createCloudAutomationHandler({ secret: SECRET, now: () => now, store: memoryStore() })
  const auth = token(A)
  assert.equal((await call(api, 'PUT', auth, {revision: 0, upserts: [c(1)], deletes: []})).status, 200)
  assert.equal((await call(api, 'PUT', auth, {revision: 0, upserts: [c(1, 'old device')], deletes: []})).status, 409)
  assert.equal((await call(api, 'PUT', auth, {revision: 1, upserts: [], deletes: ["1"]})).status, 200)
  assert.deepEqual((await call(api, 'GET', auth)).result.tasks, [])
})

test('Rejects malformed, duplicate, oversized, or contradictory changes; missing config fails closed', async () => {
  assert.equal(validAutomationChange({revision: 0, upserts: [c(1)], deletes: ["1"]}), false)
  assert.equal(validAutomationChange({revision: 0, upserts: [c(1), c(1)], deletes: []}), false)
  assert.equal(validAutomationChange({revision: 0, upserts: [c(1, 'x'.repeat(800_000))], deletes: []}), false)
  assert.equal(validAutomationChange({revision: -1, upserts: [c(1)], deletes: []}), false)
  const api = createCloudAutomationHandler({ secret: SECRET, now: () => now, store: null })
  assert.equal((await call(api, 'GET', token(A))).status, 503)
})

test('Explicit one-time schedule year is stored unchanged; invalid date rejected, legacy/yearly retained', async () => {
  const api = createCloudAutomationHandler({ secret: SECRET, now: () => now, store: memoryStore() })
  const auth=token(A)
  const task=(year,month,day)=>({...c(1),schedule:{...c(1).schedule,cycle:'仅一次',onceYear:year,yearMonth:month,yearDay:day}})
  const one=task(2027,1,'1号')
  assert.equal((await call(api,'PUT',auth,{revision:0,upserts:[one],deletes:[]})).status,200)
  assert.deepEqual((await call(api,'GET',auth)).result.tasks[0].schedule,one.schedule)
  assert.equal(validAutomationChange({revision:1,upserts:[task(2028,2,'29号')],deletes:[]}),true)
  assert.equal(validAutomationChange({revision:1,upserts:[task(2027,2,'29号')],deletes:[]}),false)
  assert.equal(validAutomationChange({revision:1,upserts:[task("2027",1,'1号')],deletes:[]}),false)
  assert.equal(validAutomationChange({revision:1,upserts:[task(undefined,1,'1号')],deletes:[]}),true)
  assert.equal(validAutomationChange({revision:1,upserts:[{...one,schedule:{...one.schedule,cycle:'每年'}}],deletes:[]}),true)
})
