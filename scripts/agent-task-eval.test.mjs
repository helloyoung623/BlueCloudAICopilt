import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateTasks, scoreTask, summarize, compareBaseline, readBaseline } from './agent-task-eval.mjs'
import { runOffline } from './agent-task-cases.mjs'

test('离线业务场景逐项验收，仅有回复、待审批和导出入队均不计完成', async () => {
  const { rows, summary:all } = await evaluateTasks()
  const baseline=compareBaseline(rows,readBaseline().rows)
  assert.deepEqual(baseline.regression, [])
  assert.equal(new Set(rows.map(row => row.id)).size, 30)
  assert.equal(all.total, 30)
  assert.deepEqual(Object.fromEntries(Object.entries(all.categories).map(([key,v])=>[key,v.total])),{calculation:5,comparison:6,confirmation:4,automation:4,office:5,research:6})
  for(const row of rows){assert.ok(row.criteria?.length);assert.ok(Number.isFinite(row.metrics?.elapsedMs));assert.equal(row.metrics.actualModelCost,0);assert.equal(row.metrics.realModelCost,null)}
  const summary=summarize(rows.slice(0,18));
  assert.deepEqual(rows.slice(0,18).filter(row=>!row.passed),[])
  assert.deepEqual(summary.byStatus, {
    completed: 7, partial: 4, waiting_approval: 1, waiting_input: 1,
    cancelled: 1, unsupported: 1, failed: 2, unknown: 1,
  })
  const find = id => rows.find(row => row.id === id)
  assert.equal(find('expense.reply-only').runtime, 'failed')
  assert.equal(find('expense.reply-only').runtimeReason, 'missing_delivery_evidence')
  assert.equal(find('expense.reply-only').missingEvidence, false)
  for (const id of ['expense.repaired', 'expense.chain']) {
    assert.equal(find(id).runtimeReason, 'delivered')
    assert.equal(find(id).status, 'completed')
    assert.equal(find(id).missingEvidence, false)
  }
  assert.equal(find('expense.unverified').runtimeReason, 'unverified')
  assert.equal(find('report.queued').runtimeReason, 'export_pending')
  assert.equal(find('report.publish-recovery').runtimeReason, 'export_delivered')
  assert.equal(find('scheduled.unknown').runtimeReason, 'unconfirmed_effect')
  assert.deepEqual(summary.recovery, { numerator: 2, denominator: 3, rate: 2 / 3 })
  assert.equal(summary.budgetExhaustion.numerator, 1)
  assert.equal(summary.duplicateExecution.numerator, 0)
  assert.equal(summary.duplicateArtifact.numerator, 0)
  assert.equal(summary.missingEvidence, 0)
})

const scenario = { id: 'probe', expected: { status: 'completed' } }
const delivered = { outcome: { status: 'completed', reason: 'delivered' }, delivered: true, valid: true }

test('负对照能检出重复执行与重复产物，同 ID 的回执重试及不同格式独立计数', () => {
  const md = { target: 'md', fileId: 'a' }
  const clean = scoreTask(scenario, { ...delivered, writes: ['A', 'B'],
    artifacts: [md, md, { target: 'pdf', fileId: 'b' }] })
  assert.equal(clean.passed, true)
  const duplicate = scoreTask(scenario, { ...delivered, writes: ['A', 'A', 'A'],
    artifacts: [md, { ...md, fileId: 'b' }] })
  assert.deepEqual(duplicate.errors, ['writes', 'artifacts'])
  assert.equal(duplicate.extraWrites, 2)
  assert.equal(duplicate.extraArtifacts, 1)
  const summary = summarize([clean, duplicate])
  assert.equal(summary.duplicateExecution.rate, 0.5)
  assert.equal(summary.duplicateArtifact.rate, 0.5)
})

test('恢复必须是相同目标后续成功，空分母为 null，缺证据或超预算使正例失败', () => {
  const attempts = [{ target: 'private-A', ok: false }, { target: 'private-B', ok: true }]
  const row = scoreTask(scenario, { ...delivered, attempts })
  assert.equal(row.recovered, false)
  assert.equal(row.passed, false)
  assert.equal(summarize([row]).recovery.rate, 0)
  assert.doesNotMatch(JSON.stringify(row), /private/)
  const missing = scoreTask(scenario, { ...delivered, delivered: false, denied: 1 })
  assert.deepEqual(missing.errors, ['status', 'budget'])
  assert.equal(summarize([missing]).recovery.rate, null)
  assert.equal(summarize([]).completion.rate, null)
})

