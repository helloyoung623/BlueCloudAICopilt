// 用线上实际模型跑真实漏弹 / 误弹评测集，输出修改前后的对比报告。
// 用法：node scripts/clarification-eval.mjs [--json 输出路径.json]
import { writeFile } from 'node:fs/promises'
import { loadModelConfig } from '../server/env.mjs'
import { SYSTEM_PROMPT } from '../server/index.mjs'
import { toolAccess } from '../server/tool-authorization.mjs'
import { TOOL_SCHEMAS, executeTool } from '../server/tools.mjs'
import { plainClarificationQuestion } from '../server/ask-user-question.mjs'
import { buildClarificationJudgeMessages, looksLikeClarification, parseClarificationVerdict, stripHtml } from '../server/clarification.mjs'
import { CLARIFICATION_CASES } from './clarification-cases.mjs'

const config = loadModelConfig()
if (!config.apiKey) {
  console.error('未配置 ZHIPU_API_KEY，无法运行线上模型评测')
  process.exit(1)
}

async function callModel(messages, { tools, temperature = 0.3, maxTokens = 700 } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('模型调用超时')), 25_000)
  try {
    const response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({
        model: config.model,
        messages,
        stream: false,
        temperature,
        max_tokens: maxTokens,
        ...(tools ? { tools, tool_choice: 'auto' } : {}),
      }),
      signal: controller.signal,
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`)
    const data = await response.json()
    return data?.choices?.[0]?.message ?? {}
  } finally {
    clearTimeout(timer)
  }
}

// 与线上一致：模型参数必须经过服务端 create_automation 校验（含防补默认时刻守卫），
// 只有 created:false + missing 才会由服务端直接下发意图确认卡片。
async function automationWillAskCard(raw, userText) {
  let args
  try { args = JSON.parse(raw || '{}') } catch { return true }
  const access = toolAccess({ input: { demoMode: true, lastUserContent: userText, activeToolNames: ['create_automation'] } })
  const result = await executeTool('create_automation', args, { access, userText, demo: true })
  return result.output?.created === false && Array.isArray(result.output?.missing) && result.output.missing.length > 0
}

async function evaluate(item) {
  const error = { id: item.id, input: item.input, mustClarify: item.mustClarify, oldCard: false, newCard: false, error: '' }
  try {
    const message = await callModel([
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: item.input },
    ], { tools: TOOL_SCHEMAS })
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : []
    const askedTool = calls.some(tc => tc.function?.name === 'ask_user_question')
    let autoDeficient = false
    for (const tc of calls) {
      if (tc.function?.name === 'create_automation' && await automationWillAskCard(tc.function.arguments, item.input)) {
        autoDeficient = true
        break
      }
    }
    const answerText = stripHtml(message.content ?? '')

    // 修改前：模型主动调用 ask_user_question，或正文命中极窄的 plainClarificationQuestion 正则。
    const oldCard = askedTool || Boolean(plainClarificationQuestion(answerText))
    // 修改后：ask_user_question / create_automation 缺参确定性发卡，或统一出口判定命中。
    let newCard = askedTool || autoDeficient
    if (!newCard && looksLikeClarification(answerText)) {
      const verdict = await callModel(buildClarificationJudgeMessages({
        userText: item.input, answerHtml: answerText,
      }), { temperature: 0, maxTokens: 800 })
      const parsed = parseClarificationVerdict(verdict.content ?? '', item.input)
      newCard = parsed?.needsInput === true
    }
    return {
      id: item.id, input: item.input, mustClarify: item.mustClarify,
      oldCard, newCard, askedTool, autoDeficient,
      answer: answerText.slice(0, 160), error: '',
    }
  } catch (cause) {
    return { ...error, error: cause?.message ?? 'unknown' }
  }
}

const results = []
for (let i = 0; i < CLARIFICATION_CASES.length; i += 4) {
  const batch = await Promise.all(CLARIFICATION_CASES.slice(i, i + 4).map(evaluate))
  results.push(...batch)
}

const must = results.filter(item => item.mustClarify)
const mustNot = results.filter(item => !item.mustClarify)
const rate = (missed, total) => total ? `${((missed / total) * 100).toFixed(1)}% (${missed}/${total})` : '0.0% (0/0)'
const oldMissed = must.filter(item => !item.oldCard).length
const newMissed = must.filter(item => !item.newCard).length
const oldFalse = mustNot.filter(item => item.oldCard).length
const newFalse = mustNot.filter(item => item.newCard).length
const failed = results.filter(item => item.error).length

console.log(`\n意图确认评测 · 模型 ${config.model} · ${new Date().toISOString()}`)
console.log('─'.repeat(100))
for (const item of results) {
  const mark = item.error ? 'ERR' : item.mustClarify
    ? (item.oldCard === item.newCard ? (item.newCard ? 'ok ' : 'MISS') : (item.newCard ? 'FIX ' : 'REG '))
    : (item.oldCard === item.newCard ? (item.newCard ? 'FP  ' : 'ok ') : (item.newCard ? 'NEW FP' : 'FIX FP'))
  console.log(`${mark.padEnd(6)} ${item.id.padEnd(26)} 期望:${item.mustClarify ? '弹卡' : '不弹'} 旧:${item.oldCard ? '弹' : '不弹'} 新:${item.newCard ? '弹' : '不弹'} ${item.error ? `| ${item.error}` : `| ${item.answer.replace(/\s+/g, ' ').slice(0, 60)}`}`)
}
console.log('─'.repeat(100))
console.log(`漏弹率（必须弹卡却没弹）：修改前 ${rate(oldMissed, must.length)} → 修改后 ${rate(newMissed, must.length)}`)
console.log(`误弹率（不应弹卡却弹了）：修改前 ${rate(oldFalse, mustNot.length)} → 修改后 ${rate(newFalse, mustNot.length)}`)
if (failed) console.log(`调用失败/超时：${failed} 条（未计入弹卡，请复核）`)

const jsonPath = process.argv[process.argv.indexOf('--json') + 1]
if (jsonPath && jsonPath !== '--json') {
  await writeFile(jsonPath, JSON.stringify({
    model: config.model,
    at: new Date().toISOString(),
    total: results.length,
    oldMissRate: oldMissed / (must.length || 1),
    newMissRate: newMissed / (must.length || 1),
    oldFalsePositiveRate: oldFalse / (mustNot.length || 1),
    newFalsePositiveRate: newFalse / (mustNot.length || 1),
    failed,
    results,
  }, null, 2))
  console.log(`明细已写入 ${jsonPath}`)
}
