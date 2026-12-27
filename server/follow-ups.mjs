import { startModelAttempt } from './agent-metrics.mjs'
import { fetchUpstream } from './upstream.mjs'
import { FOLLOWUP_SYSTEM_PROMPT } from './chat-prompts.mjs'
import { htmlToPlain } from './chat-text.mjs'

// 尽量保证生成的追问符合「18 字内、无序号」；超长时保留问号并截断。
function normalizeFollowUp(value) {
  let question = String(value ?? '')
    .replace(/^\s*(?:\d+[.、)]|[-•])\s*/, '')
    .replace(/^["“”'‘’]+|["“”'‘’]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!question) return ''
  if (!/[？?]$/.test(question)) question = `${question.replace(/[。.!！]+$/, '')}？`
  return question
}

const BANNED_FOLLOWUP = /^(请|帮我)?总结(一下|下)?(这段|上述|以上)?(内容|要点)|展开(讲讲|说说)|有没有(其他|别的)(案例|例子)|还有什么|更多(信息|细节)/

export async function generateFollowUps(config, { userText, answerHtml, modelConfigs = [config], signal }) {
  const answer = htmlToPlain(answerHtml).slice(0, 6000)
  if (!userText || !answer) return []
  const requestMessages = [
    { role: 'system', content: FOLLOWUP_SYSTEM_PROMPT },
    { role: 'user', content: `【用户本轮问题】\n${userText.slice(0, 1000)}\n\n【助手回答】\n${answer}` },
  ]
  // 模型偶尔会给出不合格结果（超长/模板化），最多重试一次；仍失败则不展示，绝不用万金油兜底。
  // 但「必须有 3 条」不能当成硬门槛：只要通过校验的条数比上一轮多就保留，
  // 否则一条超长就会把整套追问全丢掉（表现为「回答完没有推荐问题」）。
  // 外层按降级链逐个尝试模型：DeepSeek 不可用时换智谱，避免推荐追问静默消失。
  let best = []
  for (const modelConfig of modelConfigs) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const meter = startModelAttempt('followup',modelConfig.baseUrl,modelConfig.model)
      try {
        const upstream = await fetchUpstream(`${modelConfig.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${modelConfig.apiKey}`,
        },
        body: JSON.stringify({
          model: modelConfig.model,
          messages: requestMessages,
          stream: false,
          temperature: 0.5,
          max_tokens: 220,
        }),
        signal,
      }, meter.transportOptions)
      if (!upstream.ok) continue
      const data = await upstream.json()
      meter.usage(data?.usage)
      if (!signal?.aborted && !data?.error && Array.isArray(data?.choices)) meter.jsonUsage(data?.usage)
      const raw = data?.choices?.[0]?.message?.content ?? ''
      const jsonText = String(raw).match(/\{[\s\S]*\}/)?.[0] ?? ''
      if (!jsonText) continue
      let parsed
      try { parsed = JSON.parse(jsonText) } catch { continue }
      const list = Array.isArray(parsed?.questions) ? parsed.questions : []
      const seen = new Set()
      const cleaned = []
      for (const item of list) {
        const question = normalizeFollowUp(item)
        if (!question || Array.from(question).length > 18) continue
        if (BANNED_FOLLOWUP.test(question) || seen.has(question)) continue
        seen.add(question)
        cleaned.push(question)
        if (cleaned.length === 3) break
      }
        if (cleaned.length > best.length) best = cleaned
        if (best.length === 3) return best
      } catch {
        if (signal?.aborted) return best
      } finally {
        meter.finish()
      }
    }
  }
  return best
}
