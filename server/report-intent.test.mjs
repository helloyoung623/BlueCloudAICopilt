// 「这一轮要不要出调研报告」的判定 + 格式解析。
// 判定是纯字符串匹配，不发请求、不碰文件，所以这里只喂原话。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_REPORT_FORMAT,
  REPORT_FORMATS,
  detectReportRequest,
  parseReportFormats,
  formatAnswerHint,
  resolveFormatAnswer,
  stripFormatMentions,
  resolveReportFormats,
  resolveReportPlan,
} from './report-intent.mjs'

const wants = text => detectReportRequest(text).wants
const formats = text => detectReportRequest(text).formats

test('detectReportRequest：真实调研请求命中，默认 Word', () => {
  const cases = [
    '帮我调研一下最近国产大模型的价格变化',
    '帮我做一份 2026 年国内大模型价格战的调研报告',
    '给我整理一份储能行业的市场分析',
    '帮我调研一下 2026 年国内大模型价格战',
    '请帮我出一份跨境电商竞品调研',
    '梳理一下 2026 年新能源车企的现状',
    '帮我盘点一下今年国内云厂商的格局',
    '替我研究一下固态电池的产业趋势，输出一份深度研究',
    // 「为什么」是正常的调研问题，不该被当成「问概念」挡掉。
    '调研一下为什么新能源车涨价',
    '帮我调研新能源行业现状和趋势，为什么价格上涨？',
    // 以「调研」开头、后面带内容的祈使句。
    '调研新能源行业现状',
  ]
  for (const text of cases) {
    const result = detectReportRequest(text)
    assert.equal(result.wants, true, `应命中：${text}`)
    assert.deepEqual(result.formats, ['docx'], `默认应为 Word：${text}`)
    assert.equal(result.reason, 'report:request')
  }
})

test('detectReportRequest：普通新闻、问概念/方法、普通聊天都不命中', () => {
  const cases = [
    ['今天有什么新闻', 'no-research-word'],
    ['最近有什么科技新闻', 'no-research-word'],
    ['新能源汽车行业最近有什么新闻', 'no-research-word'],
    ['你好', 'no-research-word'],
    ['帮我把这段话翻译成英文', 'no-research-word'],
    ['梳理一下待办事项', 'no-research-word'],
    ['整理一下这份会议纪要', 'no-research-word'],
    ['帮我看看这个函数为什么报错', 'no-research-word'],
    // 问概念 / 问方法：即使带「帮我」也不出报告。
    ['什么是调研', 'concept-or-method'],
    ['调研是什么意思', 'concept-or-method'],
    ['如何做调研', 'concept-or-method'],
    ['如何做用户调研', 'concept-or-method'],
    ['调研报告怎么写', 'concept-or-method'],
    ['行业调研有哪些方法', 'concept-or-method'],
    ['帮我解释一下为什么调研很重要', 'concept-or-method'],
    // 只有名词、没有请求动作。
    ['介绍一下竞品分析', 'no-request'],
    ['为什么市场分析很重要', 'no-request'],
    ['调研报告', 'no-request'],
    ['行业分析', 'no-request'],
    ['', 'empty'],
    ['   ', 'empty'],
  ]
  for (const [text, reason] of cases) {
    const result = detectReportRequest(text)
    assert.equal(result.wants, false, `不该命中：${text || '(空)'}`)
    assert.deepEqual(result.formats, [], `不命中时不带格式：${text || '(空)'}`)
    assert.equal(result.reason, reason, `原因不符：${text || '(空)'}`)
  }
})

test('parseReportFormats：显式格式优先，未指定默认 Word，「各一份」只在没点名时代表全部', () => {
  assert.equal(DEFAULT_REPORT_FORMAT, 'docx')
  assert.deepEqual(REPORT_FORMATS, ['docx', 'pdf', 'md'])

  assert.deepEqual(parseReportFormats('帮我调研一下，输出 PDF'), ['pdf'])
  assert.deepEqual(parseReportFormats('给我一份 markdown 版本'), ['md'])
  assert.deepEqual(parseReportFormats('要 word 文件'), ['docx'])
  assert.deepEqual(parseReportFormats('导出成 .md'), ['md'])
  // 多格式按 REPORT_FORMATS 的顺序稳定输出，与用户写的顺序无关。
  assert.deepEqual(parseReportFormats('PDF 和 markdown 各来一份'), ['pdf', 'md'])
  assert.deepEqual(parseReportFormats('三种格式都来一份'), ['docx', 'pdf', 'md'])
  assert.deepEqual(parseReportFormats('每种格式各一份'), ['docx', 'pdf', 'md'])
  // 点名了两种就说这两种，不能因为「各一份」把第三种也加上。
  assert.deepEqual(parseReportFormats('PDF 和 Word 各一份'), ['docx', 'pdf'])
  assert.deepEqual(parseReportFormats('帮我调研新能源，PDF和Word各一份'), ['docx', 'pdf'])
  // 没提格式 → 默认 Word；提了「报告」但没有格式词也一样。
  assert.deepEqual(parseReportFormats('帮我做一份调研报告'), ['docx'])
})

