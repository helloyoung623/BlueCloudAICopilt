import {withOfflineExaFixture,OFFLINE_EXA_KEY} from './test-public-search-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'

process.env.ZHIPU_API_KEY = 'test-key-for-local-agent-tests'
process.env.ZHIPU_BASE_URL = 'http://localhost:9876'
// 自动化执行轮会分到强模型档（deepseek），也指向本地假上游，用例不必出网。
process.env.DEEPSEEK_API_KEY = 'test-key-for-local-agent-tests-deepseek'
process.env.DEEPSEEK_BASE_URL = 'http://localhost:9876'
// 模型开关上线后 /api/chat 必须带解锁凭证；这批用例只关心执行过程，统一用测试密码签一个
// （密码不能是 123456 这类弱值，服务端会按配置错误拒绝，与用例关注点无关）
process.env.MODEL_SWITCH_PASSWORD = '483927'
process.env.MODEL_SWITCH_SECRET = 'test-secret-for-local-agent-tests'
process.env.EXA_API_KEY=OFFLINE_EXA_KEY
process.env.BRAVE_SEARCH_API_KEY = ''
const { handleChat, handleScheduledChat } = await import('./index.mjs')
const { SPEC_PROMPT_MARK } = await import('./page-generator.mjs')
const { issueModelToken } = await import('./model-access.mjs')

const MODEL_TOKEN = issueModelToken({ secret: process.env.MODEL_SWITCH_SECRET, ttlMs: 60 * 60 * 1000 })