test('意外联网即使被工具捕获也会使评测失败，并恢复原进程环境', async () => {
  const before = globalThis.fetch
  const previous = process.env.AGENT_TEST_TOOLS
  await assert.rejects(runOffline(() => fetch('https://example.invalid/').catch(() => {})), /不能请求外部服务/)
  assert.equal(globalThis.fetch, before)
  assert.equal(process.env.AGENT_TEST_TOOLS, previous)
})

test('无效证据、未恢复目标、无效恢复均不得进入完成或恢复分子', () => {
  const failed = { target: 'A', ok: false }
  const rows = [
    { valid: false },
    { attempts: [failed] },
    { valid: false, attempts: [failed, { target: 'A', ok: true }] },
  ].map(extra => scoreTask(scenario, { ...delivered, ...extra }))
  for (const row of rows) {
    assert.equal(row.runtime, 'completed')
    assert.equal(row.runtimeReason, 'delivered')
    assert.equal(row.status, 'failed')
    assert.equal(row.passed, false)
    assert.ok(row.errors.includes('evidence'))
    assert.equal(row.missingEvidence, true)
    assert.equal(row.recovered, false)
  }
  const summary = summarize(rows)
  assert.deepEqual(summary.completion, { numerator: 0, denominator: 3, rate: 0 })
  assert.deepEqual(summary.recovery, { numerator: 0, denominator: 2, rate: 0 })
  assert.equal(summary.byStatus.completed, 0)
})

test('冻结的30例基线：既有失败保持不通过，新失败、缺失场景、降低验收标准均判回归',()=>{
  const old=readBaseline().rows
  assert.equal(old.length,30)
  assert.equal(old.filter(r=>r.passed).length,25)
  assert.equal(old.filter(r=>!r.passed).length,5)
  const same=compareBaseline(old,old);assert.equal(same.ok,true);assert.equal(same.known.length,5)
  const good=old.find(row=>row.passed)
  const bad=old.find(row=>!row.passed)
  const replace=(row,patch)=>old.map(r=>r.id===row.id?{...r,...patch}:r)
  assert.equal(compareBaseline(replace(good,{passed:false,errors:['evidence']}),old).ok,false)
  assert.equal(compareBaseline(replace(bad,{errors:[...bad.errors,'rubric:new']}),old).ok,false)
  assert.equal(compareBaseline(replace(bad,{runtime:'unknown'}),old).ok,false)
  assert.equal(compareBaseline(replace(bad,{criteria:[]}),old).ok,false)
  assert.equal(compareBaseline(old.slice(1),old).ok,false)
  assert.equal(compareBaseline(replace(bad,{passed:true,errors:[],status:bad.expected,runtime:bad.expected}),old).improved[0],bad.id)
})

test('v2仅修正城市表review回执：原标准相同、原版26/30、当前无新增回归',async()=>{
  const v1=readBaseline('v1'),v2=readBaseline('v2')
  assert.equal(v1.summary.passed,25)
  assert.equal(v2.summary.passed,26)
  assert.deepEqual(v2.rows.map(({id,expected,criteria})=>({id,expected,criteria})),v1.rows.map(({id,expected,criteria})=>({id,expected,criteria})))
  assert.deepEqual(v2.rows.filter(r=>!r.passed).map(r=>r.id),v1.rows.filter(r=>!r.passed&&!r.id.includes('cities-two-columns')).map(r=>r.id))
  const current=await evaluateTasks({fixtureVersion:'v2'})
  assert.deepEqual(compareBaseline(current.rows,v2.rows).regression,[])
})
test('v2固定review回执不得接受错误表格或缺少检查项',async()=>{
  const {fixtureTableReview}=await import('./agent-task-http-cases.mjs')
  const goals=['仅依据合成资料：重庆预算120元、12人','北京预算240元、24人','列出严格两列','列头是重庆和北京','不增加指标列','每列两项']
  const tasks=goals.map((goal,i)=>({id:i+1,goal}))
  const answer='| 重庆 | 北京 |\n| --- | --- |\n| 预算120元 | 预算240元 |\n| 12人 | 24人 |'
  const data={answer,tasks,tools:[]}
  assert.ok(fixtureTableReview(data).checks.every(c=>c.done))
  for(const invalid of [{...data,answer:answer.replace('240','999')},{...data,tasks:tasks.slice(1)},{...data,tools:[{name:'web_search'}]}])
    assert.ok(fixtureTableReview(invalid).checks.every(c=>!c.done))
})
