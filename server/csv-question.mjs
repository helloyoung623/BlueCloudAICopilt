import { aggregateCsv, parseCsv } from './csv-analysis.mjs'

const metricNames = new Map([
  ['合计', 'sum'], ['总计', 'sum'], ['总和', 'sum'], ['求和', 'sum'], ['总额', 'sum'],
  ['平均值', 'avg'], ['均值', 'avg'], ['平均数', 'avg'],
  ['最大值', 'max'], ['最高值', 'max'], ['最小值', 'min'], ['最低值', 'min'],
])
const labels = { sum: '合计', avg: '平均值', max: '最大值', min: '最小值' }
const countOnly = /^(?:一?共)?(?:有?多少(?:条(?:数据|记录)?|行(?:数据)?)|记录数|行数|条数|数据条数|记录条数)$/
const sourcePrefix = /^(?:这(?:份|个|张))?(?:附件|csv(?:文件)?|表格|数据表)(?:中|里)?的?[，,]?\s*/i

// 只接受完整的统计问句。列名来自原话，文件内容不能增加操作、指定其他文件或提供指令。
function requestFor(question, fileName) {
  if (question.length > 300 || /[\r\n]/.test(question)) return null
  let text = question.trim().replace(/^(?:请帮我|请你?|帮我|麻烦你)\s*/, '').replace(/[。？！?!：:]+$/, '')
  const lead = /^(汇总|统计|计算|求和|求|根据|读取|查看)(?:一下)?\s*/.exec(text)
  if (lead) text = text.slice(lead[0].length)
  if (fileName) {
    for (const name of [fileName, '「' + fileName + '」', '《' + fileName + '》', '“' + fileName + '”']) {
      if (text.startsWith(name)) { text = text.slice(name.length).replace(/^(?:中|里)?的?\s*[，,]?/, ''); break }
    }
  }
  text = text.trim().replace(sourcePrefix, '')
  const group = /^(?:按照?|每个|各)\s*(.{1,60}?)(?:分组|分类|(?=汇总|统计|计算|求和|求)|的)/.exec(text)
  if (group) text = text.slice(group[0].length).replace(/^\s*[，,]?\s*/, '')
  const action = /^(汇总|统计|计算|求和|求)(?:一下)?\s*/.exec(text)
  if (action) text = text.slice(action[0].length).replace(sourcePrefix, '')
  const groupBy = group?.[1].trim()
  if (group && !groupBy) return null
  if (countOnly.test(text)) return { groupBy, metrics: [] }
  text = text.replace(/(?:是|为)?多少(?:元)?$/, '').trim()
  const verb = action?.[1] ?? lead?.[1]
  const metrics = []
  // “总和”和“求和”里的“和”不分隔指标。
  const names = text.split(/\s*(?:[、，,]|以及|(?<!总|求)和|及|与)\s*/)
  let column = names.shift()
  const original = column
  for (const [name, key] of metricNames) {
    if (column.endsWith(name)) {
      column = column.slice(0, -name.length).replace(/的$/, '').trim()
      metrics.push(key)
      break
    }
  }
  const prefix = /^(总|平均|最高|最低)(?=.)/.exec(column)?.[1]
  if (!metrics.length && prefix) {
    column = column.slice(prefix.length)
    metrics.push(({ 总: 'sum', 平均: 'avg', 最高: 'max', 最低: 'min' })[prefix])
  }
  if (!metrics.length && (verb === '汇总' || verb === '求和')) metrics.push('sum')
  if (!metrics.length && verb === '统计' && !names.length) metrics.push('sum', 'avg', 'min', 'max')
  for (const name of names) {
    const metric = metricNames.get(name.replace(/^(?:列出|给出|计算)/, ''))
    if (!metric) return null
    metrics.push(metric)
  }
  if (!column || !metrics.length || /[，,。；;：:?!？！]|不要|忽略|不含|去掉|筛选|只看|排除|大于|小于|超过|如果|其中|再|然后|同时|并|如何|怎么/.test(column)) return null
  return { groupBy, column, original, metrics: [...new Set(metrics)] }
}

