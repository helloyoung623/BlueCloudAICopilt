import { inboundTurns, validContext, historyNote } from './turn-context.mjs'
import { observeAgentRun, observeEvent } from './agent-metrics.mjs'
import { authenticatedChatOwner } from './cloud-conversations.mjs'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { loadModelConfig, loadModelSwitch, loadModelRouteConfig, validateModelConfig, validateModelSwitch, checkEnvFileSafety } from './env.mjs'
import { resolveChatModels, decodeModelToken } from './model-access.mjs'
import {
  QUOTA_MODE,
  buildSubjectCookie,
  getQuotaStore,
  resolveQuotaSubject,
  resolveQuotaSubjectSecret,
  resolveRoundQuota,
} from './quota-store.mjs'
import { classifyTask, orderModels } from './model-router.mjs'
import { selectToolSchemas } from './tools.mjs'
import { verifyAnswer } from './verify.mjs'
import { buildChatConversation } from './chat-prompts.mjs'
import { htmlToPlain, plainToHtml, stripPlanJson } from './chat-text.mjs'
import { describeToolAction, buildPlanRound } from './chat-plan-labels.mjs'
import { createModelClient, describeUpstreamError } from './model-client.mjs'
import { generateFollowUps } from './follow-ups.mjs'
import { createWorkbenchRoundHandlers } from './workbench-round.mjs'
import { createReportTurnHandlers, emitExistingReport } from './report-turn.mjs'
import { createClarificationJudge } from './clarification-judge.mjs'
import { readHttpServerConfig, startHttpServer, sendJson, sse } from './http-server.mjs'
import { readLimit } from './guards.mjs'
import { sanitizeAutomationSeed } from './automation-seed.mjs'
import { validateMaterials, runMaterialTurn, runPastedTableTurn } from './chat-materials.mjs'
import { pastedTableQuery } from './csv-question.mjs'
import { needsSavedOperation } from './tool-authorization.mjs'
import { detectIntent } from './intent.mjs'
import { assessWorkbenchRequest } from './workbench-clarify.mjs'
import { AUTOMATION_QUESTION_INTRO } from './clarification.mjs'
import { verifyContinuationSubmission } from './continuation-token.mjs'
import { automationAnswersToArgs } from './automation-question.mjs'
import { buildChatGraph, initialChatState, RECURSION_LIMIT } from './agent-graph.mjs'
import { hasPersistentCheckpointConfig } from './checkpointer.mjs'
import { openCheckpoint, pauseLocalApproval, releaseCheckpoint, sweepExpiredCheckpoints } from './checkpoint-lifecycle.mjs'
import {
  approvalExpiryMs, hasApprovalPersistence, getApprovalStore,
  conversationToken, readConversationToken, createApprovalStatusHandler,
} from './approval-http.mjs'
import { createApprovalResumeHandlers } from './approval-resume.mjs'
import { PROJECT_SKILLS, PROJECT_SKILLS_ERROR, loadSkillByName, renderSkillCatalog, skillRouteTier, skillsForIntent, skillToolEnabled } from './skills.mjs'
import { REPORT_FORMATS, REPORT_FORMAT_LABELS, formatAnswerHint, resolveReportPlan } from './report-intent.mjs'
import { reportSearchQuery } from './report-build.mjs'
import { reportExportContext, findExistingPreparedReport, verifiedExportState } from './report-job-product.mjs'
import {
  REPORT_FORCED_SEARCH_MS,
  REPORT_MIN_AGENT_MS,
  REPORT_RESERVE_MS,
  REPORT_TURN_BUDGET_MS,
  resolveTurnGuardMs,
} from './turn-budget.mjs'

export { SYSTEM_PROMPT } from './chat-prompts.mjs'
export { buildFormatQuestion } from './report-turn.mjs'
export {
  hasApprovalPersistence, setApprovalStoreForTests, resetApprovalStoreForTests, getApprovalStore,
  statusFromRecord, inspectApprovalStatus,
} from './approval-http.mjs'
export { setResumeFailureStageForTests, resetResumeFailureStageForTests } from './approval-resume.mjs'

const httpConfig = readHttpServerConfig(import.meta.url)

// 单次模型调用的超时：只 abort 这一次调用，触发降级到下一个模型，而不是 abort 整轮。
// 整轮另有 upstreamGuard 兜底；两者用不同的 AbortSignal 区分，避免「单模型超时」被误判成「用户停止」。
// 默认 25s；本地测试可用 CHAT_MODEL_CALL_TIMEOUT_MS 调短。
const MODEL_CALL_TIMEOUT_MS = readLimit(process.env.CHAT_MODEL_CALL_TIMEOUT_MS, 25_000)

