// 页面编排通道的单元测试：只测「提示词 / 取 JSON / 失败归类」，网络一律用假 fetch。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { generatePageSpec, pageSpecPrompt, parseSpecJson, SPEC_PROMPT_MARK, specRepairNote } from './page-generator.mjs'
import { SPEC_COMPONENTS, normalizeSpec } from './spec.mjs'
import { PROJECT_BOARD_TITLE, buildProjectBoardSpec, buildProjectBoardTree, isProjectBoardRequest } from './project-board-spec.mjs'

const GOOD_PAGE = {
  title: '客户管理工作台',
  purpose: '盯住重点客户的跟进节奏',
  intent: '客户经理按客户看进展，所以左列表右详情。',
  tree: {
    component: 'Page',
    children: [{
      component: 'Split',
      props: { ratio: '1:2' },
      children: [
        { component: 'Section', props: { title: '客户列表' }, children: [{ component: 'ListBlock', props: { entries: [{ title: '甲公司', status: 'ok' }] } }] },
        { component: 'Section', props: { title: '跟进记录', sample: true }, children: [{ component: 'TimelineBlock', props: { events: [{ time: '本周', title: '电话回访' }] } }] },
      ],
    }],
  },
}

/** 用假 fetch 顶掉真网络：content 就是模型这次的原话。 */
async function withFakeModel(content, run) {
  const original = globalThis.fetch
  globalThis.fetch = async () => Response.json({ choices: [{ message: { content }, finish_reason: content ? 'stop' : 'stop' }] })
  try {
    return await run()
  } finally {
    globalThis.fetch = original
  }
}

test('提示词带标记、带全部组件清单，且要求只输出 JSON', () => {
  const prompt = pageSpecPrompt()
  assert.ok(prompt.startsWith(SPEC_PROMPT_MARK))
  for (const name of Object.keys(SPEC_COMPONENTS)) {
    assert.ok(prompt.includes(`- ${name}`), `提示词应列出 ${name}`)
  }
  assert.match(prompt, /只输出一个 JSON/)
  assert.match(prompt, /intent/)
})

test('取 JSON：容忍代码围栏、前后客套话、多包一层 page', () => {
  assert.deepEqual(parseSpecJson('```json\n{"title":"x","tree":{"component":"Page"}}\n```'), {
    title: 'x',
    tree: { component: 'Page' },
  })
  assert.equal(parseSpecJson('好的，结构如下：{"title":"x"} 希望合适').title, 'x')
  assert.deepEqual(parseSpecJson('{"page":{"title":"x","tree":{"component":"Page"}}}'), {
    title: 'x',
    tree: { component: 'Page' },
  })
  assert.equal(parseSpecJson(''), null)
  assert.equal(parseSpecJson('没有 JSON'), null)
  assert.equal(parseSpecJson('{"title":'), null)
})

test('生成成功：返回合法 spec 与模型原文', async () => {
  const result = await withFakeModel(JSON.stringify(GOOD_PAGE), () =>
    generatePageSpec({ config: { baseUrl: 'http://localhost:1', apiKey: 'k', model: 'm' }, userText: '做一个客户管理工作台' }))
  assert.equal(result.ok, true, result.errors.join('；'))
  assert.equal(result.spec.title, '客户管理工作台')
  const split = result.spec.nodes.find(node => node.component === 'Split')
  assert.ok(split.slots.left && split.slots.right, 'Split 的 children 要映射成 left/right')
  // raw 是模型原话：跑批留档要这一份
  assert.equal(result.raw, JSON.stringify(GOOD_PAGE))
})

test('模型没输出内容时判失败，并把 finish_reason 写进错误', async () => {
  const result = await withFakeModel('', () =>
    generatePageSpec({ config: { baseUrl: 'http://localhost:1', apiKey: 'k', model: 'm' }, userText: '做一个工作台' }))
  assert.equal(result.ok, false)
  assert.equal(result.spec, null)
  assert.match(result.errors.join(' '), /没有输出内容/)
})

test('结构不合法时把校验错误原样带出（调用方据此再要一次）', async () => {
  const bad = { title: '坏的', tree: { component: 'UnknownBlock', props: {} } }
  const result = await withFakeModel(JSON.stringify(bad), () =>
    generatePageSpec({ config: { baseUrl: 'http://localhost:1', apiKey: 'k', model: 'm' }, userText: '做一个工作台' }))
  assert.equal(result.ok, false)
  assert.match(result.errors.join(' '), /未登记的组件/)
})

test('修复提示把错误逐条列给模型，并要求仍只输出 JSON', () => {
  const note = specRepairNote(['节点 n1 用了未登记的组件', '节点 root 没有任何子节点'])
  assert.match(note, /节点 n1 用了未登记的组件/)
  assert.match(note, /只输出 JSON/)
})

