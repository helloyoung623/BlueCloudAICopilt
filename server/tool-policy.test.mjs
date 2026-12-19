import test from 'node:test'
import assert from 'node:assert/strict'
import { assertDangerousExecutionAvailable, assertToolAllowed, riskOf, testToolsEnabled } from './tool-policy.mjs'
import { executeTool } from './tools.mjs'

test('明确区分只读、普通写入、删除和未分类工具', () => {
  assert.equal(riskOf('calculate'), 'read')
  assert.equal(riskOf('create_automation'), 'write')
  assert.equal(riskOf('debug_delete_note'), 'dangerous')
  assert.equal(riskOf('unregistered_delete_like_tool'), 'unclassified')
  assert.throws(() => assertToolAllowed('unregistered_delete_like_tool'), /未登记/)
})
test('测试删除工具只在显式非生产测试开关下启用', () => {
  assert.equal(testToolsEnabled({ AGENT_TEST_TOOLS: '1', VERCEL_ENV: 'preview' }), true)
  assert.equal(testToolsEnabled({ AGENT_TEST_TOOLS: '1', VERCEL_ENV: 'production' }), false)
  assert.equal(testToolsEnabled({ VERCEL_ENV: 'development' }), false)
})

test('生产危险工具执行入口 fail-closed，但普通只读工具仍可用', async () => {
  assert.throws(
    () => assertDangerousExecutionAvailable('debug_delete_note', { VERCEL_ENV: 'production' }),
    error => error.code === 'APPROVAL_PERSISTENCE_UNAVAILABLE',
  )
  assert.doesNotThrow(() => assertDangerousExecutionAvailable('calculate', { VERCEL_ENV: 'production' }))

  const previous = process.env.VERCEL_ENV
  process.env.VERCEL_ENV = 'production'
  try {
    const denied = await executeTool('debug_delete_note', { noteId: 'fixture-only' })
    assert.equal(denied.ok, false)
    assert.equal(denied.output.code, 'APPROVAL_PERSISTENCE_UNAVAILABLE')
    const ordinary = await executeTool('calculate', { expression: '6*7' })
    assert.equal(ordinary.ok, true)
    assert.equal(ordinary.output.result, 42)
  } finally {
    if (previous === undefined) delete process.env.VERCEL_ENV
    else process.env.VERCEL_ENV = previous
  }
})
