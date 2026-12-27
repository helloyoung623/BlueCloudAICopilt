// 与只读资料问答的单文件上限一致。字段只作为数据，保留引号内的原始换行。
const MAX_CHARS = 12000

export function parseCsv(text, delimiter = ',') {
  if (typeof text !== 'string' || text.length > MAX_CHARS) throw new Error('CSV 内容无效或超过读取上限。')
  if (delimiter !== ',' && delimiter !== '\t') throw new Error('仅支持逗号或制表符分隔。')
  const rows = []
  let row = [], field = '', quoted = false, closed = false
  for (let i = text.startsWith('\uFEFF') ? 1 : 0; i <= text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === undefined) throw new Error('CSV 的双引号没有闭合。')
      if (ch !== '"') field += ch
      else if (text[i + 1] === '"') { field += '"'; i++ }
      else { quoted = false; closed = true }
    } else if (ch === delimiter || ch === '\r' || ch === '\n' || ch === undefined) {
      // 跳过空物理行，包括 CRLF 的第二个字符。显式空字段 "" 和末尾逗号仍计入记录。
      if (ch !== delimiter && !row.length && !field && !closed) continue
      row.push(field)
      field = ''
      closed = false
      if (ch !== delimiter) { rows.push(row); row = [] }
    } else if (closed || (ch === '"' && field)) {
      throw new Error('CSV 的双引号位置不正确。')
    } else if (ch === '"') quoted = true
    else field += ch
  }
  const headers = rows.shift()?.map(name => name.trim())
  if (!headers || headers.includes('')) throw new Error('CSV 缺少表头或存在空列名。')
  if (new Set(headers).size !== headers.length) throw new Error('CSV 存在重复列名。')
  const bad = rows.findIndex(row => row.length !== headers.length)
  if (bad !== -1) throw new Error(`CSV 第 ${bad + 1} 条数据记录的列数与表头不一致。`)
  return { headers, rows }
}

const MAX_NUMBER_CHARS = 64
// 定点整数额外预留小数位。若均值是有限小数，除数最多为记录数，
// 它的因子 2 或 5 的个数不超过 log2(MAX_CHARS)，因此无需截断。
const SCALE = MAX_NUMBER_CHARS + Math.ceil(Math.log2(MAX_CHARS))

function decimal(raw, record) {
  if (raw.length > MAX_NUMBER_CHARS || !/^[+-]?(?:(?:\d+|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d+)?|\.\d+)$/.test(raw)) {
    throw new Error(`CSV 第 ${record} 条数据记录的统计值不是有效数字或过长。请使用不含单位的十进制数字。`)
  }
  const [whole, fraction = ''] = raw.replaceAll(',', '').split('.')
  return BigInt(whole + fraction.padEnd(SCALE, '0'))
}

function format(value, scale = SCALE) {
  const digits = (value < 0n ? -value : value).toString().padStart(scale + 1, '0')
  const fraction = scale === SCALE ? digits.slice(-scale).replace(/0+$/, '') : digits.slice(-scale)
  return (value < 0n ? '-' : '') + digits.slice(0, -scale) + (fraction ? '.' + fraction : '')
}

function summarize({ key, rows, count, sum, min, max }, metrics) {
  const values = {}
  const result = { key, rows, count, empty: rows - count, values }
  if (!count || min === undefined) return result
  if (metrics.includes('sum')) values.sum = format(sum)
  if (metrics.includes('min')) values.min = format(min)
  if (metrics.includes('max')) values.max = format(max)
  if (metrics.includes('avg')) {
    const divisor = BigInt(count)
    if (sum % divisor === 0n) values.avg = format(sum / divisor)
    else {
      // 非有限小数只在最终结果四舍五入，负数方向与正数对称。
      const unit = divisor * 10n ** BigInt(SCALE - 6)
      const rounded = (sum + (sum < 0n ? -unit : unit) / 2n) / unit
      values.avg = format(rounded, 6)
      result.approx = true
    }
  }
  return result
}

export function aggregateCsv({ headers, rows }, { groupBy, column, metrics = [] } = {}) {
  const groupIndex = headers.indexOf(groupBy)
  const valueIndex = headers.indexOf(column)
  if (groupBy != null && groupIndex < 0) throw new Error('CSV 中找不到指定的分组列。')
  if (column != null && valueIndex < 0) throw new Error('CSV 中找不到指定的统计列。')
  if (!Array.isArray(metrics) || metrics.some(metric => !['sum', 'avg', 'min', 'max'].includes(metric))) {
    throw new Error('不支持指定的 CSV 统计方式。')
  }
  const groups = new Map()
  function groupFor(key) {
    if (!groups.has(key)) groups.set(key, { key, rows: 0, count: 0, sum: 0n })
    return groups.get(key)
  }
  if (groupIndex < 0) groupFor(null)
  for (const [index, row] of rows.entries()) {
    const group = groupFor(groupIndex < 0 ? null : row[groupIndex].trim())
    group.rows++
    if (valueIndex < 0) { group.count++; continue }
    const raw = row[valueIndex].trim()
    if (!raw) continue
    const value = decimal(raw, index + 1)
    if (!group.count || value < group.min) group.min = value
    if (!group.count || value > group.max) group.max = value
    group.sum += value
    group.count++
  }
  return { groups: Array.from(groups.values(), group => summarize(group, metrics)), rows: rows.length }
}
