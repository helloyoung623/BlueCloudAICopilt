// @ts-check
// 读取并校验 /api/chat 的请求体。只做解析，不写响应：要拒绝时返回 reject，由调用方发送。
import { validAnswerQuotes } from '../../src/app/chat/answer-quotes.mjs'
import { inboundTurns } from '../turn-context.mjs'
import { readConversationToken } from '../approval-http.mjs'

/** @param {number} status @param {Record<string, unknown>} body */
const rejected = (status, body) => ({ reject: { status, body } })

/** @param {import('node:http').IncomingMessage} req */
export async function parseTurn(req) {
  let body
  try {
    /** @type {Buffer[]} */
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return rejected(400, { error: 'invalid JSON body' })
  }

  if (body.answerQuotes !== undefined && !validAnswerQuotes(body.answerQuotes)) {
    return rejected(413, { error: '引用超过长度或数量限制', outcome: 'not_executed', retryable: false })
  }

  const verifiedConversation = body.conversationKey ? readConversationToken(body.conversationKey) : null
  if (body.conversationKey && !verifiedConversation) return rejected(400, { error: 'conversationKey 格式无效' })
  const inbound = /** @type {{ messages: {role: string, content: string}[], summary?: unknown, tooLong?: boolean }} */ (inboundTurns(body.messages))
  const { messages, summary, tooLong } = inbound
  if (tooLong) return rejected(413, { error: '消息超过长度限制', outcome: 'not_executed', retryable: false })
  if (!messages.length) return rejected(400, { error: 'messages is empty' })

  // 一句话意图：以前只有「构建工作台」开关能进流程，用户明确说了「做个工作台」却不触发。
  // 这里先按原话判一次（纯规则、零额外延迟），命中就把这一轮路由成对应模式；
  // 没命中仍然交给模型自己判断（create_workbench / create_automation 本来就常驻工具表）。
  const lastUserMessageIndex = (() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) if (messages[i].role === 'user') return i
    return -1
  })()
  const rawLastUserText = messages[lastUserMessageIndex]?.content ?? ''

  return { body, verifiedConversation, messages, summary, lastUserMessageIndex, rawLastUserText }
}