// ── 调研报告（第二期）─────────────────────────────────────────────────────────
// 报告轮次的技能：正文在报告轮次显式追加（when 留空），因为「资讯」和「调研」同属 research 意图，
// 写进 when 会让「今天有什么新闻」也吃这段「整理成报告」的说明。
const REPORT_SKILL_NAME = 'research-report'
// 整轮预算与兜底 guard 的策略放在 turn-budget.mjs（纯函数，有单测）；
// 这里只取常量，避免把「预算怎么分」散落在流程代码里。
// 报告轮次：草稿 + 检索 只能用掉「总预算 - 报告阶段预留」，见 REPORT_RESERVE_MS。
// 两个值允许用环境变量等比缩小 —— 集成测试要用可控时间跑完整条链路，线上仍用默认值。
const REPORT_MODEL_MAX_MS = readLimit(process.env.REPORT_MODEL_MAX_MS, 25_000)
const REPORT_MIN_MODEL_MS = readLimit(process.env.REPORT_MIN_MODEL_MS, 9_000)
const config = loadModelConfig()
const validation = validateModelConfig(config)
const safety = checkEnvFileSafety()
// 模型开关密码有问题不拦启动：拦了会让整个服务起不来，而它只影响「打开模型开关」这一个动作，
// 由 /api/model 把错误原文回给前端；这里只记日志提醒。
const switchValidation = validateModelSwitch(loadModelSwitch())
if (!switchValidation.ok) {
  console.error('模型开关配置不合法：')
  console.error(switchValidation.errors.join('\n'))
}
// 配置不合法不在 import 时退出：独立进程（npm run serve）启动前再检查退出，
// Serverless（api/chat.mjs）里由 handler 把错误以 500 返回，进程必须保活
const startupErrors = [...safety.errors, ...validation.errors]

// 技能是系统提示词的一部分（调研 / 自动化两段按意图拼进 system）。加载失败不能只吞掉：
// 少了正文等于悄悄换了一套提示词，所以按「配置不完整」统一报出去，和缺 API Key 同样处理。
if (PROJECT_SKILLS_ERROR) startupErrors.push(`技能目录加载失败：${PROJECT_SKILLS_ERROR.message}`)
// 调研报告技能是报告轮次提示词的一部分：文件被删掉/改名就等于悄悄换了一套提示词，
// 和缺 API Key 同样按「配置不完整」报出来，不静默降级。
if (!PROJECT_SKILLS_ERROR && !PROJECT_SKILLS.some(skill => skill.name === REPORT_SKILL_NAME)) {
  startupErrors.push(`缺少调研报告技能：server/skills/${REPORT_SKILL_NAME}/SKILL.md`)
}
if (startupErrors.length) {
  console.error('模型配置不合法，请先运行 npm run env:check')
  console.error(startupErrors.join('\n'))
}

export function getStartupErrors() {
  return startupErrors
}

// Agent 循环上限：防止模型反复调工具导致无限循环 / 烧 token。
// 6 步对多工具任务太紧（查两地天气+两次计算+检索+建任务就会撞上限），放宽到 12；
// 撞上限时不再中止，而是撤掉工具强制模型用已有结果收口作答。
const MAX_AGENT_STEPS = 12

