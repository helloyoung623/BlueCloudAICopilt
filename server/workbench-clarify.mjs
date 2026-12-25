// 工作台意图确认（纯函数，零依赖，可单测）。
//
// 目标：当用户只说一句模糊的「帮我搭建一个项目管理工作台」时，先停下来和用户确认
// 「给谁用 / 主要解决什么问题 / 重点盯哪些信息」，而不是跳过思考直接开画。
//
// 与 report-intent.mjs 同一个多轮承接范式：
// 用户回答完追问后，把「原始诉求 + 用户补充」合并成完整的任务上下文交给后续规划与生成，
// 原始需求不会丢失。

import { detectIntent } from './intent.mjs'

/** 追问文案的稳定特征：用于多轮时认出上一条助手消息就是工作台意图确认。 */
export const WORKBENCH_CLARIFY_MARK = '好的，我先确认几个细节'

const ROLE_PATTERN = /(项目经理|产品经理|运营|销售|商务|研发|开发|测试|设计|客服|财务|人事|HR|管理层|老板|领导|总监|负责人|主管|团队|个人|自己|全员|面向|给.{1,8}(看|用))/i
const GOAL_PATTERN = /(解决|为了|主要用于|重点(看|关注|盯)|主要(看|盯|关注)|目标|痛点|排查|防止|避免|监控|预警|风险|延期|阻塞|逾期|卡点|汇报|复盘|跟踪|追踪|跟进|分配|负荷|负载|转化|留存|营收|成本|预算|审批|协同|协作)/
const DETAIL_PATTERN = /(包含|包括|要有|需要.{0,8}(模块|指标|视图|图表|表格|看板|列表)|关注.{1,10}(和|、|及)|维度|数据源|从.{1,8}导入|对接)/
const SKIP_CLARIFY_PATTERN = /(直接生成|直接做|不用问|别问了|先来一版|先搭一版|默认就行|随便)/

