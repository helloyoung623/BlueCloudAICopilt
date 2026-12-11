// 工作台结构化产出的纯逻辑测试：不联网、不调模型。
// 覆盖两个入口：create_workbench 参数归一（normalizeWorkbench）、正文反推（parseWorkbenchFromHtml）。
import test from 'node:test'
import assert from 'node:assert/strict'

import { buildWorkbench, composeWorkbenchAnswer, deriveWorkbenchName, enrichWorkbenchMetrics, inferWorkbenchMetrics, normalizeWorkbench, parseWorkbenchFromHtml } from './workbench.mjs'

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

// ── 真实数值：指标声明 → 服务端取数 ──────────────────────────────────────────

test('normalizeWorkbench 保留能取数的指标，丢掉来源不认识或缺描述的', () => {
  const doc = normalizeWorkbench({
    name: '行情工作台',
    modules: [{
      title: '市场速览',
      items: ['涨跌幅'],
      metrics: [
        { label: '上证指数', kind: 'stock', query: '上证指数' },
        { label: '涨幅', kind: 'stock', query: '美股', field: 'changePct' },
        { label: '瞎编', kind: 'magic', query: 'x' },
        { label: '没代码', kind: 'stock' },
        { label: '不认识的字段', kind: 'stock', query: 'usNVDA', field: 'pe' },
        '字符串指标',
      ],
    }],
  })
  assert.ok(doc)
  const metrics = doc.modules[0].metrics
  assert.equal(metrics.length, 3, '只保留三条合法声明')
  assert.deepEqual(metrics[0], { label: '上证指数', kind: 'stock', query: '上证指数' })
  assert.equal(metrics[1].field, 'changePct')
  // 白名单外的 field 丢掉，取数时按指标名推断
  assert.equal(metrics[2].field, undefined)
})

test('normalizeWorkbench 允许只有指标没有字段的模块', () => {
  const doc = normalizeWorkbench({
    name: '行情工作台',
    modules: [{ title: '市场速览', metrics: [{ label: '上证指数', kind: 'stock', query: '上证指数' }] }],
  })
  assert.ok(doc)
  assert.deepEqual(doc.modules[0].items, [])
  assert.equal(doc.modules[0].metrics.length, 1)
})

test('enrichWorkbenchMetrics 用真实接口的返回填数值（涨跌带符号、时间可读）', async () => {
  const doc = {
    name: '行情工作台',
    modules: [{
      title: '市场速览',
      items: ['成交额'],
      metrics: [
        { label: '上证指数', kind: 'stock', query: '上证指数' },
        { label: '涨幅', kind: 'stock', query: '美股', field: 'changePct' },
        { label: '深圳气温', kind: 'weather', query: '深圳' },
      ],
    }],
  }
  const enriched = await enrichWorkbenchMetrics(doc, {
    fetchQuote: async () => ({
      quotes: [{ name: '上证指数', price: 3320.42, change: 12.3, changePct: 0.37, observedAt: '20261203150000' }],
    }),
    fetchWeather: async () => ({ location: '深圳, 广东省, 中国', condition: '多云', temperature: '24.5°C' }),
  })
  const [indexMetric, pctMetric, weatherMetric] = enriched.modules[0].metrics
  assert.equal(indexMetric.value, '3320.42')
  assert.equal(indexMetric.note, '12月03日 15:00', '指标名与标的同名时不重复，只留取数时间')
  assert.equal(pctMetric.value, '+0.37%')
  assert.equal(weatherMetric.value, '24.5°C')
  assert.match(weatherMetric.note, /深圳/)
  // 原来的字段和来源都不受影响
  assert.deepEqual(enriched.modules[0].items, ['成交额'])
})

test('enrichWorkbenchMetrics 取不到数时只留指标名，绝不填假数值', async () => {
  const doc = {
    name: '工作台',
    modules: [
      { title: '市场速览', items: ['涨跌幅'], metrics: [{ label: '上证指数', kind: 'stock', query: '上证指数' }] },
      { title: '纯字段模块', items: ['项目数'] },
    ],
  }
  const enriched = await enrichWorkbenchMetrics(doc, {
    fetchQuote: async () => {
      throw new Error('网络不通')
    },
    fetchWeather: async () => {
      throw new Error('网络不通')
    },
  })
  // 一个数值都没取到：这一轮干脆不留指标，回到只列字段的样子
  assert.equal(enriched.modules[0].metrics, undefined)
  assert.deepEqual(enriched.modules[0].items, ['涨跌幅'])
  assert.equal(enriched.modules[1].metrics, undefined)
})

test('enrichWorkbenchMetrics 也有超时兜底，慢接口不会把整轮拖住', async () => {
  const doc = { name: '工作台', modules: [{ title: '市场速览', items: ['涨跌幅'], metrics: [{ label: '上证指数', kind: 'stock', query: '上证指数' }] }] }
  const started = Date.now()
  const enriched = await enrichWorkbenchMetrics(doc, {
    // 永远不返回的接口：只能靠超时兜底
    fetchQuote: () => new Promise(() => {}),
    timeoutMs: 40,
  })
  assert.ok(Date.now() - started < 1000, '应当按 timeoutMs 提前放弃，而不是一直等下去')
  assert.equal(enriched.modules[0].metrics, undefined)
})

test('composeWorkbenchAnswer 有实时数值时说明取到了几个', () => {
  const doc = {
    name: '行情工作台',
    modules: [
      { title: '市场速览', items: [], metrics: [{ label: '上证指数', value: '3320.42' }, { label: '深证成指' }] },
      { title: '天气', items: ['通勤'] },
    ],
  }
  const html = composeWorkbenchAnswer(doc)
  assert.match(html, /其中 1 个指标已是实时数值/)
  assert.ok(!html.includes('补上数据源后就会显示实时数值'))
})