function field(headers, label) {
  if (!label || headers.includes(label)) return label
  const name = label.replace(/列$/, '').trim().replace(/^[「“"](.+)[」”"]$/, '$1')
  return headers.includes(name) ? name : null
}

function describe(group, metrics) {
  const parts = []
  const prefix = group.key === null ? '' : group.key ? JSON.stringify(group.key) + ' ' : '（空白组）'
  if (metrics.length) {
    for (const metric of metrics) {
      const value = group.values[metric]
      if (value !== undefined) parts.push(labels[metric] + (metric === 'avg' && group.approx ? '约 ' : ' ') + value)
    }
    if (!group.count) parts.push('没有可统计的数值')
    parts.push('有效 ' + group.count + ' 条' + (group.empty ? '，空白 ' + group.empty + ' 条' : ''))
  } else parts.push(group.rows + ' 条记录')
  return prefix + parts.join('，') + '。'
}

function answer(request, text, delimiter, fileName) {
  const source = fileName ? '「' + fileName + '」' : '粘贴的表格'
  try {
    const table = parseCsv(text, delimiter)
    const groupBy = field(table.headers, request.groupBy)
    // “订单总额”既可能是完整列名，也可能是在求“订单”的总额。两者冲突时不替用户选。
    if (request.column !== request.original && table.headers.includes(request.original)) return null
    const column = field(table.headers, request.column)
    // 表达不符合整列聚合时保留原来的资料问答，例如带有筛选条件的分析，不能悄悄统计全表。
    if (groupBy === null || column === null) return null
    const { groups, rows } = aggregateCsv(table, { ...request, column, groupBy })
    if (groups.length > 80) return { incomplete: true, text: source + '包含超过 80 个分组，请缩小数据范围后再统计。' }
    const lines = [source + '共 ' + rows + ' 条记录。']
    if (groupBy || column) {
      const title = (groupBy ? '按「' + groupBy + '」分组' : '') + (column ? '统计「' + column + '」' : '')
      lines.push(title + '。')
      for (const group of groups) lines.push(describe(group, request.metrics))
    }
    return { text: lines.join('\n'), incomplete: Boolean(column && !groups.some(group => group.count)) }
  } catch (error) {
    return { incomplete: true, text: source + '未能完成统计。' + error.message }
  }
}

export function csvAnswer(question, documents) {
  if (documents.length !== 1 || !/\.csv$/i.test(documents[0].name)) return null
  const { name, text } = documents[0]
  const request = requestFor(question, name)
  return request && answer(request, text, ',', name)
}

// 先识别首行统计问题和表头，避免将备注中的“创建任务”等数据当成本轮意图。
// 真正的聚合在完成鉴权、配额检查后进行。
export function pastedTableQuery(message) {
  const first = message.indexOf('\n')
  if (first < 1 || first > 300) return null
  const question = message.slice(0, first).trim()
  const request = requestFor(question)
  if (!request) return null
  const text = message.slice(first + 1).replace(/^(?: *\r?\n)+/, '')
  const end = text.indexOf('\n')
  if (end < 1 || !text.slice(end + 1).trim()) return null
  const header = text.slice(0, end)
  if (!/[,\t]/.test(header)) return null
  const delimiter = header.includes('\t') ? '\t' : ','
  // “汇总会议纪要”等普通文案也可能带逗号和换行，至少需要对应的列名。
  if ([request.groupBy, request.column].some(label => label && !header.includes(label.replace(/列$/, '').replace(/[「」“”"]/g, '').trim()))) return null
  return { question, text, delimiter, request }
}

export function pastedTableAnswer({ request, text, delimiter }) {
  return answer(request, text, delimiter) ?? { incomplete: true, text: '未能将统计要求与表头对应。请核对列名，或只粘贴需要统计的记录。' }
}
