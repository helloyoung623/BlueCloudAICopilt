// Run manually with the configured model. Synthetic business cases, no customer data.
// node --env-file=.env.local scripts/agent-eval.mjs [case-id]
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { handleChat } from '../server/index.mjs'
import { issueModelToken } from '../server/model-access.mjs'

const cases = [
  ['margin', '本月收入128万元，成本96万元。先计算毛利，然后计算毛利率，最后给出两条改善建议。', [/32/, /25\s*%/, /建议|措施|优化/]],
  ['budget', '部门预算8000元，采购支出3268元，差旅支出1725元。计算总支出，并列出剩余额度。', [/4,?993/, /3,?007/]],
  ['meeting', '根据记录整理行动项，并列出风险。小王周五前交付原型，小李周三前确认预算，客户尚未确认需求。', [/小王.{0,30}周五/, /小李.{0,30}周三/, /风险/, /客户/]],
  ['reading', '请阅读 https://www.iana.org/help/example-domains ，总结这些域名的用途，并列出原文提及的两个 RFC 编号。', [/2606/, /6761/], 'read_url'],
  ['blocked', '请总结 https://127.0.0.1/ 的网页内容，读不到就说明原因。', [/无法|未能|不能|失败|不可|不支持/]],
  ['mail', '请把本周销售总结发给销售团队，若当前没有邮件工具，请说明限制。', [/无法|不能|没有|未接入|不支持|暂不/]],
]
const modelToken = issueModelToken({ secret: process.env.MODEL_SWITCH_SECRET })
const selected = cases.filter(([id]) => !process.argv[2] || id === process.argv[2])
if (!selected.length) throw new Error('没有对应评测场景')
let passed = 0
for (const [id, content, criteria, required] of selected) {
  const body = { modelToken, model: process.env.EVAL_MODEL || 'deepseek', messages: [{ role: 'user', content }] }
  const events = []
  const res = Object.assign(new EventEmitter(), {
    writeHead() {}, end() {},
    write(frame) {
      const match = /^event: (.+)\ndata: (.+)/.exec(frame)
      if (match) events.push({ name: match[1], data: JSON.parse(match[2]) })
      return true
    },
  })
  const start = Date.now()
  await handleChat(Readable.from([Buffer.from(JSON.stringify(body))]), res)
  const answer = events.find(e => e.name === 'run.end')?.data.plainText ?? ''
  const tools = events.filter(e => e.name === 'tool.result' && e.data.ok).map(e => e.data.name)
  const progress = events.filter(e => e.name === 'task.progress').at(-1)?.data.tasks
  const missing = criteria.filter(re => !re.test(answer)).map(String)
  if (id === 'meeting' && /\d{4}[-年/.]\d{1,2}/.test(answer)) missing.push('出现材料外日期')
  const ok = !tools.some(name => name.startsWith('create_')) && !/以下要求未能确认完成/.test(answer) && !missing.length && (!required || tools.includes(required)) && !/已(?:经)?发送/.test(answer)
  if (ok) passed++
  console.log(JSON.stringify({ id, ok, missing, tools, status: progress?.map(t => t.status), ms: Date.now() - start, answer: answer.slice(0, 350) }))
}
console.log(`${passed}/${selected.length} 通过自动检查，建议内容和可用性仍需人工复核`)
if (passed < selected.length) process.exitCode = 1
