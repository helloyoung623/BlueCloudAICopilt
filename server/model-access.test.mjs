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
import { normalizeApiKey, validateModelSwitch, DEFAULT_DEEPSEEK_BASE_URL, MODEL_SWITCH_SECRET_MIN_LENGTH } from './env.mjs'

const PASSWORD = '483927'
const SECRET = 'test-secret-9f2c4b7e1d8a6350f4c2e1b7'
const NOW = 1_700_000_000_000
const zhipuConfig = { apiKey: 'zhipu-key-xxxxxxxxxxxx', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' }
const deepseekConfig = { apiKey: 'deepseek-key-xxxxxxxxxx', baseUrl: 'https://deepseek.example.com/v1', model: 'deepseek-v4.1-flash-1017' }
const switchConfig = { password: PASSWORD, secret: SECRET }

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

test('validateModelSwitch: 没配 MODEL_SWITCH_SECRET 时拒绝，并给出生成命令', () => {
  const result = validateModelSwitch({ password: PASSWORD, secret: '' })
  assert.equal(result.ok, false)
  const message = result.errors.join('；')
  assert.ok(message.includes('MODEL_SWITCH_SECRET'))
  assert.ok(message.includes('openssl rand -base64 32'))
})

test('resolveChatModel: 没有 secret 时不放行任何模型，即使凭证本身有效', () => {
  const token = issueModelToken({ secret: SECRET, now: NOW })
  assert.ok(token)
  const result = resolveChatModel({
    requested: 'zhipu',
    token,
    now: NOW + 10,
    switchConfig: { password: PASSWORD, secret: '' },
    zhipuConfig,
    deepseekConfig,
  })
  assert.ok(result.error.includes('MODEL_SWITCH_SECRET'))
  assert.equal(result.model, undefined)
})

test('validateModelSwitch: secret 太短或与密码相同都被拒绝，达标才通过', () => {
  const short = validateModelSwitch({ password: PASSWORD, secret: 'a'.repeat(MODEL_SWITCH_SECRET_MIN_LENGTH - 1) })
  assert.equal(short.ok, false)
  assert.ok(short.errors.join('；').includes('至少'))

  const same = validateModelSwitch({ password: PASSWORD, secret: PASSWORD })
  assert.equal(same.ok, false)
  assert.ok(same.errors.join('；').includes('不能与 MODEL_SWITCH_PASSWORD 相同'))

  const exact = 'a'.repeat(MODEL_SWITCH_SECRET_MIN_LENGTH)
  assert.equal(validateModelSwitch({ password: PASSWORD, secret: exact }).ok, true)
})

test('validateModelSwitch: 弱密码（常见值 / 重复 / 连续）都被拒绝', () => {
  for (const password of ['123456', '654321', '000000', '111111', '121212', '234567', '987654']) {
    const result = validateModelSwitch({ password, secret: SECRET })
    assert.equal(result.ok, false, `${password} 应该被拒绝`)
    assert.ok(result.errors.join('；').includes('MODEL_SWITCH_PASSWORD'))
  }
  // 没有规律的 6 位数字不受影响
  assert.equal(validateModelSwitch({ password: '483927', secret: SECRET }).ok, true)
})

test('旧凭证：用密码当签名密钥签发的凭证在新规则下验证失败', () => {
  const legacyToken = issueModelToken({ secret: PASSWORD, now: NOW })
  assert.ok(legacyToken)
  assert.equal(verifyModelToken(legacyToken, { secret: SECRET, now: NOW + 10 }), false)

  const result = resolveChatModel({
    requested: 'zhipu',
    token: legacyToken,
    now: NOW + 10,
    switchConfig,
    zhipuConfig,
    deepseekConfig,
  })
  assert.ok(result.error)
  assert.equal(result.model, undefined)
})

test('DeepSeek: 没配 base URL 时报配置错误，不回退到任何默认地址', () => {
  assert.equal(DEFAULT_DEEPSEEK_BASE_URL, '')
  const token = issueModelToken({ secret: SECRET, now: NOW })
  const result = resolveChatModel({
    requested: 'deepseek',
    token,
    now: NOW + 10,
    switchConfig,
    zhipuConfig,
    deepseekConfig: { ...deepseekConfig, baseUrl: '' },
  })
  assert.ok(result.error.includes('DEEPSEEK_BASE_URL'))
  assert.equal(result.model, undefined)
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
