import { randomUUID } from 'node:crypto'
import { Command } from '@langchain/langgraph'
import { authenticatedChatOwner } from './cloud-conversations.mjs'
import { observeAgentRun } from './agent-metrics.mjs'
import { resolveChatModels, decodeModelToken } from './model-access.mjs'
import { loadModelSwitch } from './env.mjs'
import { QUOTA_MODE, getQuotaStore, resolveQuotaSubject, resolveQuotaSubjectSecret } from './quota-store.mjs'
import { matchesApprovalScope } from './tool-authorization.mjs'
import { selectToolSchemas } from './tools.mjs'
import { buildChatGraph, RECURSION_LIMIT } from './agent-graph.mjs'
import { pauseLocalApproval, finishLocalApproval, expireLocalApproval, releaseTerminalCheckpoint, releaseExpiredCheckpoint } from './checkpoint-lifecycle.mjs'
import { getCheckpointer } from './checkpointer.mjs'
import { idempotencyKeyFor, newLeaseOwner, OUTCOMES } from './approval-store.mjs'
import { skillToolEnabled } from './skills.mjs'
import {
  approvalRuntimes, approvalRecords, processedApprovals, approvalExpiryMs,
  hasApprovalPersistence, getApprovalStore, conversationToken, readConversationToken,
} from './approval-http.mjs'

// 仅供测试注入 claim 之后各初始化阶段的故障；生产路径永远为 null。
let resumeFailureStage = null
export function setResumeFailureStageForTests(stage) { resumeFailureStage = stage }
export function resetResumeFailureStageForTests() { resumeFailureStage = null }

