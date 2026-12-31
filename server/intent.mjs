import { requirementGoals } from './requirements-evidence.mjs'
import { industryGoals } from './industry-evidence.mjs'
import { marketGoals } from './market-evidence.mjs'
import { comparisonGoals } from './finance-comparison-plan.mjs'
/**
 * 一句话意图判定（轻量规则层，供服务端与测试共用）。
 *
 * 背景：工作台以前只有输入框里那颗「构建工作台」开关能进流程 —— 用户已经明确说
 * 「帮我生成一个项目管理工作台」，模型在普通轮次里也可能真调了 create_workbench，
 * 但面板不会开，看起来就是「说了没反应」。
 *
 * 这里不额外调模型（那会给每条消息加 0.3~0.8s 首字延迟），而是用一个可读、可测的规则层：
 * 命中就提前把这一轮路由成对应模式；没命中仍然交给模型自己判断（工具本来就在工具表里）。
 *
 * 判定优先级：工作台 > PPT > 自动化 > 研究 > 普通对话。
 * 「名词提问」绝不触发（「工作台是什么」「PPT 怎么排版」这类应当是普通对话）。
 */

const ACTION_BEFORE_NOUN = /(帮|给|做|搭|构建|创建|建|生成|设计|弄|搞|整|画|出|来|要|需要|想|准备|整理成)/
// 疑问句不当作指令：「如何设计一个工作台」「PPT 怎么排版」都是在问方法，不是要让系统去做。
const ASKING = /(怎么|如何|怎样|为什么|是什么|什么是)/
const WORKBENCH_NOUN = /(工作台|看板|仪表盘|数据面板|监控面板|监控台|分析台|管理台|运营台|驾驶舱|大屏|dashboard)/i
const WORKBENCH_EN_VERB = /\b(build|make|create|design|generate|set\s*up)\b/i

const PPT_NOUN = /(ppt|演示文稿|幻灯片|slides?|pitch\s*deck|汇报材料)/i
const PPT_VERB = /(做|写|生成|制作|准备|整理|出一份|来一份|弄个|改)/

const AUTOMATION_CREATE = /(?:新建|创建|建立|新增|设置|设个|加个|建个|建一个|做个|做一个|定个)[^，。；！？\n]{0,12}(?:任务|自动化|定时|提醒)|\b(?:create|schedule|set up)\b[^.!?\n]{0,24}\b(?:recurring task|scheduled task|automation|reminder)\b/i
const AUTOMATION_FREQ = /(每天|每日|每周|每星期|每礼拜|每个?月|每年|每小时|每隔.{0,4}(小时|天|周|月)|工作日|周一到周五|周末|定时|定期|到点)/
const AUTOMATION_ACT = /(提醒|汇总|推送|发送|发给我|发我|通知|执行|生成|整理|总结|统计|检查|汇报|更新|抓取|同步|备份|跟进)/
const AUTOMATION_OPPOSED = /(?:不要|不用|不必|别|无需)[^，。；！？\n]{0,12}(?:新建|创建|设置|建立|定时|自动化|提醒)|^(?:(?:请|帮我|麻烦|能否)\s*)*(?:删除|删掉|删了|移除|取消|关闭|暂停|停用|禁用|撤销)/
const AUTOMATION_SCHEDULE_DETAIL = /(?:\d{1,2}[:：]\d{2}|[零一二三四五六七八九十两\d]{1,3}点|每天|每日|每周|每月|工作日|周末)/
const AUTOMATION_DETAIL_QUESTION = /(?:几点|什么时(?:间|候|刻)|执行时刻|具体时刻|执行时间|执行周期|什么频率|多久一次)/

export function requestsAutomationCreation(text) {
  const raw = String(text ?? '').trim()
  if (!raw || ASKING.test(raw) || AUTOMATION_OPPOSED.test(raw)) return false
  return AUTOMATION_CREATE.test(raw) || (AUTOMATION_FREQ.test(raw) && AUTOMATION_ACT.test(raw))
}

// 只接紧邻、明确在补排期的对话；旧任务提过自动化，不代表当前问题也授权创建。
// 结构化卡片续接已由服务端验签 + 会话状态校验，不再依赖「上一条助手消息里有没有『几点』」。
export function continuesAutomationCreation(messages, { continuation } = {}) {
  const answer = messages.at(-1)
  if (answer?.role !== 'user' || ASKING.test(answer.content) || AUTOMATION_OPPOSED.test(answer.content)) return false
  if (continuation?.source === 'automation' && String(answer.content ?? '').trim()) return true
  if (!AUTOMATION_SCHEDULE_DETAIL.test(answer.content)) return false
  for (let i = messages.length - 2; i >= 1; i -= 2) {
    const question = messages[i]
    const preceding = messages[i - 1]
    if (question.role !== 'assistant' || !AUTOMATION_DETAIL_QUESTION.test(question.content)
      || preceding.role !== 'user') return false
    if (requestsAutomationCreation(preceding.content)) return true
    if (ASKING.test(preceding.content) || AUTOMATION_OPPOSED.test(preceding.content)
      || !AUTOMATION_SCHEDULE_DETAIL.test(preceding.content)) return false
  }
  return false
}

