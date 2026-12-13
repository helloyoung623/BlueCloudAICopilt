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
const WORKBENCH_NOUN = /(工作台|看板|仪表盘|数据面板|监控面板|驾驶舱|dashboard)/i
const WORKBENCH_EN_VERB = /\b(build|make|create|design|generate|set\s*up)\b/i

const PPT_NOUN = /(ppt|演示文稿|幻灯片|slides?|pitch\s*deck|汇报材料)/i
const PPT_VERB = /(做|写|生成|制作|准备|整理|出一份|来一份|弄个|改)/

const AUTOMATION_EXPLICIT = /(定时任务|自动化任务|自动任务|创建任务|新建任务|加个任务|设置提醒)/
const AUTOMATION_FREQ = /(每天|每日|每周|每星期|每月|每年|每小时|每隔.{0,4}(小时|天|周|月)|工作日|周一到周五|周末|早上|上午|中午|下午|晚上|凌晨|定时|定期|自动|到点)/
const AUTOMATION_ACT = /(提醒|汇总|推送|发送|通知|执行|生成|整理|总结|统计|检查|汇报|更新|抓取|同步|备份|跟进)/

const RESEARCH_STRONG = /(调研|深度研究|深入调查|行业分析|市场分析|竞品分析|竞品调研|研究报告|趋势分析|综述|盘点一下|梳理一下.{0,6}(行业|市场|领域))/
const RESEARCH_TIME = /(今天|今日|最近|近期|最新|这两天|本周|这周|本月)/
const RESEARCH_NOUN = /(新闻|资讯|动态|进展|发布|更新|热点|大事件|新政|新规)/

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
  if (AUTOMATION_EXPLICIT.test(raw) && !ASKING.test(raw)) return { mode: 'automation', reason: 'automation:explicit' }
  if (AUTOMATION_FREQ.test(raw) && AUTOMATION_ACT.test(raw)) {
    return { mode: 'automation', reason: 'automation:frequency+action' }
  }

  // 研究：明确的调研说法，或「时间 + 资讯类名词」。
  if (RESEARCH_STRONG.test(raw)) return { mode: 'research', reason: 'research:strong' }
  if (RESEARCH_TIME.test(raw) && RESEARCH_NOUN.test(raw)) return { mode: 'research', reason: 'research:time+news' }

  return { mode: 'chat', reason: 'default' }
}
