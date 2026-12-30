// @ts-check
// 判定这一轮要做什么：卡片续接、意图、工作台、调研报告。纯规则，不写响应、不调模型。
// 注意：回答报告格式追问时会向传入的 messages 追加两条消息，后续步骤依赖这一点。
import { pastedTableQuery } from '../csv-question.mjs'
import { REPORT_FORMATS, REPORT_FORMAT_LABELS, formatAnswerHint, resolveReportPlan } from '../report-intent.mjs'
import { verifyContinuationSubmission } from '../continuation-token.mjs'
import { automationAnswersToArgs } from '../automation-question.mjs'
import { sanitizeAutomationSeed } from '../automation-seed.mjs'
import { assessWorkbenchRequest } from '../workbench-clarify.mjs'
import { detectIntent } from '../intent.mjs'

/**
 * @param {{ body: any, messages: {role: string, content: string}[], lastUserMessageIndex: number, rawLastUserText: string }} turn
 * @param {{ scheduledOwner?: string | null, scheduledReport?: boolean }} [options]
 */
export function planTurn({ body, messages, lastUserMessageIndex, rawLastUserText }, { scheduledOwner = null, scheduledReport = false } = {}) {
  const pasted = body.materials === undefined && !scheduledOwner && !body.automationRun && !body.workbench
    && !body.automationSeed && !body.continuation ? pastedTableQuery(rawLastUserText) : null
  // 「排除了默认格式、还没定替代格式」的调研请求，用户往往只回一句「用 PDF / Markdown」。
  // 这句回答只更新**格式状态**，用户原话一个字都不改：主题（新能源）、限定语和额外要求
  // （「重点分析价格趋势」）都留在原话里，后面的意图判定、检索主题、报告标题与提示词都用它。
  // 以前把「用 PDF」拼回原话、再删掉原话里的格式小句，整句会被删掉（「但不要Word…」是同一句），
  // 主题和要求一起丢，于是又去追问格式、或者干脆进不了报告流程。
  const continuation = verifyContinuationSubmission(body, messages)
  const continuedOriginal = continuation?.source==='clarification' && continuation.originalRequest
  const reportPlan = resolveReportPlan(
    pasted?.question ?? (continuedOriginal || rawLastUserText),
    !continuedOriginal && !pasted && lastUserMessageIndex === messages.length - 1 ? messages : [],
  )
  if (reportPlan.answer) {
    // 模型看到的历史最后一句只是「用 PDF」，容易只回「好的」：补一句系统说明。
    // 这是**追加**两条消息，不替换、不删改用户原话。
    messages.push(
      { role: 'assistant', content: `好，按 ${REPORT_FORMAT_LABELS[/** @type {keyof typeof REPORT_FORMAT_LABELS} */ (reportPlan.answer.format)]} 继续。` },
      { role: 'user', content: formatAnswerHint(reportPlan.question, reportPlan.answer.format) },
    )
  }
  // 意图确认卡片提交时回传结构化标记：验签 + 会话状态校验，
  // 续接授权不再靠上一条助手消息的文字正则。
  /** @type {any} */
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
  const workbenchPlan = /** @type {{ mode: string, clarified?: boolean }} */ (pasted ? { mode: 'none' } : assessWorkbenchRequest(messages, /** @type {any} */ ({ explicitWorkbench, continuation })))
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
  const reportAllowed = !reading && !pasted && (body.automationRun !== true || (scheduledOwner && scheduledReport))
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

  return {
    pasted,
    reportPlan,
    continuation,
    continuationSeed,
    continuationSkipped,
    lastUserText,
    workbenchPlan,
    reading,
    workbenchNeedsClarify,
    intent,
    dialogSeed,
    automationSeed,
    reportFormats,
    reportNeedsFormatChoice,
    workbenchRound,
    reportRound,
  }
}