test('parseReportFormats：否定只作用于本小句，不误伤后面的肯定要求', () => {
  // 这几条是验收明确要求的组合。
  assert.deepEqual(parseReportFormats('帮我调研新能源，不要PDF，Word和Markdown'), ['docx', 'md'])
  assert.deepEqual(parseReportFormats('帮我调研新能源，不要Word，PDF和Markdown'), ['pdf', 'md'])
  assert.deepEqual(parseReportFormats('帮我调研新能源，不要PDF，其他格式都要'), ['docx', 'md'])

  assert.deepEqual(parseReportFormats('不要 PDF，给 Word 就行'), ['docx'])
  assert.deepEqual(parseReportFormats('不用 markdown，给我 pdf'), ['pdf'])
  // 否定可以覆盖同一个并列结构里的多个格式。
  assert.deepEqual(parseReportFormats('不要 Word 和 Markdown，只要 PDF'), ['pdf'])
  // 只否定一种、也没提别的：默认 Word，但被否定的格式不能回来。
  assert.deepEqual(parseReportFormats('不需要 PDF'), ['docx'])
  assert.deepEqual(parseReportFormats('不要PDF'), ['docx'])
  assert.deepEqual(parseReportFormats('不要 Word，其他格式都要'), ['pdf', 'md'])
})

test('detectReportRequest：格式要求跟着命中的调研请求一起返回', () => {
  assert.deepEqual(formats('帮我调研一下固态电池，输出 PDF'), ['pdf'])
  assert.deepEqual(formats('帮我做一份行业分析，Word 和 Markdown 各一份'), ['docx', 'md'])
  // 解释型提问即使带格式词也不出报告。
  assert.equal(wants('什么是竞品分析？给我一份 PDF'), false)
  assert.deepEqual(formats('什么是竞品分析？给我一份 PDF'), [])
})

test('resolveReportFormats：只排除 Word、没说替代格式时不猜，交给上层去问', () => {
  const request = detectReportRequest('帮我调研新能源，不要Word')
  assert.equal(request.wants, true)
  assert.deepEqual(request.formats, [], '不能默认回 Word')
  assert.equal(request.formatChoice, 'needs-choice')
  assert.deepEqual(request.formatCandidates, ['pdf', 'md'])
  assert.deepEqual(request.excludedFormats, ['docx'])

  const resolved = resolveReportFormats('帮我调研新能源，不要Word')
  assert.equal(resolved.choice, 'needs-choice')
  assert.deepEqual(resolved.candidates, ['pdf', 'md'])

  // 默认 Word 仍然可用时照旧；否定别的格式不影响默认值。
  assert.deepEqual(parseReportFormats('不需要 PDF'), ['docx'])
  assert.deepEqual(parseReportFormats('不要 PDF'), ['docx'])
  // 只剩一种时不算猜：没有第二种可选。
  assert.equal(resolveReportFormats('不要 Word，也不要 PDF').choice, 'only-remaining')
  assert.deepEqual(parseReportFormats('不要 Word，也不要 PDF'), ['md'])
  // 三种都被排除 → 同样要问，不能生成。
  assert.equal(resolveReportFormats('不要 Word，也不要 PDF，也不要 Markdown').choice, 'needs-choice')
  assert.deepEqual(resolveReportFormats('不要 Word，也不要 PDF，也不要 Markdown').formats, [])
  // 点名了替代格式就按点名的来。
  assert.deepEqual(parseReportFormats('帮我调研新能源，不要Word，用 Markdown'), ['md'])
  assert.deepEqual(parseReportFormats('不要 Word，其他格式都要'), ['pdf', 'md'])
})

