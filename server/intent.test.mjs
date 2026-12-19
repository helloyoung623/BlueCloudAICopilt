import test from 'node:test'
import assert from 'node:assert/strict'
import { detectIntent, continuesAutomationCreation } from './intent.mjs'

const mode = text => detectIntent(text).mode

test('工作台：名词 + 动作词才触发', () => {
  for (const text of [
    '帮我生成一个项目管理工作台',
    '帮我搭建一个销售数据看板',
    '我想要一个盯项目进度的看板',
    '做一版监控面板',
    'build a dashboard for sales',
    'Build me a dashboard',
  ]) {
    assert.equal(mode(text), 'workbench', text)
  }
})

test('工作台：纯名词提问 / 评价不进流程', () => {
  for (const text of [
    '工作台是什么',
    '如何设计一个工作台',
    '这个看板做得不错',
    '看板方法在敏捷里怎么用',
    'dashboard 是什么意思',
    '',
  ]) {
    assert.notEqual(mode(text), 'workbench', text)
  }
})

test('PPT：动词 + 名词才触发，问排版不触发', () => {
  for (const text of ['帮我做一份 PPT', '生成一份演示文稿', '整理成幻灯片发我', '写个汇报材料']) {
    assert.equal(mode(text), 'ppt', text)
  }
  for (const text of ['PPT 怎么排版好看', 'PPT 怎么制作', '如何做一份 PPT', '推荐几个 PPT 模板', '为什么是演示数据啊？', '演示模式是什么']) {
    assert.notEqual(mode(text), 'ppt', text)
  }
})

test('自动化：明确说法或「频率 + 动作」', () => {
  for (const text of [
    '每天早上九点提醒我喝水',
    '每周一帮我汇总上周的销售数据',
    '每个月 1 号自动生成上月报表',
    '创建一个定时任务',
    '帮我在工作日九点推送待办',
  ]) {
    assert.equal(mode(text), 'automation', text)
  }
  for (const text of ['每天喝多少水合适', '定时任务怎么建', '最近的定期存款利率是多少', '删除审批演示', '删除定时任务', '取消每天发给我的提醒', '自动化任务', '不要创建自动化任务']) {
    assert.notEqual(mode(text), 'automation', text)
  }
})

test('研究：明确调研词，或「时间 + 资讯名词」', () => {
  for (const text of [
    '今天 AI 圈有什么新闻',
    '帮我调研一下国内咖啡市场',
    '最近公司有什么新规发布',
    '看一下本周行业动态',
  ]) {
    assert.equal(mode(text), 'research', text)
  }
  for (const text of ['分析一下这段代码', '最近好累', '今天天气怎么样']) {
    assert.notEqual(mode(text), 'research', text)
  }
})

test('优先级：工作台压过自动化，自动化压过研究', () => {
  assert.equal(mode('帮我做一个每天自动更新的销售看板'), 'workbench')
  assert.equal(mode('每天早上九点提醒我看今天的新闻'), 'automation')
})

test('普通对话兜底', () => {
  for (const text of ['你好', '帮我写一段自我介绍', '解释一下什么是向量数据库']) {
    assert.equal(mode(text), 'chat', text)
  }
})

test('自动化仅继续最近一轮明确创建后的排期补充', () => {
  const messages = [
    { role: 'user', content: '每天帮我汇总销售数据' },
    { role: 'assistant', content: '希望每天几点执行？' },
  ];
  assert.equal(continuesAutomationCreation([...messages, { role: 'user', content: '09:00' }]), true);
  assert.equal(continuesAutomationCreation([...messages, { role: 'user', content: '删除审批演示' }]), false);
  assert.equal(continuesAutomationCreation([
    ...messages,
    { role: 'user', content: '今天天气' },
    { role: 'assistant', content: '今天晴朗。' },
    { role: 'user', content: '09:00' },
  ]), false);
});
