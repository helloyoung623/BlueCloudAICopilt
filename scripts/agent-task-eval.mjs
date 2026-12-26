// 一行是一条用户任务。恢复、重试、审批续跑都在同一行内计数。
import { pathToFileURL } from 'node:url'
import { taskCases, runOffline } from './agent-task-cases.mjs'

const statuses = ['completed', 'partial', 'waiting_approval', 'waiting_input', 'unsupported', 'cancelled', 'failed', 'unknown']
const fraction = (numerator, denominator) => ({ numerator, denominator, rate: denominator ? numerator / denominator : null })

// 只输出固定标签和计数。证据键、文件 ID、模型原文、工具参数均不进入评测结果。
export function scoreTask({ id, expected }, trace) {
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
  const errors = Object.keys(checks).filter(key => !checks[key])
  return { id, passed: !errors.length, errors, expected: expected.status, status, runtime: outcome.status, runtimeReason: outcome.reason,
    missingEvidence: missing, hadFailure, recovered, denied, extraWrites, extraArtifacts }
}

export function summarize(rows) {
  const count = predicate => rows.filter(predicate).length
  const byStatus = Object.fromEntries(statuses.map(status => [status, count(row => row.status === status)]))
  return {
    total: rows.length, passed: count(row => row.passed), byStatus,
    completion: fraction(byStatus.completed, rows.length),
    recovery: fraction(count(row => row.recovered), count(row => row.hadFailure)),
    duplicateExecution: fraction(count(row => row.extraWrites > 0), rows.length),
    duplicateArtifact: fraction(count(row => row.extraArtifacts > 0), rows.length),
    budgetExhaustion: fraction(count(row => row.denied > 0), rows.length),
    missingEvidence: count(row => row.missingEvidence),
  }
}

export async function evaluateTasks() {
  const rows = await runOffline(async () => {
    const results = []
    for (const scenario of taskCases) {
      try {
        results.push(scoreTask(scenario, await scenario.run()))
      } catch {
        // 评测自身异常不能充当预期的业务失败，也不能跳过余下任务。
        results.push({ id: scenario.id, status: 'unknown', passed: false, errors: ['fixture_error'] })
      }
    }
    return results
  })
  return {
    mode: 'offline',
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
  const result = await evaluateTasks()
  console.log(JSON.stringify(result, null, 2))
  if (result.summary.passed !== result.summary.total || !result.summary.total) process.exitCode = 1
}
