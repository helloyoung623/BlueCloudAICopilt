// 「项目看板」的确定性 9 图样例：与本地演示代理共用的同一套数据。
//
// 用途：线上演示「工作台生成时逐步预览布局和内容」时，用户发起「项目看板」类请求，
// 服务端按同一组图表分阶段下发 workbench.preview，前端就能稳定复现 9 张 ChartBlock
// 从点阵球、拖选框到逐笔绘制的完整过程，而不受模型每次自由发挥的影响。
// 其它工作台请求仍走 page-generator 的真实模型生成。

import { normalizeSpec } from './spec.mjs'

export const PROJECT_BOARD_TITLE = '项目看板'
export const PROJECT_BOARD_PURPOSE = '跟踪目标、任务构成和交付节奏。'
export const PROJECT_BOARD_INTENT = '项目负责人先看交付趋势与目标达成率，再看任务构成与活跃度，因此关键指标三列并排、长趋势独占一行、构成与进度两列。'

const weeks = Array.from({ length: 20 }, (_, i) => `第${i + 1}周`)
const daily = weeks.flatMap((_, i) => Array.from({ length: 7 }, (_, j) => (
  j >= 5 ? ((i + j) % 6 === 0 ? 1 : 0) : ((i * 7 + j * 3 + i * j) % 8) + (i % 3)
)))
const totals = weeks.map((_, i) => daily.slice(i * 7, i * 7 + 7).reduce((a, b) => a + b, 0))

export const PROJECT_BOARD_CHARTS = [
  { title: '累计交付', kind: 'area', labels: weeks, values: totals.map((_, i) => totals.slice(0, i + 1).reduce((a, b) => a + b, 0)), unit: '项' },
  { title: '每周新增任务', kind: 'bars', labels: weeks, values: [20, 25, 19, 34, 28, 41, 29, 24, 35, 28, 32, 35, 43, 36, 40, 39, 38, 41, 36, 41], unit: '项' },
  { title: '待处理风险', kind: 'line', labels: weeks, values: [12, 18, 14, 16, 26, 22, 25, 29, 20, 23, 22, 15, 13, 16, 15, 18, 20, 15, 16, 13], unit: '项' },
  { title: '近 20 周交付趋势', kind: 'trend', labels: weeks, values: totals, unit: '项' },
  { title: '项目目标达成率', kind: 'rings', labels: ['需求确认', '开发联调', '验收交付'], values: [92, 81, 64] },
  { title: '任务状态分布', kind: 'donut', labels: ['已完成', '进行中', '待启动', '有风险'], values: [461, 122, 68, 13], unit: '项' },
  { title: '团队效能评分', kind: 'radar', labels: ['交付效率', '质量', '响应速度', '协作', '资源利用', '进度控制'], values: [88, 82, 95, 76, 69, 89] },
  { title: '任务交付漏斗', kind: 'funnel', labels: ['全部任务', '已启动', '开发完成', '测试通过', '验收交付'], values: [664, 596, 527, 496, 461], unit: '项' },
  { title: '交付活跃度', kind: 'heatmap', labels: weeks, values: daily, unit: '项' },
]

/** 哪些请求命中确定性「项目看板」样例。 */
export function isProjectBoardRequest(text) {
  return /(项目看板|项目交付看板)/.test(String(text ?? ''))
}

/**
 * 构造前 step 张图表的页面结构（step 0~9）。
 * 布局与本地演示代理一致：3 列指标 → 长趋势独占一行 → 2+2 构成与评分 → 热力图独占一行。
 */
export function buildProjectBoardTree(step = PROJECT_BOARD_CHARTS.length) {
  const count = Math.max(0, Math.min(PROJECT_BOARD_CHARTS.length, Number(step) || 0))
  const children = []
  let row = null
  for (let i = 0; i < count; i += 1) {
    const chart = { component: 'ChartBlock', props: { ...PROJECT_BOARD_CHARTS[i], sample: true } }
    if ([0, 4, 6].includes(i)) {
      row = { component: 'GridRow', props: { cols: i === 0 ? 3 : 2, gap: 16 }, children: [] }
      children.push(row)
    }
    if (i === 3 || i === 8) children.push(chart)
    else row.children.push(chart)
  }
  return {
    title: PROJECT_BOARD_TITLE,
    purpose: PROJECT_BOARD_PURPOSE,
    intent: PROJECT_BOARD_INTENT,
    tree: { component: 'Page', children },
  }
}

/** 返回通过 normalizeSpec 校验的摊平节点表，供 workbench.preview / workbench.build 使用。 */
export function buildProjectBoardSpec(step = PROJECT_BOARD_CHARTS.length) {
  return normalizeSpec(buildProjectBoardTree(step)).spec
}
