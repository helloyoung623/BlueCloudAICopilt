// 意图确认卡片的结构化续接凭证。
//
// 卡片下发时由服务端签发 HMAC token（含题目 id、来源、已知参数），
// 前端提交卡片时连同结构化 answers 回传；服务端验签 + 校验会话状态后才放行。
// 续接授权不再依赖「上一条助手消息里有没有『几点』这些字」。

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { stripHtml } from './clarification.mjs'
import { requestsAutomationCreation } from './intent.mjs'
import { isOtherOption } from '../src/app/chat/intent-options.mjs'
import { riskOf } from './tool-policy.mjs'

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
    const parts=String(token ?? '').split('.')
    if(parts.length!==2)return null
    const [body,signature]=parts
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

// New generic question cards carry a signed original request and explicit
// question schema, rather than treating the flattened answer as a new task.
export function clarificationContinuation(state, questions, intro) {
  const previous=state?.input?.continuation
  const original=previous?.originalRequest??state?.input?.lastUserContent
  if(typeof original!=='string'||!original.trim()||original.length>20000)return {}
  const priorEffect=previous?.priorEffect===true||state?.toolLog?.some(entry=>riskOf(entry.name)!=='read'&&(entry.ok||entry.approvalId&&entry.notExecuted!==true))
  return { originalRequest:original, questionSchema:questions, cardIntro:stripHtml(intro),
    ...(typeof state?.input?.approvalOwner==='string'?{owner:state.input.approvalOwner}:{}),
    ...(priorEffect?{priorEffect:true}:{}),
    confirmedAnswers:Array.isArray(previous?.confirmedAnswers)?previous.confirmedAnswers:[] }
}
function canonicalAnswers(questions, raw, skipped) {
  if(!Array.isArray(questions)||questions.length===0||questions.length>4||!raw||typeof raw!=='object'||Array.isArray(raw))return null
  if(Object.keys(raw).some(id=>!questions.some(q=>q.id===id)))return null
  const records=[]
  for(const q of questions){
    const a=raw[q.id]
    if(!a||typeof a!=='object')return null
    if(a.skipped===true){records.push({title:q.title,skipped:true});continue}
    const values=a.values??[]
    if(!Array.isArray(values)||values.some(v=>typeof v!=='string')||new Set(values).size!==values.length)return null
    const other=a.otherSelected===true&&typeof a.other==='string'?a.other.trim():''
    const text=typeof a.text==='string'?a.text.trim():''
    if(q.type==='text'){
      if(!text||text.length>2000||values.length||other)return null
      records.push({title:q.title,text})
    }else{
      if(text||values.some(v=>!q.options?.includes(v)||isOtherOption(v))||other.length>2000||(other&&!q.allowOther))return null
      const chosen=[...values,...(other?[other]:[])]
      if(!chosen.length||(q.type==='single'&&chosen.length!==1))return null
      records.push({title:q.title,values:chosen})
    }
  }
  if(records.some(r=>r.skipped)!==skipped)return null
  return records
}
const normalizedTitle=title=>stripHtml(title).replace(/[。？?！!：:、，,。\s]/g,'').toLowerCase()
export function remainingClarificationQuestions(questions, continuation) {
  const done=new Set((continuation?.confirmedAnswers??[]).filter(a=>!a.skipped).map(a=>normalizedTitle(a.title)))
  return questions.filter(q=>!done.has(normalizedTitle(q.title)))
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
  if (typeof token.cardIntro==='string') {
    if(assistantText!==token.cardIntro)return null
  } else if (!/[?？]/.test(assistantText) && !/确认|选择|补充|提供/.test(assistantText)) return null
  const userText = String(last.content ?? '')
  const skipped = sub.skipped === true
  let confirmedAnswers
  if(Array.isArray(token.questionSchema)){
    const records=canonicalAnswers(token.questionSchema,sub.answers,skipped)
    if(!records)return null
    const expected=records.map(r=>r.title+'\n'+(r.skipped?'已跳过':r.text??r.values.join('、'))).join('\n\n')
    // Historical deterministic resolver tests / clients send a single explicit
    // text answer without the title. The signed question and exact text still
    // establish correspondence, and cannot smuggle a different response.
    if(userText.trim()!==expected.trim()&&!(records.length===1&&records[0].text&&userText.trim()===records[0].text))return null
    confirmedAnswers=[...(Array.isArray(token.confirmedAnswers)?token.confirmedAnswers:[]),...records]
    if(JSON.stringify(confirmedAnswers).length>40000)return null
  } else if (skipped) {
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
    ...(token.source==='clarification'?{
      originalRequest:typeof token.originalRequest==='string'?token.originalRequest:String(list.at(-3)?.role==='user'?list.at(-3).content:''),
      confirmedAnswers:confirmedAnswers??Object.entries(sub.answers??{}).map(([id,a])=>({title: id,values:answerValues(a),skipped:a?.skipped===true})),
    }:{}),
    answers: sub.answers && typeof sub.answers === 'object' ? sub.answers : {},
    skipped,
  }
}
