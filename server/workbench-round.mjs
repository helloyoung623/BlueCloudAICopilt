import { randomUUID } from 'node:crypto'
import { TOOL_META } from './tools.mjs'
import { nowContext } from './chat-prompts.mjs'
import { htmlToPlain } from './chat-text.mjs'
import { generateFollowUps } from './follow-ups.mjs'
import { composeSpecAnswer } from './workbench.mjs'
import { fallbackSpec } from './spec.mjs'
import { generatePageSpec } from './page-generator.mjs'
import { buildClarifiedStartText, generateWorkbenchClarifyPlan, WORKBENCH_CLARIFY_MARK } from './workbench-clarify.mjs'
import { CLARIFY_INTRO, looksLikeClarification } from './clarification.mjs'
import { signContinuationToken } from './continuation-token.mjs'

// 调用方传入同一轮运行状态与 ctx 的实时引用，避免复制 usage / closed / paused。
export function createWorkbenchRoundHandlers(scope) {
  const { res, controller, modelConfigs, workbenchPlan, lastUserContent, state, sse, config, judgeClarification } = scope
    // ── 工作台轮次：页面结构走独立的 JSON 通道，不进 Agent 循环 ──
    // 弱模型在带 page 的工具 schema 下经常「completion_tokens 有值、content 却是空」，
    // 同一个 schema 换个形状成功率就在 0%~100% 之间乱跳；而被要求「只输出 JSON」时稳定得多。
    // 所以这一轮不挂工具、不写正文，由服务端拿结构 + 收口正文（细节都在右侧面板）。
    // 首次不合法可以带错误再要一次，两次都不行就下发一页可解释的兜底页，不再第三次。
  async function runWorkbenchRound() {
    const specStartedAt = Date.now()
    // 整轮预算：这个模型只有 ~27 token/s，一次结构化生成就要 20~35s；
    // 只有「结构不合法」才值得再来一次（超时重试只会再超时）。
    const SPEC_BUDGET_MS = 150000
    const specRaw = []
    const specErrors = []
    let spec = null
    let attempts = 0
    let reason = ''
    // 执行过程不能因为「本轮不进工具循环」就消失：这一轮真的在做的事是
    // 「编排页面结构 →（结构不合法时）修正结构 → 定稿」，按真实里程碑下发步骤。
    // 前端另靠 plan.summary 里的「工作台」二字打开右侧分栏，并在拿到结构前显示「正在生成工作台」动效，
    // 所以这两组事件必须在第一次请求之前就发出去，否则面板要等结构算完才弹、跳过整个加载态。
    let lastRound = 0
    const startStep = (round, text, title, label) => {
      lastRound = round
      sse(res, 'plan.summary', {
        text,
        title,
        round,
        intents: [{ type: 'generate', text: label, status: 'running' }],
        slots: [0],
      })
      sse(res, 'tool.call', {
        callId: `workbench-${round}`,
        name: 'create_workbench',
        label,
        icon: TOOL_META.create_workbench.icon,
        running: `正在${label}`,
        round,
        args: {},
      })
    }
    const endStep = (round, ok, label, output) => {
      sse(res, 'tool.result', {
        callId: `workbench-${round}`,
        name: 'create_workbench',
        label,
        ok,
        round,
        output,
      })
    }
    const startText = workbenchPlan?.clarified
      ? buildClarifiedStartText(workbenchPlan?.answerText)
      : '先确定工作台需要哪些模块，以及它们在页面上的位置。'
    startStep(0, startText, '工作台构建', '编排页面结构')
    while (!spec && attempts < 2) {
      const remaining = SPEC_BUDGET_MS - (Date.now() - specStartedAt)
      // 剩得太少就别开了：开也大概率超时，还不如直接走兜底页
      if (attempts > 0 && remaining < 12000) break
      attempts += 1
      const onPreview = preview => {
        if (!state.closed) sse(res, 'workbench.preview', preview)
      }
      if (attempts > 1) onPreview({ retry: true })
      const result = await generatePageSpec({
        onPreview,
        configs: modelConfigs,
        userText: workbenchPlan?.contextText || lastUserContent,
        nowText: nowContext(),
        previousErrors: attempts > 1 ? specErrors : [],
        signal: controller.signal,
        timeoutMs: Math.min(attempts > 1 ? 35000 : 60000, remaining),
      })
      specRaw.push(result.raw)
      specErrors.push(...result.errors)
      reason = result.reason
      if (result.ok) spec = result.spec
      if (state.closed) return
      // 超时 / 没内容 / 网络错误：再来一次基本还是同样的结果，不浪费第二次
      if (!spec && !['invalid_spec', 'invalid_json'].includes(reason)) break
      // 结构不合法且还打算再试：先把这一步收成「未通过校验」，再开一条修正步骤，
      // 让执行过程如实反映「试了一次、没通过、正在改」，而不是一直转圈。
      if (!spec && attempts < 2) {
        const left = SPEC_BUDGET_MS - (Date.now() - specStartedAt)
        if (left >= 12000) {
          endStep(lastRound, false, '页面结构未通过校验', { errors: result.errors.slice(0, 4) })
          startStep(attempts, '页面结构没有通过校验，正在根据报错调整布局。', '结构修正', '修正页面结构')
        }
      }
    }
    const specFailed = !spec
    if (!spec) spec = fallbackSpec(specErrors[0] ?? '模型两次都没有给出合法的页面结构')
    // 收尾这一步：成功就说已生成，失败（两次都不行 / 超时）也要如实收口，不能留一条永远转圈的步骤。
    const sectionTitles = (spec.nodes ?? [])
      .filter(node => node.component === 'Section' && node.props?.title)
      .map(node => node.props.title)
      .slice(0, 4)
    endStep(lastRound, !specFailed, specFailed ? '页面结构未生成' : '已生成页面结构', {
      name: spec.title,
      ...(sectionTitles.length ? { sections: sectionTitles } : {}),
      ...(workbenchPlan?.clarified ? { clarified: true } : {}),
      ...(specFailed ? { errors: specErrors.slice(0, 4), reason } : {}),
    })
    if (state.closed) return
    // 结构先交给右侧分栏，再发正文：用完整校验结果替换临时预览。
    // debug 里的 raw 是模型这次的原话（跑批留档用，界面上不显示）。
    sse(res, 'workbench.build', {
      workbench: { name: spec.title, ...(spec.purpose ? { purpose: spec.purpose } : {}), modules: [] },
      spec,
      debug: {
        attempts,
        errors: specErrors.slice(0, 8),
        raw: specRaw.filter(Boolean).join('\n\n──────\n\n'),
        elapsedMs: Date.now() - specStartedAt,
        reason,
        failed: specFailed,
      },
    })
    if (state.closed) return

    const finalAnswer = specFailed ? '<p>工作台生成失败，请稍后重试。</p>' : composeSpecAnswer(spec)
    // 统一出口检查：工作台 spec 路径不经过 agent 图，这里同样接入一次澄清判定，
    // 保证「必须等用户回答」的回答不会以纯文本漏出。
    if (looksLikeClarification(finalAnswer)) {
      const verdict = await judgeClarification({ userText: lastUserContent, answerHtml: finalAnswer, toolLog: [] })
      if (verdict) {
        const id = randomUUID()
        sse(res, 'run.end', {
          text: CLARIFY_INTRO,
          plainText: htmlToPlain(CLARIFY_INTRO),
          usage: scope.ctx.usage,
          sources: [],
          followUps: [],
          questionRequired: { id, questions: verdict.questions,intro:'', continuation: { token: signContinuationToken({ id, source: 'clarification' }) } },
        })
        return
      }
    }
    sse(res, 'answer.start', {})
    sse(res, 'message.delta', { text: finalAnswer })
    if (state.closed) return
    sse(res, 'answer.end', {})
    if (state.closed) return
    // 这一轮已经花了不少时间（多半是修过一次结构）：推荐追问是锦上添花，
    // 优先保证 run.end 能在这轮超时前发出去，别为了三条追问把整轮拖断。
    const specElapsed = Date.now() - specStartedAt
    const specFollowUps = specElapsed > 30000
      ? []
      : await generateFollowUps(config, {
        userText: lastUserContent,
        answerHtml: finalAnswer,
        modelConfigs,
        signal: controller.signal,
      })
    if (state.closed) return
    sse(res, 'run.end', { text: finalAnswer, plainText: htmlToPlain(finalAnswer), usage: scope.ctx.usage, sources: [], followUps: specFollowUps })
    return
  }

  /**
   * 只排除了默认格式、没说替代格式时，先把问题问清楚：不检索、不生成、不默认 Word。
   * 用户回「用 PDF / 用 Markdown」后，由 resolveReportPlan 把格式记进状态（原话不动）再走正常流程。
   */
  async function runWorkbenchClarify() {
    const fallbackQuestions = Array.isArray(workbenchPlan?.questions) ? workbenchPlan.questions : []
    const dynamic = await generateWorkbenchClarifyPlan({
      userText: workbenchPlan?.originalRequest || lastUserContent,
      messages: scope.messages ?? [],
      configs: modelConfigs,
      signal: controller.signal,
      timeoutMs: 8_000,
    })
    if (state.closed || controller.signal.aborted) return
    if (dynamic.ok && !dynamic.needsClarify) {
      // 模型判断用户提示词已经包含足够信息，跳过反问直接进入工作台生成。
      sse(res, 'intent.mode', { mode: 'workbench', reason: 'workbench:clarified-skip' })
      await runWorkbenchRound()
      return
    }
    const questions = dynamic.ok && dynamic.needsClarify ? dynamic.questions : fallbackQuestions
    if (!questions.length) {
      sse(res, 'intent.mode', { mode: 'workbench', reason: 'workbench:clarified-skip' })
      await runWorkbenchRound()
      return
    }
    const plain = `${WORKBENCH_CLARIFY_MARK}。`
    const id = randomUUID()
    sse(res, 'run.end', {
      text: plain,
      plainText: plain,
      usage: null,
      sources: [],
      followUps: [],
      questionRequired: { id, questions,intro:'', continuation: { token: signContinuationToken({ id, source: 'workbench' }) } },
    })
  }

  return { runWorkbenchRound, runWorkbenchClarify }
}
