// 工作台结构化产出的纯逻辑测试：不联网、不调模型。
// 覆盖两个入口：create_workbench 参数归一（normalizeWorkbench）、正文反推（parseWorkbenchFromHtml）。
import test from 'node:test'
import assert from 'node:assert/strict'

import { buildWorkbench, composeWorkbenchAnswer, deriveWorkbenchName, normalizeWorkbench, parseWorkbenchFromHtml } from './workbench.mjs'

test('deriveWorkbenchName 去掉口头前缀', () => {
  assert.equal(deriveWorkbenchName('帮我搭建一个项目管理工作台'), '项目管理工作台')
  assert.equal(deriveWorkbenchName('创建一个数据分析工作台'), '数据分析工作台')
  assert.equal(deriveWorkbenchName('市场看板'), '市场看板')
})

test('normalizeWorkbench 归一模型给的正常结构', () => {
  const doc = normalizeWorkbench({
    name: '项目管理工作台',
    purpose: '盯项目进度与风险',
    modules: [
      { title: '项目概览', items: ['项目名称', '负责人'], source: '连接器' },
      { title: '风险预警', items: [{ label: '风险等级' }] },
    ],
  })
  assert.ok(doc)
  assert.equal(doc.name, '项目管理工作台')
  assert.equal(doc.purpose, '盯项目进度与风险')
  assert.equal(doc.modules.length, 2)
  assert.deepEqual(doc.modules[0].items, ['项目名称', '负责人'])
  assert.equal(doc.modules[0].source, '连接器')
  assert.equal(doc.modules[1].source, undefined)
  assert.deepEqual(doc.modules[1].items, ['风险等级'])
})

test('normalizeWorkbench 跳过没字段/纯字符串的模块，凑不出模块返回 null', () => {
  assert.equal(normalizeWorkbench({ name: '空', modules: [{ title: '只有标题' }] }), null)
  assert.equal(normalizeWorkbench({ name: '空', modules: ['项目概览'] }), null)
  assert.equal(normalizeWorkbench(null), null)
})

test('normalizeWorkbench 没有名称时用提问兜底', () => {
  const doc = normalizeWorkbench({ modules: [{ title: '进度看板', items: ['完成率'] }] }, { fallbackName: '帮我搭建一个销售工作台' })
  assert.ok(doc)
  assert.equal(doc.name, '销售工作台')
})

test('parseWorkbenchFromHtml 按 h3 + li 反推模块', () => {
  const html = [
    '<p>这个工作台用来盯项目进度。</p>',
    '<h3>项目概览</h3><ul><li>项目名称</li><li>负责人</li></ul>',
    '<h3>风险预警</h3><ul><li>风险等级</li><li>数据来源：连接器</li></ul>',
  ].join('')
  const doc = parseWorkbenchFromHtml(html, '帮我搭建一个项目管理工作台')
  assert.ok(doc)
  assert.equal(doc.name, '项目管理工作台')
  assert.equal(doc.purpose, '这个工作台用来盯项目进度。')
  assert.equal(doc.modules.length, 2)
  assert.deepEqual(doc.modules[0].items, ['项目名称', '负责人'])
  // 「数据来源：连接器」提成模块标签，不占字段
  assert.deepEqual(doc.modules[1].items, ['风险等级'])
  assert.equal(doc.modules[1].source, '连接器')
})

test('parseWorkbenchFromHtml 没有模块时返回 null（交给前端空态）', () => {
  assert.equal(parseWorkbenchFromHtml('<p>我只是解释一下什么是工作台。</p>', '工作台'), null)
  assert.equal(parseWorkbenchFromHtml('', '工作台'), null)
})

test('buildWorkbench 结构不合法时返回追问而不是失败', () => {
  const bad = buildWorkbench({ name: '空' })
  assert.equal(bad.created, false)
  assert.match(bad.question, /模块/)
  const good = buildWorkbench({ name: '工作台', modules: [{ title: '概览', items: ['字段'] }] })
  assert.equal(good.created, true)
  assert.equal(good.workbench.modules.length, 1)
})

test('composeWorkbenchAnswer 只留两句短说明，不再复述字段', () => {
  const doc = { name: '数据分析工作台', purpose: '监控核心指标。', modules: [{ title: '数据概览', items: ['日报'] }, { title: '趋势', items: ['环比'] }] }
  const html = composeWorkbenchAnswer(doc)
  assert.match(html, /^<p>已按「数据分析工作台」搭好工作台。监控核心指标。<\/p>/)
  assert.match(html, /分数据概览、趋势共 2 个模块/)
  // 字段名不进正文：细节都在右侧面板
  assert.ok(!html.includes('日报'))
  // 中文语句里不该出现「分为 」这类夹空格的写法
  assert.ok(!html.includes('分为 '))
})
