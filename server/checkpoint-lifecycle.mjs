import { MemorySaver } from '@langchain/langgraph'
import { getCheckpointer, hasPersistentCheckpointConfig } from './checkpointer.mjs'
import { riskOf } from './tool-policy.mjs'
import { approvalRuntimes, approvalRecords, processedApprovals, approvalExpiryMs } from './approval-http.mjs'

// 普通轮次不把消息写入共享 saver。只有能发起审批的轮次需要跨进程恢复。
export async function openCheckpoint(input, env = process.env) {
  const persistent = hasPersistentCheckpointConfig(env)
    && input.activeToolNames.some(name => riskOf(name) === 'dangerous')
  return { persistent, saver: persistent ? await getCheckpointer(env) : new MemorySaver() }
}

// 只删图，不碰审批结果或工具幂等账本。存储清理异常不能把已执行改报失败。
export async function releaseCheckpoint(saver, threadId) {
  try { await saver.deleteThread(threadId); return true }
  catch { console.warn('[checkpoint] deleteThread failed'); return false }
}

// timer 只捕获 ID，不持有 graph、请求或凭证。用审批 ID 防止旧定时器误删下一张卡。
function expiryTimer(threadId, approvalId, delay) {
  const timer = setTimeout(() => expireLocalApproval(threadId, approvalId), delay)
  timer.unref?.()
  return timer
}

export function pauseLocalApproval(runtime) {
  const { threadId, approvalId } = runtime.record
  clearTimeout(runtime.expiryTimer)
  approvalRuntimes.set(threadId, runtime)
  approvalRecords.set(approvalId, runtime.record)
  runtime.expiryTimer = expiryTimer(threadId, approvalId, approvalExpiryMs)
}

function retainOutcome(record) {
  // 终态仅留轻量回执供重复确认和只读核验，另保留一个审批窗口。
  record.detail = { targetName: record.detail?.targetName }
  const timer = setTimeout(() => {
    if (approvalRecords.get(record.approvalId) !== record) return
    approvalRecords.delete(record.approvalId)
    processedApprovals.delete(record.approvalId)
  }, approvalExpiryMs)
  timer.unref?.()
}

export function finishLocalApproval(runtime) {
  const { threadId } = runtime.record
  if (runtime.running || !runtime.used || approvalRuntimes.get(threadId) !== runtime) return
  clearTimeout(runtime.expiryTimer)
  approvalRuntimes.delete(threadId)
  for (const record of approvalRecords.values()) {
    if (record.threadId !== threadId) continue
    if (record.state === 'submitted' || record.state === 'in_progress') {
      record.outcome = record.state === 'submitted' ? 'not_executed' : 'unknown'
      record.state = 'consumed'
    }
    retainOutcome(record)
  }
}

export function expireLocalApproval(threadId, approvalId, now = Date.now()) {
  const runtime = approvalRuntimes.get(threadId)
  if (!runtime || runtime.running || runtime.record.approvalId !== approvalId || runtime.record.state !== 'pending') return false
  const remaining = runtime.createdAt + approvalExpiryMs - now
  if (remaining > 0) {
    clearTimeout(runtime.expiryTimer)
    runtime.expiryTimer = expiryTimer(threadId, approvalId, remaining)
    return false
  }
  runtime.used = true
  runtime.record.state = 'expired'
  runtime.record.outcome = 'not_executed'
  finishLocalApproval(runtime)
  return true
}

// 持久化审批过期后只回收对应的暂停点。状态核验接口不触发清理。
// 必须先由 store 原子终止 pending，再验证当前 interrupt，不能只凭 threadId 或旧卡删除。
export async function releaseExpiredCheckpoint(store, graph, saver, record) {
  if (record?.state !== 'expired' || record.metadata?.checkpointReleased) return
  const { threadId, approvalId } = record
  const config = { configurable: { thread_id: threadId } }
  // 删除成功、回写前进程退出时，下一轮只需补记完成。
  if (!await saver.getTuple(config)) return store.acknowledgeCleanup(record)
  const snapshot = await graph.getState(config)
  const interrupts = snapshot.tasks?.flatMap(task => task.interrupts ?? []) ?? []
  const current = interrupts[0]?.value
  if (interrupts.length === 1 && current?.kind === 'approval' && current.approvalId === approvalId) {
    if (!await store.settleExpiredBatch(record)) return
    if (await releaseCheckpoint(saver, threadId)) await store.acknowledgeCleanup(record)
  }
}

// consumed 只证明单个工具已有回执。仅在恢复完成且图没有后继时登记本次快照，
// 重试时重新核对线程、快照版本和整批状态，不能误删同线程之后的暂停点。
export async function releaseTerminalCheckpoint(store, graph, saver, record, retry = false) {
  try {
    const { threadId } = record
    const snapshot = await graph.getState({ configurable: { thread_id: threadId } })
    const config = snapshot.config?.configurable
    if (!config?.checkpoint_id) {
      if (retry && !await saver.getTuple({ configurable: { thread_id: threadId } })) {
        await store.acknowledgeCleanup(record)
      }
      return
    }
    if (config.thread_id !== threadId || snapshot.next?.length !== 0 || snapshot.tasks?.length !== 0) return
    if (!await store.reserveTerminalCleanup(record, config.checkpoint_id, retry)) return
    if (await releaseCheckpoint(saver, threadId)) await store.acknowledgeCleanup(record)
  } catch { console.warn('[checkpoint] terminal cleanup incomplete') }
}

export async function sweepExpiredCheckpoints(store, graph, saver) {
  try {
    for (const candidate of await store.expiredCandidates()) {
      try {
        if (candidate.state === 'consumed') {
          await releaseTerminalCheckpoint(store, graph, saver, candidate, true)
          continue
        }
        const expired = candidate.state === 'expired' ? candidate : await store.markExpired(candidate)
        await releaseExpiredCheckpoint(store, graph, saver, expired)
      } catch { /* 并发认领或状态不确定时保留检查点 */ }
    }
  } catch { console.warn('[checkpoint] expiry scan failed') }
}