// ── 从字段名反推能取数的指标（弱模型只写 items 不声明 metrics）─────────────────

const stockTokens = new Set(['上证指数', '深证成指', '美股'])
const infer = doc => inferWorkbenchMetrics(doc, { isStockToken: value => stockTokens.has(String(value).trim()) })

test('inferWorkbenchMetrics 把字段里的指数认成行情指标', () => {
  const doc = { name: '行情工作台', modules: [{ title: '指数行情', items: ['上证指数', '深证成指', '成交额'] }] }
  const { modules } = infer(doc)
  assert.deepEqual(modules[0].metrics, [
    { label: '上证指数', kind: 'stock', query: '上证指数' },
    { label: '深证成指', kind: 'stock', query: '深证成指' },
  ], '认不出的字段（成交额）不硬塞指标')
})

test('inferWorkbenchMetrics 从天气字段里抠出城市，并按词推断取哪个数值', () => {
  const doc = {
    name: '天气工作台',
    modules: [
      { title: '深圳天气', items: ['气温', '湿度'] },
      { title: '通勤', items: ['深圳今日气温', '上海天气状况'] },
      { title: '无地名', items: ['气温'] },
    ],
  }
  const { modules } = infer(doc)
  // 字段里没有地名时退回模块标题里的城市
  assert.deepEqual(modules[0].metrics.map(metric => [metric.query, metric.field]), [['深圳', 'temperature'], ['深圳', 'humidity']])
  assert.deepEqual(modules[1].metrics.map(metric => [metric.query, metric.field]), [['深圳', 'temperature'], ['上海', 'condition']])
  assert.equal(modules[2].metrics, undefined, '抠不出城市就不加指标，避免拿「气温」当地名去查')
})

test('inferWorkbenchMetrics 不重复添加模型已经声明的指标', () => {
  const doc = {
    name: '行情工作台',
    modules: [{
      title: '指数行情',
      items: ['上证指数'],
      metrics: [{ label: '上证指数', kind: 'stock', query: '上证指数', field: 'changePct' }],
    }],
  }
  const { modules } = infer(doc)
  assert.equal(modules[0].metrics.length, 1)
  assert.equal(modules[0].metrics[0].field, 'changePct', '已声明的取数口径要保留')
})

// ── 模块的展示形态（blocks）──────────────────────────────────────────────────

test('normalizeWorkbench 保留模型挑的表格，并把行列对齐', () => {
  const doc = normalizeWorkbench({
    name: '项目管理工作台',
    modules: [{
      title: '任务清单',
      blocks: [{
        type: 'table',
        columns: ['任务', '负责人', '状态'],
        // 第二行少一格、第三行全空、第四行多一格
        rows: [['登录改版', '张三', '进行中'], ['接口联调', '李四'], ['', '', ''], ['回归测试', '王五', '待开始', '多出来的']],
      }],
    }],
  })
  assert.deepEqual(doc.modules[0].blocks, [{
    type: 'table',
    columns: ['任务', '负责人', '状态'],
    rows: [['登录改版', '张三', '进行中'], ['接口联调', '李四', ''], ['回归测试', '王五', '待开始']],
  }], '空的单元格补空串、空行丢掉、多出来的列截掉')
  assert.deepEqual(doc.modules[0].items, [], '只有展示块的模块也要保留，items 不能是 undefined')
})

test('normalizeWorkbench 归一 list / progress / timeline，脏值直接丢掉', () => {
  const doc = normalizeWorkbench({
    name: '风险工作台',
    modules: [{
      title: '风险与进度',
      blocks: [
        {
          type: 'list',
          entries: [
            { title: '供应商交付延期', meta: '采购部 · 12/05', status: 'risk' },
            { title: '人员缺口', status: 'unknown' },
            { title: '', status: 'ok' },
          ],
        },
        { type: 'progress', bars: [{ label: '预算执行', value: 138 }, { label: '开发完成', value: -5 }, { label: '测试覆盖', value: 62.4 }] },
      ],
    }],
  })
  assert.deepEqual(doc.modules[0].blocks[0], {
    type: 'list',
    entries: [{ title: '供应商交付延期', meta: '采购部 · 12/05', status: 'risk' }, { title: '人员缺口' }],
  }, '没标题的条目丢掉，非法 status 不写进结构')
  assert.deepEqual(doc.modules[0].blocks[1], {
    type: 'progress',
    bars: [{ label: '预算执行', value: 100 }, { label: '开发完成', value: 0 }, { label: '测试覆盖', value: 62 }],
  }, '百分比夹在 0~100 并取整，进度条不会画出负宽度')

  const timeline = normalizeWorkbench({
    name: '里程碑',
    modules: [{
      title: '关键节点',
      blocks: [{ type: 'timeline', events: [{ time: '12/01', title: '需求评审', detail: '确认范围' }, { title: '无时间也算' }] }],
    }],
  })
  assert.deepEqual(timeline.modules[0].blocks[0].events.map(event => event.title), ['需求评审', '无时间也算'])
})

test('normalizeWorkbench 每个模块最多两块，未知形态和空块都不画', () => {
  const doc = normalizeWorkbench({
    name: '混搭',
    modules: [
      { title: '三块', blocks: [{ type: 'fields', names: ['甲'] }, { type: 'fields', names: ['乙'] }, { type: 'fields', names: ['丙'] }] },
      { title: '无效', blocks: [{ type: 'chart', data: [1, 2] }, { type: 'table', columns: ['只有一个表头'], rows: [['x']] }] },
    ],
  })
  assert.equal(doc.modules[0].blocks.length, 2, '超过两块截掉，卡片不会被撑成报告')
  assert.equal(doc.modules.length, 1, '只有无效块的模块不该占一张卡')
})