export function createApprovalResumeHandlers({ createRunContext, sendJson, sse }) {
  // 跨进程恢复：只用可序列化的 checkpoint input + 本请求的模型凭证重建 RunContext。
  // response / AbortController / 模型配置（含 Key）/ 函数一律不进数据库与图状态。
  function rebuildRunContext({ res, body, selection, checkpointInput = {}, leaseOwner, hooks = {} }) {
    const controller = new AbortController()
    const state = { closed: false, paused: false, activeRes: res }
    const orderedModels = Array.isArray(selection?.models) ? selection.models : []
    const modelConfigs = orderedModels.map(model => model.config)
    const modelIds = orderedModels.map(model => model.model)
    const input = checkpointInput ?? {}
    const skillToolOn = skillToolEnabled() && Array.isArray(input.activeToolNames) && input.activeToolNames.includes('load_skill')
    const activeTools = selectToolSchemas({ ...input, activeToolNames: input.activeToolNames ?? [] }, skillToolOn)
    const ctx = createRunContext({
      res, controller, modelConfigs, modelIds, turnStartedAt: Date.now(),
      reportPlan: { excludedFormats: [], formatCandidates: [] },
      automationSeed: input.automationSeed ?? null,
      reportFormats: Array.isArray(input.reportFormats) ? input.reportFormats : [],
      reportRound: Array.isArray(input.reportFormats) && input.reportFormats.length > 0,
      skillToolOn, activeTools,
      lastUserContent: input.lastUserContent ?? '',
      state,
    })
    ctx.markToolExecutionStart = hooks.markToolExecutionStart ?? (() => {})
    ctx.markToolExecutionResult = hooks.markToolExecutionResult ?? (() => {})
    return {
      ctx, controller, leaseOwner,
      config: { recursionLimit: RECURSION_LIMIT, configurable: { thread_id: body.threadId } },
      input,
    }
  }

  function claimFailureResponse(res, error) {
    const outcome = error?.outcome ?? 'unknown'
    if (error?.code === 'APPROVAL_IN_PROGRESS') {
      sendJson(res, 409, { code: 'APPROVAL_IN_PROGRESS', error: '该操作正在处理中，结果尚未确认，请勿重试', outcome, retryable: false })
    } else if (error?.code === 'APPROVAL_DECISION_SUBMITTED') {
      sendJson(res, 409, { code: 'APPROVAL_DECISION_SUBMITTED', error: '该审批的决定已提交，正在等待同批其他审批完成；请勿重复确认，也不要重复发起删除', outcome, retryable: false })
    } else if (error?.code === 'APPROVAL_EXPIRED') {
      sendJson(res, 410, { code: 'APPROVAL_EXPIRED', error: '确认已过期，请重新发起', outcome: 'not_executed', retryable: false })
    } else if (error?.code === 'APPROVAL_ALREADY_CONSUMED') {
      sendJson(res, 409, { code: 'APPROVAL_ALREADY_CONSUMED', error: '这个操作已经处理过或结果无法确认，请勿重试', outcome, retryable: false })
    } else {
      // 包括 APPROVAL_NOT_FOUND / 数据库故障：一律不提示「可以重新发起删除」。
      sendJson(res, 503, { code: 'APPROVAL_STORE_UNAVAILABLE', error: '审批存储不可用或记录不存在，无法确认此前操作结果，请勿重复发起', outcome: 'unknown', retryable: false })
    }
  }

  // claim 之后、工具开始前失败：数据库可用就立刻释放未开始的 claim；
  // 数据库本身不可用时依赖 claim 的过期租约由下一次请求原子回收，绝不永久停在 in_progress。
  async function releaseUnstartedClaim(store, threadId, approvalId, owner) {
    if (typeof store?.releaseClaim !== 'function') return
    try { await store.releaseClaim({ approvalId, threadId, owner }) } catch { /* 依赖过期租约兜底 */ }
  }

  // 持久化恢复：claim → 重建 graph/ctx → 恢复 → 按各自 approvalId 写真实终态。
  async function handlePersistentResume({ body, selection, owner, res }) {
    const leaseOwner = newLeaseOwner()
    const threadId = body.threadId
    let store
    try {
      store = await getApprovalStore()
      await store.claimApproval({
        approvalId: body.approvalId, threadId, owner: leaseOwner,
        decision: body.decision, now: Date.now(),
      })
    } catch (error) {
      if (error?.code === 'APPROVAL_EXPIRED') {
        try {
          const record = await store.getApproval({ threadId, approvalId: body.approvalId })
          const saver = await getCheckpointer()
          await releaseExpiredCheckpoint(store, buildChatGraph({}, { checkpointer: saver }), saver, record)
        } catch { /* 无法确认当前暂停点时保持原样 */ }
      }
      claimFailureResponse(res, error)
      return
    }

    let saver
    try {
      if (resumeFailureStage === 'checkpointer') throw new Error('模拟 getCheckpointer 失败')
      saver = await getCheckpointer()
    } catch {
      await releaseUnstartedClaim(store, threadId, body.approvalId, leaseOwner)
      sendJson(res, 503, { code: 'APPROVAL_STORE_UNAVAILABLE', error: '审批 checkpoint 存储不可用，本次未恢复任何工具', outcome: 'unknown', retryable: false })
      return
    }

    const outcomes = new Map()
    const toolCallIds = new Map()
    // 探针 ctx 只为 getState 读取可序列化 input，不执行任何节点。
    const probe = rebuildRunContext({ res, body, selection, checkpointInput: {}, leaseOwner })
    let checkpointInput = {}
    try {
      if (resumeFailureStage === 'getState') throw new Error('模拟 checkpoint getState 失败')
      const probeGraph = buildChatGraph(probe.ctx, { checkpointer: saver })
      const snapshot = await probeGraph.getState(probe.config)
      checkpointInput = snapshot?.values?.input ?? {}
    } catch {
      await releaseUnstartedClaim(store, threadId, body.approvalId, leaseOwner)
      sendJson(res, 503, { code: 'APPROVAL_STORE_UNAVAILABLE', error: '无法从 checkpoint 重建恢复上下文，本次未执行任何工具', outcome: 'unknown', retryable: false })
      return
    }
    if (!matchesApprovalScope(checkpointInput, selection.scope, owner)) {
      await releaseUnstartedClaim(store, threadId, body.approvalId, leaseOwner)
      sendJson(res, 403, { code: 'INVALID_CREDENTIAL', error: '审批凭证无效', outcome: 'not_executed' })
      return
    }
    if (resumeFailureStage === 'rebuild') {
      await releaseUnstartedClaim(store, threadId, body.approvalId, leaseOwner)
      sendJson(res, 503, { code: 'APPROVAL_STORE_UNAVAILABLE', error: '运行上下文重建失败，本次未执行任何工具', outcome: 'unknown', retryable: false })
      return
    }

    const resumed = rebuildRunContext({
      res, body, selection, checkpointInput, leaseOwner,
      hooks: {
        // 写前顺序由图的 await 保证：started 记录 + execution_started_at 都提交后才调用 executeTool。
        markToolExecutionStart: async (approvalId, toolCallId) => {
          const id = approvalId ?? body.approvalId
          const callId = toolCallId ?? ''
          const key = idempotencyKeyFor({ threadId, approvalId: id, toolCallId: callId })
          const begun = await store.beginToolExecution({ approvalId: id, threadId, toolCallId: callId, idempotencyKey: key, leaseOwner })
          if (begun.state === 'consumed') {
            outcomes.set(id, begun.execution.outcome ?? 'unknown')
            return begun
          }
          await store.markExecutionStarted({ approvalId: id, threadId, owner: leaseOwner, toolCallId: callId })
          toolCallIds.set(id, callId)
          return begun
        },
        markToolExecutionResult: async (approvalId, outcome, toolCallId) => {
          const id = approvalId ?? body.approvalId
          if (!OUTCOMES.includes(outcome)) return
          // 审批结果总是原子写入；只有确实创建过工具写前记录时才收口该工具执行。
          // 拒绝路径没有 agent_tool_executions 记录，调用 finishToolExecution 会误报记录不存在。
          const updated = await store.markExecutionResult({ approvalId: id, threadId, owner: leaseOwner, outcome })
          outcomes.set(id, updated.outcome ?? outcome)
          if (toolCallIds.has(id)) {
            const callId = toolCallId ?? toolCallIds.get(id) ?? ''
            const key = idempotencyKeyFor({ threadId, approvalId: id, toolCallId: callId })
            const done = await store.finishToolExecution({ idempotencyKey: key, approvalId: id, threadId, outcome })
            outcomes.set(id, updated.outcome ?? done.outcome ?? outcome)
          }
        },
      },
    })
    const graph = buildChatGraph(resumed.ctx, { checkpointer: saver })
    const approvedConversation = body.decision === 'approve' && body.scope === 'conversation'
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
    sse(res, 'run.resume', { threadId, approvalId: body.approvalId, decision: body.decision, ...(approvedConversation ? { conversationKey: conversationToken({ id: randomUUID(), allowDelete: true }) } : {}) })

    const finalOutcome = () => outcomes.get(body.approvalId)
      ?? (body.decision === 'reject' && !toolCallIds.has(body.approvalId) ? 'not_executed' : 'unknown')
    const unbind = resumed.ctx.bindResumeCancellation(res)
    try {
      const result = await graph.invoke(new Command({ resume: { approvalId: body.approvalId, decision: body.decision, scope: body.scope ?? 'once' } }), resumed.config)
      const nextInterrupt = Array.isArray(result?.__interrupt__) ? result.__interrupt__[0]?.value : null
      if (nextInterrupt?.kind === 'approval') {
        // 下一条 interrupt 只表示又要审批下一项；没有真实工具结果就写 submitted，绝不写 consumed+unknown。
        if (!outcomes.has(body.approvalId)) {
          await store.markSubmitted({ approvalId: body.approvalId, threadId, owner: leaseOwner })
        }
        const nextTarget = typeof nextInterrupt.targetName === 'string' ? nextInterrupt.targetName : ''
        if (!nextTarget) {
          sse(res, 'run.error', { code: 'APPROVAL_TARGET_UNAVAILABLE', message: '无法安全识别下一项删除目标，操作已阻止。', outcome: finalOutcome(), retryable: false })
          return
        }
        const nextCreatedAt = Date.now()
        await store.createApproval({
          approvalId: nextInterrupt.approvalId, threadId,
          toolName: nextInterrupt.tool, targetName: nextTarget,
          label: `删除「${nextTarget}」`, summary: `删除「${nextTarget}」前需要您确认`, risk: 'dangerous',
          createdAt: nextCreatedAt, expiresAt: nextCreatedAt + approvalExpiryMs, metadata: {},
        })
        sse(res, 'approval.required', {
          threadId, approvalId: nextInterrupt.approvalId, tool: nextInterrupt.tool,
          targetName: nextTarget, label: `删除「${nextTarget}」`,
          summary: `删除「${nextTarget}」前需要您确认`, risk: 'dangerous', createdAt: nextCreatedAt,
        })
        sse(res, 'run.paused', { threadId, approvalId: nextInterrupt.approvalId })
      } else {
        const outcome = finalOutcome()
        await store.markExecutionResult({ approvalId: body.approvalId, threadId, owner: leaseOwner, outcome })
        await releaseTerminalCheckpoint(store, graph, saver, { approvalId: body.approvalId, threadId })
        sse(res, 'run.end', { text: '', followUps: [] })
      }
    } catch (error) {
      // 写前失败 → 工具零执行，数据库可用就释放 claim；已开始但结果未落定 → 只保留 in_progress，
      // 对外一律 unknown，绝不把已执行的工具说成 not_executed。
      const started = toolCallIds.size > 0 || outcomes.size > 0
      const outcome = started ? 'unknown' : (body.decision === 'reject' ? 'not_executed' : 'unknown')
      if (!started) await releaseUnstartedClaim(store, threadId, body.approvalId, leaseOwner)
      else try { await store.markExecutionResult({ approvalId: body.approvalId, threadId, owner: leaseOwner, outcome: 'unknown' }) } catch { /* 保留 in_progress，等租约兜底 */ }
      sse(res, 'run.error', { code: error?.code ?? 'APPROVAL_RESUME_FAILED', message: error?.message ?? '审批恢复失败', outcome, retryable: false })
    } finally { unbind(); try { res.end() } catch {} }
  }

  async function handleChatResume(req, res) {
    return observeAgentRun('resume', res, () => runChatResume(req, res))
  }

  async function runChatResume(req, res) {
    if (process.env.AGENT_APPROVAL_PERSISTENCE === '1' && !hasApprovalPersistence()) { sendJson(res, 503, { code: 'APPROVAL_PERSISTENCE_UNAVAILABLE', error: '已启用审批持久化但 DATABASE_URL 缺失，审批恢复不可用', outcome: 'unknown', retryable: false }); return }
    if (process.env.VERCEL_ENV === 'production' && !hasApprovalPersistence()) { sendJson(res, 503, { code: 'APPROVAL_PERSISTENCE_UNAVAILABLE', error: '生产审批恢复不可用：持久化未配置；该请求未执行任何工具', outcome: 'not_executed', retryable: false }); return }
    // 本地暂停图仅保留自己的 MemorySaver，在当前进程内恢复。
    // 它不支持进程重启恢复；生产环境始终在上方 fail-closed。
    let body
    try { const chunks = []; for await (const chunk of req) chunks.push(chunk); body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { sendJson(res, 400, { code: 'INVALID_REQUEST', error: 'invalid JSON body', outcome: 'not_executed', retryable: true }); return }
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    if (!uuid.test(String(body.threadId ?? '')) || typeof body.approvalId !== 'string' || !['approve', 'reject'].includes(body.decision) || (body.scope !== undefined && !['once', 'conversation'].includes(body.scope))) { sendJson(res, 400, { code: 'INVALID_REQUEST', error: '请求格式错误', outcome: 'not_executed', retryable: true }); return }
    if (decodeModelToken(body.modelToken,{secret:loadModelSwitch().secret}).scope==='scheduled') {
      sendJson(res,403,{error:'invalid scheduled authorization'});return
    }
    const selection = resolveChatModels({ requested: body.model, token: body.modelToken })
    if (selection.error) { sendJson(res, 403, { code: 'INVALID_CREDENTIAL', error: selection.error, outcome: 'not_executed', retryable: true }); return }
    // 审批恢复不是新的消费：只做短窗防抖（同一轮审批恢复不算新的一次消费），
    // 绝不碰每日积分（points = 0 且 skipDaily），否则用户会被同一轮审批扣两次。
    const resumeSubject = resolveQuotaSubject(req, { secret: resolveQuotaSubjectSecret() })
    const resumeQuota = await getQuotaStore().consume({
      subject: resumeSubject.key,
      mode: selection.scope === 'demo' ? QUOTA_MODE.DEMO : QUOTA_MODE.FULL,
      points: 0,
      skipDaily: true,
      ip: resumeSubject.ip,
    })
    if (!resumeQuota.ok) {
      res.setHeader?.('Retry-After', String(resumeQuota.retryAfterSec))
      sendJson(res, 429, { code: 'QUOTA_BURST', error: resumeQuota.error, outcome: 'not_executed', retryable: true })
      return
    }
    const owner = authenticatedChatOwner(body.modelToken, loadModelSwitch().secret)
    if (hasApprovalPersistence()) {
      try { await handlePersistentResume({ body, selection, owner, res }) }
      catch { if (!res.headersSent) sendJson(res, 503, { code: 'APPROVAL_STORE_UNAVAILABLE', error: '审批存储不可用，本次未执行任何工具', outcome: 'unknown', retryable: false }); else try { res.end() } catch {} }
      return
    }
    const runtime = approvalRuntimes.get(body.threadId)
    const record = runtime?.detail.approvalId === body.approvalId ? runtime.record : approvalRecords.get(body.approvalId)
    if (!runtime || runtime.detail.approvalId !== body.approvalId || !record || record.threadId !== body.threadId) {
      // 决定已提交但同批工具尚未执行的旧审批：明确拒绝重复确认，且绝不执行任何工具。
      // 不能把它当成"结果未知可重试"，也不能凭新审批的占位值给出 outcome。
      if (record?.threadId === body.threadId && record.state === 'expired') {
        claimFailureResponse(res, { code: 'APPROVAL_EXPIRED' })
        return
      }
      if (record?.threadId === body.threadId && record.state === 'submitted') {
        sendJson(res, 409, { code: 'APPROVAL_DECISION_SUBMITTED', error: '该审批的决定已提交，正在等待同批其他审批完成后统一执行；请勿重复确认，也不要重复发起删除', outcome: 'unknown', retryable: false })
        return
      }
      // 旧审批已被后续审批覆盖时，仍按它自己的生命周期记录给出真实 outcome，不拿新审批的占位值。
      const outcome = record?.threadId === body.threadId && record.outcome
        ? record.outcome
        : 'unknown'
      sendJson(res, 409, { code: 'APPROVAL_ALREADY_CONSUMED', error: '这个操作已经处理过或结果无法确认，请勿重试', outcome, retryable: false })
      return
    }
    if (!matchesApprovalScope(runtime, selection.scope, owner)) {
      sendJson(res, 403, { code: 'INVALID_CREDENTIAL', error: '审批凭证无效', outcome: 'not_executed' })
      return
    }
    // 生命周期优先于一切：正在恢复中的同一审批再次请求必须明确 in_progress，不能因为占位已登记说成已消费。
    if (runtime.running || record.state === 'in_progress') { sendJson(res, 409, { code: 'APPROVAL_IN_PROGRESS', error: '这个操作正在处理中，结果尚未确认，请勿重试', outcome: 'unknown', retryable: false }); return }
    if (runtime.used || record.state === 'consumed' || record.state === 'expired' || processedApprovals.has(body.approvalId)) { sendJson(res, 409, { code: 'APPROVAL_ALREADY_CONSUMED', error: '这个操作已经处理过或结果无法确认，请勿重试', outcome: runtime.executionOutcome ?? record.outcome ?? 'unknown', retryable: false }); return }
    if (Date.now() >= runtime.createdAt + approvalExpiryMs) {
      expireLocalApproval(body.threadId, body.approvalId)
      sendJson(res, 410, { code: 'APPROVAL_EXPIRED', error: '确认已过期，请重新发起', outcome: 'not_executed', retryable: false })
      return
    }
    runtime.running = true
    runtime.executionStarted = false
    runtime.executionOutcome = null
    record.state = 'in_progress'
    record.outcome = null
    processedApprovals.add(body.approvalId)
    // 执行标记必须按"工具自己的 approvalId"回填到它自己的记录，并校验 thread 归属。
    // 图会收齐整批危险工具的决定后才进 tools 节点：最后一条 resume 会一次性执行整批工具，
    // 于是先获批的工具结果会在这里到达。若只认当前 resume 请求的 approvalId，先获批的
    // 那条记录永远拿不到自己的 outcome（停在 unknown）。绝不把 A 的结果写到 B 的记录。
    runtime.ctx.markToolExecutionStart = approvalId => {
      const rec = approvalRecords.get(approvalId)
      if (rec && rec.threadId === body.threadId && approvalId !== body.approvalId) rec.state = 'in_progress'
      if (approvalId === body.approvalId) runtime.executionStarted = true
    }
    runtime.ctx.markToolExecutionResult = (approvalId, outcome) => {
      const rec = approvalRecords.get(approvalId)
      if (!rec || rec.threadId !== body.threadId) return
      if (approvalId === body.approvalId) {
        // 当前 resume 的审批：只记真实结果，state 保留到 resume 收口时再改，
        // 让"工具已执行、模型还在收尾"这段查询仍显示 in_progress。
        runtime.executionOutcome = outcome
      } else {
        // 同批其他审批：工具此刻确实执行了，按它自己的结果落终态。
        rec.state = 'consumed'
        rec.outcome = outcome
      }
    }
    const approvedConversation = body.decision === 'approve' && body.scope === 'conversation'
    const detail = { ...runtime.detail, ...(approvedConversation ? { conversationKey: conversationToken({ ...(readConversationToken(runtime.detail.conversationKey) ?? { id: randomUUID() }), allowDelete: true }) } : {}) }
    if (!skillToolEnabled()) runtime.ctx.skillToolEnabled = false
    runtime.ctx.rebindResponse(res)
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
    sse(res, 'run.resume', { threadId: body.threadId, approvalId: body.approvalId, decision: body.decision, ...(approvedConversation ? { conversationKey: detail.conversationKey } : {}) })
    const unbind = runtime.ctx.bindResumeCancellation(res)
    try {
      const result = await runtime.graph.invoke(new Command({ resume: { approvalId: body.approvalId, decision: body.decision, scope: body.scope ?? 'once' } }), runtime.config)
      const nextInterrupt = Array.isArray(result?.__interrupt__) ? result.__interrupt__[0]?.value : null
      if (nextInterrupt?.kind === 'approval') {
        const targetName = typeof nextInterrupt.targetName === 'string' ? nextInterrupt.targetName : ''
        if (!targetName) {
          runtime.used = true
          runtime.running = false
          // 本条审批的工具已经按决策执行完毕（graph 走到了下一个 interrupt），
          // 报错只针对"下一项目标无法识别"。outcome 取真实执行结果，
          // 没有确切证据时按 unknown（绝不猜 not_executed / executed）。
          const outcome = runtime.executionOutcome ?? (body.decision === 'reject' ? 'not_executed' : 'unknown')
          runtime.executionOutcome = outcome
          record.state = 'consumed'
          record.outcome = outcome
          sse(res, 'run.error', { code: 'APPROVAL_TARGET_UNAVAILABLE', message: '无法安全识别下一项删除目标，操作已阻止。', outcome, retryable: false })
          return
        }
        // 出现下一条 interrupt 只说明"同批还有另一项要审批"。图是收齐整批决定后才进 tools 节点，
        // 所以此刻本条审批的工具可能根本还没执行：
        // ・executionOutcome 有值 → 本条工具确实已执行，按真实结果收口；
        // ・否则 → 决定已提交、等待同批其他审批后统一执行，记 submitted，绝不写成 consumed+unknown。
        // 旧审批按自己的 approvalId 留在 approvalRecords，后续由 tools 节点的执行标记回填真实 outcome。
        if (runtime.executionOutcome !== null) {
          record.state = 'consumed'
          record.outcome = runtime.executionOutcome
        } else {
          record.state = 'submitted'
          record.outcome = null
        }
        runtime.ctx.rebindResponse(res)
        const nextCreatedAt = Date.now()
        const nextDetail = { ...runtime.detail, approvalId: nextInterrupt.approvalId, tool: nextInterrupt.tool, targetName, label: `删除「${targetName}」`, summary: `删除「${targetName}」前需要您确认`, createdAt: nextCreatedAt }
        const nextRecord = { threadId: body.threadId, approvalId: nextInterrupt.approvalId, detail: nextDetail, createdAt: nextCreatedAt, state: 'pending', outcome: null }
        runtime.detail = nextDetail
        runtime.record = nextRecord
        runtime.createdAt = nextCreatedAt; runtime.running = false; runtime.used = false; runtime.executionStarted = false; runtime.executionOutcome = null
        pauseLocalApproval(runtime)
        sse(res, 'approval.required', { ...runtime.detail, conversationKey: detail.conversationKey })
        sse(res, 'run.paused', { threadId: body.threadId, approvalId: nextInterrupt.approvalId })
      } else {
        runtime.used = true
        runtime.running = false
        const outcome = runtime.executionOutcome ?? (body.decision === 'reject' ? 'not_executed' : 'unknown')
        runtime.executionOutcome = outcome
        record.state = 'consumed'
        record.outcome = outcome
        sse(res, 'run.end', { text: '', followUps: [] })
      }
    } catch (error) {
      const definitelyNotStarted = !runtime.executionStarted && runtime.executionOutcome === null
      const outcome = runtime.executionOutcome ?? (definitelyNotStarted ? 'not_executed' : 'unknown')
      runtime.executionOutcome = outcome
      runtime.running = false
      runtime.used = true
      record.state = 'consumed'
      record.outcome = outcome
      sse(res, 'run.error', { code: error?.code ?? 'APPROVAL_RESUME_FAILED', message: error?.message ?? '审批恢复失败', outcome, retryable: false })
    } finally {
      unbind()
      finishLocalApproval(runtime)
      try { res.end() } catch {}
    }
  }

  return { rebuildRunContext, handleChatResume }
}
