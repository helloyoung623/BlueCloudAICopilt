import test from 'node:test'
import assert from 'node:assert/strict'
import {
  looksLikeClarification,
  parseClarificationVerdict,
  buildClarificationJudgeMessages,
  CLARIFICATION_JUDGE_SYSTEM,
} from './clarification.mjs'

test('宽松初筛覆盖问号与请求补充信息的常见措辞', () => {
  for (const text of [
    '希望每天几点执行？给我一个具体时刻，比如 09:00。',
    '请问您想查询哪个城市的天气呢？',
    '请告诉我收件人的邮箱地址。',
    '请提供具体的会议时间',
    '请确认一下用哪种格式',
    '请选择要删除的任务',
    '给我一个具体时刻',
    '<p>这个任务到点具体要做什么？</p>',
  ]) assert.equal(looksLikeClarification(text), true, text)
  for (const text of [
    '<p>已为您查询到北京今天晴，25℃。</p>',
    '<p>任务已创建：每天 09:00 汇总未读邮件。</p>',
    '',
    'a'.repeat(2000) + '？',
  ]) assert.equal(looksLikeClarification(text), false, text)
})

test('结构化判定解析合法题目并拒绝非法结构', () => {
  const valid = {
    needsInput: true,
    questions: [{ title: '希望每天几点执行？', type: 'single', options: ['08:00', '09:00', '10:00'], allowOther: true }],
  }
  assert.deepEqual(parseClarificationVerdict(`\`\`\`json\n${JSON.stringify(valid)}\n\`\`\``, '每天汇总邮件'), {
    needsInput: true,
    questions: [{ id: '0', title: '希望每天几点执行？', type: 'single', options: ['08:00', '09:00', '10:00'], allowOther: true }],
  })
  assert.deepEqual(parseClarificationVerdict(JSON.stringify({ needsInput: false, questions: [] })), {
    needsInput: false, questions: [],
  })
  for (const bad of [
    '不是 JSON',
    '{}',
    JSON.stringify({ needsInput: true, questions: [] }),
    JSON.stringify({ needsInput: true, questions: Array.from({ length: 5 }, () => ({ title: 'q', type: 'text' })) }),
  ]) assert.equal(parseClarificationVerdict(bad), null)
})

test('判定器输出格式瑕疵做无损归一化，不因空选项丢掉整张卡', () => {
  const emptyOptions = {
    needsInput: true,
    questions: [{ title: '请问您要查询哪个城市的天气呢？', type: 'single', options: [], allowOther: false }],
  }
  // single 没给候选 → 降级为 text，再由天气地点规则补上城市选项
  assert.deepEqual(parseClarificationVerdict(JSON.stringify(emptyOptions), '查一下天气'), {
    needsInput: true,
    questions: [{
      id: '0', title: '请问您要查询哪个城市的天气呢？', type: 'single',
      options: ['北京', '上海', '广州', '深圳'], allowOther: true,
    }],
  })
  const emptyOptionsEmail = {
    needsInput: true,
    questions: [{ title: '请问邮件正文要写什么内容？', type: 'single', options: [], allowOther: false }],
  }
  assert.deepEqual(parseClarificationVerdict(JSON.stringify(emptyOptionsEmail), '帮我写一封邮件'), {
    needsInput: true,
    questions: [{ id: '0', title: '请问邮件正文要写什么内容？', type: 'text', options: [], allowOther: false }],
  })
  const withOther = {
    needsInput: true,
    questions: [{ title: '希望几点执行？', type: 'single', options: ['08:00', '09:00', '其他'], allowOther: true }],
  }
  assert.deepEqual(parseClarificationVerdict(JSON.stringify(withOther), '创建自动化任务'), {
    needsInput: true,
    questions: [{ id: '0', title: '希望几点执行？', type: 'single', options: ['08:00', '09:00'], allowOther: true }],
  })
})

test('判定提示词明确排除顺带追问、反问句和引用里的问句', () => {
  assert.match(CLARIFICATION_JUDGE_SYSTEM, /还需要别的吗/)
  assert.match(CLARIFICATION_JUDGE_SYSTEM, /反问句/)
  assert.match(CLARIFICATION_JUDGE_SYSTEM, /引用/)
  assert.match(CLARIFICATION_JUDGE_SYSTEM, /征求评价/)
  assert.match(CLARIFICATION_JUDGE_SYSTEM, /可选的继续协助提议/)
  const messages = buildClarificationJudgeMessages({
    userText: '每天汇总未读邮件',
    answerHtml: '<p>希望每天几点执行？</p>',
    toolLog: [{ name: 'create_automation', ok: true, output: { created: false } }],
  })
  assert.equal(messages.length, 2)
  assert.equal(messages[0].role, 'system')
  assert.match(messages[1].content, /希望每天几点执行/)
  assert.match(messages[1].content, /create_automation/)
})

