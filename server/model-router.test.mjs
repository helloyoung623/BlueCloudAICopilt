import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { classifyTask, modelRouteWarnings, orderModels, readModelRouteConfig } from './model-router.mjs'
import { loadModelRouteConfig, modelRouteConfigWarnings } from './env.mjs'

const model = name => ({ model: name, config: { apiKey: 'fake' } })

/** 写一份只含分档配置的临时假配置，绝不碰真实 .env.local，也不放任何密钥。 */
function withFakeEnvFile(lines, fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'model-route-test-'))
  const envFile = path.join(dir, '.env.local')
  writeFileSync(envFile, `${lines.join('\n')}\n`, 'utf8')
  const savedFast = process.env.MODEL_ROUTE_FAST
  const savedStrong = process.env.MODEL_ROUTE_STRONG
  delete process.env.MODEL_ROUTE_FAST
  delete process.env.MODEL_ROUTE_STRONG
  try {
    return fn(envFile)
  } finally {
    if (savedFast === undefined) delete process.env.MODEL_ROUTE_FAST
    else process.env.MODEL_ROUTE_FAST = savedFast
    if (savedStrong === undefined) delete process.env.MODEL_ROUTE_STRONG
    else process.env.MODEL_ROUTE_STRONG = savedStrong
    rmSync(dir, { recursive: true, force: true })
  }
}

test('classifyTask：research / workbench / automation 三种意图都走强模型', () => {
  for (const intentMode of ['research', 'workbench', 'automation']) {
    assert.deepEqual(classifyTask({ intentMode, userText: '你好' }), {
      tier: 'strong',
      reason: `intent:${intentMode}`,
    })
  }
})

test('classifyTask：automationRun 和合法 seed 都走强模型', () => {
  assert.deepEqual(classifyTask({ intentMode: 'chat', automationRun: true, userText: '汇总未读邮件' }), {
    tier: 'strong',
    reason: 'automation-run',
  })
  assert.deepEqual(classifyTask({ intentMode: 'chat', hasAutomationSeed: true, userText: '建任务' }), {
    tier: 'strong',
    reason: 'automation-seed',
  })
})

test('classifyTask：去空白后超过 120 字走强模型，正好 120 字仍走快模型', () => {
  assert.equal(classifyTask({ intentMode: 'chat', userText: '啊'.repeat(120) }).tier, 'fast')
  assert.equal(classifyTask({ intentMode: 'chat', userText: '啊'.repeat(121) }).tier, 'strong')
  assert.equal(classifyTask({ intentMode: 'chat', userText: `${'啊 '.repeat(121)}`.trim() }).tier, 'strong')
})

test('classifyTask：120 字阈值按 Unicode 码点算，表情和中文混合不误判', () => {
  // 60 个中文 + 60 个表情 = 120 个码点，但 .length 是 180（每个表情占 2 个码元）。
  const mixed120 = '中'.repeat(60) + '😀'.repeat(60)
  assert.equal(mixed120.length, 180, '前置条件：UTF-16 码元数确实是 180')
  assert.equal([...mixed120].length, 120, '前置条件：Unicode 码点数确实是 120')
  assert.equal(classifyTask({ intentMode: 'chat', userText: mixed120 }).tier, 'fast')

  const mixed121 = mixed120 + '😀'
  assert.equal([...mixed121].length, 121)
  assert.equal(classifyTask({ intentMode: 'chat', userText: mixed121 }).tier, 'strong')

  // 纯表情边界：120 个表情是 240 个码元，仍必须判为 120 字。
  assert.equal(classifyTask({ intentMode: 'chat', userText: '😀'.repeat(120) }).tier, 'fast')
  assert.equal(classifyTask({ intentMode: 'chat', userText: '😀'.repeat(121) }).tier, 'strong')

  // 空白不计入：120 个码点之间夹空格，仍是快模型。
  const spaced = Array.from({ length: 60 }, () => '中 😀').join(' ')
  assert.equal([...spaced.replace(/\s/g, '')].length, 120)
  assert.equal(classifyTask({ intentMode: 'chat', userText: spaced }).tier, 'fast')
})

test('classifyTask：连接词 2 个及以上走强模型，同一个词重复也算两个', () => {
  assert.equal(classifyTask({ intentMode: 'chat', userText: '先搜索然后总结' }).tier, 'fast')
  assert.equal(classifyTask({ intentMode: 'chat', userText: '先搜索然后总结再输出' }).tier, 'strong')
  assert.equal(classifyTask({ intentMode: 'chat', userText: '另外再补充一点' }).tier, 'strong')
  assert.equal(classifyTask({ intentMode: 'chat', userText: '然后再然后' }).tier, 'strong')
})

test('classifyTask：都不命中时用快模型', () => {
  assert.deepEqual(classifyTask({ intentMode: 'chat', userText: '你好' }), {
    tier: 'fast',
    reason: 'default-fast',
  })
})

