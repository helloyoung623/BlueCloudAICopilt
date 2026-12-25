import test from 'node:test'
import assert from 'node:assert/strict'
import { stripExtraDate, verifyAnswer } from './verify.mjs'

test('逐项核对动作，不允许用工作台成功记录证明发送或自动化成功', () => {
  const toolLog = [{ name: 'create_workbench', ok: true, output: { created: true } }]
  for (const answerHtml of ['已创建工作台，已发送邮件给销售团队。', '已创建工作台，已创建定时任务。', '已删除测试笔记。', '我已阅读网页内容。']) {
    assert.equal(verifyAnswer({ answerHtml, toolLog }).ok, false)
  }
  assert.equal(verifyAnswer({ answerHtml: '已创建销售工作台。', toolLog }).ok, true)
  assert.equal(verifyAnswer({ answerHtml: '我可以准备发送邮件的草稿。', toolLog: [] }).ok, true)
})

test('材料整理去掉额外的日期抬头，保留原文日期和明确要求', () => {
  const answer = '<p>当前日期：2023-04-18</p><p>周五交付</p>'
  assert.equal(stripExtraDate(answer, '整理记录'), '<p>周五交付</p>')
  assert.equal(stripExtraDate(answer, '请注明当前日期'), answer)
  assert.equal(stripExtraDate(answer, '整理2023年4月的记录'), answer)
})
