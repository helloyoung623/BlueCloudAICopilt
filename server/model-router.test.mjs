import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyTask, modelRouteWarnings, orderModels, readModelRouteConfig } from './model-router.mjs'

const model = name => ({ model: name, config: { apiKey: 'fake' } })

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
