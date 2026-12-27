import test from 'node:test'
import assert from 'node:assert/strict'
import { meetingTimeAnswer } from './meeting-time.mjs'

const now = '2026-07-14T19:45:39.800Z'

test('多地对时使用同一次工具时间，保留当地日期和非整小时偏移', () => {
  const question = '现在北京、伦敦和纽约分别几点'
  assert.deepEqual(meetingTimeAnswer(question, null), { timezone: 'Asia/Shanghai' })
  assert.deepEqual(meetingTimeAnswer(question, now), {
    text: '北京 2026-07-15 03:45（UTC+08:00）\n伦敦 2026-07-14 20:45（UTC+01:00）\n纽约 2026-07-14 15:45（UTC-04:00）',
  })
  assert.match(meetingTimeAnswer('请问伦敦和新德里现在分别是几点？', now).text, /新德里 2026-07-15 01:15（UTC\+05:30）/)
})

test('明天和今天按来源城市确定，跨日换算不受本机时区影响', () => {
  const question = '北京时间明天上午9点，伦敦和纽约分别是几点？'
  assert.deepEqual(meetingTimeAnswer(question, now), {
    text: '北京 2026-07-16 09:00（UTC+08:00）\n伦敦 2026-07-16 02:00（UTC+01:00）\n纽约 2026-07-15 21:00（UTC-04:00）',
  })
  const reverse = '今天纽约时间晚上九点半，对应北京几点？'
  assert.deepEqual(meetingTimeAnswer(reverse, null), { timezone: 'America/New_York' })
  assert.match(meetingTimeAnswer(reverse, now).text, /纽约 2026-07-14 21:30.*\n北京 2026-07-15 09:30/)
})

test('明确日期支持不同语序，按目标日期而非当前日期选择夏令时', () => {
  const summer = '北京时间2026年7月15日 15:30 对应东京、纽约几点'
  assert.match(meetingTimeAnswer(summer, now).text, /东京 2026-07-15 16:30.*\n纽约 2026-07-15 03:30/)
  const after = '2026-07-15 15:30 北京时间，伦敦时间是几点'
  assert.deepEqual(meetingTimeAnswer(after, null), { timezone: 'Asia/Shanghai' })
  assert.match(meetingTimeAnswer(after, now).text, /伦敦 2026-07-15 08:30（UTC\+01:00）/)
  const winter = '2026-01-15 15：30 北京时间，伦敦和纽约各是几点？'
  assert.match(meetingTimeAnswer(winter, now).text, /伦敦 2026-01-15 07:30（UTC\+00:00）\n纽约 2026-01-15 02:30（UTC-05:00）/)
})

test('来源时钟跳过或重复时明确提示，目标时钟回拨时显示具体偏移', () => {
  for (const [date, pattern] of [['2026-03-08 02:30', /不存在/], ['2026-11-01 01:30', /两次/]]) {
    const result = meetingTimeAnswer(`纽约时间${date}，北京几点`, now)
    assert.equal(result.incomplete, true)
    assert.match(result.text, pattern)
    assert.doesNotMatch(result.text, /北京/)
  }
  for (const [hour, offset] of [['05', '-04:00'], ['06', '-05:00']]) {
    const result = meetingTimeAnswer(`UTC 2026-11-01 ${hour}:30 对应纽约几点`, now)
    assert.ok(result.text.includes(`纽约 2026-11-01 01:30（UTC${offset}）`))
  }
})

test('非法日期、含混时刻或缺失工具时间都不生成换算值', () => {
  for (const local of ['2026年2月29日 09:00', '今天25:00', '明天14:60', '明天晚上12点', '明天上午15点']) {
    assert.equal(meetingTimeAnswer(`北京时间${local}，东京几点`, now).incomplete, true, local)
  }
  assert.match(meetingTimeAnswer('北京时间2024年2月29日中午十二点，东京几点', now).text, /东京 2024-02-29 13:00/)
  assert.equal(meetingTimeAnswer('现在北京和伦敦几点', 'bad time').incomplete, true)
})

test('只处理完整的多城市时间问题，其他意图和未知城市整句回退', () => {
  for (const question of [
    '北京时间几点', '现在纽约几点？', '北京和北京现在几点', '北京时间明天9点，火星和纽约分别几点？',
    '安排北京时间明天9点的会议，纽约几点？', '别查北京时间明天9点，纽约几点？',
    '北京时间明天9点，纽约几点？加到日历', '北京时间明天9点提醒我伦敦几点',
    '帮我写成文档，北京时间明天9点，纽约几点？', '翻译“现在北京、伦敦和纽约分别几点”',
    '现在北京和伦敦分别几点？并发邮件', '北京时间2026-07-151:30伦敦几点？',
    '明天9点纽约和伦敦分别几点', '北京时间9点，伦敦几点', '今天是几号？', null, '',
  ]) {
    assert.equal(meetingTimeAnswer(question, null), null, question)
    assert.equal(meetingTimeAnswer(question, now), null, question)
  }
})

test('没有明确AM/PM的裸小时不猜，明确24小时制和来源日才换算', async () => {
  const { meetingTimeClarification } = await import('./meeting-time.mjs')
  for (const q of ['北京时间今天9点，里斯本几点？','北京时间今天9:00，里斯本几点']) {
    const result=meetingTimeAnswer(q,now)
    assert.equal(result.incomplete,true)
    assert.match(result.text,/上午\/下午|24 小时制/)
    assert.doesNotMatch(result.text,/里斯本 20/)
  }
  assert.match(meetingTimeAnswer('北京时间2026-12-27 20:00，里斯本几点',now).text,/里斯本 2026-12-27 12:00（UTC\+00:00）/)
  assert.match(meetingTimeAnswer('北京时间2026-07-15 09:00，里斯本几点',now).text,/里斯本 2026-07-15 02:00（UTC\+01:00）/)
  assert.equal(meetingTimeClarification('北京时间9点，伦敦几点').incomplete,true)
  assert.equal(meetingTimeClarification('请把北京时间9点的会议自动发送邮件'),null)
  assert.equal(meetingTimeClarification('北京和伦敦现在几点'),null)
})

test('来源回拨时仅按明确第几次换算，非重叠时不能凭标签制造第二次', () => {
  const first=meetingTimeAnswer('纽约时间2026-11-01 01:30（第一次）对应北京几点',now)
  const second=meetingTimeAnswer('纽约时间2026-11-01 01:30（第二次）对应北京几点',now)
  assert.match(first.text,/纽约 2026-11-01 01:30（UTC-04:00）\n北京 2026-11-01 13:30/)
  assert.match(second.text,/纽约 2026-11-01 01:30（UTC-05:00）\n北京 2026-11-01 14:30/)
  assert.equal(meetingTimeAnswer('纽约时间2026-11-02 01:30（第二次）对应北京几点',now).incomplete,true)
})

test('无效UTC工具时间不能被Date.parse悄悄修复',()=>{
  assert.equal(meetingTimeAnswer('北京和纽约现在几点','2026-02-30T00:00:00Z').incomplete,true)
  assert.equal(meetingTimeAnswer('北京和纽约现在几点','2026-02-03T00:00:00+00:00').incomplete,true)
  assert.match(meetingTimeAnswer('北京和纽约现在几点','2026-02-03T00:00:00Z').text,/北京 2026-02-03 08:00/)
})
