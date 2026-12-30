import { TODAY_NEWS_QUERIES } from './tools.mjs'
import { newsArticleNote } from './news-article-read.mjs'
import { randomUUID } from 'node:crypto'
import { observeEvent, startModelAttempt } from './agent-metrics.mjs'
import { reviewTasks, describeTaskGaps } from './task-plan.mjs'
import { researchRounds } from './research-rounds.mjs'
import { researchTaskProfile } from './research-task-profile.mjs'
import { companyFacts, reviewNamedFinance } from './company-facts.mjs'
import { companyResearchPlan, companyReportGaps } from './company-research-coverage.mjs'
import TOOL_ICONS from './tool-icons.json' with { type: 'json' }
import { htmlToPlain } from './chat-text.mjs'
import { fetchUpstream, describeUpstreamResponse } from './upstream.mjs'
import { CLARIFY_INTRO } from './clarification.mjs'
import { prepareQuestionGroup } from './ask-user-question.mjs'
import { signContinuationToken } from './continuation-token.mjs'
import { REPORT_FORMATS, REPORT_FORMAT_LABELS } from './report-intent.mjs'
import { buildReportPrompt, fallbackReport, normalizeReportDetailed, parseReportJson, renderReportHtml, reportSearchOutcome, sourcesAreDemo } from './report-build.mjs'
import { renderReportFile, reportFileName } from './report-file.mjs'
import { enqueuePreparedReport } from './report-job-product.mjs'
import { reportFreshnessNote, reportTrendCoverageNote } from './report-freshness.mjs'
import { REPORT_TURN_BUDGET_MS } from './turn-budget.mjs'

const REPORT_STEP_LABEL = '整理调研报告'
// 单份文件上限：超过就不下发（base64 会撑爆 SSE），由正文如实说明这种格式没生成成功。
const MAX_REPORT_FILE_BYTES = 1_500_000
// 没有来源时的正文：按「检索实际发生了什么」分开说，见 report-build.mjs 的 reportSearchOutcome。
// ・interrupted：检索发起了，但剩余时间不够跑完（不是搜索没有结果）
// ・skipped：这一轮根本没有执行检索
// ・no-results：检索跑完了，但没有可确认的结果
const NO_SOURCE_ANSWER = {
  interrupted: '<p>这一轮检索没有在剩余时间内跑完（不是搜索没有结果），所以没有生成调研报告。可以稍后重试，或把问题问得更短更具体一点。</p>',
  skipped: '<p>这一轮没有真正执行检索，所以没有生成调研报告。可以稍后重试，我会先检索资料再整理。</p>',
  'no-results': '<p>本轮没有检索到可确认的资料，所以没有生成调研报告。可以换一个更具体的关键词，或稍后重试；我不会凭记忆补一份没有来源的报告。</p>',
}

/**
 * 排除了默认格式、又没指定替代格式时，把问题问清楚 —— 不替用户猜，也不悄悄回落到 Word。
 * 候选只剩一种时不会走到这里（只剩一种不算猜）。
 */
export function buildFormatQuestion(excluded, candidates) {
  const names = list => (Array.isArray(list) ? list : []).map(format => REPORT_FORMAT_LABELS[format] ?? format)
  const excludedNames = names(excluded)
  const candidateNames = names(candidates)
  if (!candidateNames.length) {
    return `<p>你把 ${excludedNames.join('、')} 都排除了，这样没有可生成的报告格式。请告诉我要哪一种（Word / PDF / Markdown），我再整理。</p>`
  }
  const choices = candidateNames.join(' 还是 ')
  const examples = candidateNames.map(name => `「用 ${name}」`).join('或')
  return `<p>你要求不要 ${excludedNames.join('、')}，但没说换成哪种格式。需要 ${choices}？回我${examples}就行，我再按你选的格式整理成报告。</p>`
}

