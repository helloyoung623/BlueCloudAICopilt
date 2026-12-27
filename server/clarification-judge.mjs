import { startModelAttempt } from './agent-metrics.mjs'
import { htmlToPlain } from './chat-text.mjs'
import { looksLikeClarification, buildClarificationJudgeMessages, parseClarificationVerdict } from './clarification.mjs'
import { fetchUpstream, describeUpstreamResponse } from './upstream.mjs'

export function createClarificationJudge({ controller, modelConfigs, state }) {
  /**
   * 统一的「必须等用户回答才能继续」判定。
   * 先宽松初筛，命中后单独调一次模型只输出结构化题目，经 prepareQuestionGroup 校验；
   * 超时或失败时保留原文并记日志，绝不影响正常回答。
   * 返回 null 表示未初筛/失败；返回 { needsInput: false } 表示已明确判定不是追问。
   */
  async function judgeClarification({ userText, answerHtml, toolLog = [] }) {
    const plain = htmlToPlain(answerHtml)
    if (!looksLikeClarification(plain)) return null
    const messages = buildClarificationJudgeMessages({ userText, answerHtml, toolLog })
    const callController = new AbortController()
    const timer = setTimeout(() => callController.abort(new Error('意图确认判定超时')), 4500)
    const signal = typeof AbortSignal.any === 'function'
      ? AbortSignal.any([controller.signal, callController.signal])
      : controller.signal
    try {
      for (const modelConfig of modelConfigs) {
        if (state.closed || controller.signal.aborted) return null
        const meter = startModelAttempt('clarification',modelConfig.baseUrl,modelConfig.model)
        try {
          const upstream = await fetchUpstream(`${modelConfig.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${modelConfig.apiKey}`,
            },
            body: JSON.stringify({
              model: modelConfig.model,
              messages,
              stream: false,
              temperature: 0,
              max_tokens: 800,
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
          if (typeof raw === 'string' && raw.trim()) return parseClarificationVerdict(raw, userText)
        } catch (error) {
          if (state.closed || controller.signal.aborted) return null
          console.warn('意图确认判定失败，保留原文：', error?.message ?? 'unknown')
        } finally {
          meter.finish()
        }
      }
    } finally {
      clearTimeout(timer)
    }
    return null
  }

  return judgeClarification
}