test('orderModels：只解锁一个模型时内容不变，且不修改入参', () => {
  const only = [model('zhipu')]
  const result = orderModels(only, 'strong')
  assert.deepEqual(result, only)
  assert.notEqual(result, only)
})

test('orderModels：两个模型按 tier 排序，其余保持相对顺序', () => {
  const models = [model('deepseek'), model('zhipu')]
  assert.deepEqual(orderModels(models, 'fast').map(m => m.model), ['zhipu', 'deepseek'])
  assert.deepEqual(orderModels(models, 'strong').map(m => m.model), ['deepseek', 'zhipu'])
})

test('orderModels：环境变量反过来配置时顺序跟着反过来', () => {
  const models = [model('deepseek'), model('zhipu')]
  assert.deepEqual(
    orderModels(models, 'fast', { fast: 'deepseek', strong: 'zhipu' }).map(m => m.model),
    ['deepseek', 'zhipu'],
  )
  assert.deepEqual(
    orderModels(models, 'strong', { fast: 'deepseek', strong: 'zhipu' }).map(m => m.model),
    ['zhipu', 'deepseek'],
  )
})

test('orderModels：目标模型不在解锁列表里时不改变顺序，也不新增模型', () => {
  const onlyZhipu = [model('zhipu')]
  assert.deepEqual(orderModels(onlyZhipu, 'strong'), [{ model: 'zhipu', config: { apiKey: 'fake' } }])
  assert.equal(orderModels(onlyZhipu, 'strong').length, 1)
})

test('readModelRouteConfig / modelRouteWarnings：非法值回退默认值并给出提示', () => {
  assert.deepEqual(readModelRouteConfig({}), { fast: 'zhipu', strong: 'deepseek' })
  assert.deepEqual(readModelRouteConfig({ MODEL_ROUTE_FAST: 'DEEPSEEK', MODEL_ROUTE_STRONG: 'zhipu' }), {
    fast: 'deepseek',
    strong: 'zhipu',
  })
  assert.deepEqual(readModelRouteConfig({ MODEL_ROUTE_FAST: 'gemini', MODEL_ROUTE_STRONG: 'o3' }), {
    fast: 'zhipu',
    strong: 'deepseek',
  })
  const warnings = modelRouteWarnings({ MODEL_ROUTE_FAST: 'gemini', MODEL_ROUTE_STRONG: 'o3' })
  assert.equal(warnings.length, 2)
  assert.match(warnings[0], /MODEL_ROUTE_FAST/)
  assert.match(warnings[1], /MODEL_ROUTE_STRONG/)
  assert.deepEqual(modelRouteWarnings({ MODEL_ROUTE_FAST: 'zhipu' }), [])
})

test('loadModelRouteConfig：按项目约定读 .env.local，进程环境变量优先', () => {
  withFakeEnvFile(['MODEL_ROUTE_FAST=deepseek', 'MODEL_ROUTE_STRONG=zhipu'], (envFile) => {
    // 没有进程环境变量时，走文件配置（反转后的值要生效）。
    assert.deepEqual(loadModelRouteConfig({ envFile }), { fast: 'deepseek', strong: 'zhipu' })

    // 进程环境变量存在时优先于文件。
    process.env.MODEL_ROUTE_FAST = 'zhipu'
    assert.deepEqual(loadModelRouteConfig({ envFile }), { fast: 'zhipu', strong: 'zhipu' })
  })
})

test('loadModelRouteConfig：文件里的非法值回退默认，进程环境变量同样校验', () => {
  withFakeEnvFile(['MODEL_ROUTE_FAST=gemini', 'MODEL_ROUTE_STRONG=DEEPSEEK'], (envFile) => {
    assert.deepEqual(loadModelRouteConfig({ envFile }), { fast: 'zhipu', strong: 'deepseek' })
    process.env.MODEL_ROUTE_FAST = 'o3'
    assert.deepEqual(loadModelRouteConfig({ envFile }), { fast: 'zhipu', strong: 'deepseek' })
  })
})

test('modelRouteConfigWarnings：env:check 覆盖 .env.local 里的非法值，进程环境优先时只看生效值', () => {
  withFakeEnvFile(['MODEL_ROUTE_FAST=gemini', 'MODEL_ROUTE_STRONG=o3'], (envFile) => {
    const warnings = modelRouteConfigWarnings({ envFile })
    assert.equal(warnings.length, 2)
    assert.match(warnings[0], /MODEL_ROUTE_FAST/)
    assert.match(warnings[1], /MODEL_ROUTE_STRONG/)

    // 进程环境变量给了合法值后，文件里的非法值被覆盖，不再误报。
    process.env.MODEL_ROUTE_FAST = 'zhipu'
    const covered = modelRouteConfigWarnings({ envFile })
    assert.equal(covered.length, 1)
    assert.match(covered[0], /MODEL_ROUTE_STRONG/)
  })
})
