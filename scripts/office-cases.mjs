import { isDeepStrictEqual } from 'node:util'
import { detectIntent } from '../server/intent.mjs'
import { detectReportRequest } from '../server/report-intent.mjs'
import { missingNumbers } from '../server/report-build.mjs'
import { executeTool } from '../server/tools.mjs'
import { unsupportedAction } from '../server/verify.mjs'

// Fixed inputs and oracles. No model or network is involved in these component checks.
const suites = {
  route: [
    ['生成销售业绩看板','workbench'], ['帮我搭建库存工作台','workbench'],
    ['build a dashboard for churn','workbench'], ['帮我做一个每天自动更新的订单看板','workbench'],
    ['生成一份产品演示文稿','ppt'], ['整理成幻灯片发我','ppt'], ['帮我做一份融资 PPT','ppt'],
    ['每天早上九点提醒我打卡','automation'], ['每周一帮我汇总上周的订单数据','automation'],
    ['每天早上九点提醒我看今天的新闻','automation'],
    ['帮我调研一下国内茶饮市场','research'], ['看一下本周行业动态','research'],
    ['PPT 怎么排版好看','chat'], ['看板方法在敏捷里怎么用','chat'],
    ['解释一下什么是库存周转率','chat'], ['帮我写一段入职介绍','chat'],
  ],
  report: [
    ['帮我调研一下国内算力市场',['docx']], ['帮我调研一下物流行业，输出 PDF',['pdf']],
    ['帮我调研一下智能家居，输出 Markdown',['md']], ['帮我调研一下新能源车企，输出 Word',['docx']],
    ['帮我调研一下国产芯片，输出 Word 和 PDF',['docx','pdf']],
    ['请做一份储能行业的市场分析',['docx']], ['什么是调研报告',null],
    ['如何写市场分析报告',null], ['总结这次会议',null], ['介绍一下 Markdown 语法',null],
  ],
  // The expression is the tool input, not a claim that the model extracted it.
  calculate: [
    ['128-96',32,'毛利'], ['(128-96)/128*100',25,'毛利率'], ['8000-3268-1725',3007,'预算余额'],
    ['3268+1725',4993,'合计支出'], ['(150-120)/120*100',25,'销售环比'],
    ['3200*0.85',2720,'折扣报价'], ['12*8*5',480,'人时'], ['36000/12',3000,'月摊销'],
    ['45*12+18*7',666,'采购总价'], ['1200/50',24,'获客成本'],
    ['18/72*100',25,'转化率'], ['150+80-37',193,'期末库存'],
  ],
  claim: [
    ['已发送邮件给客户。',true], ['周报发送成功。',true], ['已创建项目工作台。',true],
    ['已删除测试笔记。',true], ['已创建定时任务。',true], ['我已阅读网页内容。',true],
    ['我可以准备发送邮件的草稿。',false], ['尚未发送邮件。',false],
    ['请核对预算。',false], ['我没有权限读取网页。',false],
  ],
  evidence: [
    ['收入 320 万元',true,'收入 230 万元'], ['交付 87 台',false,'已交付 87 台'],
    ['客户 125 家',true,'客户 115 家'], ['销量 380 件',false,'销量 380 件'],
    ['库存 900 件',true,'库存 800 件'], ['预算 4500 元',false,'原预算 4500 元'],
  ],
}
const checks = {
  route: text => detectIntent(text).mode,
  report: text => { const r = detectReportRequest(text); return r.wants ? r.formats : null },
  calculate: async expression => (await executeTool('calculate', { expression })).output?.result,
  claim: text => Boolean(unsupportedAction(text)),
  evidence: (text, corpus) => missingNumbers(text, corpus).length > 0,
}
export async function evaluateOfficeCases() {
  const rows = []
  for (const [suite, cases] of Object.entries(suites)) {
    for (const [index, [input, expected, context]] of cases.entries()) {
      const actual = await checks[suite](input, context)
      rows.push({ id: suite + '-' + (index + 1), ok: isDeepStrictEqual(actual, expected), expected, actual })
    }
  }
  return rows
}
