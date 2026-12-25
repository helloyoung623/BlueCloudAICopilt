// 意图确认卡片的结构化续接凭证。
//
// 卡片下发时由服务端签发 HMAC token（含题目 id、来源、已知参数），
// 前端提交卡片时连同结构化 answers 回传；服务端验签 + 校验会话状态后才放行。
// 续接授权不再依赖「上一条助手消息里有没有『几点』这些字」。

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { stripHtml } from './clarification.mjs'
import { requestsAutomationCreation } from './intent.mjs'

const TOKEN_TTL_MS = 30 * 60 * 1000
let processSecret = null

function signingSecret() {
  const configured = String(process.env.MODEL_SWITCH_SECRET ?? '').trim()
  if (configured.length >= 32) return configured
  if (!processSecret) processSecret = randomBytes(32).toString('base64url')
  return processSecret
}

export function signContinuationToken(payload) {
  const body = Buffer.from(JSON.stringify({ ...payload, issuedAt: Date.now() })).toString('base64url')
  const signature = createHmac('sha256', signingSecret()).update(body).digest('base64url')
  return `${body}.${signature}`
}

export function readContinuationToken(token) {
  try {
    const [body, signature] = String(token ?? '').split('.')
    if (!body || !signature) return null
    const expected = createHmac('sha256', signingSecret()).update(body).digest()
    const supplied = Buffer.from(signature, 'base64url')
    if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null
    const value = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    if (typeof value?.id !== 'string' || typeof value?.source !== 'string') return null
    if (!Number.isFinite(value.issuedAt) || Date.now() - value.issuedAt > TOKEN_TTL_MS) return null
    return value
  } catch { return null }
}

function answerValues(answer) {
  if (!answer || typeof answer !== 'object') return []
  const values = Array.isArray(answer.values) ? answer.values.map(item => String(item ?? '').trim()).filter(Boolean) : []
  const other = answer.otherSelected ? String(answer.other ?? '').trim() : ''
  const text = String(answer.text ?? '').trim()
  if (other && !values.includes(other)) values.push(other)
  if (text && !values.includes(text)) values.push(text)
  return values.filter(value => value !== '其他' && value !== '已跳过')
}

/** 结构化提交是否与会话状态吻合：卡片确实存在、回答确实发出、之前确实有真实任务请求。 */
export function verifyContinuationSubmission(body, messages = []) {
  const sub = body?.continuation
  if (!sub || typeof sub !== 'object' || !sub.token) return null
  const token = readContinuationToken(sub.token)
  if (!token) return null
  const list = Array.isArray(messages) ? messages : []
  const last = list.at(-1)
  const preceding = list.at(-2)
  if (last?.role !== 'user' || preceding?.role !== 'assistant') return null
  const assistantText = stripHtml(preceding.content)
  // 上一条助手必须确实是一条确认/追问（而不是随意一句正常回答）
  if (!/[?？]/.test(assistantText) && !/确认|选择|补充|提供/.test(assistantText)) return null
  const userText = String(last.content ?? '')
  const skipped = sub.skipped === true
  if (skipped) {
    if (!/跳过|无法创建|不能创建/.test(userText)) return null
  } else {
    const answers = sub.answers && typeof sub.answers === 'object' ? sub.answers : {}
    const values = Object.values(answers).flatMap(answerValues)
    if (values.length && !values.some(value => userText.includes(value))) return null
  }
  // 会话往前必须能找到一条真实的创建/执行请求，防止凭空用 token 触发写操作
  const hadRequest = list.slice(0, -2).some(message => message?.role === 'user'
    && requestsAutomationCreation(String(message.content ?? '')))
  if (token.source === 'automation' && !hadRequest) return null
  return {
    ...token,
    answers: sub.answers && typeof sub.answers === 'object' ? sub.answers : {},
    skipped,
  }
}
