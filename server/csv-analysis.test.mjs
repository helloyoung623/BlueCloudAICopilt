import test from 'node:test'
import assert from 'node:assert/strict'
import { aggregateCsv, parseCsv } from './csv-analysis.mjs'

const metrics = ['sum', 'min', 'max', 'avg']
const stats = (text, options) => aggregateCsv(parseCsv(text), { column: '金额', metrics, ...options })

test('CSV 识别 BOM、混合换行、引号内逗号、转义双引号和换行，只跳过空物理行', () => {
  assert.deepEqual(parseCsv('\uFEFF\r\n" 备注 ", 金额 \r\n\r\n"含""引号"",\r\n换行","1,230.5"\n,0\r空值,'), {
    headers: ['备注', '金额'],
    rows: [['含"引号",\r\n换行', '1,230.5'], ['', '0'], ['空值', '']],
  })
  assert.deepEqual(parseCsv('金额\n\n""\n3\n'), { headers: ['金额'], rows: [[''], ['3']] })
})

test('CSV 拒绝缺失、重复表头，未闭合或错位引号，行宽不一及超长内容，错误不泄露原文', () => {
  for (const text of ['', '\r\n', '金额, ', ' 金额 ,金额', '金额\n"隐私', '金额\n隐私"1"', '金额\n"隐私"1',
    '金额\n隐私,2', '备注,金额\n隐私', '金额\n' + '1'.repeat(12000)]) {
    assert.throws(() => parseCsv(text), error => /CSV/.test(error.message) && !error.message.includes('隐私'))
  }
})

test('CSV 分组按最先出现的顺序排列，保留空分组，全空统计列不返回伪造数字', () => {
  const csv = '地区,金额\n 华东 ,0.10\n,\n华南,"1,234.56"\n华东,.2\n华南,-34.56\n华东, \n华西,-0'
  assert.deepEqual(stats(csv, { groupBy: '地区' }), {
    rows: 7,
    groups: [
      { key: '华东', rows: 3, count: 2, empty: 1, values: { sum: '0.3', min: '0.1', max: '0.2', avg: '0.15' } },
      { key: '', rows: 1, count: 0, empty: 1, values: {} },
      { key: '华南', rows: 2, count: 2, empty: 0, values: { sum: '1200', min: '-34.56', max: '1234.56', avg: '600' } },
      { key: '华西', rows: 1, count: 1, empty: 0, values: { sum: '0', min: '0', max: '0', avg: '0' } },
    ],
  })
})

test('CSV 均值保留有限小数的全部精度，只有循环小数才标明约数，负数对称四舍五入', () => {
  for (const [raw, avg] of [['-2', '-0.666667'], ['1', '0.333333'], ['0.000001', '0.000000'], ['3.000001', '1.000000']]) {
    const { groups: [group] } = stats('金额\n0\n' + raw + '\n0', { metrics: ['avg'] })
    assert.deepEqual(group, { key: null, rows: 3, count: 3, empty: 0, values: { avg }, approx: true })
  }
  const { groups: [exact] } = stats('金额\n9007199254740993.00000001\n+0.00000002', { metrics: ['sum', 'avg'] })
  assert.deepEqual(exact.values, { sum: '9007199254740993.00000003', avg: '4503599627370496.500000015' })
  assert.equal(exact.approx, undefined)
})

test('CSV 记录数无需解析数值，特殊分组名作为普通字符串，只有表头时可返回零条', () => {
  const table = parseCsv('部门,说明\n__proto__,=1+1\nconstructor,\n__proto__,abc')
  assert.deepEqual(aggregateCsv(table, { groupBy: '部门' }), {
    rows: 3, groups: [
      { key: '__proto__', rows: 2, count: 2, empty: 0, values: {} },
      { key: 'constructor', rows: 1, count: 1, empty: 0, values: {} },
    ],
  })
  assert.deepEqual(stats('金额'), { rows: 0, groups: [{ key: null, rows: 0, count: 0, empty: 0, values: {} }] })
})

test('CSV 只接受明确的统计列和十进制数，遇到异常整次失败，按逻辑记录编号且不回显内容', () => {
  for (const raw of ['1%', '$12', '￥1', '1e4', '1,23', '12,0000', '12,345,67', '=3+4', 'NaN', '1'.repeat(65)]) {
    assert.throws(() => stats('地区,金额\n"甲\n地",1\n乙,"' + raw + '"', { groupBy: '地区' }),
      error => /第 2 条数据记录/.test(error.message) && !error.message.includes(raw))
  }
  assert.throws(() => stats('地区\n甲'), /统计列/)
  assert.throws(() => stats('金额\n2', { groupBy: '地区' }), /分组列/)
  assert.throws(() => stats('金额\n2', { metrics: ['unknown'] }), /统计方式/)
})
