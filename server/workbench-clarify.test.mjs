import test from 'node:test'
import assert from 'node:assert/strict'
import { assessWorkbenchRequest, continuesWorkbenchClarification, isWorkbenchRequestClear, WORKBENCH_CLARIFY_MARK } from './workbench-clarify.mjs'

test('模糊工作台请求先进入意图确认并给出结构化问题卡片', () => {
  const plan = assessWorkbenchRequest([{ role: 'user', content: '帮我搭建一个项目管理工作台' }])
  assert.equal(plan.mode, 'clarify')
  assert.ok(plan.html.includes(WORKBENCH_CLARIFY_MARK))
  assert.equal(plan.followUps.length, 0)
  assert.equal(plan.questions.length, 3)
  assert.ok(plan.questions.every(q => q.allowOther === true && q.options.length + 1 <= 5))
  assert.ok(plan.questions.some(q => q.options.some(o => o.includes('延期与阻塞风险'))))
})

test('显式勾选工作台开关但描述模糊时同样先追问', () => {
  const plan = assessWorkbenchRequest([{ role: 'user', content: '构建项目管理工作台' }], { explicitWorkbench: true })
  assert.equal(plan.mode, 'clarify')
})

test('明确包含角色与目标的请求直接进入构建', () => {
  assert.equal(isWorkbenchRequestClear('给项目经理盯延期风险和任务阻塞'), true)
  const plan = assessWorkbenchRequest([{ role: 'user', content: '帮我给项目经理搭一个工作台，主要盯延期风险和任务阻塞' }])
  assert.equal(plan.mode, 'build')
  assert.equal(plan.clarified, false)
})

test('多轮回答追问后合并原始需求与补充说明进入构建', () => {
  const clarify = assessWorkbenchRequest([{ role: 'user', content: '帮我搭建一个项目管理工作台' }])
  const messages = [
    { role: 'user', content: '帮我搭建一个项目管理工作台' },
    { role: 'assistant', content: clarify.html },
    { role: 'user', content: '给项目经理盯延期风险和任务阻塞' },
  ]
  assert.ok(continuesWorkbenchClarification(messages))
  const build = assessWorkbenchRequest(messages)
  assert.equal(build.mode, 'build')
  assert.equal(build.clarified, true)
  assert.match(build.contextText, /原始需求：帮我搭建一个项目管理工作台/)
  assert.match(build.contextText, /用户补充确认（使用场景\/目标\/重点）：给项目经理盯延期风险和任务阻塞/)
})

test('普通问答不误触发工作台确认', () => {
  const plan = assessWorkbenchRequest([{ role: 'user', content: '工作台是什么' }])
  assert.equal(plan.mode, 'none')
})

test('用户明确说直接生成时跳过追问', () => {
  const plan = assessWorkbenchRequest([{ role: 'user', content: '帮我搭个项目管理工作台，直接生成' }])
  assert.equal(plan.mode, 'build')
})
