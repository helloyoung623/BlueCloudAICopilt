import test from 'node:test'
import assert from 'node:assert/strict'
import { getCheckpointer, resetCheckpointerForTests, hasPersistentCheckpointConfig } from './checkpointer.mjs'

test('无 DATABASE_URL 时本地使用单例 MemorySaver', async () => {
  resetCheckpointerForTests()
  const env = { VERCEL_ENV: 'development' }
  assert.equal(hasPersistentCheckpointConfig(env), false)
  const first = await getCheckpointer(env)
  assert.equal(first.constructor.name, 'MemorySaver')
  assert.equal(await getCheckpointer(env), first)
  resetCheckpointerForTests()
})
test('生产环境无 DATABASE_URL 时失败关闭', async () => {
  resetCheckpointerForTests()
  await assert.rejects(getCheckpointer({ VERCEL_ENV: 'production' }), { code: 'PERSISTENCE_REQUIRED' })
  resetCheckpointerForTests()
})
test('默认即使配置了数据库也使用内存，不连接或初始化数据库', async () => {
  resetCheckpointerForTests()
  const env = { DATABASE_URL: 'postgres://unreachable.invalid/unused' }
  assert.equal(hasPersistentCheckpointConfig(env), false)
  assert.equal((await getCheckpointer(env)).constructor.name, 'MemorySaver')
  assert.equal(hasPersistentCheckpointConfig({ ...env, AGENT_APPROVAL_PERSISTENCE: '0' }), false)
  assert.equal(hasPersistentCheckpointConfig({ ...env, AGENT_APPROVAL_PERSISTENCE: '1' }), true)
  resetCheckpointerForTests()
})
test('显式启用但缺少数据库时不降级到内存', async () => {
  resetCheckpointerForTests()
  await assert.rejects(getCheckpointer({ AGENT_APPROVAL_PERSISTENCE: '1' }), { code: 'PERSISTENCE_REQUIRED' })
  resetCheckpointerForTests()
})
