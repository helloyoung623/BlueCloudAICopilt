import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { issueModelToken } from './model-access.mjs'
import { authenticatedChatOwner, validChatChange, createCloudConversationsHandler } from './cloud-conversations.mjs'

const SECRET = 'test-signing-secret-for-cloud-history'
const A = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'
const B = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb'
const now = 1_700_000_000_000
const token = (userId, scope) => issueModelToken({ secret: SECRET, now, userId, scope })
const c = (id, text = 'hello') => ({ id, title: text, messages: [{ role: 'user', text }] })

function memoryStore() {
  const rows = new Map()
  return {
    async read(owner) {
      return rows.get(owner) ?? { revision: 0, conversations: [], next: null }
    },
    async write(owner, body) {
      const row = await this.read(owner)
      if (row.revision !== body.revision) return null
      const index = new Map(row.conversations.map(c => [c.id, c]))
      body.deletes.forEach(id => index.delete(id))
      body.upserts.forEach(c => index.set(c.id, c))
      const result = { revision: row.revision + 1, conversations: [...index.values()], next: null }
      rows.set(owner, result)
      return result.revision
    },
  }
}

async function call(handler, method, credential, body, url = '/api/conversations') {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  req.method = method; req.url = url; req.headers = credential ? { authorization: 'Bearer ' + credential } : {}
  let status, result
  const res = { writeHead(code) { status = code }, end(raw) { result = JSON.parse(raw) } }
  await handler(req, res)
  return { status, result }
}

test('Only a valid signed, unscoped Google account identity is accepted', () => {
  assert.equal(authenticatedChatOwner(token(A), SECRET, now), A)
  assert.equal(authenticatedChatOwner(token(), SECRET, now), null)
  assert.equal(authenticatedChatOwner(token(A, 'demo'), SECRET, now), null)
  assert.equal(authenticatedChatOwner(token('not-a-uuid'), SECRET, now), null)
  assert.equal(authenticatedChatOwner(token(A) + 'x', SECRET, now), null)
  assert.equal(authenticatedChatOwner(token(A), SECRET, now + 99_000_000), null)
})

test('Cloud conversations isolate accounts and reject payload owner spoofing', async () => {
  const store = memoryStore()
  const api = createCloudConversationsHandler({ secret: SECRET, now: () => now, store })
  assert.equal((await call(api, 'PUT', token(A, 'demo'), {revision: 0, upserts: [c(1)], deletes: []})).status, 401)
  assert.equal((await call(api, 'PUT', token(A), {owner: B, revision: 0, upserts: [c(1, 'A only')], deletes: []})).status, 200)
  assert.deepEqual((await call(api, 'GET', token(B))).result.conversations, [])
  assert.equal((await call(api, 'PUT', token(B), {revision: 0, upserts: [c(1, 'B only')], deletes: []})).status, 200)
  assert.equal((await call(api, 'GET', token(A))).result.conversations[0].title, 'A only')
  assert.equal((await call(api, 'GET', token(B))).result.conversations[0].title, 'B only')
})

test('Stale device cannot overwrite a newer revision; deletion is owner-scoped', async () => {
  const api = createCloudConversationsHandler({ secret: SECRET, now: () => now, store: memoryStore() })
  const auth = token(A)
  assert.equal((await call(api, 'PUT', auth, {revision: 0, upserts: [c(1)], deletes: []})).status, 200)
  assert.equal((await call(api, 'PUT', auth, {revision: 0, upserts: [c(1, 'old device')], deletes: []})).status, 409)
  assert.equal((await call(api, 'PUT', auth, {revision: 1, upserts: [], deletes: [1]})).status, 200)
  assert.deepEqual((await call(api, 'GET', auth)).result.conversations, [])
})

test('Rejects malformed, duplicate, oversized, or contradictory changes; missing config fails closed', async () => {
  assert.equal(validChatChange({revision: 0, upserts: [c(1)], deletes: [1]}), false)
  assert.equal(validChatChange({revision: 0, upserts: [c(1), c(1)], deletes: []}), false)
  assert.equal(validChatChange({revision: 0, upserts: [c(1, 'x'.repeat(800_000))], deletes: []}), false)
  assert.equal(validChatChange({revision: -1, upserts: [c(1)], deletes: []}), false)
  const api = createCloudConversationsHandler({ secret: SECRET, now: () => now, store: null })
  assert.equal((await call(api, 'GET', token(A))).status, 503)
})