function stripHtml(text) {
  return String(text ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function lastUserIndex(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') return i
  }
  return -1
}

function extractTopic(text) {
  const cleaned = String(text ?? '')
    .replace(/^(请|帮我|帮忙|麻烦|给我|想|需要)?\s*/u, '')
    .replace(/^(搭建|构建|创建|生成|设计|做|弄|搞)\s*(一个|个)?\s*/u, '')
    .replace(/[。！!？?]+$/u, '')
    .trim()
  if (!cleaned) return '工作台'
  return cleaned.length > 18 ? `${cleaned.slice(0, 18)}…` : cleaned
}

function buildQuickReplies(topic) {
  if (/项目|任务|迭代|研发|进度/.test(topic)) {
    return [
      '给项目经理盯延期风险和任务阻塞',
      '给团队日常协作跟踪任务和进度',
      '给管理层看里程碑、预算和总进度',
    ]
  }
  if (/销售|客户|商机|crm|业绩/i.test(topic)) {
    return [
      '给销售经理盯漏斗转化和业绩目标',
      '给销售跟进重点客户和近期商机',
      '给管理层看月度营收和团队达成率',
    ]
  }
  if (/运营|活动|增长|数据|分析/.test(topic)) {
    return [
      '给运营复盘核心指标和异常波动',
      '跟进活动转化、渠道效果和待办',
      '给管理层汇报周度和月度经营数据',
    ]
  }
  return [
    '给负责人盯核心指标和异常风险',
    '给团队日常协作跟进任务与待办',
    '给管理层做周期汇报和全局概览',
  ]
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function buildClarifyQuestions(topic) {
  if (/项目|任务|迭代|研发|进度/.test(topic)) {
    return [
      {
        id: 'audience',
        title: '这个项目管理工作台主要给谁用？',
        type: 'single',
        options: ['项目经理自己盯进度', '团队日常协作跟踪任务', '管理层看整体进展与汇报'],
        allowOther: true,
      },
      {
        id: 'goal',
        title: '最想先解决什么问题？',
        type: 'single',
        options: ['提前发现延期与阻塞风险', '统筹成员分工与工作负荷', '把控里程碑与核心指标'],
        allowOther: true,
      },
      {
        id: 'focus',
        title: '希望重点包含哪些信息或模块？',
        type: 'multiple',
        options: ['项目总览与健康度', '里程碑与排期甘特', '风险与阻塞清单', '成员负荷与待办'],
        allowOther: true,
      },
    ]
  }
  if (/销售|客户|商机|crm|业绩/i.test(topic)) {
    return [
      {
        id: 'audience',
        title: '这个工作台主要给谁用？',
        type: 'single',
        options: ['销售经理盯漏斗与业绩', '一线销售跟进客户与商机', '管理层看营收与达成率'],
        allowOther: true,
      },
      {
        id: 'goal',
        title: '最想先解决什么问题？',
        type: 'single',
        options: ['提升线索到成交转化率', '及时跟进重点客户风险', '汇总月度/季度目标达成'],
        allowOther: true,
      },
      {
        id: 'focus',
        title: '希望重点包含哪些信息或模块？',
        type: 'multiple',
        options: ['销售漏斗与阶段转化', '业绩目标与趋势', '重点客户跟进清单', '丢单与风险预警'],
        allowOther: true,
      },
    ]
  }
  if (/运营|活动|增长|数据|分析/.test(topic)) {
    return [
      {
        id: 'audience',
        title: '这个工作台主要给谁用？',
        type: 'single',
        options: ['运营同学日常复盘', '负责人盯活动与渠道效果', '管理层看经营总览'],
        allowOther: true,
      },
      {
        id: 'goal',
        title: '最想先解决什么问题？',
        type: 'single',
        options: ['监控核心指标异常波动', '评估不同渠道转化与 ROI', '跟进活动排期与待办'],
        allowOther: true,
      },
      {
        id: 'focus',
        title: '希望重点包含哪些信息或模块？',
        type: 'multiple',
        options: ['核心 KPI 概览', '渠道/活动转化对比', '趋势与异常预警', '执行待办清单'],
        allowOther: true,
      },
    ]
  }
  return [
    {
      id: 'audience',
      title: '这个工作台主要给谁用？',
      type: 'single',
      options: ['负责人自己盯关键进展', '团队日常协作与跟进', '管理层周期汇报与概览'],
      allowOther: true,
    },
    {
      id: 'goal',
      title: '最想先解决什么问题？',
      type: 'single',
      options: ['提前发现异常与风险', '跟踪任务执行与协同', '统一汇总核心指标趋势'],
      allowOther: true,
    },
    {
      id: 'focus',
      title: '希望重点包含哪些信息或模块？',
      type: 'multiple',
      options: ['核心指标总览', '进度与趋势分析', '风险与待办清单', '明细数据表'],
      allowOther: true,
    },
  ]
}

function buildClarifyMessage(originalText) {
  const topic = extractTopic(originalText)
  const questions = buildClarifyQuestions(topic)
  const html = `<p>${WORKBENCH_CLARIFY_MARK}。</p>`
  return { html, plainText: stripHtml(html), followUps: [], questions, topic }
}

/**
 * 判断本轮是不是在回答上一轮的工作台意图确认。
 * 严格限定「紧邻的上一条 assistant 就是我们的追问」，避免把无关的历史追问误接过来。
 */
export function continuesWorkbenchClarification(messages, { explicitWorkbench = false } = {}) {
  const list = Array.isArray(messages) ? messages : []
  const userIdx = lastUserIndex(list)
  if (userIdx < 2) return null
  const answer = String(list[userIdx]?.content ?? '').trim()
  const assistant = list[userIdx - 1]
  const precedingUser = list[userIdx - 2]
  if (!answer || assistant?.role !== 'assistant' || precedingUser?.role !== 'user') return null
  const assistantText = stripHtml(assistant.content)
  if (!assistantText.includes(WORKBENCH_CLARIFY_MARK) && !assistantText.includes('在开始搭建工作台前，先跟您确认几个关键点')) return null
  const originalRequest = String(precedingUser.content ?? '').trim()
  if (!originalRequest) return null
  if (!explicitWorkbench && detectIntent(originalRequest).mode !== 'workbench') return null
  return { originalRequest, answerText: answer }
}

/** 判断一句话是否已经交代了足够的场景信息，可以直接进入规划与生成。 */
export function isWorkbenchRequestClear(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return false
  if (SKIP_CLARIFY_PATTERN.test(raw)) return true

  const hasRole = ROLE_PATTERN.test(raw)
  const hasGoal = GOAL_PATTERN.test(raw)
  const hasDetail = DETAIL_PATTERN.test(raw)
  const compactLen = [...raw.replace(/\s+/g, '')].length
  const separatorCount = (raw.match(/[、，,；;]/g) ?? []).length

  const signalCount = Number(hasRole) + Number(hasGoal) + Number(hasDetail)
  if (signalCount >= 2) return true
  if (hasDetail && separatorCount >= 1) return true
  if (separatorCount >= 2 && compactLen >= 18) return true
  if (compactLen >= 32 && signalCount >= 1) return true
  return false
}

/**
 * 评估工作台请求：
 * - mode: 'none'    本轮不是工作台请求（交给正常流程）
 * - mode: 'clarify' 描述偏模糊，先追问确认
 * - mode: 'build'   信息已够（含多轮补齐），带 contextText 进入规划与生成
 */
export function assessWorkbenchRequest(messages, { explicitWorkbench = false } = {}) {
  const list = Array.isArray(messages) ? messages : []
  const userIdx = lastUserIndex(list)
  const rawLastUser = userIdx >= 0 ? String(list[userIdx]?.content ?? '').trim() : ''

  const continued = continuesWorkbenchClarification(list, { explicitWorkbench })
  if (continued) {
    const contextText = [
      `原始需求：${continued.originalRequest}`,
      `用户补充确认（使用场景/目标/重点）：${continued.answerText}`,
    ].join('\n')
    return {
      mode: 'build',
      clarified: true,
      originalRequest: continued.originalRequest,
      answerText: continued.answerText,
      contextText,
    }
  }

  const isWorkbench = explicitWorkbench || detectIntent(rawLastUser).mode === 'workbench'
  if (!isWorkbench) return { mode: 'none', clarified: false, contextText: rawLastUser }

  if (isWorkbenchRequestClear(rawLastUser)) {
    return {
      mode: 'build',
      clarified: false,
      originalRequest: rawLastUser,
      answerText: '',
      contextText: rawLastUser,
    }
  }

  const prompt = buildClarifyMessage(rawLastUser)
  return {
    mode: 'clarify',
    clarified: false,
    originalRequest: rawLastUser,
    contextText: rawLastUser,
    ...prompt,
  }
}
