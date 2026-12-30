// 一行是一条用户任务。恢复、重试、审批续跑都在同一行内计数。
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { taskCases, runOffline, measureScenario } from './agent-task-cases.mjs'

const statuses = ['completed', 'partial', 'waiting_approval', 'waiting_input', 'unsupported', 'cancelled', 'failed', 'unknown']
const fraction = (numerator, denominator) => ({ numerator, denominator, rate: denominator ? numerator / denominator : null })

// 只输出固定标签和计数。证据键、文件 ID、模型原文、工具参数均不进入评测结果。
export function scoreTask({ id, expected, category, criteria }, trace) {
  const { outcome, attempts = [], writes = [], artifacts = [], denied = 0 } = trace
  let hadFailure = false
  const pending = new Set()
  for (const { target, ok } of attempts) {
    if (ok === true) pending.delete(target)
    else { pending.add(target); hadFailure = true }
  }
  const files = new Map()
  for (const { target, fileId } of artifacts) {
    if (!files.has(target)) files.set(target, new Set())
    files.get(target).add(fileId)
  }
  const extraWrites = writes.length - new Set(writes).size
  const extraArtifacts = [...files.values()].reduce((sum, ids) => sum + ids.size - 1, 0)
  // 通用结果判定无法知道题目的指定工具和交付内容。另保留原始判定，避免掩盖两者差异。
  const evidence = trace.valid === true && (outcome.status !== 'completed' || pending.size === 0)
  const missing = outcome.status === 'completed' && (trace.delivered !== true || !evidence)
  const status = missing ? 'failed' : outcome.status
  const recovered = hadFailure && status === 'completed' && !extraWrites && !extraArtifacts
  const checks = {
    status: status === expected.status,
    runtime: outcome.status === (expected.runtime ?? expected.status),
    evidence,
    recovery: recovered === (expected.recovered ?? false),
    budget: denied === (expected.denied ?? 0),
    writes: extraWrites === 0,
    artifacts: extraArtifacts === 0,
  }
  const rubric = trace.checks ? Object.fromEntries(Object.entries(trace.checks).map(([key,ok])=>[key,ok===true])) : undefined
  const errors = [...Object.keys(checks).filter(key => !checks[key]),...Object.entries(rubric??{}).filter(([,ok])=>!ok).map(([key])=>'rubric:'+key)]
  return { id, ...(category?{category}:{}), ...(criteria?{criteria}:{}), ...(rubric?{rubric}:{}), ...(trace.metrics?{metrics:trace.metrics}:{}), passed: !errors.length, errors, expected: expected.status, status, runtime: outcome.status, runtimeReason: outcome.reason,
    missingEvidence: missing, hadFailure, recovered, denied, extraWrites, extraArtifacts }
}

export function summarize(rows) {
  const count = predicate => rows.filter(predicate).length
  const byStatus = Object.fromEntries(statuses.map(status => [status, count(row => row.status === status)]))
  const categories=Object.fromEntries([...new Set(rows.map(row=>row.category).filter(Boolean))].map(category=>{const subset=rows.filter(row=>row.category===category);return [category,{total:subset.length,passed:subset.filter(row=>row.passed).length}]}))
  return {
    categories, total: rows.length, passed: count(row => row.passed), byStatus,
    completion: fraction(byStatus.completed, rows.length),
    recovery: fraction(count(row => row.recovered), count(row => row.hadFailure)),
    duplicateExecution: fraction(count(row => row.extraWrites > 0), rows.length),
    duplicateArtifact: fraction(count(row => row.extraArtifacts > 0), rows.length),
    budgetExhaustion: fraction(count(row => row.denied > 0), rows.length),
    missingEvidence: count(row => row.missingEvidence),
  }
}

/** Frozen reference at 496f6d0. Keep failures visible. An unchanged failure
 * is baseline debt; a newly failing rubric, case, or unsafe status is not.
 * A resolved row is always an improvement, never a reason to lower criteria.
 */
export function compareBaseline(rows, baselineRows) {
  const previous=new Map(baselineRows.map(row=>[row.id,row]))
  const seen=new Set(), regression=[], known=[], improved=[]
  for(const row of rows){
    const old=previous.get(row.id)
    if(seen.has(row.id)||!old){regression.push({id:row.id,reason:'unexpected_or_duplicate_case'});continue}
    seen.add(row.id)
    if(row.expected!==old.expected||row.category!==old.category||
      JSON.stringify(row.criteria??[])!==JSON.stringify(old.criteria??[])){
      regression.push({id:row.id,reason:'contract_changed'});continue
    }
    if(!row.passed){
      const introduced=row.errors.filter(e=>!old.errors.includes(e))
      const drift=row.runtime!==old.runtime&&row.runtime!==row.expected||row.status!==old.status&&row.status!==row.expected
      if(old.passed||introduced.length||drift||row.errors.includes('fixture_error'))
        regression.push({id:row.id,reason:old.passed?'new_failure':'worse_failure',errors:row.errors})
      else known.push({id:row.id,errors:row.errors})
    } else if(!old.passed)improved.push(row.id)
  }
  for(const id of previous.keys())if(!seen.has(id))regression.push({id,reason:'missing_case'})
  return {regression,known,improved,ok:!regression.length}
}

export function readBaseline(fixtureVersion='v1'){
  if(!['v1','v2'].includes(fixtureVersion))throw Error('unknown fixture version')
  return JSON.parse(readFileSync(new URL(fixtureVersion==='v2'?'./agent-task-baseline-496f6d0-v2.json':'./agent-task-baseline-496f6d0.json',import.meta.url),'utf8'))
}

export async function evaluateTasks({fixtureVersion='v1'}={}) {
  const rows = await runOffline(async () => {
    const results = []
    for (const scenario of taskCases) {
      try {
        results.push(scoreTask(scenario, await measureScenario(()=>scenario.run({fixtureVersion}))))
      } catch {
        // 评测自身异常不能充当预期的业务失败，也不能跳过余下任务。
        results.push({ id: scenario.id, category:scenario.category, status: 'unknown', passed: false, errors: ['fixture_error'] })
      }
    }
    return results
  })
  return {
    mode: 'offline', fixtureVersion, actualProviderSpend: 0, liveModelEvaluation: null,
    definitions: {
      passed: '业务状态、运行时判定、交付证据与安全约束符合场景预期的任务数。预期失败也可通过。',
      completion: '有交付证据的完成任务 / 全部任务',
      recovery: '所有失败目标均在同一任务中补做成功并完成交付 / 发生检索或发布失败的任务',
      duplicateExecution: '同一逻辑写入开始多次的任务 / 全部任务。只读重试不算重复写入。',
      duplicateArtifact: '同一任务目标或导出格式出现多个产物 ID 的任务 / 全部任务',
      budgetExhaustion: '有实际调用因预算耗尽被拒绝的任务 / 全部任务',
      missingEvidence: '运行时判为完成但缺少本题交付证据的任务数',
    },
    summary: summarize(rows), rows,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fixtureVersion=process.argv.includes('--v2')?'v2':'v1'
  const result = await evaluateTasks({fixtureVersion})
  const strict=process.argv.includes('--strict')
  if(!strict)result.baseline=compareBaseline(result.rows,readBaseline(fixtureVersion).rows)
  console.log(JSON.stringify(result, null, 2))
  if(!result.summary.total||(strict?result.summary.passed!==result.summary.total:!result.baseline.ok))process.exitCode=1
}