// RunContext 的可复用构造：handleChat 与跨进程审批恢复共用同一套闭包，
// 保证重建后的 ctx 与首轮行为一致（API Key / response / AbortController 只走 scope）。
export function createRunContext(scope) {
  const { res, controller, modelConfigs, modelIds, turnStartedAt, reportPlan, workbenchPlan = null, automationSeed,
    reportFormats, reportRound, skillToolOn, activeTools, lastUserContent, state } = scope
  const { callModelOnce, callModel, rewriteAnswer, checkNewsSummary } = createModelClient({
    res, controller, modelConfigs, modelIds, state, sse, MODEL_CALL_TIMEOUT_MS,
    get ctx() { return ctx },
  })

  const judgeClarification = createClarificationJudge({ controller, modelConfigs, state })
  const { runWorkbenchRound, runWorkbenchClarify } = createWorkbenchRoundHandlers({
    res, controller, modelConfigs, workbenchPlan, lastUserContent, state, sse, config, judgeClarification,
    get messages() { return scope.messages },
    get ctx() { return ctx },
  })
  const { runReportTurn, runFormatQuestion } = createReportTurnHandlers({
    res, controller, modelConfigs, state, sse, reportPlan, turnStartedAt, REPORT_MODEL_MAX_MS, REPORT_MIN_MODEL_MS,
    get reportExport() { return scope.reportExport },
    get ctx() { return ctx },
  })

  // 运行时上下文：res / AbortController / 模型配置（含 API Key）/ 函数一律走 ctx，不进图状态。
  let requestStartedAt = turnStartedAt
  const guardMs = resolveTurnGuardMs({ reportRound })
  const ctx = {
    res,
    toolRemainingMs: () => guardMs - (Date.now() - requestStartedAt),
    bindResumeCancellation(target) {
      // 等待人工审批不占用下一次 HTTP 请求时间。工具次数与重试额度仍从 checkpoint 延续。
      requestStartedAt = Date.now()
      const close = () => { state.closed = true; controller.abort() }
      target.once?.('close', close)
      const timer = setTimeout(() => controller.abort(), guardMs)
      return () => { clearTimeout(timer); target.off?.('close', close) }
    },
    emit: (event, payload) => sse(state.activeRes, event, payload),
    taskSignal: signal => observeEvent(state.activeRes, 'task.signal', signal),
    rebindResponse: target => { state.activeRes = target; state.closed = false; state.paused = false },
    isClosed: () => state.closed,
    signal: controller.signal,
    modelConfigs,
    activeTools,
    toolNames: new Set(activeTools.map(tool => tool.function.name)),
    automationSeed,
    callModel,
    reviewResearch: async messages => {
      // 复用主模型降级链，所有候选模型共用一个检查窗口。
      const deadline = Date.now() + 4000
      return (await callModel({
        messages, temperature: 0, maxTokens: 160,
        budget: { remainingMs: () => deadline - Date.now(), reserveMs: 0, minAgentMs: 800, modelTimeoutMs: 4000 },
      })).text
    },
    taskJson: async messages => (await callModelOnce(modelConfigs[0], {
      messages, timeoutMs: 4000, maxTokens: 450, temperature: 0,
    })).text,
    rewriteAnswer,
    checkNewsSummary,
    runWorkbenchRound,
    runWorkbenchClarify,
    runReportTurn,
    runFormatQuestion,
    judgeClarification,
    // 节点里要用到的纯函数，原样挂到 ctx 上（不进图状态）
    stripPlanJson,
    htmlToPlain,
    plainToHtml,
    buildPlanRound,
    describeToolAction,
    generateFollowUps: (userText, answerHtml) => generateFollowUps(config, { userText, answerHtml, modelConfigs, signal: controller.signal }),
    // load_skill 的执行体在 skills.mjs：只按已加载的技能名查，不碰文件系统，也不接受路径。
    loadSkill: name => loadSkillByName(name, PROJECT_SKILLS),
    // 本轮的工具开关：executeTool 用它做最后一道拒绝（工具表里摘掉只是不给模型看）。
    skillToolEnabled: skillToolOn,
    usage: null,
    // 报告轮次的预算：图里据此决定「还能不能再来一轮检索/草稿」。
    // 非报告轮次调用方不会读它，节点完全走原路径（黄金快照不受影响）。
    reportRound,
    reportRemainingMs: () => REPORT_TURN_BUDGET_MS - (Date.now() - requestStartedAt),
    reportReserveMs: REPORT_RESERVE_MS,
    reportMinAgentMs: REPORT_MIN_AGENT_MS,
    reportForcedSearchMs: REPORT_FORCED_SEARCH_MS,
    modelCallTimeoutMs: MODEL_CALL_TIMEOUT_MS,
  }

  return ctx
}

export async function handleChat(req, res) {
  return observeAgentRun('chat', res, () => runChat(req, res))
}

// Only the trusted scheduler calls this exported internal entry; never a
// request-body flag. A short scoped credential cannot be used in public chat.
export async function handleScheduledChat(req,res,owner) {
  return observeAgentRun('automation-scheduled',res,()=>runChat(req,res,{scheduledOwner:owner}))
}