// 入口重试和并发入队冲突只回放原任务。队列已清空 payload 时不拼接后到请求的正文或来源。
export function emitExistingReport(res, sse, key, { payload, state }, usage = null) {
  const report = Array.isArray(payload?.report?.sections) && Array.isArray(payload.sources) ? payload.report : null
  const answer = report ? renderReportHtml({ uncertain: [], limitations: [], ...report },
    { sources: payload.sources, demo: false, formats: [] }) : ''
  const sources = report ? payload.sources.map(source => ({
    title: source.title, ...(source.url ? { url: source.url } : {}), kind: 'web',
  })) : []
  sse(res, 'answer.start', {})
  observeEvent(res, 'task.export', state)
  if (report?.complete === false) observeEvent(res, 'task.signal', 'report_incomplete')
  if (answer) sse(res, 'message.delta', { text: answer })
  sse(res, 'answer.end', { sources, reportJobKey: key })
  sse(res, 'run.end', { text: answer, plainText: htmlToPlain(answer), usage, sources, followUps: [],
    reportJobKey: key, reportJobExisting: true })
}

// ctx / reportExport 由调用方实时提供，预算、响应和状态延续同一轮原值。
export function createReportTurnHandlers(scope, { store, notify } = {}) {
  const { res, controller, modelConfigs, state, sse, reportPlan, turnStartedAt, REPORT_MODEL_MAX_MS, REPORT_MIN_MODEL_MS } = scope
  // ── 调研报告轮次：草稿 → 结构化报告 → 渲染文件 → 正文 ──────────────────────
  // 与工作台轮次同一套写法：重活留在闭包里，图状态里只有可序列化数据。
  const turnRemainingMs = () => (scope.reportBudgetMs ?? REPORT_TURN_BUDGET_MS) - (Date.now() - turnStartedAt)

  async function runFormatQuestion() {
    const answer = buildFormatQuestion(reportPlan.excludedFormats, reportPlan.formatCandidates)
    const names = list => (Array.isArray(list) ? list : []).map(format => REPORT_FORMAT_LABELS[format] ?? format)
    const excludedNames = names(reportPlan.excludedFormats)
    const candidateNames = names(reportPlan.formatCandidates)
    const title = candidateNames.length
      ? `你要求不要 ${excludedNames.join('、')}，但没说换成哪种格式。希望用哪种格式整理报告？`
      : htmlToPlain(answer)
    const spec = candidateNames.length
      ? { title, type: 'single', options: candidateNames.slice(0, 4), allowOther: false }
      : { title, type: 'text' }
    const questions = prepareQuestionGroup({ questions: [spec] }, '')
    const id = randomUUID()
    sse(res, 'run.end', {
      text: CLARIFY_INTRO,
      plainText: htmlToPlain(CLARIFY_INTRO),
      usage: null,
      sources: [],
      followUps: [],
      questionRequired: { id, questions, continuation: { token: signContinuationToken({ id, source: 'format-choice' }) } },
    })
  }

  /**
   * 用一次独立的「只输出 JSON」调用整理报告。失败（超时 / 上游错误 / 空内容）返回空串，
   * 由调用方退回 fallbackReport —— 绝不把半截内容当报告。
   * 迭代 modelConfigs 只是沿用现有降级顺序，不新增模型；请求里只有当前模型的配置。
   */
  async function requestReportJson({ question, sources, draft, demo, companyCoverage, profile }) {
    const messagesForReport = buildReportPrompt({ question, sources, draft, demo, profile })
    if(companyCoverage)messagesForReport.push({
      role:'user',
      content:'【本轮企业调研维度提示】请逐项整理下列固定维度，但必须以此前提供的本轮来源原文/摘要为准。编号仅是候选依据，不代表独立性、真实性或充分性。没有依据的维度只列入限制，不得编造正文要点。遇到已列明的冲突，只如实保留不同来源的差异及未核实状态，不选定单一数值。'+JSON.stringify(companyCoverage.dimensions.map(d=>({dimension:d.label,coverage:d.status,candidateSourceIds:d.sources,...(d.conflicts?{conflicts:d.conflicts,...(d.additionalConflicts?{additionalConflicts:d.additionalConflicts}:{})}:{})}))),
    })
    for (const modelConfig of modelConfigs) {
      const remaining = turnRemainingMs()
      if (remaining < REPORT_MIN_MODEL_MS) break
      const callController = new AbortController()
      const timeout = Math.max(3_000, Math.min(REPORT_MODEL_MAX_MS, remaining - 4_000))
      const timer = setTimeout(() => callController.abort(new Error('报告整理超时')), timeout)
      const signal = typeof AbortSignal.any === 'function'
        ? AbortSignal.any([controller.signal, callController.signal])
        : controller.signal
      const meter = startModelAttempt('report',modelConfig.baseUrl,modelConfig.model)
      try {
        const upstream = await fetchUpstream(`${modelConfig.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${modelConfig.apiKey}`,
          },
          body: JSON.stringify({
            model: modelConfig.model,
            messages: messagesForReport,
            stream: false,
            temperature: 0.3,
            max_tokens: profile.reportMaxTokens,
          }),
          signal,
        }, meter.transportOptions)
        if (!upstream.ok || !upstream.body) {
          const detail = await upstream.text().catch(() => '')
          throw Object.assign(new Error(describeUpstreamResponse(upstream.status, detail)), { code: upstream.status })
        }
        const data = await upstream.json()
        meter.usage(data?.usage)
        if (!signal.aborted && !data?.error && Array.isArray(data?.choices)) meter.jsonUsage(data?.usage)
        const raw = data?.choices?.[0]?.message?.content
        if (typeof raw === 'string' && raw.trim()) return raw
      } catch (error) {
        if (state.closed || controller.signal.aborted) return ''
        // 只记录原因，不带 key / URL 原文进事件
        console.error('报告整理失败：', error?.message ?? 'unknown')
      } finally {
        meter.finish()
        clearTimeout(timer)
      }
    }
    return ''
  }

  async function runReportTurn(state) {
    const formats = (Array.isArray(state.input.reportFormats) ? state.input.reportFormats : [])
      .filter(format => REPORT_FORMATS.includes(format))
    const question = state.input.lastUserContent
    const profile = researchTaskProfile(state.input, { scheduled: Boolean(scope.ctx.scheduled || scope.scheduledReportPrepare) })
    const { sources, step, log, changed, limitation, insufficient, companyCoverage, comparison: finance, market, industry } = await researchRounds(scope.ctx, state, { profile })
    const comparison = finance ?? market ?? industry
    if (controller.signal.aborted || scope.ctx.isClosed()) return
    // 增补后资料编号可能变化，结构化整理必须直接引用新的来源列表。
    const draft = changed ? '' : state.final?.answer ?? ''
    const demo = sourcesAreDemo(sources)

    sse(res, 'plan.summary', {
      text: sources.length ? `找到 ${sources.length} 条资料，接下来整理报告并标明来源。` : '没有找到可引用的资料，这次无法生成调研报告。',
      title: '调研报告',
      round: step,
      intents: [{ type: 'generate', text: REPORT_STEP_LABEL, status: 'running' }],
      slots: [0],
    })
    sse(res, 'tool.call', {
      callId: `report-${step}`,
      name: 'report',
      label: REPORT_STEP_LABEL,
      icon: TOOL_ICONS.report,
      running: `正在${REPORT_STEP_LABEL}`,
      round: step,
      args: { formats },
    })

    const facts = companyCoverage && companyFacts(companyResearchPlan(state.input), sources)
    let report = null
    if (comparison) {
      if (sources.length) report=comparison.report
      else sse(res,'task.progress',{tasks:comparison.tasks})
    } else if (sources.length) {
      const raw = await requestReportJson({ question, sources, draft, demo, companyCoverage, profile })
      if (state.closed) return
      let blocked = []
      if (raw) {
        const normalized = normalizeReportDetailed(parseReportJson(raw), { question, sources, reviewFacts: facts?.review ?? reviewNamedFinance(question, sources), profile })
        report = normalized.report
        blocked = normalized.uncertain
      }
      // 结构化整理没成（超时 / 格式不对 / 来源编号全对不上）：退回「只列真实来源」的兜底报告，
      // 正文会说明没完成归纳，绝不编造结论；被证据核对拦下的说法（例如「与资料原文相反」）
      // 连同原因一起列进「资料不足与不确定之处」，不要因为退回兜底就把原因丢掉。
      if (!report) report = fallbackReport({ question, sources, draft, notes: blocked, profile })
    }
    // 时效性：只按**真正进入报告的来源**说清时间局限。这一步在确定性的服务端收口做，
    // 不依赖整理模型「自愿」写进 limitations —— 聊天正文和下载文件共用同一份 report。
    // 没进报告的来源（被链接去重 / 上限截掉）不能拿来消除提示。
    // 趋势问法说明年份字样的局限，不能把发布时间或年份字样当成逐年数据。
    let fullyReviewed = false
    if (report) {
      if (insufficient) report.complete=false
      const reviewed = comparison?.tasks ?? await reviewTasks(scope.ctx, { ...state, toolLog: log }, JSON.stringify({
        summary: report.summary, sections: report.sections, formats,
      }))
      fullyReviewed = reviewed.every(t=>t.status==='done')
      if (reviewed.length) sse(res, 'task.progress', { tasks: reviewed })
      const longGaps=!comparison && (profile.deep || String(question??'').length>160) ? describeTaskGaps(reviewed,{longRequest:true}) : null
      const gapNotes=longGaps?[
        ...(longGaps.missing.length?['本轮资料未能充分覆盖：'+longGaps.missing.join('、')]:[]),
        ...(longGaps.hasUnverified?[longGaps.unverified.length?'尚未核实以下内容是否完整：'+longGaps.unverified.join('、'):'部分要求未完成核验，尚无法确认全部交付']:[]),
      ]:reviewed.filter(t => !comparison && t.status === 'missing').map(t => '本轮资料未能充分覆盖：' + t.goal)
      const newsGaps=state.flags?.todayNewsBatch?TODAY_NEWS_QUERIES.filter(q=>!log.some(t=>t.ok&&t.output?.category===q&&t.output?.results?.length)):[]
      if(newsGaps.length)report.complete=false
      const notes = [
        ...(limitation ? [limitation] : []),
        ...(newsGaps.length?['下列分类尚未取得足够的独立摘要，不能据此判断今日没有相关事件：'+newsGaps.join('、')]:[]),
        ...(state.flags?.todayNewsBatch?[newsArticleNote(log)]:[]),
        ...gapNotes,
        ...reportFreshnessNote({ question, sources }),
        ...reportTrendCoverageNote({ question, sources }),
      ]
      const added = notes.filter(note => !(report.limitations ?? []).includes(note))
      if (added.length) report.limitations = [...(report.limitations ?? []), ...added]
      if(companyCoverage){
        const gaps=companyReportGaps(companyResearchPlan(state.input),companyCoverage,report)
        if(gaps.length)report.limitations=[...(report.limitations??[]),'正文中未找到与对应来源相匹配的维度要点：'+gaps.join('、')+'。']
        if (!facts.breadth.complete) report.limitations.push('部分维度缺少不同来源正文，不能据此认定已经交叉核实。')
        if(!companyCoverage.complete || gaps.length || !facts.breadth.complete) report.complete=false
      }
    }
    if (state.closed) return

    const files = []
    const failed = []
    // Trusted scheduler captures only a verified normalized report for its
    // durable prepare transaction. No local SSE file, ordinary product queue,
    // or successful delivery event may escape before actual publication.
    const scheduledPreparation=typeof scope.scheduledReportPrepare==='function'
    const preparedForExport=scheduledPreparation&&report?.complete===true&&fullyReviewed&&
      !report.uncertain?.length&&sources.length>0&&sources.every(source=>!source.demo&&source.url)&&
      formats.length>0&&scope.scheduledReportPrepare({report,sources,formats})===true
    if(scheduledPreparation&&!preparedForExport)scope.ctx.taskSignal?.('report_incomplete')
    // Only the file-render/publish phase moves to the durable queue. Research,
    // citation validation and report content preparation are unchanged.
    let existing
    const background = !scheduledPreparation && report && formats.length && !demo && scope.reportExport
      ? await enqueuePreparedReport(scope.reportExport, { report, sources, formats }, {
          store, notify, onExisting: original => { existing = original },
        })
      : null
    if (report && formats.length && !background && !scheduledPreparation) {
      const generatedAt = new Date()
      for (const format of formats) {
        try {
          const rendered = await renderReportFile(report, { format, sources, demo, generatedAt })
          if (!rendered.bytes.length || rendered.bytes.length > MAX_REPORT_FILE_BYTES) {
            throw new Error(`文件大小 ${rendered.bytes.length} 超出限制`)
          }
          files.push({
            id: randomUUID(),
            name: reportFileName(report.title, format, { demo }),
            format,
            mime: rendered.mime,
            size: rendered.bytes.length,
            base64: rendered.bytes.toString('base64'),
            ...(demo ? { demo: true } : {}),
          })
        } catch (error) {
          failed.push(format)
          console.error(`报告文件渲染失败（${format}）：`, error?.message ?? 'unknown')
        }
      }
    }
    if (state.closed) return

    sse(res, 'tool.result', {
      callId: `report-${step}`,
      name: 'report',
      label: background?.accepted || files.length || preparedForExport ? REPORT_STEP_LABEL : `${REPORT_STEP_LABEL}未完成`,
      ok: background?.accepted === true || files.length > 0 || preparedForExport,
      round: step,
      output: {
        formats,
        files: files.map(file => ({ name: file.name, format: file.format, size: file.size })),
        failed,
        ...(background ? { background } : {}),
        ...(preparedForExport ? { preparedForExport:true } : {}),
      },
    })
    if (state.closed) return

    if (existing) return emitExistingReport(res, sse, scope.reportExport.key, existing, scope.ctx.usage)
    if (report?.complete === false) scope.ctx.taskSignal?.('report_incomplete')

    // 文件先发给前端落盘（base64 → IndexedDB），正文随后到：卡片出现在回答下方时内容已经在本地。
    for (const file of files) {
      sse(res, 'report.file', file)
      if (state.closed) return
    }

    let answer
    if (!sources.length) {
      // 没有真实资料就不出报告：不编造来源，不拿模型记忆凑一份「看起来像报告」的文件。
      // 同时把「为什么没有资料」说清楚：检索没跑完 / 根本没检索 / 检索了但没结果，
      // 这三件事不能都用「没有检索到资料」盖过去。
      const outcome = reportSearchOutcome(log)
      answer = NO_SOURCE_ANSWER[outcome] ?? NO_SOURCE_ANSWER['no-results']
      if(companyCoverage&&limitation)answer+='<p>'+String(limitation).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')+'</p>'
    } else {
      answer = renderReportHtml(report, { sources, demo, formats: files.map(file => file.format), pendingExport:scheduledPreparation })
      // The queue is not a user-facing feature. The original answer is
      // unchanged; the original downloadable format sentence is projected
      // from actual ready-file metadata by the client.
      if (background && !background.accepted && !background.uncertain) failed.push(...formats);
      if (failed.length) {
        const names = failed.map(format => REPORT_FORMAT_LABELS[format] ?? format).join('、')
        answer += files.length
          ? `<p>${names} 格式这次没有生成成功，其他格式和上面的内容照常可用。</p>`
          : `<p>${names} 格式这次都没有生成成功，报告内容以上面的正文为准。</p>`
      }
    }

    // 报告来源规范化后随 answer.end 一起下发，前端挂上后与操作项同时显示；
    // run.end 仍带同一份，兼容旧消费方。
    const reportSources = sources.map(source => ({
      title: source.title,
      ...(source.url ? { url: source.url } : {}),
      kind: 'web',
      ...(source.demo ? { demo: true } : {}),
    }))
    sse(res, 'answer.start', {})
    sse(res, 'message.delta', { text: answer })
    if (state.closed) return
    sse(res, 'answer.end', { sources: reportSources, ...(background?.accepted ? { reportJobKey: scope.reportExport.key } : {}) })
    if (state.closed) return
    sse(res, 'run.end', {
      text: answer,
      plainText: htmlToPlain(answer),
      ...(background?.accepted ? { reportJobKey: scope.reportExport.key } : {}),
      usage: scope.ctx.usage,
      sources: reportSources,
      // 报告轮次不生成推荐追问：把剩余时间留给报告本身，保证 run.end 能在函数时限内发出。
      followUps: [],
    })
  }

  return { runReportTurn, runFormatQuestion }
}
