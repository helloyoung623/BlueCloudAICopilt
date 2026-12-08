import test from 'node:test'
import assert from 'node:assert/strict'
import { fetchUpstream, isRetryableUpstreamError, describeUpstreamResponse } from './upstream.mjs'

function connectTimeout() {
  const error = new TypeError('fetch failed')
  error.cause = Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' })
  return error
}

function httpError(code = 'ERR_BAD_RESPONSE') {
  const error = new TypeError('fetch failed')
  error.cause = Object.assign(new Error('other side closed'), { code })
  return error
}

test('isRetryableUpstreamError: 握手类错误重试，其余不重试', () => {
  assert.equal(isRetryableUpstreamError(connectTimeout()), true)
  assert.equal(isRetryableUpstreamError(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })), true)
  assert.equal(isRetryableUpstreamError(httpError()), false)
  assert.equal(isRetryableUpstreamError(new Error('plain')), false)
  assert.equal(isRetryableUpstreamError(null), false)
})

test('fetchUpstream: 首次连接超时，重试一次后成功', async () => {
  const original = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => {
    calls += 1
    if (calls === 1) throw connectTimeout()
    return new Response('ok')
  }
  try {
    const response = await fetchUpstream('https://example.com', {})
    assert.equal(await response.text(), 'ok')
    assert.equal(calls, 2)
  } finally {
    globalThis.fetch = original
  }
})

test('fetchUpstream: 非网络类错误只尝试一次', async () => {
  const original = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => {
    calls += 1
    throw httpError()
  }
  try {
    await assert.rejects(() => fetchUpstream('https://example.com', {}), /fetch failed/)
    assert.equal(calls, 1)
  } finally {
    globalThis.fetch = original
  }
})

test('fetchUpstream: 两次都超时就抛出最后一次错误（保留 cause 供提示使用）', async () => {
  const original = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => {
    calls += 1
    throw connectTimeout()
  }
  try {
    await assert.rejects(
      () => fetchUpstream('https://example.com', {}),
      error => error.cause?.code === 'UND_ERR_CONNECT_TIMEOUT',
    )
    assert.equal(calls, 2)
  } finally {
    globalThis.fetch = original
  }
})

test('fetchUpstream: 用户主动取消后不再重试', async () => {
  const original = globalThis.fetch
  const controller = new AbortController()
  let calls = 0
  globalThis.fetch = async () => {
    calls += 1
    controller.abort()
    throw connectTimeout()
  }
  try {
    await assert.rejects(() => fetchUpstream('https://example.com', { signal: controller.signal }))
    assert.equal(calls, 1)
  } finally {
    globalThis.fetch = original
  }
})

test('fetchUpstream: attempts 可调，最少尝试一次', async () => {
  const original = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => {
    calls += 1
    throw connectTimeout()
  }
  try {
    await assert.rejects(() => fetchUpstream('https://example.com', {}, { attempts: 3 }))
    assert.equal(calls, 3)
    calls = 0
    await assert.rejects(() => fetchUpstream('https://example.com', {}, { attempts: 0 }))
    assert.equal(calls, 1)
  } finally {
    globalThis.fetch = original
  }
})

test('describeUpstreamResponse: 兼容两种错误体，401 直接点明 key 问题', () => {
  assert.equal(
    describeUpstreamResponse(401, '{"code":401,"reason":"Unauthorized","message":"Invalid authentication credentials"}'),
    '模型认证失败：Invalid authentication credentials（请检查服务端 DEEPSEEK_API_KEY / ZHIPU_API_KEY）',
  )
  assert.equal(
    describeUpstreamResponse(401, '{"error":{"message":"Incorrect API key provided"}}'),
    '模型认证失败：Incorrect API key provided（请检查服务端 DEEPSEEK_API_KEY / ZHIPU_API_KEY）',
  )
  assert.equal(describeUpstreamResponse(429, '{"message":"rate limited"}'), 'rate limited')
  assert.equal(describeUpstreamResponse(500, 'boom'), '模型服务返回 500')
})
