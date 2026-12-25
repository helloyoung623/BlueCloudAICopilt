import test from 'node:test'
import assert from 'node:assert/strict'
import {
  assessWorkbenchRequest,
  buildClarifiedStartText,
  continuesWorkbenchClarification,
  generateWorkbenchClarifyPlan,
  isWorkbenchRequestClear,
  WORKBENCH_CLARIFY_MARK,
  WORKBENCH_CLARIFY_PROMPT_MARK,
} from './workbench-clarify.mjs'

async function withMockModel(handler, fn) {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : {}
    const reply = await handler(body, String(url))
    return new Response(JSON.stringify(reply.json), {
      status: reply.status ?? 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }
  try {
    await fn([{ baseUrl: 'http://mock.local/v1', apiKey: 'test-key', model: 'mock-model' }])
  } finally {
    globalThis.fetch = originalFetch
  }
}

test('模糊工作台请求先进入意图确认并给出结构化问题卡片', () => {
  const plan = assessWorkbenchRequest([{ role: 'user', content: '帮我搭建一个项目管理工作台' }])
  assert.equal(plan.mode, 'clarify')
  assert.ok(plan.html.includes(WORKBENCH_CLARIFY_MARK))
  assert.equal(plan.plainText, `${WORKBENCH_CLARIFY_MARK}。`)
  assert.equal(plan.followUps.length, 0)
  assert.equal(plan.questions.length, 3)
  assert.ok(plan.questions.every(q => q.allowOther === true && q.options.length + 1 <= 5))
  assert.ok(plan.questions.some(q => q.options.some(o => o.includes('延期与阻塞风险'))))
})

test('显式勾选工作台开关但描述模糊时同样先追问', () => {
  const plan = assessWorkbenchRequest([{ role: 'user', content: '构建项目管理工作台' }], { explicitWorkbench: true })
  assert.equal(plan.mode, 'clarify')
})

test('兜底规则会过滤掉用户提示词里已经交代过的维度', () => {
  const withRole = assessWorkbenchRequest([{ role: 'user', content: '帮项目经理搭一个工作台' }])
  assert.equal(withRole.mode, 'clarify')
  assert.ok(!withRole.questions.some(q => q.id === 'audience'))
  assert.ok(withRole.questions.some(q => q.id === 'goal'))

  const withGoal = assessWorkbenchRequest([{ role: 'user', content: '帮我搭个工作台主要看延期风险' }])
  assert.equal(withGoal.mode, 'clarify')
  assert.ok(!withGoal.questions.some(q => q.id === 'goal'))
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
    { role: 'assistant', content: clarify.plainText },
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

test('动态澄清会按用户提示词生成专属问题并通过结构校验', async () => {
  await withMockModel(
    (body) => {
      assert.ok(body.messages[0].content.includes(WORKBENCH_CLARIFY_PROMPT_MARK))
      assert.ok(body.messages[1].content.includes('跨境电商退货监控台'))
      return {
        json: {
          choices: [{
            message: {
              content: JSON.stringify({
                needsClarify: true,
                questions: [
                  {
                    title: '您主要想监控哪些退货平台？',
                    type: 'multiple',
                    options: ['Amazon', 'Shopee', '独立站', 'TikTok Shop'],
                    allowOther: true,
                  },
                  {
                    title: '退货分析最关注哪个环节？',
                    type: 'single',
                    options: ['退货原因分布', '逆向物流时效', '退款损益估算'],
                    allowOther: true,
                  },
                ],
              }),
            },
          }],
        },
      }
    },
    async (configs) => {
      const result = await generateWorkbenchClarifyPlan({
        userText: '帮我搭一个跨境电商退货监控台',
        configs,
      })
      assert.equal(result.ok, true)
      assert.equal(result.needsClarify, true)
      assert.equal(result.questions.length, 2)
      assert.equal(result.questions[0].title, '您主要想监控哪些退货平台？')
      assert.equal(result.questions[0].type, 'multiple')
      assert.equal(result.questions[0].allowOther, true)
    },
  )
})

test('动态澄清判断提示词信息已足够时直接跳过提问', async () => {
  await withMockModel(
    () => ({
      json: {
        choices: [{
          message: {
            content: JSON.stringify({ needsClarify: false, questions: [] }),
          },
        }],
      },
    }),
    async (configs) => {
      const result = await generateWorkbenchClarifyPlan({
        userText: '帮我搭一个门店巡检工作台，给区域督导每日检查卫生、陈列和收银异常，包含异常工单和排名',
        configs,
      })
      assert.equal(result.ok, true)
      assert.equal(result.needsClarify, false)
      assert.deepEqual(result.questions, [])
    },
  )
})

test('监控台、管理台等工作台同义表达也能识别并进入澄清与构建', () => {
  const clarify = assessWorkbenchRequest([{ role: 'user', content: '帮我搭一个跨境电商退货监控台' }])
  assert.equal(clarify.mode, 'clarify')
  const build = assessWorkbenchRequest([
    { role: 'user', content: '帮我搭一个跨境电商退货监控台' },
    { role: 'assistant', content: clarify.plainText },
    { role: 'user', content: '给运营团队盯退货原因和退款趋势' },
  ])
  assert.equal(build.mode, 'build')
  assert.equal(build.clarified, true)
})

test('buildClarifiedStartText 会从用户回答里提取关键内容生成自然过渡文案', () => {
  assert.equal(
    buildClarifiedStartText('您主要想监控哪些平台？：Amazon\n最关注哪个环节？：退货原因分布'),
    '收到，我会围绕「Amazon」和「退货原因分布」开始搭建工作台。',
  )
  assert.equal(
    buildClarifiedStartText(''),
    '已结合您补充的使用角色和目标，开始梳理工作台模块与页面布局。',
  )
})

test('动态澄清在模型返回非法 JSON 时安全回退', async () => {
  await withMockModel(
    () => ({
      json: {
        choices: [{ message: { content: 'not valid json' } }],
      },
    }),
    async (configs) => {
      const result = await generateWorkbenchClarifyPlan({
        userText: '帮我搭一个项目管理工作台',
        configs,
      })
      assert.equal(result.ok, false)
      assert.equal(result.questions, null)
    },
  )
})