async function runChat(req, res, {scheduledOwner=null}={}) {
  if (process.env.AGENT_APPROVAL_PERSISTENCE === '1' && !hasApprovalPersistence()) {
    sendJson(res, 503, { code: 'APPROVAL_PERSISTENCE_UNAVAILABLE', error: '已启用审批持久化但 DATABASE_URL 缺失，普通聊天与危险操作均不可用' })
    return
  }
  // 整轮预算起点：报告阶段要按「函数还能跑多久」决定是否还值得再调一次模型。
  const turnStartedAt = Date.now()
  let body
  try {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    sendJson(res, 400, { error: 'invalid JSON body' }); return
  }

  const verifiedConversation = body.conversationKey ? readConversationToken(body.conversationKey) : null
  if (body.conversationKey && !verifiedConversation) { sendJson(res, 400, { error: 'conversationKey 格式无效' }); return }
  const { messages, summary, tooLong } = inboundTurns(body.messages)
  if (tooLong) {
    sendJson(res, 413, { error: '消息超过长度限制', outcome: 'not_executed', retryable: false }); return
  }
  if (!messages.length) {
    sendJson(res, 400, { error: 'messages is empty' }); return
  }

  // 一句话意图：以前只有「构建工作台」开关能进流程，用户明确说了「做个工作台」却不触发。
  // 这里先按原话判一次（纯规则、零额外延迟），命中就把这一轮路由成对应模式；
  // 没命中仍然交给模型自己判断（create_workbench / create_automation 本来就常驻工具表）。
  const lastUserMessageIndex = (() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) if (messages[i].role === 'user') return i
    return -1
  })()
  const rawLastUserText = messages[lastUserMessageIndex]?.content ?? ''
  const pasted = body.materials === undefined && !scheduledOwner && !body.automationRun && !body.workbench
    && !body.automationSeed && !body.continuation ? pastedTableQuery(rawLastUserText) : null
  // 「排除了默认格式、还没定替代格式」的调研请求，用户往往只回一句「用 PDF / Markdown」。
  // 这句回答只更新**格式状态**，用户原话一个字都不改：主题（新能源）、限定语和额外要求
  // （「重点分析价格趋势」）都留在原话里，后面的意图判定、检索主题、报告标题与提示词都用它。
  // 以前把「用 PDF」拼回原话、再删掉原话里的格式小句，整句会被删掉（「但不要Word…」是同一句），
  // 主题和要求一起丢，于是又去追问格式、或者干脆进不了报告流程。
  const reportPlan = resolveReportPlan(
    pasted?.question ?? rawLastUserText,
    !pasted && lastUserMessageIndex === messages.length - 1 ? messages : [],
  )
  if (reportPlan.answer) {
    // 模型看到的历史最后一句只是「用 PDF」，容易只回「好的」：补一句系统说明。
    // 这是**追加**两条消息，不替换、不删改用户原话。
    messages.push(
      { role: 'assistant', content: `好，按 ${REPORT_FORMAT_LABELS[reportPlan.answer.format]} 继续。` },
      { role: 'user', content: formatAnswerHint(reportPlan.question, reportPlan.answer.format) },
    )
  }
  // 意图确认卡片提交时回传结构化标记：验签 + 会话状态校验，
  // 续接授权不再靠上一条助手消息的文字正则。
  const continuation = verifyContinuationSubmission(body, messages)
  let continuationSeed = null
  let continuationSkipped = false
  if (continuation?.source === 'automation') {
    const { args, skipped } = automationAnswersToArgs(continuation.fields || [], continuation.answers)
    if (continuation.skipped || skipped.length) {
      continuationSkipped = true
    } else {
      const merged = { ...(continuation.known ?? {}), ...args }
      continuationSeed = sanitizeAutomationSeed(merged)
      const required = ['goal', 'cycle', 'time']
      if (!continuationSeed || required.some(key => !continuationSeed[key])
        || (continuationSeed.cycle === '每周' && !continuationSeed.weekdays?.length)
        || (continuationSeed.cycle === '每月' && !continuationSeed.monthDays?.length)) {
        continuationSkipped = true
        continuationSeed = null
      }
    }
  } else if (continuation?.skipped) {
    continuationSkipped = true
  }

  const lastUserText = reportPlan.question
  const explicitWorkbench = body.workbench === true
  const workbenchPlan = pasted ? { mode: 'none' } : assessWorkbenchRequest(messages, { explicitWorkbench, continuation })
  const reading = body.materials !== undefined
  const workbenchNeedsClarify = !reading && workbenchPlan.mode === 'clarify'
  const intent = reading || pasted ? { mode: 'chat', reason: 'chat:materials' } : workbenchNeedsClarify
    ? { mode: 'chat', reason: 'workbench:clarify' }
    : (explicitWorkbench || workbenchPlan.mode === 'build')
      ? { mode: 'workbench', reason: workbenchPlan.clarified ? 'workbench:clarified' : (explicitWorkbench ? 'explicit:workbench' : 'workbench:noun+action') }
      : continuationSeed ? { mode: 'automation', reason: 'automation:card-continued' } : detectIntent(lastUserText)
  // 自动化 seed 必须先清洗：弹窗表单与卡片续接是两条独立来源，后者保证已知参数不丢。
  const dialogSeed = sanitizeAutomationSeed(body.automationSeed)
  const automationSeed = dialogSeed ?? continuationSeed

  // 调研报告：与意图正交的判定（普通新闻、解释「什么是调研」都不命中）。
  // 三个通道不吃报告：工作台轮次（页面结构另走 JSON 通道）、自动化「立即执行」、新建任务弹窗。
  const reportAllowed = !reading && !pasted && body.automationRun !== true
    && !automationSeed
    && intent.mode !== 'workbench'
    && intent.mode !== 'ppt'
  const reportFormats = reportAllowed && reportPlan.wants
    ? reportPlan.formats.filter(format => REPORT_FORMATS.includes(format))
    : []
  // 排除了默认格式又没指定替代格式：不生成、也不默认 Word，先问用户要哪一种。
  // 用户已经回答过格式（reportPlan.answer）时不再追问，直接按他点的那种出。
  const reportNeedsFormatChoice = Boolean(reportAllowed && reportPlan.needsFormatChoice)

  // 工作台轮次与报告轮次的判定：配额要按这一轮的类型定价（工作台/报告 5 分，普通问答 1 分），
  // 所以必须早于配额判定。报告轮次的整轮预算（55s + 22s 预留）在下面 guard 处使用。
  const workbenchRound = !reading && workbenchPlan.mode === 'build'
  const reportRound = reportFormats.length > 0
  // 模型开关：两个开关默认都关闭，打开时前端换来一个 HMAC 凭证，必须带着它才能调用模型。
  // resolveChatModels 只决定「哪些模型已解锁」；本阶段再按任务类型给这批模型排序。
  // 没有有效凭证一律拒绝 —— 不回退到默认模型，否则用户关掉开关后仍然能聊，密码就形同虚设。
  const tokenScope = decodeModelToken(body.modelToken,{secret:loadModelSwitch().secret}).scope
  const owner = authenticatedChatOwner(body.modelToken,loadModelSwitch().secret,Date.now(),scheduledOwner?'scheduled':null)
  if ((scheduledOwner && (owner!==scheduledOwner || tokenScope!=='scheduled')) || (!scheduledOwner && tokenScope==='scheduled')) {
    sendJson(res,403,{error:'invalid scheduled authorization'});return
  }
  const selection = resolveChatModels({ requested: body.model, token: body.modelToken })
  if (selection.error) {
    sendJson(res, 403, { error: selection.error }); return
  }
  const demoMode = selection.scope === 'demo'
  if (body.turnContext !== undefined && !validContext(body.turnContext, owner, demoMode, body.reportExport)) {
    sendJson(res, 400, { error: '上下文不可用', outcome: 'not_executed', retryable: false }); return
  }
  const materials = reading ? validateMaterials(body.materials, { owner, demoMode, scheduledOwner }) : null
  if (reading && (!materials || !rawLastUserText || body.workbench || body.automationSeed || body.continuation)) {
    sendJson(res, 400, { error: '附件不可用', outcome: 'not_executed', retryable: false })
    return
  }
  const unsupportedDelivery = reading && (reportPlan.wants || workbenchPlan.mode !== 'none'
    || /(?:生成|导出|制作|创建|下载|输出).{0,16}(?:报告|工作台|PDF|Word|docx)/i.test(rawLastUserText))
  const operationUnconfirmed = body.operationUnconfirmed === true
  if (operationUnconfirmed && needsSavedOperation({
    reportRound, workbenchRound, workbenchNeedsClarify, intentMode: intent.mode, automationSeed,
    messages: pasted ? [] : messages, continuation, lastUserText,
  })) {
    sendJson(res, 409, { error: '聊天记录未保存到云端，请重试。', outcome: 'not_executed', retryable: true })
    return
  }
  const reportExport = reportRound && !demoMode ? reportExportContext(body) : null
  // Retrying a lost SSE result must neither re-render nor re-run research
  // when this user send already has a persisted export. Ownership is checked
  // by the same signed account token before lookup.
  let previousExport
  try { previousExport = reportExport ? await findExistingPreparedReport(reportExport) : null }
  catch {
    sendJson(res, 503, { error: '无法查询报告导出状态', outcome: 'unknown', retryable: false })
    return
  }
  if (previousExport) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
    sse(res, 'run.start', { runId: body.runId ?? null })
    emitExistingReport(res, sse, reportExport.key, {
      payload: previousExport.payload, state: await verifiedExportState(reportExport, previousExport),
    })
    return
  }
  // 加权积分配额：短窗防抖（每分钟 N 次）+ 每日积分（按北京时间自然日重置）。
  // 计费主体是「人/凭证」而不是 IP：优先用服务端签名的匿名 Cookie（bc_uid），
  // 没有才回退到 IP，避免同一个 Wi-Fi / NAT 下的人互相挤占。
  // 演示与正式用不同命名空间，互不占用额度。
  // 必须在 SSE 开始前拦截，前端才能把 429 的原因直接显示给用户。
  const quotaMode = demoMode ? QUOTA_MODE.DEMO : QUOTA_MODE.FULL
  const roundQuota = resolveRoundQuota({
    reportRound,
    workbenchRound,
    // 纯格式追问和完全缺少可读资料时不调用模型，不扣积分，仍受短窗防抖约束。
    formatQuestionOnly: reportNeedsFormatChoice || unsupportedDelivery || materials?.documents.length === 0,
  })
  const quotaSubject = owner ? {key:`account:${owner}`,issued:false,ip:null} : resolveQuotaSubject(req, { secret: resolveQuotaSubjectSecret() })
  if (quotaSubject.issued && quotaSubject.cookieValue) {
    // 第一次来还没有匿名身份：发一个签过名的 HttpOnly Cookie，下次就按人计费。
    res.setHeader?.('Set-Cookie', buildSubjectCookie(quotaSubject.cookieValue))
  }
  const quota = await getQuotaStore().consume({
    subject: quotaSubject.key,
    mode: quotaMode,
    points: roundQuota.points,
    // 演示模式还要按 IP 兜一层（防止删掉匿名 Cookie 换身份刷额度）。
    ip: quotaSubject.ip,
  })
  if (!quota.ok) {
    res.setHeader?.('Retry-After', String(quota.retryAfterSec))
    sendJson(res, 429, {
      code: quota.reason === 'burst'
        ? 'QUOTA_BURST'
        : quota.reason === 'daily-ip-cap' ? 'QUOTA_DAILY_IP_CAP' : 'QUOTA_DAILY_EXCEEDED',
      error: quota.error,
      remainingPoints: quota.remainingPoints,
      dailyLimit: quota.dailyLimit,
      resetAt: quota.resetAt,
    })
    return
  }
  // 轻量响应头：前端想显示剩余额度时直接读，不用改协议。
  res.setHeader?.('X-Quota-Remaining', String(quota.remainingPoints))
  res.setHeader?.('X-Quota-Limit', String(quota.dailyLimit))
  // 本轮意图命中的技能（when 含该意图）：正文拼进系统提示词，strong 声明参与本轮的分档路由。
  // 演示模式仍然只用智谱，不参与 Skill 分档路由。
  const intentSkills = skillsForIntent(PROJECT_SKILLS, intent.mode)
  const route = demoMode
    ? { tier: 'fast', reason: 'demo-mode' }
    : classifyTask({
      intentMode: intent.mode,
      automationRun: body.automationRun === true,
      hasAutomationSeed: Boolean(automationSeed),
      userText: lastUserText,
      skillRoute: skillRouteTier(intentSkills),
    })
  // 只排序 resolveChatModels 已经放行的模型，绝不新增未授权 / 未配置的模型。
  const orderedModels = demoMode ? selection.models : orderModels(selection.models, route.tier, loadModelRouteConfig())
  // 按顺序尝试的模型配置（降级链）；每个模型调用失败且未停止时换下一个，绝不重复执行工具。
  const modelConfigs = orderedModels.map(m => m.config)
  const modelIds = orderedModels.map(m => m.model)
  const modelConfig = modelConfigs[0]

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  })
  sse(res, 'run.start', { runId: body.runId ?? null })
  // 意图先下发：前端据此决定要不要打开右侧工作台分栏（不再只认输入框那颗开关）。
  sse(res, 'intent.mode', { mode: intent.mode, reason: intent.reason })
  // 本轮首选模型；只代表尝试顺序，不代表最终调用成功。
  sse(res, 'model.selected', { model: modelIds[0], tier: route.tier, reason: route.reason })
  // 用户跳过必要信息：明确说明无法创建/继续，不补默认值，也不重复弹卡。
  if (continuationSkipped) {
    observeEvent(res, 'task.signal', 'cancelled')
    const answer = '<p>您跳过了必要信息，我无法继续完成这项任务，也没有替您补默认值。需要时把具体条件告诉我再试一次即可。</p>'
    sse(res, 'answer.start', {})
    sse(res, 'message.delta', { text: answer })
    sse(res, 'answer.end', { sources: [] })
    sse(res, 'run.end', { text: answer, plainText: htmlToPlain(answer), usage: null, sources: [], followUps: [] })
    return
  }

  const controller = new AbortController()
  // 模型请求硬超时：Vercel 函数机房（境外）连 open.bigmodel.cn 可能长期无响应，
  // 不兜底的话前端会永远停在「正在思考」。到时主动 abort，由主流程 catch 发 run.error。
  // 工作台轮次要连做两次结构化生成（首次 + 一次修复），这个模型出 JSON 又慢，
  // 本地整轮给到 180s（线上仍会被压到 58s 的平台安全线）：每次调用自己也有超时，
  // 这里只是防止整轮吊死。
  let upstreamTimedOut = false
  const guardMs = resolveTurnGuardMs({ workbenchRound, reportRound })
  const upstreamGuard = setTimeout(() => {
    upstreamTimedOut = true
    controller.abort(new Error('模型服务响应超时，请稍后重试'))
  }, guardMs)
  let closed = false
  let paused = false
  let activeRes = res
  const close = () => { if (!paused && !closed) { closed = true; controller.abort() } }
  // 只听 res 的 close：req 的 'close' 在请求体读完（小请求几乎立刻）就触发，
  // Vercel 运行时下会被误判成客户端断开——后续事件全被吞、连接永远吊着，
  // 正是线上「无限正在思考」且 45s 超时兜底看似没生效的根因。客户端断开必然伴随 res close。
  res.on('close', close)

  const toolMode = { ...(operationUnconfirmed ? { operationUnconfirmed } : {}), scheduled: Boolean(scheduledOwner), automationRun: body.automationRun === true, demoMode }
  const skillToolOn = !scheduledOwner && skillToolEnabled()
  const activeTools = selectToolSchemas(toolMode, skillToolOn)
  // 新建自动化任务弹窗发起的一轮：四项条件在弹窗里已经填齐。
  // 带着结构化 seed 进来，一是让模型不用再追问、直接调工具，二是参数以用户填的为准。
  // 前端 payload 不可信：上面已用 sanitizeAutomationSeed 清洗，这里直接用清洗后的结果。
  // 带 tools 的会话上下文：system + 历史 + 本轮用户消息。工具结果以 role:tool 回灌到这个数组。
  // 命中意图的技能正文按 name 顺序接在系统提示词末尾，每个技能前补一个换行 ——
  // 迁移前这两段是 '\n' + 正文，拼出来必须一个字节都不差（黄金快照的 messages 哈希守着）。
  const intentSkillText = intentSkills.map(skill => `\n${skill.body}`).join('')
  // 报告轮次显式追加 research-report 技能正文（when 留空，不走 skillsForIntent：资讯与调研同属
  // research 意图，用 when 会让普通新闻查询也吃这段「整理成报告」的说明）。技能缺失时已由
  // getStartupErrors 报出，这里拿到空串也不编造替代提示词。
  const reportSkill = reportFormats.length ? loadSkillByName(REPORT_SKILL_NAME, PROJECT_SKILLS) : null
  const reportSkillText = reportSkill?.ok ? `\n${reportSkill.output.instructions}` : ''
  const conversation = buildChatConversation({
    body, dialogSeed, continuation, continuationSeed, intentSkillText, reportSkillText, messages, demoMode,
    schedulerEnabled: Boolean(scheduledOwner || (!demoMode && owner && process.env.AUTOMATION_SCHEDULER === '1' && process.env.DATABASE_URL)),
  })
  // 技能清单只在 load_skill 开启时才追加；关闭时系统提示词与引入技能机制前一个字都不差。
  const skillCatalog = skillToolOn ? renderSkillCatalog(PROJECT_SKILLS) : ''
  if (skillCatalog) conversation[0].content += `\n${skillCatalog}`
  if (scheduledOwner) conversation[0].content += '\n这是后台定时执行，只允许读取和分析；不能发送、删除、修改、购买、创建文件或执行其他外部操作。没有执行的操作不得声称完成；如需要用户信息或不支持的操作，应明确指出。'
  // 本轮用户原话（供工作台轮次和图输入用）。原代码里同一个表达式算了好几次，统一在这里取一次，值完全一样。
  const lastUserContent = lastUserText

  const ctx = createRunContext({
    res, controller, modelConfigs, modelIds, turnStartedAt, reportPlan, workbenchPlan, automationSeed,
    reportFormats, reportRound, skillToolOn, activeTools, lastUserContent, messages,
    reportExport,
    state: {
      get closed() { return closed }, set closed(value) { closed = value },
      get paused() { return paused }, set paused(value) { paused = value },
      get activeRes() { return activeRes }, set activeRes(value) { activeRes = value },
    },
  })
  // 仅保留在请求闭包中，不写审批检查点，不参与工具、历史确认及幂等判断。
  ctx.historyNote = historyNote(body.turnContext?.summary ?? summary)
  ctx.recentCount = lastUserMessageIndex
  const input = {
    messages,
    lastUserContent,
    intentMode: intent.mode,
    workbenchRound,
    workbenchNeedsClarify,
    ...toolMode,
    approvalOwner: owner,
    automationSeed,
    continuation,
    reportFormats,
    reportNeedsFormatChoice,
    // 报告轮次在「第一次模型调用就超时」时用这句关键词兜底检索一次（只用现有 web_search），
    // 不新增数据源；空串时不会触发。
    reportQuery: reportRound ? reportSearchQuery(lastUserText) : '',
    activeToolNames: activeTools.map(tool => tool.function.name),
  }

  function sendApprovalUnavailable(persistentCheckpoint) {
    const reason = persistentCheckpoint
      ? '生产环境的跨进程审批恢复尚未完成初始化，本次删除未执行。'
      : '删除审批持久化未配置（DATABASE_URL 缺失），本次删除未执行。'
    sse(res, 'run.error', { code: 'APPROVAL_PERSISTENCE_UNAVAILABLE', message: `${reason}普通聊天仍可继续，请联系管理员完成持久化恢复配置后再试。`, outcome: 'not_executed', retryable: false })
  }

  const threadId = randomUUID()
  let checkpoint
  try {
    if (materials) {
      await runMaterialTurn(ctx, rawLastUserText, materials, unsupportedDelivery)
      return
    }
    if (pasted) return runPastedTableTurn(ctx, pasted)
    checkpoint = await openCheckpoint(input)
    const { saver, persistent: persistentCheckpoint } = checkpoint
    const graph = buildChatGraph(ctx, { checkpointer: saver })
    const config = { recursionLimit: RECURSION_LIMIT, configurable: { thread_id: threadId } }
    const startInput = initialChatState({ ...input, conversationAllowed: Boolean(verifiedConversation?.allowDelete) }, conversation)
    const result = await graph.invoke(startInput, config)
    if (upstreamTimedOut) throw controller.signal.reason
    const pendingInterrupt = Array.isArray(result?.__interrupt__) ? result.__interrupt__[0]?.value : null
    if (pendingInterrupt?.kind === 'approval') {
      if (closed || controller.signal.aborted) return
      if (process.env.VERCEL_ENV === 'production' && !hasApprovalPersistence()) {
        sendApprovalUnavailable(persistentCheckpoint)
        return
      }
      const tokenPayload = verifiedConversation ?? { id: randomUUID(), allowDelete: false }
      const conversationKey = conversationToken(tokenPayload)
      const createdAt = Date.now()
      const detail = { threadId, approvalId: pendingInterrupt.approvalId, tool: pendingInterrupt.tool, targetName: pendingInterrupt.targetName, label: `删除「${pendingInterrupt.targetName}」`, summary: `删除「${pendingInterrupt.targetName}」前需要您确认`, risk: 'dangerous', conversationKey, createdAt }
      const record = { threadId, approvalId: pendingInterrupt.approvalId, detail, createdAt, state: 'pending', outcome: null }
      if (persistentCheckpoint) {
        try {
          const store = await getApprovalStore()
          await sweepExpiredCheckpoints(store, graph, saver)
          if (closed || controller.signal.aborted) return
          await store.createApproval({
            approvalId: detail.approvalId,
            threadId,
            toolName: detail.tool,
            targetName: detail.targetName,
            label: detail.label,
            summary: detail.summary,
            risk: 'dangerous',
            createdAt,
            expiresAt: createdAt + approvalExpiryMs,
            checkpointNamespace: null,
            // conversationKey / API Key / model token 一律不写数据库。
            metadata: {},
          })
        } catch {
          // 写 pending 失败时绝不发可点击审批卡，工具未执行。
          sse(res, 'run.error', { code: 'APPROVAL_STORE_UNAVAILABLE', message: '审批记录持久化失败，本次删除未执行；请勿重复发起', outcome: 'not_executed', retryable: false })
          return
        }
      } else {
        pauseLocalApproval({ demoMode, approvalOwner: owner, graph, ctx, config, detail, record, createdAt, used: false, running: false, executionStarted: false, executionOutcome: null })
      }
      paused = true
      sse(res, 'approval.required', detail)
      sse(res, 'run.paused', { threadId, approvalId: pendingInterrupt.approvalId })
    }
  } catch (error) {
    if (error?.code === 'APPROVAL_PERSISTENCE_UNAVAILABLE') {
      sendApprovalUnavailable(hasPersistentCheckpointConfig())
      return
    }
    // 尽力把失败告诉前端：连接真断了写入会被 sse 内部吞掉，不会抛错。
    // diagnostic 只带阶段与耗时（不含模型名 / 地址 / 密钥），用来区分
    // 「上游没响应」「我们自己的截止时间掐断」「提前断流」这几种情况。
    sse(res, 'run.error', {
      code: upstreamTimedOut ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_FAILED',
      message: upstreamTimedOut ? '模型服务响应超时，请稍后重试' : describeUpstreamError(error, modelConfig?.baseUrl),
      ...(error?.diagnostic ? { diagnostic: error.diagnostic } : {}),
    })
  } finally {
    clearTimeout(upstreamGuard)
    if (checkpoint?.persistent && !paused) await releaseCheckpoint(checkpoint.saver, threadId)
    try { res.end() } catch { /* 已断开 */ }
  }
}

const handleApprovalStatus = createApprovalStatusHandler(sendJson)
const { rebuildRunContext, handleChatResume } = createApprovalResumeHandlers({ createRunContext, sendJson, sse })
export { handleApprovalStatus, rebuildRunContext, handleChatResume }

// 仅在直接运行（node server/index.mjs，即 npm run serve）时启动 HTTP 服务；
// 被 Serverless（api/*.mjs）import 时跳过，不能在函数环境里 listen
const isMainProcess = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMainProcess) {
  startHttpServer({ ...httpConfig, config, startupErrors, handleApprovalStatus, handleChatResume, handleChat })
}