test('降级链：第一个模型空输出换第二个，两个都空则明确报错', async () => {
  const original = globalThis.fetch
  const queue = [
    { choices: [{ message: { content: '' }, finish_reason: 'stop' }] },
    { choices: [{ message: { content: JSON.stringify(GOOD_PAGE) }, finish_reason: 'stop' }] },
  ]
  globalThis.fetch = async () => Response.json(queue.shift())
  try {
    const ok = await generatePageSpec({
      configs: [
        { baseUrl: 'http://deepseek.test', apiKey: 'k', model: 'deepseek' },
        { baseUrl: 'http://zhipu.test', apiKey: 'k', model: 'zhipu' },
      ],
      userText: '做一个客户管理工作台',
    })
    assert.equal(ok.ok, true, ok.errors.join('；'))
    assert.equal(ok.spec.title, '客户管理工作台')
  } finally {
    globalThis.fetch = original
  }

  const original2 = globalThis.fetch
  globalThis.fetch = async () => Response.json({ choices: [{ message: { content: '' }, finish_reason: 'stop' }] })
  try {
    const fail = await generatePageSpec({
      configs: [
        { baseUrl: 'http://deepseek.test', apiKey: 'k', model: 'deepseek' },
        { baseUrl: 'http://zhipu.test', apiKey: 'k', model: 'zhipu' },
      ],
      userText: '做一个工作台',
    })
    assert.equal(fail.ok, false)
    assert.match(fail.errors.join(' '), /没有输出内容/)
  } finally {
    globalThis.fetch = original2
  }
})

test('流式编排在结束前提供可渲染的部分结构，最终仍校验原文', async t => {
  const raw = JSON.stringify(GOOD_PAGE)
  const previews = []
  const frame = content => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\r\n\r\n'
  const stream = Array.from(raw, frame).join('')
  t.mock.method(globalThis, 'fetch', async () => new Response(stream + 'data: [DONE]\n\n'))
  const options = { config: {}, onPreview: preview => previews.push(preview) }
  const result = await generatePageSpec(options)
  assert.equal(result.ok, true)
  assert.equal(result.raw, raw)
  assert.equal(previews[0].title, GOOD_PAGE.title)
  assert.ok(previews.some(p => p.spec?.nodes.some(n => n.component === 'ListBlock')
    && !p.spec.nodes.some(n => n.component === 'TimelineBlock')))
  assert.ok(previews.every(p => !p.spec?.intent))
  for (const preview of previews) {
    const sections = preview.spec?.nodes.filter(n => n.component === 'Section') ?? []
    assert.ok(sections.every(section => section.slots.children?.length), '不能先按空标题测量分区高度')
  }
  globalThis.fetch.mock.mockImplementation(async () => new Response(stream))
  assert.equal((await generatePageSpec(options)).ok, false, '提前断流不能提交预览')
  globalThis.fetch.mock.mockImplementation(async () => new Response(frame(raw.slice(0, -2)) + 'data: [DONE]\n\n'))
  assert.equal((await generatePageSpec(options)).reason, 'invalid_json')
})

test('项目看板：确定性 9 图样例通过校验，按阶段下发预览且不调模型', async t => {
  assert.equal(isProjectBoardRequest('帮我搭建一个项目看板，展示目标达成率'), true)
  assert.equal(isProjectBoardRequest('帮我搭建一个项目管理工作台'), false)
  const spec = buildProjectBoardSpec()
  assert.equal(normalizeSpec(buildProjectBoardTree()).ok, true)
  assert.equal(spec.nodes.filter(n => n.component === 'ChartBlock').length, 9)

  const previews = []
  let fetched = 0
  t.mock.method(globalThis, 'fetch', async () => { fetched += 1; throw new Error('不该调用模型') })
  const result = await generatePageSpec({
    userText: '帮我搭建一个项目看板，展示目标达成率、任务分布和近 20 周交付情况',
    onPreview: preview => previews.push(preview),
    previewIntervalMs: 0,
  })
  assert.equal(result.ok, true)
  assert.equal(result.spec.title, PROJECT_BOARD_TITLE)
  assert.deepEqual(result.spec, spec)
  assert.equal(fetched, 0)
  assert.equal(previews.length, 10, '标题 1 次 + 9 张图表各 1 次渐进预览')
  assert.equal(previews[0].title, PROJECT_BOARD_TITLE)
  assert.equal(previews[0].spec, undefined, '首帧只给标题，让点阵球先出')
  assert.equal(previews[9].spec.nodes.filter(n => n.component === 'ChartBlock').length, 9)
  assert.deepEqual(
    previews.slice(1).map(p => p.spec.nodes.filter(n => n.component === 'ChartBlock').length),
    [1, 2, 3, 4, 5, 6, 7, 8, 9],
  )
})