test('公开简单并列清单以分组作列头，详细字段不强制转置且保留引用', async()=>{
  const {publicDiscoveryListColumns,pivotPublicDiscoveryList}=await import('./clarification.mjs')
  assert.deepEqual(publicDiscoveryListColumns('重庆和北京的景点整理成表格'),['重庆','北京'])
  assert.deepEqual(publicDiscoveryListColumns('整理上海和杭州的博物馆，给我一个表格'),['上海','杭州'])
  assert.deepEqual(publicDiscoveryListColumns('重庆和北京的景点整理成表格，注明门票、开放时间'),[])
  assert.deepEqual(publicDiscoveryListColumns('重庆和北京的景点整理成表格，列名为城市、景点'),[])
  const table='<table><thead><tr><th>城市</th><th>景点</th></tr></thead><tbody><tr><td>重庆</td><td>洪崖洞 [1]</td></tr><tr><td>北京</td><td><a href="https://example.invalid/bj">故宫</a> [2]</td></tr><tr><td>重庆</td><td>大足石刻 [3]</td></tr></tbody></table>'
  const result=pivotPublicDiscoveryList(table,['重庆','北京'])
  assert.match(result,/<th>重庆<\/th><th>北京<\/th>/)
  assert.match(result,/<td>洪崖洞 \[1\]<\/td><td><a href="https:\/\/example.invalid\/bj">故宫<\/a> \[2\]<\/td>/)
  assert.match(result,/<td>大足石刻 \[3\]<\/td><td><\/td>/)
  assert.equal(pivotPublicDiscoveryList(table,[]),table)
  const complex=table.replace('<th>景点</th>','<th>景点</th><th>门票</th>')
  assert.equal(pivotPublicDiscoveryList(complex,['重庆','北京']),complex)
  const sourced=table.replace('<td>重庆</td>','<td>重庆 [1]</td>')
  assert.equal(pivotPublicDiscoveryList(sourced,['重庆','北京']),sourced)
})

test('只合并真正相邻、相同列头且结构简单的列表表格；证据分隔标题保持', async()=>{
  const {pivotPublicDiscoveryList}=await import('./clarification.mjs')
  const a='<table><thead><tr><th>甲地区</th><th>乙地区</th></tr></thead><tbody><tr><td>甲馆 [1]</td><td>乙馆 [2]</td></tr></tbody></table>'
  const b='<table><thead><tr><th>甲地区</th><th>乙地区</th></tr></thead><tbody><tr><td><a href="https://example.invalid/source">丙馆 [3]</a></td><td>丁馆 [4]</td></tr></tbody></table>'
  const groups=['甲地区','乙地区']
  const merged=pivotPublicDiscoveryList(a+'\n\n'+b,groups)
  assert.equal((merged.match(/<table>/g)||[]).length,1)
  assert.match(merged,/<td>甲馆 \[1\]<\/td><td>乙馆 \[2\]<\/td><\/tr><tr><td><a href="https:\/\/example.invalid\/source">丙馆 \[3\]<\/a><\/td><td>丁馆 \[4\]<\/td>/)
  // The real validation output had a sourcing explanation AND a heading
  // separating sourced results from common-knowledge suggestions.
  const meaningful='\n<p>说明：上述两处由同一篇报道支持。</p>\n<h3>常识性补充（非本轮检索所得，仅供参考）</h3>\n'
  assert.equal(pivotPublicDiscoveryList(a+meaningful+b,groups),a+meaningful+b)
  const complex=b.replace('<td>丁馆 [4]</td>','<td colspan="2">丁馆 [4]</td>')
  assert.equal(pivotPublicDiscoveryList(a+'\n'+complex,groups),a+'\n'+complex)
  const mismatch=b.replace('<th>乙地区</th>','<th>其他地区</th>')
  assert.equal(pivotPublicDiscoveryList(a+'\n'+mismatch,groups),a+'\n'+mismatch)
})