test('resolveFormatAnswer：只回「用 PDF」时接上上一轮还差格式的调研请求', () => {
  const prior = '帮我调研新能源，不要Word'
  const base = [
    { role: 'user', content: prior },
    { role: 'assistant', content: '<p>需要 PDF 还是 Markdown？</p>' },
  ]
  assert.deepEqual(resolveFormatAnswer([...base, { role: 'user', content: '用 PDF' }], '用 PDF'), {
    question: prior, format: 'pdf', index: 0,
  })
  assert.deepEqual(resolveFormatAnswer([...base, { role: 'user', content: 'Markdown 就行' }], 'Markdown 就行'), {
    question: prior, format: 'md', index: 0,
  })
  // 回到被排除的格式不接管。
  assert.equal(resolveFormatAnswer([...base, { role: 'user', content: '用 Word' }], '用 Word'), null)
  // 上一轮不是「还差格式」的调研请求（默认 Word）不接管。
  assert.equal(resolveFormatAnswer([
    { role: 'user', content: '帮我调研新能源' },
    { role: 'assistant', content: '<p>报告好了。</p>' },
    { role: 'user', content: '用 PDF' },
  ], '用 PDF'), null)
  // 普通对话里的「用 PDF」不接管。
  assert.equal(resolveFormatAnswer([
    { role: 'user', content: '你好' },
    { role: 'assistant', content: '<p>你好。</p>' },
    { role: 'user', content: '用 PDF' },
  ], '用 PDF'), null)
})

test('三种格式都被排除时，用户点名一种视为更正，接续原调研且只生成该格式', () => {
  const prior = '帮我调研新能源，不要Word、PDF和Markdown'
  const base = [
    { role: 'user', content: prior },
    { role: 'assistant', content: '<p>你把 Word、PDF、Markdown 都排除了…请告诉我要哪一种（Word / PDF / Markdown）。</p>' },
  ]
  // 第一轮：确实要问，且没有任何候选格式。
  const request = detectReportRequest(prior)
  assert.equal(request.wants, true)
  assert.equal(request.formatChoice, 'needs-choice')
  assert.deepEqual(request.formatCandidates, [])
  assert.deepEqual(request.excludedFormats, ['docx', 'pdf', 'md'])

  // 第二轮：用户明确选 PDF —— 这是对上一轮排除条件的更正，不能再回 null。
  const plan = resolveReportPlan('用 PDF', [...base, { role: 'user', content: '用 PDF' }])
  assert.equal(plan.wants, true)
  assert.deepEqual(plan.formats, ['pdf'])
  assert.equal(plan.needsFormatChoice, false, '已经答过格式就不再追问')
  assert.equal(plan.formatSource, 'answer')
  // 原话逐字保留：主题还在，不需要（也不允许）删句重拼。
  assert.equal(plan.question, prior)
  assert.deepEqual(plan.excludedFormats, ['docx', 'pdf', 'md'], '旧排除条件只留作记录，不再参与决定本轮格式')

  // 选 Word / Markdown 同样是更正。
  for (const [reply, format] of [['用 Word', 'docx'], ['Markdown 就行', 'md']]) {
    const picked = resolveReportPlan(reply, [...base, { role: 'user', content: reply }])
    assert.deepEqual(picked.formats, [format], `${reply} 应被接住`)
    assert.equal(picked.question, prior)
  }
})

test('复现一：整句里带格式否定时，回「用 PDF」不再追问，且原话里的主题完整保留', () => {
  // 这句话没有逗号，整句是一段：「但不要Word、PDF和Markdown」和主题在同一小句里。
  // 旧实现按小句删除格式说明，整句被删光，于是又回到 needs-choice，第二次追问格式。
  const prior = '帮我调研新能源但不要Word、PDF和Markdown'
  assert.equal(detectReportRequest(prior).formatChoice, 'needs-choice')

  const messages = [
    { role: 'user', content: prior },
    { role: 'assistant', content: '<p>你把 Word、PDF、Markdown 都排除了，请告诉我要哪一种。</p>' },
    { role: 'user', content: '用 PDF' },
  ]
  const plan = resolveReportPlan('用 PDF', messages)
  assert.equal(plan.question, prior, '原话必须一字不差地保留')
  assert.equal(plan.wants, true)
  assert.deepEqual(plan.formats, ['pdf'])
  assert.equal(plan.needsFormatChoice, false)
  assert.match(plan.question, /新能源/, '主题不能丢')

  // 接续说明是追加的：展示副本只留主题，旧格式要求不抄给模型（否则模型以为 PDF 又被排除）。
  assert.equal(stripFormatMentions(plan.question), '帮我调研新能源')
  const hint = formatAnswerHint(plan.question, plan.formats[0])
  assert.match(hint, /帮我调研新能源/)
  assert.match(hint, /只输出 PDF 格式/)
  assert.doesNotMatch(hint, /不要Word/, '提示里不复述旧排除条件，避免模型以为又不能给 PDF')
  // 状态里的原话仍是逐字的，展示副本另算。
  assert.equal(plan.question, prior)
})

