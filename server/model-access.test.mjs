import test from 'node:test'
import assert from 'node:assert/strict'
import {
  issueModelToken,
  verifyModelToken,
  resolveChatModel,
  isSwitchCode,
  safeEqual,
  DEFAULT_TOKEN_TTL_MS,
} from './model-access.mjs'
import { normalizeApiKey, loadDeepSeekConfig } from './env.mjs'

const SECRET = '123456'
const NOW = 1_700_000_000_000
const zhipuConfig = { apiKey: 'zhipu-key-xxxxxxxxxxxx', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' }
const deepseekConfig = { apiKey: 'deepseek-key-xxxxxxxxxx', baseUrl: 'https://52op.xyz:32473/gpustack/v1', model: 'deepseek-v4.1-flash-1017' }
const switchConfig = { password: SECRET, secret: '' }

test('isSwitchCode: 只接受 6 位数字', () => {
  assert.equal(isSwitchCode('123456'), true)
  for (const bad of ['12345', '1234567', 'abcdef', '12 345', '', null, undefined, 123456]) {
    assert.equal(isSwitchCode(bad), false)
  }
})

test('safeEqual: 相同通过，差一位/不同长度都不通过', () => {
  assert.equal(safeEqual('123456', '123456'), true)
  assert.equal(safeEqual('123456', '123457'), false)
  assert.equal(safeEqual('123456', '1234567'), false)
  assert.equal(safeEqual('', '123456'), false)
})

test('模型凭证：签发后可验证，过期与篡改都失效', () => {
  const token = issueModelToken({ secret: SECRET, now: NOW })
  assert.ok(token)
  assert.equal(verifyModelToken(token, { secret: SECRET, now: NOW + 1000 }), true)
  // 超过有效期（含边界）
  assert.equal(verifyModelToken(token, { secret: SECRET, now: NOW + DEFAULT_TOKEN_TTL_MS }), false)
  // 换了签名密钥
  assert.equal(verifyModelToken(token, { secret: '654321', now: NOW + 1000 }), false)
  // 篡改载荷
  const [payload, signature] = token.split('.')
  const tampered = `${payload.slice(0, -1)}x.${signature}`
  assert.equal(verifyModelToken(tampered, { secret: SECRET, now: NOW + 1000 }), false)
  // 结构不对
  for (const bad of ['', 'abc', 'a.b.c', null, undefined, 123]) {
    assert.equal(verifyModelToken(bad, { secret: SECRET, now: NOW }), false)
  }
})

test('resolveChatModel: 没有凭证一律拒绝，即使请求里点名了模型', () => {
  for (const token of [undefined, null, '', 'bogus']) {
    const result = resolveChatModel({ requested: 'deepseek', token, now: NOW, switchConfig, zhipuConfig, deepseekConfig })
    assert.ok(result.error)
    assert.equal(result.model, undefined)
  }
})

test('resolveChatModel: 凭证有效时按 requested 选模型，缺省落智谱', () => {
  const token = issueModelToken({ secret: SECRET, now: NOW })
  const options = { token, now: NOW + 10, switchConfig, zhipuConfig, deepseekConfig }

  assert.equal(resolveChatModel({ requested: 'deepseek', ...options }).model, 'deepseek')
  assert.equal(resolveChatModel({ requested: 'deepseek', ...options }).config.model, 'deepseek-v4.1-flash-1017')
  assert.equal(resolveChatModel({ requested: 'zhipu', ...options }).model, 'zhipu')
  assert.equal(resolveChatModel({ requested: undefined, ...options }).model, 'zhipu')
  // 未知模型名不允许穿透到 DeepSeek
  assert.equal(resolveChatModel({ requested: 'gpt-4', ...options }).model, 'zhipu')
})

test('resolveChatModel: 选中的模型没配 key 时明确报错，不回退到另一个', () => {
  const token = issueModelToken({ secret: SECRET, now: NOW })
  const result = resolveChatModel({
    requested: 'deepseek',
    token,
    now: NOW + 10,
    switchConfig,
    zhipuConfig,
    deepseekConfig: { ...deepseekConfig, apiKey: '' },
  })
  assert.ok(result.error.includes('DEEPSEEK_API_KEY'))
})

test('resolveChatModel: 服务端没配密码时不放行任何模型', () => {
  const token = issueModelToken({ secret: '', now: NOW })
  assert.equal(token, null)
  const result = resolveChatModel({
    requested: 'zhipu',
    token: 'anything',
    now: NOW,
    switchConfig: { password: '', secret: '' },
    zhipuConfig,
    deepseekConfig,
  })
  assert.ok(result.error.includes('MODEL_SWITCH_PASSWORD'))
})

test('resolveChatModel: 密码不是 6 位数字时算配置错误', () => {
  const result = resolveChatModel({
    requested: 'zhipu',
    token: issueModelToken({ secret: 'abc', now: NOW }),
    now: NOW,
    switchConfig: { password: 'abc', secret: '' },
    zhipuConfig,
    deepseekConfig,
  })
  assert.ok(result.error.includes('MODEL_SWITCH_PASSWORD'))
})

test('loadDeepSeekConfig: sk- key 自动走官方 API，gpustack_ key 保留原网关，显式配置优先', () => {
  const keys = ['DEEPSEEK_API_KEY', 'DEEPSEEK_BASE_URL', 'DEEPSEEK_MODEL']
  const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]))
  const envFile = '/definitely/not/exist/.env.local'
  try {
    for (const key of keys) delete process.env[key]

    process.env.DEEPSEEK_API_KEY = 'Bearer "sk-test123"'
    const official = loadDeepSeekConfig({ envFile })
    assert.equal(official.apiKey, 'sk-test123')
    assert.equal(official.provider, 'official')
    assert.equal(official.baseUrl, 'https://api.deepseek.com')
    assert.equal(official.model, 'deepseek-v4-flash')

    process.env.DEEPSEEK_API_KEY = 'gpustack_test123'
    const gpustack = loadDeepSeekConfig({ envFile })
    assert.equal(gpustack.provider, 'gpustack')
    assert.equal(gpustack.baseUrl, 'https://52op.xyz:32473/gpustack/v1')
    assert.equal(gpustack.model, 'deepseek-v4.1-flash-1017')

    process.env.DEEPSEEK_API_KEY = 'sk-test123'
    process.env.DEEPSEEK_BASE_URL = 'https://custom.example/v1/'
    process.env.DEEPSEEK_MODEL = 'custom-model'
    const overridden = loadDeepSeekConfig({ envFile })
    assert.equal(overridden.baseUrl, 'https://custom.example/v1')
    assert.equal(overridden.model, 'custom-model')

    // 残留的 GPUStack 旧配置不能把官方 key 又带回那条不通的链路
    process.env.DEEPSEEK_BASE_URL = 'https://52op.xyz:32473/gpustack/v1/'
    process.env.DEEPSEEK_MODEL = 'deepseek-v4.1-flash-1017'
    const stale = loadDeepSeekConfig({ envFile })
    assert.equal(stale.baseUrl, 'https://api.deepseek.com')
    assert.equal(stale.model, 'deepseek-v4-flash')
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
  }
})

test('normalizeApiKey: 去掉引号、Bearer 前缀、换行与零宽字符', () => {
  assert.equal(normalizeApiKey('sk-abc123'), 'sk-abc123')
  assert.equal(normalizeApiKey('  "sk-abc123"  '), 'sk-abc123')
  assert.equal(normalizeApiKey("'sk-abc123'"), 'sk-abc123')
  assert.equal(normalizeApiKey('Bearer sk-abc123'), 'sk-abc123')
  assert.equal(normalizeApiKey('Bearer  sk-abc123\n'), 'sk-abc123')
  assert.equal(normalizeApiKey('sk-abc\u200B123'), 'sk-abc123')
  assert.equal(normalizeApiKey('sk-abc 123'), 'sk-abc123')
  assert.equal(normalizeApiKey(null), '')
})