const RESEARCH_STRONG = /(调研|深度研究|深入调查|行业分析|市场分析|竞品分析|竞品调研|研究报告|趋势分析|综述|盘点一下|梳理一下.{0,6}(行业|市场|领域))/
const RESEARCH_TIME = /(今天|今日|最近|近期|最新|这两天|本周|这周|本月)/
const RESEARCH_NOUN = /(新闻|资讯|动态|进展|发布|更新|热点|大事件|大事|要闻|头条|新政|新规)/

/**
 * @param {string} text 用户这一轮的原话
 * @returns {{ mode: 'workbench'|'ppt'|'automation'|'research'|'chat', reason: string }}
 */
export function detectIntent(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return { mode: 'chat', reason: 'empty' }
  const lower = raw.toLowerCase()

  // 工作台：名词 + 前面出现动作词（「帮我搭一个项目管理看板」），或英文 build a dashboard。
  const workbenchNoun = lower.match(WORKBENCH_NOUN)
  if (workbenchNoun && workbenchNoun.index !== undefined) {
    const before = lower.slice(Math.max(0, workbenchNoun.index - 14), workbenchNoun.index)
    if (!ASKING.test(before) && (ACTION_BEFORE_NOUN.test(before) || WORKBENCH_EN_VERB.test(lower))) {
      return { mode: 'workbench', reason: 'workbench:noun+action' }
    }
  }

  // PPT：「做一份 PPT」这种；只提名词不触发，避免「PPT 怎么排版」被当成生成任务。
  const pptNoun = lower.match(PPT_NOUN)
  if (pptNoun && pptNoun.index !== undefined) {
    const before = lower.slice(Math.max(0, pptNoun.index - 12), pptNoun.index)
    const after = lower.slice(pptNoun.index, pptNoun.index + 12)
    if (!ASKING.test(before) && !ASKING.test(after) && (PPT_VERB.test(before) || /(做|写|生成|制作|准备)/.test(after))) {
      return { mode: 'ppt', reason: 'ppt:noun+action' }
    }
  }

  // 自动化：明确的任务说法，或「频率 + 动作」同时出现。
  if (requestsAutomationCreation(raw)) {
    return { mode: 'automation', reason: AUTOMATION_FREQ.test(raw) && AUTOMATION_ACT.test(raw) ? 'automation:frequency+action' : 'automation:explicit' }
  }

  // 研究：明确的调研说法，或「时间 + 资讯类名词」。
  if (RESEARCH_STRONG.test(raw) || comparisonGoals(raw) || marketGoals(raw) || industryGoals(raw) || requirementGoals(raw)) return { mode: 'research', reason: 'research:strong' }
  if (RESEARCH_TIME.test(raw) && RESEARCH_NOUN.test(raw)) return { mode: 'research', reason: 'research:time+news' }

  return { mode: 'chat', reason: 'default' }
}

// Positive, standalone text composition intent. This does NOT equate
// the catch-all chat mode with authorization to skip evidence/planning.
// The caller also proves no task history, attached evidence or bound data.
// Unknown/mixed requests continue through normal structured planning.
export function standaloneTextIntent(text) {
  const raw=String(text??'').trim()
  if(detectIntent(raw).mode!=='chat')return false
  const definition=/^(?:请)?(?:(?:用一句话|简要|简单地?)?(?:解释|说明|介绍)(?:一下)?\s*)?(?:什么是|何谓)\s*([\p{L}\p{N}][\p{L}\p{N} ]{0,60})[？?。]?$/u.exec(raw)
  const draft=/^(?:请|帮我)?(?:设计|拟写|构思)(?:一份|一个|一段)?([\p{L}\p{N} ]{1,55}(?:报|报告|方案|通知|文案|讲稿|草稿|模板|提纲|清单|列表|示例))[。]?$/u.exec(raw)
    ??/^(?:请|帮我)?(?:写|撰写|给出|列出|生成)(?:一份|一个|一段)?([\p{L}\p{N} ]{1,55}(?:模板|草稿|提纲|清单|列表|示例))[。]?$/u.exec(raw)
  const commonList=/^(?:请|帮我)?(?:列出|介绍)(?:一些|几个|常见的)?([\p{L}\p{N} ]{1,55}的常见[\p{L}\p{N} ]{1,20})[。]?$/u.exec(raw)
  const subject=(definition??draft??commonList)?.[1]?.trim()
  // Independent textual design/definition must not resolve a reference,
  // request actual data, a file artifact, or append another action.
  return !!subject&&!/(?:这|那|上述|上文|前面|本地|当前|今天|最新|本周|上周|本月|实际|真实|依据|根据|基于|资料|数据|我的|我们|你刚|附件|文件|目录|链接|然后|并且|同时|请|帮我|搜索|查找|读取|打开|生成|发送|执行|计算|统计|整理|对比|分析|下载|导出|保存|excel|word|pdf|ppt|xlsx|docx|csv)/iu.test(subject)
}
