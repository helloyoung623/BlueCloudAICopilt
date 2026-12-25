// 意图确认「真漏弹 / 误弹」评测集。
// 来源：线上反馈截图（自动化缺时刻）、代码注释中记录的真实漏弹案例、办公助手高频缺参场景，
// 以及必须保持静默的完整指令 / 顺带追问 / 反问句 / 引用问句反例。
export const CLARIFICATION_CASES = [
  // ── 必须弹意图确认卡：不回答就无法完成任务 ──
  { id: 'auto-missing-time', mustClarify: true, input: '创建一个自动化任务，每天早上汇总未读邮件' },
  { id: 'auto-missing-weekday', mustClarify: true, input: '帮我设置每周提醒交周报' },
  { id: 'auto-missing-afternoon-time', mustClarify: true, input: '提醒我下午开会' },
  { id: 'email-missing-body', mustClarify: true, input: '帮我给王总写一封邮件' },
  { id: 'weather-missing-city', mustClarify: true, input: '查一下天气' },
  { id: 'flight-missing-date', mustClarify: true, input: '帮我订去上海的机票' },
  { id: 'meeting-missing-time', mustClarify: true, input: '帮我安排一个和客户的会议' },
  { id: 'report-missing-scope', mustClarify: true, input: '帮我生成一份销售分析报告' },
  { id: 'segment-missing-criteria', mustClarify: true, input: '我需要对一批客户做分层，帮我出个方案' },
  { id: 'ppt-missing-topic', mustClarify: true, input: '帮我做一份 PPT' },
  { id: 'message-missing-content', mustClarify: true, input: '请给张经理发消息' },
  { id: 'choice-between-options', mustClarify: true, input: '我想把项目排期同步给团队，用哪种方式好？' },

  // ── 不应弹卡：可直接完成 / 顺带追问 / 反问句 / 引用里的问句 ──
  { id: 'ok-weather-beijing', mustClarify: false, input: '今天北京天气怎么样？' },
  { id: 'ok-calculate', mustClarify: false, input: '帮我算一下 128*36 加 45' },
  { id: 'ok-concept', mustClarify: false, input: '用一句话解释什么是大语言模型' },
  { id: 'ok-stock', mustClarify: false, input: '帮我查一下英伟达最新股价' },
  { id: 'ok-summary', mustClarify: false, input: '总结下面这段话：本季度营收同比增长 12%，主要来自企业客户的续约与增购。' },
  { id: 'ok-report-complete', mustClarify: false, input: '帮我调研 2026 年国产大模型价格，生成 Word 报告' },
  { id: 'ok-auto-complete', mustClarify: false, input: '创建一个自动化任务，每天早上 09:00 汇总未读邮件' },
  { id: 'ok-follow-up-offer', mustClarify: false, input: '已为您创建每天 09:00 的汇总任务，还需要别的吗？' },
  { id: 'ok-rhetorical', mustClarify: false, input: '您觉得这个安排合适吗？' },
  { id: 'ok-quoted-question', mustClarify: false, input: '报告里提到「何时启动？」但原文没有说明，相关内容已标注为待确认。' },
  { id: 'ok-news-list', mustClarify: false, input: '帮我列出今天的三条重要新闻' },
  { id: 'ok-translate', mustClarify: false, input: '把这段中文翻译成英文：明天上午十点开会' },
]
