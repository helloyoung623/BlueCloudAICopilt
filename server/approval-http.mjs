import { createHmac, timingSafeEqual } from 'node:crypto'
import { createPostgresApprovalStore, storeError } from './approval-store.mjs'

export const approvalRuntimes = new Map()
// 每条审批的生命周期记录（按 approvalId 索引，单进程内存）。
// state 按真实执行生命周期推进：
//   pending   等待用户决策，工具未执行
//   submitted 决定已提交，但同批危险工具尚未全部决定、整批工具还没执行（工具未执行）
//   in_progress 恢复处理中 / 该工具执行中，结果尚未收口
//   consumed  已收口，outcome 记录该工具自己的真实执行结果
//   expired   从未开始执行的 pending 超期
// 关键点：图会先收集完同批全部危险工具的决定再进 tools 节点，所以「出现下一条 interrupt」
// 只代表又要审批下一项，不代表上一项的工具已经执行。决定已提交 ≠ 工具已执行，绝不把
// submitted 直接收口成 consumed+unknown。每条记录独立于 runtime.detail，按自己的
// approvalId 回填 outcome，连续多目标时旧审批不会被新审批覆盖。
export const approvalRecords = new Map()
export const processedApprovals = new Set()
export const approvalExpiryMs = 24 * 60 * 60 * 1000

// ── 审批持久化开关 ──────────────────────────────────────────────────────────
// 只有「显式启用 + DATABASE_URL 非空 + 初始化成功」才走持久化分支。
// 任一条件不满足：本地继续进程内保证，生产继续 fail-closed，绝不静默回退到内存恢复。
let approvalStorePromise
let approvalStoreOverride = null
export function hasApprovalPersistence(env = process.env) {
  return env.AGENT_APPROVAL_PERSISTENCE === '1' && Boolean(String(env.DATABASE_URL ?? '').trim())
}
export function setApprovalStoreForTests(store) { approvalStoreOverride = store }
export function resetApprovalStoreForTests() { approvalStoreOverride = null; approvalStorePromise = undefined }
export async function getApprovalStore(env = process.env) {
  if (approvalStoreOverride) return approvalStoreOverride
  if (!hasApprovalPersistence(env)) throw storeError('PERSISTENCE_REQUIRED', '审批持久化需要 AGENT_APPROVAL_PERSISTENCE=1 与 DATABASE_URL')
  if (!approvalStorePromise) {
    approvalStorePromise = createPostgresApprovalStore({ connectionString: String(env.DATABASE_URL).trim() })
      .catch(error => { approvalStorePromise = undefined; throw error })
  }
  return approvalStorePromise
}

// 状态机 → 对外只读状态。内存记录与数据库记录走同一个映射，避免两套语义漂移。
export function statusFromRecord(record, { threadId, approvalId, now = Date.now } = {}) {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
  if (!uuid.test(String(threadId ?? '')) || typeof approvalId !== 'string' || !approvalId) {
    return { status: 'invalid', error: '请求格式错误' }
  }
  if (!record || record.threadId !== threadId) {
    return { status: 'unavailable', code: 'APPROVAL_RUNTIME_NOT_FOUND', approvalId, threadId, error: '原审批的运行时记录已丢失（服务可能已重启），无法确认删除是否已执行或正在进行，请不要直接重复删除；请先确认实际结果' }
  }
  const detail = record.detail ?? record
  const targetName = detail.targetName ? { targetName: detail.targetName } : {}
  if (record.state === 'in_progress') {
    return { status: 'in_progress', code: 'APPROVAL_IN_PROGRESS', approvalId, threadId, error: '该操作正在处理中，结果尚未确认', ...targetName }
  }
  if (record.state === 'consumed') {
    return { status: 'consumed', approvalId, threadId, outcome: record.outcome ?? 'unknown', error: '该审批已处理，无待确认操作', ...targetName }
  }
  if (record.state === 'submitted') {
    return { status: 'submitted', code: 'APPROVAL_DECISION_SUBMITTED', approvalId, threadId, error: '该审批的决定已提交，正在等待同批其他审批完成后统一执行，删除尚未执行；无需重复确认，也不要重复发起删除。', ...targetName }
  }
  if (record.state === 'expired') {
    return { status: 'expired', code: 'APPROVAL_EXPIRED', approvalId, threadId, outcome: 'not_executed', error: '确认已过期，请重新发起' }
  }
  // 只在这里判断 pending 的过期：expiresAt 是唯一事实来源；旧内存记录没有它时
  // 才回退到 createdAt + 24h。in_progress / submitted / consumed 已在上面提前返回，
  // 不会因为时间过去被改写成 expired 或可重新发起。
  const expiresAt = Number(record.expiresAt ?? ((record.createdAt ?? 0) + approvalExpiryMs))
  const at = typeof now === 'function' ? now() : now
  if (expiresAt <= at) {
    return { status: 'expired', code: 'APPROVAL_EXPIRED', approvalId, threadId, outcome: 'not_executed', error: '确认已过期，请重新发起' }
  }
  return {
    status: 'pending',
    approvalId,
    threadId,
    ...(detail.targetName ? { targetName: detail.targetName } : {}),
    ...(detail.label ? { label: detail.label } : {}),
    ...(detail.summary ? { summary: detail.summary } : {}),
    // conversationKey 不进数据库，也不在元数据里保存，恢复后的核验不会下发它。
  }
}

