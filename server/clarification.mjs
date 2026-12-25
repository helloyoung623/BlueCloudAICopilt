// 统一的「必须等用户回答才能继续」判定：宽松初筛 + 一次结构化模型判定。
//
// 设计原则：
// - 不用正则去猜助手的追问句式（旧 plainClarificationQuestion 漏掉了大量真实追问）；
// - 只在初筛命中时多调一次模型，避免每条正常回答都增加延迟；
// - 判定在 answer.start 之前完成，不会先流式吐出文字追问再跳成卡片；
// - 判定失败 / 超时一律保留原文并记日志，绝不让用户看到空白回答。

import { prepareQuestionGroup } from './ask-user-question.mjs'
import { isOtherOption } from '../src/app/chat/intent-options.mjs'

export const CLARIFY_INTRO = '<p>好的，我先确认几个细节。</p>'
export const AUTOMATION_QUESTION_INTRO = '<p>好的，我先确认一下任务的执行条件。</p>'

export function stripHtml(text) {
  return String(text ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim()
}

// 宽松初筛：宁可多进一次判定，也不要漏掉真正的追问。
const CLARIFICATION_HINT = /(?:[?？]|请告诉|请提供|请确认|请选择|请补充|请填写|请说明|给我一个|能否告知|能否告诉我|麻烦提供|需要您提供|需要你提供|告诉我|说一下)/

export function looksLikeClarification(text, { maxLength = 1600 } = {}) {
  const plain = stripHtml(text)
  if (!plain || plain.length > maxLength) return false
  return CLARIFICATION_HINT.test(plain)
}

export const CLARIFICATION_JUDGE_SYSTEM = [
  '你是「意图确认」判定器。根据用户原话、助手准备发送的回答和本轮已执行的工具记录，判断这份回答是否必须等用户回答才能继续完成任务。',
  '只输出一个 JSON 对象，不要输出解释、代码块或 Markdown：',
  '{"needsInput": true或false, "questions": [{"title": "问题", "type": "single或multiple或text", "options": ["选项"], "allowOther": true或false}]}',
  '',
  '判定标准：',
  '1. needsInput=true：不回答就无法完成任务。例如缺少执行时刻、地点、收件人、目标、输出格式等关键信息；用户请求存在多种理解且无法自行确定；需要用户在几个方案之间做选择。',
  '2. needsInput=false：回答本身已经是完整结果；回答末尾顺带问「还需要别的吗 / 还有什么可以帮您 / 需要我继续吗」；反问句；引用或转述别人话里的问号；解释性文字里的修辞问句；可选但跳过也不影响完成任务的礼貌询问。',
  '   特别地，以下三类一律 needsInput=false：',
  '   - 引号或书名号（「」『』“”《》）里的问句只是被讨论的内容；',
  '   - 「需要我帮您…吗 / 要不要我… / 我可以…吗」属于可选的继续协助提议；',
  '   - 用户只是征求评价、判断或看法（例如「您觉得这个安排合适吗」），助手为给出评价而请用户补充背景或具体内容的，属于正常对话，不是执行任务前必须确认的条件。',
  '3. 关键区分：用户是在「提问题 / 征求评价」（如「怎么排版」「什么是调研」「您觉得这个安排合适吗」），还是在「要求执行具体任务」（创建、查询、生成、发送、安排、预订等）？前者即使助手请用户补充上下文或说明细节才能作答，也属于正常对话，一律 needsInput=false；后者只有缺少执行所必需的条件时才 needsInput=true。',
  '4. needsInput=true 时 questions 为 1~4 题，只问完成所必需的信息，用户已经说过的不要重复问。单选/多选题给 1~5 个候选答案（连同「其他」最多 5 个），自由描述用 type="text" 且 options 为空数组。',
  '5. questions 里每一题都要是可以直接给用户作答的完整问句，不要夹带工具名或内部字段。',
].join('\n')

export function buildClarificationJudgeMessages({ userText, answerHtml, toolLog = [] }) {
  const tools = Array.isArray(toolLog)
    ? toolLog.slice(-6).map(entry => ({ name: entry?.name, ok: Boolean(entry?.ok), output: entry?.output ?? null }))
    : []
  return [
    { role: 'system', content: CLARIFICATION_JUDGE_SYSTEM },
    {
      role: 'user',
      content: JSON.stringify({
        userText: String(userText ?? '').slice(0, 4000),
        answerText: stripHtml(answerHtml).slice(0, 4000),
        toolLog: tools,
      }),
    },
  ]
}

// 模型偶尔会输出「single + 空 options」「把『其他』塞进 options」这类格式瑕疵。
// 只做无损归一化（不够就降级为 text、去掉显式的「其他」由 allowOther 统一表达），
// 再用 prepareQuestionGroup 严格校验；题目数量与标题合法性仍按原规则拒绝。
function normalizeVerdictQuestions(data) {
  const list = Array.isArray(data?.questions) ? data.questions : []
  return {
    ...data,
    questions: list.map(question => {
      const title = typeof question?.title === 'string' ? question.title.trim().slice(0, 200) : ''
      const type = ['single', 'multiple', 'text'].includes(question?.type) ? question.type : 'text'
      const allowOther = question?.allowOther === true
      if (type === 'text') return { title, type, options: [], allowOther: false }
      const options = [...new Set(
        (Array.isArray(question.options) ? question.options : [])
          .map(option => String(option ?? '').trim())
          .filter(option => option && option.length <= 100 && !isOtherOption(option)),
      )].slice(0, allowOther ? 4 : 5)
      if (!options.length) return { title, type: 'text', options: [], allowOther: false }
      return { title, type, options, allowOther }
    }),
  }
}

/** 解析一次模型判定并校验题目结构；不合法时返回 null（由调用方保留原文）。 */
export function parseClarificationVerdict(raw, userText = '') {
  const match = /\{[\s\S]*\}/.exec(String(raw ?? ''))
  if (!match) return null
  const data = JSON.parse(match[0])
  if (typeof data?.needsInput !== 'boolean') return null
  if (!data.needsInput) return { needsInput: false, questions: [] }
  try {
    const questions = prepareQuestionGroup(normalizeVerdictQuestions(data), userText)
    if (!Array.isArray(questions) || !questions.length) return null
    return { needsInput: true, questions }
  } catch {
    return null
  }
}