test('复现二：整句里同时有主题、排除条件和额外要求时，回「用 PDF」只更正格式', () => {
  const prior = '帮我调研新能源不要Word、PDF和Markdown，重点分析价格趋势'
  assert.equal(detectReportRequest(prior).formatChoice, 'needs-choice')

  const messages = [
    { role: 'user', content: prior },
    { role: 'assistant', content: '<p>你把三种格式都排除了，请告诉我要哪一种。</p>' },
    { role: 'user', content: '用 PDF' },
  ]
  const plan = resolveReportPlan('用 PDF', messages)
  assert.equal(plan.question, prior, '不允许删句重拼：主题与额外要求都要在')
  assert.equal(plan.wants, true, '仍然是调研请求（旧实现会因为只剩「重点分析价格趋势」而判不出来）')
  assert.deepEqual(plan.formats, ['pdf'])
  assert.match(plan.question, /新能源/)
  assert.match(plan.question, /重点分析价格趋势/)
})

test('resolveReportPlan：不是格式追问的一轮行为不变', () => {
  // 普通聊天里的「用 PDF」不接管。
  const chat = resolveReportPlan('用 PDF', [
    { role: 'user', content: '你好' },
    { role: 'assistant', content: '<p>你好。</p>' },
    { role: 'user', content: '用 PDF' },
  ])
  assert.equal(chat.wants, false)
  assert.deepEqual(chat.formats, [])
  assert.equal(chat.question, '用 PDF')
  assert.equal(chat.answer, null)

  // 上一轮本来就是默认 Word（没有追问过格式）时也不接管。
  const noAsk = resolveReportPlan('用 PDF', [
    { role: 'user', content: '帮我调研新能源' },
    { role: 'assistant', content: '<p>报告好了。</p>' },
    { role: 'user', content: '用 PDF' },
  ])
  assert.equal(noAsk.answer, null)
  assert.deepEqual(noAsk.formats, [])

  // 普通调研请求不受影响。
  const normal = resolveReportPlan('帮我调研新能源', [{ role: 'user', content: '帮我调研新能源' }])
  assert.equal(normal.wants, true)
  assert.deepEqual(normal.formats, ['docx'])
  assert.equal(normal.question, '帮我调研新能源')
})

test('只排除 Word 的旧行为不回归：仍是 needs-choice，选 PDF / Markdown 后只出这一种', () => {
  const prior = '帮我调研新能源，不要Word'
  assert.equal(detectReportRequest(prior).formatChoice, 'needs-choice')
  const base = [
    { role: 'user', content: prior },
    { role: 'assistant', content: '<p>你要求不要 Word…需要 PDF 还是 Markdown？</p>' },
  ]
  for (const [reply, format] of [['用 PDF', 'pdf'], ['Markdown 就行', 'md']]) {
    const plan = resolveReportPlan(reply, [...base, { role: 'user', content: reply }])
    assert.deepEqual(plan.formats, [format], `${reply} 应接续为 ${format}`)
    assert.equal(plan.question, prior)
    assert.equal(plan.needsFormatChoice, false)
  }
  // 这一轮只给了两个候选，回到被排除的 Word 仍视为含糊，不接管。
  assert.equal(resolveFormatAnswer([...base, { role: 'user', content: '用 Word' }], '用 Word'), null)
})

test('口语时事报告：明确交付动作才走既有调研报告路由，格式照旧', () => {
  for (const text of ['今天发生了什么大事，分析研究形成报告','今天发生了什么大事，调研分析形成报告','今日有什么重大事件，形成一份Word报告']) {
    assert.equal(wants(text),true,text)
    assert.deepEqual(formats(text),['docx'],text)
  }
  assert.deepEqual(formats('今天发生了什么大事，分析研究形成PDF报告'),['pdf'])
  for (const text of ['今天发生了什么大事','今天发生了什么大事，不需要形成报告','今天发生了什么大事，怎么形成报告','今天分析一下这段代码']) assert.equal(wants(text),false,text)
})