export function conversationToken(payload) {
  const secret = String(process.env.MODEL_SWITCH_SECRET ?? '').trim()
  if (secret.length < 32) throw new Error('缺少有效的 MODEL_SWITCH_SECRET，无法签发对话授权')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const signature = createHmac('sha256', secret).update(body).digest('base64url')
  return `${body}.${signature}`
}
export function readConversationToken(token) {
  try {
    const [body, signature] = String(token ?? '').split('.')
    if (!body || !signature) return null
    const expected = createHmac('sha256', String(process.env.MODEL_SWITCH_SECRET ?? '').trim()).update(body).digest()
    const supplied = Buffer.from(signature, 'base64url')
    if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null
    const value = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    return typeof value.id === 'string' && typeof value.allowDelete === 'boolean' ? value : null
  } catch { return null }
}
// 只读审批状态核验：刷新后前端不能仅凭 localStorage 恢复可点击按钮，
// 必须先来这里查服务端的真实状态。此函数绝不改动记录/runtime：不批准、不恢复 graph、
// 不执行工具、不消费 approval、不刷新过期时间；只看现有内存生命周期记录。
// 状态优先级按真实执行生命周期：
//   in_progress（执行中，哪怕已登记 processed/占位或已过有效期）
//   → consumed（已收口，保留真实 outcome；绝不因时间到了被改写成"过期可重新发起"）
//   → submitted（决定已提交但同批工具尚未执行：既不是待审批，也不是结果未知；不给按钮）
//   → expired（仅从未开始执行的 pending 审批超期）
//   → pending。
// 无内存记录（服务重启/记录丢失）明确"无法恢复"，且不能确认此前是否已执行或正在执行，
// 绝不能提示用户直接重复发起删除，也绝不伪造一条新审批。
export function inspectApprovalStatus({ threadId, approvalId, now = Date.now }) {
  return statusFromRecord(approvalRecords.get(approvalId), { threadId, approvalId, now })
}

export function createApprovalStatusHandler(sendJson) {
  async function handleApprovalStatus(req, res) {
    let url
    try { url = new URL(req.url ?? '/', 'http://127.0.0.1') } catch { sendJson(res, 400, { status: 'invalid', error: '请求格式错误' }); return }
    const threadId = url.searchParams.get('threadId')
    const approvalId = url.searchParams.get('approvalId')
    if (hasApprovalPersistence()) {
      // 只读核验：不推进 graph、不批准、不执行工具、不刷新过期时间。
      let result
      try {
        const store = await getApprovalStore()
        const record = await store.getApproval({ threadId, approvalId })
        result = statusFromRecord(record, { threadId, approvalId })
      } catch {
        result = { status: 'unavailable', code: 'APPROVAL_PERSISTENCE_UNAVAILABLE', approvalId, threadId, error: '审批持久化存储不可用，无法确认此前删除是否已执行或正在进行，请不要直接重复删除；请先确认实际数据' }
      }
      sendJson(res, result.status === 'invalid' ? 400 : 200, result)
      return
    }
    // 未启用持久化时，生产明确无法恢复，绝不凭内存给出可点击状态。
    if (process.env.VERCEL_ENV === 'production') {
      sendJson(res, 200, { status: 'unavailable', code: 'APPROVAL_PERSISTENCE_UNAVAILABLE', approvalId, threadId, error: '生产环境尚未实现持久化审批核验，无法确认此前删除是否已执行或正在进行，请不要直接重复删除；请先确认实际数据' })
      return
    }
    const result = inspectApprovalStatus({ threadId, approvalId })
    sendJson(res, result.status === 'invalid' ? 400 : 200, result)
  }
  return handleApprovalStatus
}