function modelStream(delta) {
  return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`)
}

// 合法的页面结构（工作台轮次的流式生成通道用它做模型回复）
const SAMPLE_PAGE = {
  title: '项目管理工作台',
  purpose: '盯住每个项目的进度与风险',
  intent: '项目经理早上先看风险再看进度，所以左栏放风险队列、右栏放进度表。',
  tree: {
    component: 'Page',
    children: [{
      component: 'Split',
      props: { ratio: '1:2' },
      children: [
        { component: 'Section', props: { title: '风险与待办' }, children: [{ component: 'ListBlock', props: { entries: [{ title: '交付延期', status: 'risk' }] } }] },
        { component: 'Section', props: { title: '项目进度', sample: true }, children: [{ component: 'TableBlock', props: { columns: ['项目', '状态'], rows: [['A 项目', '进行中']] } }] },
      ],
    }],
  },
}

async function runChat({ prompt, firstDelta, answer, checkedAnswer = answer, workbench = false, automationRun = false, spec, specFailThen = null, news = false, reviewFails = false, reviewEmptyOnce = false, capture = null, newsRequests = null, scheduled = false, deltas = null }) {
  const originalFetch = globalThis.fetch
  let modelCalls = 0
  let specCalls = 0
  let newsReviews=0
  globalThis.fetch = async (input, options) => {
    const url = new URL(input)
  if (url.hostname === 'localhost') {
    const body = JSON.parse(options.body)
    capture?.push(body)
    if (String(body.messages?.[0]?.content ?? '').includes(SPEC_PROMPT_MARK)) {
      specCalls++
      const payload = specCalls === 1 && specFailThen ? specFailThen : (spec ?? SAMPLE_PAGE)
      return modelStream({ content: JSON.stringify(payload) })
    }
    if (!body.stream) {
        return Response.json({ choices: [{ message: { content: '{"questions":["还需要查看哪些细节？","还有什么需要注意？","帮我整理一份清单？"]}' } }] })
      }
      capture?.push(body)
      modelCalls++
      if(news===true||news==='sparse') {
        const review=String(body.messages?.[0]?.content??'').includes('新闻摘要校对员')
        if(review){
          newsReviews++
          assert.equal(body.max_tokens,2048)
          const data=JSON.parse(body.messages[1].content)
          assert.match(data.draft,/某国官员/)
          assert.match(data.sources[0].snippet,/官员表示正在调查/)
          if(reviewFails)return new Response('unavailable',{status:503})
          return modelStream({content:reviewEmptyOnce&&newsReviews===1?'':checkedAnswer})
        }
        const toolMessages=body.messages.filter(message=>message.role==='tool')
        assert.ok(toolMessages.length>=5)
        assert.match(toolMessages.map(m=>m.content).join(' '),/官员表示正在调查/)
        return modelStream({content:answer})
      }
      const content = modelCalls >= 3 ? (reviewEmptyOnce && modelCalls === 3 ? '' : checkedAnswer) : answer
      return modelStream(deltas?.[modelCalls-1] ?? (modelCalls === 1 ? firstDelta : { content }))
    }
    if (url.hostname === 'geocoding-api.open-meteo.com') {
      return Response.json({ results: [{ name: '北京', latitude: 39.9, longitude: 116.4 }] })
    }
    if (url.hostname === 'api.open-meteo.com') {
      return Response.json({
        current: { temperature_2m: 8.4, apparent_temperature: 7, relative_humidity_2m: 40, wind_speed_10m: 5, weather_code: 0 },
        daily: { temperature_2m_max: [8.4], temperature_2m_min: [-1.4] },
      })
    }
    if(news&&['news.google.com','www.bing.com'].includes(url.hostname)) {
      newsRequests?.push(url.searchParams.get('q'))
      if(news==='unavailable')return new Response('unavailable',{status:503})
      const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'}).format(new Date())
      const published=new Date(day+'T00:00:00+08:00').toUTCString()
      const term=url.searchParams.get('q')??''
      const id=encodeURIComponent(term)
      const summary='官员表示正在调查有关传闻，并将在核实之后公布调查结果，目前没有提供进一步细节。'
      return new Response('<rss><channel>'+
        '<item><title>某国官员回应传闻 '+term+'</title><link>https://example.com/story</link><pubDate>'+published+'</pubDate><description>'+summary+'</description><source>新闻源A</source></item>'+
        (news==='sparse'?[]:[1,2]).map(i=>'<item><title>测试报道 '+term+' '+i+'</title><link>https://example.com/'+id+'/'+i+'</link><pubDate>'+published+'</pubDate><description>'+summary+'</description><source>新闻源'+i+'</source></item>').join('')+
        '</channel></rss>')
    }
    if (news && ['feeds.bbci.co.uk', 'www.theguardian.com','www.chinanews.com.cn'].includes(url.hostname)) {
      newsRequests?.push('feed:'+url.hostname)
      if (news === 'unavailable') return new Response('unavailable', { status: 503 })
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date())
      const published = new Date(`${day}T00:00:00+08:00`).toUTCString()
      return new Response(`<rss><channel>
        <item><title>39年前的今天，发生了件大事</title><link>https://example.com/old</link><pubDate>${published}</pubDate><description>这篇历史文章介绍多年前发生的事情，包含足够长的内容用于测试。</description></item>
        <item><title>某国官员回应传闻</title><link>https://example.com/story</link><pubDate>${published}</pubDate><description>官员表示正在调查有关传闻，并将在核实之后公布调查结果，目前没有提供进一步细节。</description></item>
      </channel></rss>`)
    }
    throw new Error(`Unexpected request: ${url.hostname}`)
  }
  globalThis.fetch=withOfflineExaFixture(globalThis.fetch)
  const owner='123e4567-e89b-42d3-a456-426614174000'
  const modelToken=scheduled?issueModelToken({secret:process.env.MODEL_SWITCH_SECRET,userId:owner,scope:'scheduled'}):MODEL_TOKEN
  const req = Readable.from([Buffer.from(JSON.stringify({ messages: [{ role: 'user', content: prompt }], workbench, automationRun:automationRun||scheduled, model: 'zhipu', modelToken }))])
  const res = new EventEmitter()
  const chunks = []
  res.writeHead = () => {}
  res.write = chunk => chunks.push(chunk)
  res.end = () => {}
  try {
    if(scheduled)await handleScheduledChat(req,res,owner)
    else await handleChat(req, res)
  } finally {
    globalThis.fetch = originalFetch
  }
  return chunks.map(chunk => {
    const event = /^event: (.+)$/m.exec(chunk)?.[1]
    const data = /^data: (.+)$/m.exec(chunk)?.[1]
    return { event, data: data ? JSON.parse(data) : null }
  })
}

const toolCall = (index, name, args) => ({
  index,
  id: `call-${index}`,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
})

test('执行过程只显示真实天气调用，不采信模型添加的计划', async () => {
  const events = await runChat({
    prompt: '明天北京天气怎么样？',
    firstDelta: {
      content: '{"title":"天气与出行","summary":"正在查询天气并发送出行建议","intent_collection":[{"type":"execute","text":"发送出行建议","status":"done"}]}',
      tool_calls: [toolCall(0, 'get_weather', { location: '北京', days: 2 })],
    },
    answer: '<p>北京气温为8.4°C。</p>',
  })
  const plan = events.find(event => event.event === 'plan.summary')?.data
  assert.deepEqual(plan.intents, [{ type: 'read', text: '获取北京未来2天天气', status: 'running' }])
  assert.deepEqual(plan.slots, [0])
  assert.equal(plan.title, '天气查询')
  assert.equal(plan.text, '先查看北京未来 2 天的天气预报。')
  assert.equal(events.filter(e => e.event === 'plan.summary').length, 1)
  assert.equal(events.find(e => e.event === 'verify.start').data.summary, undefined)
  assert.ok(!JSON.stringify(plan).includes('出行'))
  assert.ok(events.some(event => event.event === 'tool.result' && event.data.ok))
  assert.ok(events.some(event => event.event === 'verify.result'))
  assert.ok(events.some(event => event.event === 'run.end'))
})

test('多个真实工具调用都有对应步骤，不额外推断分析动作', async () => {
  const events = await runChat({
    prompt: '现在几点，2+2的结果怎么样？',
    firstDelta: {
      tool_calls: [
        toolCall(0, 'get_current_time', { timezone: 'Asia/Shanghai' }),
        toolCall(1, 'calculate', { expression: '2+2' }),
      ],
    },
    answer: '<p>当前时间已查询，计算结果为4。</p>',
  })
  const plan = events.find(event => event.event === 'plan.summary')?.data
  assert.equal(plan.text, '', '时间和算式在操作行里已经说清楚')
  assert.deepEqual(plan.intents.map(intent => intent.text), ['获取当前日期与时间', '计算 2+2'])
  assert.deepEqual(plan.slots, [0, 1])
  assert.deepEqual(events.filter(event => event.event === 'tool.call').map(event => event.data.name), ['get_current_time', 'calculate'])
  assert.ok(events.some(event => event.event === 'run.end'))
})

test('用户明确要求建议时，仍正常回答但不虚构执行步骤', async () => {
  const events = await runChat({
    prompt: '北京天气怎么样，适合出行吗？',
    firstDelta: { tool_calls: [toolCall(0, 'get_weather', { location: '北京' })] },
    answer: '<p>北京气温为8.4°C，天气晴朗，适合出行。</p>',
  })
  const plan = events.find(event => event.event === 'plan.summary')?.data
  assert.deepEqual(plan.intents.map(intent => intent.text), ['获取北京天气'])
  const answer = events.find(event => event.event === 'run.end')?.data.text
  assert.ok(answer.includes('适合出行'))
})

test('普通回答不显示工具执行步骤', async () => {
  const events = await runChat({
    prompt: '什么是自动化？',
    firstDelta: { content: '<p>自动化是让系统按照设定规则执行任务。</p>' },
    answer: '',
  })
  assert.ok(!events.some(event => event.event === 'plan.summary' || event.event === 'tool.call'))
  assert.ok(events.some(event => event.event === 'run.end'))
})

test('模型把工具调用写成正文时，补执行的工具仍显示真实步骤', async () => {
  const events = await runChat({
    prompt: '计算 2+2 等于多少？',
    firstDelta: { content: 'calculate {"expression":"2+2"}' },
    answer: '<p>计算结果为4。</p>',
  })
  const plan = events.find(event => event.event === 'plan.summary')?.data
  assert.deepEqual(plan.intents.map(intent => intent.text), ['计算 2+2'])
  assert.ok(events.some(event => event.event === 'tool.result' && event.data.ok))
  assert.ok(events.some(event => event.event === 'run.end'))
})

test('未要求创建自动化时，模型误调工具也只返回普通回答', async () => {
  const automatedDelete = { title: '删除审批演示', goal: '删除审批演示', cycle: '每天', time: '09:00' };
  for (const [prompt, firstDelta] of [
    ['删除审批演示', { tool_calls: [toolCall(0, 'create_automation', automatedDelete)] }],
    ['删除定时任务', { content: `create_automation ${JSON.stringify(automatedDelete)}` }],
    ['什么是定时任务', { content: '<p>创建自动化任务失败，因为缺少执行时刻。</p>' }],
  ]) {
    const capture = [];
    const events = await runChat({
      prompt,
      firstDelta,
      answer: '<p>你可以补充具体目标，我会根据你的需求继续。</p>',
      capture,
    });
    assert.ok(capture.some(request => request.messages.some(message => message.content === prompt)));
    assert.ok(capture.filter(request => request.stream).at(-1).tools.every(tool => tool.function.name !== 'create_automation'));
    assert.ok(!events.some(event => ['tool.call', 'tool.result'].includes(event.event)));
    assert.match(events.find(event => event.event === 'run.end')?.data.text ?? '', /补充具体目标/);
  }
});

test('自动化条件不齐时，不把核对条件写成已配置任务', async () => {
  const events = await runChat({
    prompt: '每天帮我汇总邮件',
    firstDelta: {
      tool_calls: [toolCall(0, 'create_automation', { goal: '汇总邮件', cycle: '每天' })],
    },
    answer: '<p>希望每天几点执行？给我一个具体时刻。</p>',
  })
  const plan = events.find(event => event.event === 'plan.summary')?.data
  const result = events.find(event => event.event === 'tool.result')?.data
  assert.equal(plan.text, '创建前，先检查「汇总邮件」的定时任务设置是否齐全。')
  assert.equal(result.label, '核对任务条件')
  assert.equal(result.output.created, false)
  assert.ok(events.some(event => event.event === 'run.end'))
})

test('自动化执行轮只写本次结果，提示词禁止「重跑 / 补全」这类过程说明', async () => {
  const bodies = []
  const events = await runChat({
    prompt: '汇总本周经营数据并输出复盘报告。',
    automationRun: true,
    firstDelta: { content: '<p>本周经营复盘</p>' },
    answer: '',
    capture: bodies,
  })
  const system = String(bodies[0]?.messages?.[0]?.content ?? '')
  assert.match(system, /【本次是任务执行】/)
  // 落点会话里还留着上次的执行结果，模型会自己写「（重跑补全）」「在 17:00 版基础上补了…」
  assert.match(system, /【只写本次结果】/)
  assert.match(system, /不要给标题加/)
  assert.match(system, /重跑/)
  // 执行轮不能再建任务：工具表里摘掉 create_automation
  assert.ok(!bodies[0].tools.some(tool => tool.function.name === 'create_automation'))
  assert.ok(events.some(event => event.event === 'run.end'))
})

test('工作台轮次用一次 JSON 生成页面结构，并把 spec 下发给右侧面板', async () => {
  const events = await runChat({ prompt: '给项目经理构建项目管理工作台，重点盯延期风险', workbench: true })
  const build = events.find(event => event.event === 'workbench.build')?.data
  assert.equal(build.workbench.name, '项目管理工作台')
  // 结构真的被解析成 nodes/slots：Page > Split > (left/right)
  assert.ok(build.spec.nodes.length >= 4)
  assert.deepEqual(build.spec.nodes[0].slots.children, ['n1'])
  const split = build.spec.nodes.find(node => node.component === 'Split')
  assert.ok(split.slots.left && split.slots.right)
  assert.equal(build.debug.failed, false)
  assert.equal(build.debug.attempts, 1)
  // 正文由服务端收口，不再让模型复述结构；intent 原样带出，能对上「它想做什么 / 画成什么」
  const answer = events.find(event => event.event === 'run.end')?.data.text
  assert.match(answer, /项目管理工作台/)
  assert.match(answer, /编排思路：项目经理早上先看风险/)
  assert.ok(events.some(event => event.event === 'run.end'))
})

test('工作台轮次也要有执行过程：结构算完之前先下发计划与步骤', async () => {
  const events = await runChat({ prompt: '给项目经理构建项目管理工作台，重点盯延期风险', workbench: true })
  const buildIndex = events.findIndex(event => event.event === 'workbench.build')
  const planIndex = events.findIndex(event => event.event === 'plan.summary')
  const callIndex = events.findIndex(event => event.event === 'tool.call')
  // 前端靠 plan.summary 里的「工作台」打开右侧分栏、靠 tool.call 开始转步骤；
  // 这两个事件早于 workbench.build，面板才会先显示「正在生成工作台」再换成页面。
  assert.ok(planIndex !== -1 && callIndex !== -1)
  assert.ok(planIndex < buildIndex)
  const previewIndex = events.findIndex(event => event.event === 'workbench.preview')
  assert.ok(callIndex < previewIndex && previewIndex < buildIndex)
  assert.equal(events[previewIndex].data.spec.title, '项目管理工作台')
  const plan = events[planIndex].data
  assert.match(plan.text, /工作台/)
  assert.equal(plan.title, '工作台构建')
  assert.deepEqual(plan.intents.map(intent => intent.text), ['编排页面结构'])
  assert.deepEqual(plan.slots, [0])
  const call = events[callIndex].data
  assert.equal(call.name, 'create_workbench')
  assert.equal(call.icon, 'react-generate')
  assert.equal(call.round, 0)
  // 步骤必须收口：失败也要如实结束，不能留一条永远转圈的执行意图
  const last = events.filter(event => event.event === 'tool.result').pop()?.data
  assert.equal(last.ok, true)
  assert.equal(last.label, '已生成页面结构')
})

test('工作台结构第一次不合法时，带校验错误再要一次', async () => {
  // 第一次故意给一个缺少参数的图表，第二次才给合法结构
  const events = await runChat({
    prompt: '给运营构建数据报表工作台，重点监控指标波动',
    workbench: true,
    specFailThen: { title: '坏的', intent: '坏的', tree: { component: 'ChartBlock', props: {} } },
  })
  const build = events.find(event => event.event === 'workbench.build')?.data
  assert.equal(build.debug.attempts, 2)
  assert.equal(build.debug.failed, false)
  assert.equal(build.spec.title, '项目管理工作台')
  // 第一次的错误要留在 debug 里，跑批留档能看出模型错在哪
  assert.match(build.debug.errors.join('\n'), /ChartBlock/)
  // 修正过程也要看得见：第一步收成「未通过校验」，第二步是「修正页面结构」
  const plans = events.filter(event => event.event === 'plan.summary').map(event => event.data)
  assert.deepEqual(plans.map(plan => plan.intents[0].text), ['编排页面结构', '修正页面结构'])
  assert.equal(plans[1].round, 1)
  const results = events.filter(event => event.event === 'tool.result').map(event => event.data)
  assert.equal(results[0].ok, false)
  assert.equal(results[0].label, '页面结构未通过校验')
  assert.equal(results[1].ok, true)
  assert.equal(results[1].round, 1)
})

test('工作台结构两次都不合法时下发可解释的兜底页，不白屏', async () => {
  const badPage = { title: '坏的', intent: '坏的', tree: { component: 'ChartBlock', props: {} } }
  const events = await runChat({ prompt: '给销售构建客户管理工作台，重点跟进商机转化', workbench: true, spec: badPage, specFailThen: badPage })
  const build = events.find(event => event.event === 'workbench.build')?.data
  assert.equal(build.debug.failed, true)
  assert.equal(build.debug.attempts, 2)
  assert.equal(build.spec.title, '生成失败')
  assert.ok(build.spec.nodes.length >= 3)
  // 原始输出（模型的原话）随 debug 下发，供 playground-runs 留档
  assert.match(build.debug.raw, /ChartBlock/)
  assert.ok(events.some(event => event.event === 'run.end'))
})

test('今日新闻基于新闻摘要生成总结，而不是用标题列表替换回答', async () => {
  const events = await runChat({
    prompt: '今天发生了哪些大事？',
    firstDelta: { tool_calls: [toolCall(0, 'web_search', { query: '今天发生的大事' })] },
    answer: '<p>某国官员称，调查已经结束。</p>',
    checkedAnswer: '<p>以下是今天发生的一些重要事件：</p><p>某国官员称，相关传闻正在调查中，核实后将公布结果。[新闻来源](https://example.com/story)</p>',
    news: true,
  })
  const answer = events.find(event => event.event === 'run.end')?.data.text
  assert.match(answer, /相关传闻正在调查中/)
  assert.match(answer, /报道发布时间不一定是事件发生时间/)
  assert.doesNotMatch(answer, /39年前|仅凭标题|今天发生的一些重要事件|新闻来源/)
  const plan = events.find(event => event.event === 'plan.summary').data
  assert.match(plan.text, /^分开检索国内、国际、科技、经济和公共事件/)
  assert.deepEqual(events.filter(e => e.event.startsWith('tool.') || e.event.startsWith('verify.')).map(e => e.event),
    ['tool.call', 'tool.result', 'verify.start', 'verify.start', 'verify.check', 'verify.result'])
  assert.match(events.find(e => e.event === 'verify.start' && e.data.title === '新闻摘要校对').data.summary, /核对摘要/)
  assert.equal(events.find(e => e.event === 'verify.check').data.reviewed, true)
})

test('新闻总结校对失败或结果为空时，不返回未经校对的回答', async () => {
  for (const options of [{ reviewFails: true }, { checkedAnswer: '' }, { checkedAnswer: '<ul><li>这是一段没有结束的新闻' }]) {
    const events = await runChat({
      prompt: '今天有哪些新闻？',
      firstDelta: { tool_calls: [toolCall(0, 'web_search', { query: '今日新闻' })] },
      answer: '<p>某国官员称，调查已经结束。</p>',
      news: true,
      ...options,
    })

    const output = events.find(event => event.event === 'run.end')?.data.text ?? ''
    assert.doesNotMatch(output, /调查已经结束/)
    if (options.reviewFails) assert.ok(events.some(event => event.event === 'run.error'))
    else {
      assert.match(output, /无法可靠生成总结/)
      assert.equal(events.find(e => e.event === 'verify.check').data.reviewed, false)
    }
  }
})

test('新闻总结校对首次返回空内容时重新尝试', async () => {
  const events = await runChat({
    prompt: '今天有哪些新闻？',
    firstDelta: { tool_calls: [toolCall(0, 'web_search', { query: '今日新闻' })] },
    answer: '<p>某国官员称，调查已经结束。</p>',
    checkedAnswer: '<p>某国官员称，相关传闻正在调查中。</p>',
    news: true,
    reviewEmptyOnce: true,
  })
  const answer = events.find(event => event.event === 'run.end')?.data.text
  assert.match(answer, /相关传闻正在调查中/)
  assert.doesNotMatch(answer, /调查已经结束/)
})

test('今日新闻模型没有调用工具时补做真实搜索，不冒充实时消息', async () => {
  const events = await runChat({
    prompt: '今天有哪些新闻？',
    firstDelta: { content: '<p>今天发生了一件重要的事。</p>' },
    answer: '<p>某国官员称，相关传闻正在调查中，核实后将公布结果。</p>',
    news: true,
  })
  const answer = events.find(event => event.event === 'run.end')?.data.text
  assert.ok(events.some(event => event.event === 'tool.call' && event.data.name === 'web_search'))
  assert.ok(events.some(event => event.event === 'tool.result' && event.data.ok))
  assert.match(answer, /相关传闻正在调查中/)
  assert.doesNotMatch(answer, /今天发生了一件重要的事/)
})

test('今日新闻提问有错别字时仍使用真实头条', async () => {
  const events = await runChat({
    prompt: '今天发生了那些大事',
    firstDelta: { tool_calls: [toolCall(0, 'web_search', { query: '今天发生的大事' })] },
    answer: '<p>某国官员称，相关传闻正在调查中，核实后将公布结果。</p>',
    news: true,
  })
  const result = events.find(event => event.event === 'tool.result')?.data
  const answer = events.find(event => event.event === 'run.end')?.data.text
  assert.equal(result.ok, true)
  assert.match(answer, /相关传闻正在调查中/)
  assert.doesNotMatch(answer, /无法找到|39年前/)
})

test('新闻摘要不可用时不伪造总结', async () => {
  const events = await runChat({
    prompt: '今天有哪些新闻？',
    firstDelta: { tool_calls: [toolCall(0, 'web_search', { query: '今日新闻' })] },
    answer: '<p>虚构的新闻内容。</p>',
    news: 'unavailable',
  })
  const result = events.find(event => event.event === 'tool.result')?.data
  const answer = events.find(event => event.event === 'run.end')?.data.text
  assert.equal(result.ok, false)
  assert.match(answer, /无法获取足够的今日新闻内容/)
  assert.doesNotMatch(answer, /虚构的新闻内容/)
})

test('用户原话是工作台意图时，不点开关也进工作台流程', async () => {
  const bodies = []
  const events = await runChat({
    prompt: '帮我给项目经理生成一个项目管理工作台，主要盯延期风险',
    capture: bodies,
  })
  const mode = events.find(event => event.event === 'intent.mode')?.data
  assert.equal(mode.mode, 'workbench')
  // 工作台轮次不进工具循环：模型只收到一次「只输出 JSON」的页面编排请求，不挂任何工具
  const specCall = bodies.find(body => body.stream
    && String(body.messages?.[0]?.content ?? '').includes(SPEC_PROMPT_MARK))
  assert.ok(specCall, '应发出流式的页面编排请求')
  assert.equal(specCall.tools, undefined)
  const build = events.find(event => event.event === 'workbench.build')?.data
  assert.equal(build.spec.title, '项目管理工作台')
  assert.ok(events.some(event => event.event === 'answer.start'))
})

test('纯名词提问不触发工作台轮次', async () => {
  const bodies = []
  const events = await runChat({
    prompt: '工作台是什么',
    firstDelta: { content: '' },
    answer: '<p>工作台是集中查看关键指标的页面。</p>',
    capture: bodies,
  })
  assert.equal(events.find(event => event.event === 'intent.mode')?.data.mode, 'chat')
  assert.ok(bodies[0].tools.length > 1)
  assert.ok(!events.some(event => event.event === 'workbench.build'))
})

test('工作台描述模糊时先做意图确认，不直接生成页面也不开右侧面板', async () => {
  const events = await runChat({ prompt: '帮我搭建一个项目管理工作台' })
  const mode = events.find(event => event.event === 'intent.mode')?.data
  assert.equal(mode.mode, 'chat')
  assert.equal(mode.reason, 'workbench:clarify')
  assert.ok(!events.some(event => event.event === 'workbench.build'))
  const end = events.find(event => event.event === 'run.end')?.data
  assert.match(end?.text ?? '', /好的，我先确认几个细节/)
  assert.equal(end?.followUps?.length ?? 0, 0)
  assert.ok(Array.isArray(end?.questionRequired?.questions) && end.questionRequired.questions.length === 3)
})

test('宽泛今日大事：真实聊天与定时执行均并行五个不同关键词，去重后交付超过五篇有摘要来源',async()=>{
  const {TODAY_NEWS_QUERIES}=await import('./tools.mjs')
  for(const scheduled of [false,true]){
    const newsRequests=[]
    const events=await runChat({prompt:'今天发生了哪些大事？',news:true,scheduled,newsRequests,
      answer:'<p>某国官员称，相关传闻正在调查中，核实后将公布结果。</p>'})
    const group=events.find(e=>e.event==='tool.call'&&e.data.name==='web_search')?.data
    assert.deepEqual(group?.args.queries,TODAY_NEWS_QUERIES)
    assert.deepEqual(newsRequests,TODAY_NEWS_QUERIES.map(q=>q+' when:1d'))
    const result=events.find(e=>e.event==='run.end')?.data
    assert.ok(result?.sources.length>5)
    assert.equal(result.sources.length,new Set(result.sources.map(s=>s.url)).size)
    assert.match(result.text,/报道发布时间不一定是事件发生时间/)
    assert.doesNotMatch(result.text,/以下分类检索未获得足够/)
    assert.ok(!events.some(e=>e.event==='run.error'||e.data?.name==='create_automation'))
  }
})

test('分类搜索只有同一篇报道时，仅一次旧摘要源兜底，明示哪些分类仍未核实',async()=>{
  const newsRequests=[]
  const events=await runChat({prompt:'今天发生了哪些大事？',news:'sparse',newsRequests,
    answer:'<p>某国官员称，相关传闻正在调查中，核实后将公布结果。</p>'})
  const calls=events.filter(e=>e.event==='tool.call'&&e.data.name==='web_search')
  assert.equal(calls.length,2)
  assert.equal(newsRequests.filter(v=>v.startsWith('feed:')).length,4)
  const result=events.find(e=>e.event==='run.end')?.data
  assert.equal(result.sources.length,1)
  assert.match(result.text,/以下分类检索未获得足够的独立摘要/)
  assert.match(result.text,/不能据此判断今天没有相关事件/)
})

test('用户明确要 JSON 时原样交付含 title/summary 的合法 JSON，不当成模型漏执行计划', async () => {
  const capture=[]
  const payload=JSON.stringify({title:'项目概览',summary:'虚构示例',tasks:['补充需求']})
  const events=await runChat({prompt:'请直接提供项目概览 JSON 对象示例',firstDelta:{content:payload},
    answer:'无关的第二次回答',capture})
  assert.equal(events.filter(e=>e.event==='tool.call').length,0)
  assert.ok(events.some(e=>e.event==='run.end'&&e.data.plainText?.includes('虚构示例')),JSON.stringify(events))
  assert.ok(!capture.some(b=>JSON.stringify(b.messages).includes('刚才只输出了计划 JSON')))
})

test('正常工具概念介绍不触发补调用；真正推迟实时任务的草稿仍有限重试', async () => {
  const educational=[]
  const explanation=await runChat({prompt:'请解释什么是设计工具',firstDelta:{content:'<p>设计工具用于创建与维护设计稿。</p>'},
    answer:'不应重新执行',capture:educational})
  assert.ok(explanation.some(e=>e.event==='run.end'&&e.data.plainText?.includes('设计工具用于')))
  assert.ok(!educational.some(b=>JSON.stringify(b.messages).includes('回答在「提工具」')))
  const deferred=[]
  const events=await runChat({prompt:'北京明天的天气怎么样',firstDelta:{content:'<p>需要我调用工具来获取天气吗？</p>'},
    answer:'<p>本轮无法确认天气。</p>',capture:deferred})
  assert.equal(deferred.filter(b=>JSON.stringify(b.messages).includes('回答在「提工具」')).length>0,true)
  assert.ok(events.some(e=>e.event==='run.end'))
})

test('真实能力菜单决定是否重试；缺失邮件读取能力不假装完成，天气工具实际可用可补查', async () => {
  const missing=[]
  const events=await runChat({prompt:'汇总未读邮件',automationRun:true,firstDelta:{content:'<p>当前没有接入真实邮件读取工具，无法汇总未读邮件。</p>'},
    answer:'<p>好的。</p>',capture:missing})
  assert.ok(events.some(e=>e.event==='run.end'&&e.data.plainText?.includes('无法汇总未读邮件')))
  assert.ok(!missing.some(b=>JSON.stringify(b.messages).includes('回答在「提工具」')))
  const available=[]
  const weather=await runChat({prompt:'北京明天天气怎么样',firstDelta:{content:'<p>没有接入天气查询工具，无法查询天气。</p>'},
    answer:'<p>暂时无法确认天气。</p>',capture:available})
  assert.ok(available.some(b=>JSON.stringify(b.messages).includes('回答在「提工具」')))
  assert.ok(weather.some(e=>e.event==='run.end'))
})

test('任务清单控制：没有旧触发词的普通长任务可主动声明和有限修订，业务工具菜单不扩大', async()=>{
  const goals=['整理团队会议材料，会议背景是三名同事讨论下月的产品体验目标，已经决定周四提交设计草稿',
    '拟定交付内容，负责人为甲乙丙三人，描述各自需要准备的材料与未完成事项']
  const prompt=goals.join('。')
  const {needsPlan,autonomousPlanCandidate}=await import('./task-plan.mjs')
  assert.equal(needsPlan(prompt),false)
  assert.equal(autonomousPlanCandidate(prompt),true)
  const proposal={objects:[],tasks:goals.map((goal,i)=>({goal,kind:'goal',anchor:i?'交付内容':'会议材料',dependsOn:[]}))}
  const update={...proposal,tasks:proposal.tasks.map((t,i)=>({...t,anchor:i?'负责人':'设计草稿'}))}
  const capture=[]
  const events=await runChat({prompt,firstDelta:{},answer:'<p>根据会议材料，周四提交设计草稿；负责人甲乙丙三人尚需补充各自材料。</p>',capture,
    deltas:[{tool_calls:[toolCall(0,'set_task_list',proposal)]},{tool_calls:[{...toolCall(0,'set_task_list',update),id:'control-update'}]},
      {content:'<p>设计草稿周四提交；负责人甲乙丙需分别确认材料。</p>'}]})
  const listed=[...new Set(capture)].filter(b=>(b.tools??[]).some(t=>t.function.name==='set_task_list'))
  assert.equal(listed.length,2)
  assert.ok(capture.some(b=>b.messages.some(m=>m.role==='tool'&&m.content.includes('"accepted":true'))))
  assert.ok(events.some(e=>e.event==='task.progress'&&e.data.tasks.length===2&&e.data.tasks.every(t=>t.status==='pending')))
  assert.ok(!events.some(e=>e.event==='tool.call'&&e.data.name==='set_task_list'))
  assert.ok(!events.some(e=>e.event==='run.error'))
  assert.ok(events.some(e=>e.event==='run.end'))
  // When ordinary models do not need a checklist, no extra mandatory plan or
  // second invocation is introduced for this newly offered path.
  const noControl=[]
  await runChat({prompt,firstDelta:{content:'<p>已整理会议材料与交付事项。</p>'},answer:'不应额外请求',capture:noControl})
  assert.equal([...new Set(noControl)].filter(b=>b.stream).length,1)
  const simple=[]
  await runChat({prompt:'你好',firstDelta:{content:'<p>你好。</p>'},answer:'不应额外请求',capture:simple})
  assert.ok(simple.every(b=>!(b.tools??[]).some(t=>t.function.name==='set_task_list')))
})

test('任务清单控制拒绝伪完成、未展示或与业务调用混合；不产生任何副作用',async()=>{
  const prompt='请写一篇关于团队协作以及沟通的短文'
  const proposal={objects:[],tasks:[{goal:prompt,kind:'goal',anchor:'短文',dependsOn:[]}]}
  const cases=[
    {prompt,firstDelta:{tool_calls:[toolCall(0,'set_task_list', {...proposal,tasks:[{...proposal.tasks[0],status:'done'}]})]}},
    {prompt:'你好',firstDelta:{tool_calls:[toolCall(0,'set_task_list',proposal)]}},
    {prompt,firstDelta:{tool_calls:[toolCall(0,'set_task_list',proposal),toolCall(1,'calculate',{expression:'2+2'})]}},
  ]
  for(const c of cases){
    const events=await runChat({...c,answer:'<p>已起草。</p>'})
    assert.ok(!events.some(e=>e.event==='tool.call'))
    assert.ok(!events.some(e=>e.event==='task.progress'&&e.data.tasks.some(t=>t.status==='done')))
    assert.ok(events.some(e=>e.event==='run.error'||e.event==='run.end'))
  }
})
