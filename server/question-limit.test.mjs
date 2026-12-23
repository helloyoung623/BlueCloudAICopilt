import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createQuestionLimiter,
  checkQuestionLimit,
  QUESTION_LIMITS,
  HOUR_MS,
  DAY_MS,
} from './question-limit.mjs'

test('QUESTION_LIMITS: 演示 20/小时、200/天；非演示 30/小时、300/天', () => {
  assert.deepEqual(QUESTION_LIMITS.demo, { hour: 20, day: 200 })
  assert.deepEqual(QUESTION_LIMITS.real, { hour: 30, day: 300 })
})

test('hitHourLimit: 演示模式 1 小时内第 21 次被拒，给出等待秒数，窗口滑过后恢复', () => {
  let t = 1_000_000
  const limiter = createQuestionLimiter({ now: () => t })
  for (let i = 0; i < 20; i += 1) {
    assert.equal(limiter.check({ ip: '1.1.1.1', demo: true }).ok, true)
  }
  const blocked = limiter.check({ ip: '1.1.1.1', demo: true })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.reason, 'hour')
  assert.equal(blocked.retryAfterSec, 3600)
  assert.match(blocked.error, /1 小时最多 20 次/)
  assert.match(blocked.error, /60 分钟/)

  t += HOUR_MS
  assert.equal(limiter.check({ ip: '1.1.1.1', demo: true }).ok, true)
})

test('hitHourLimit: 非演示模式 1 小时内第 31 次被拒', () => {
  let t = 1_000_000
  const limiter = createQuestionLimiter({ now: () => t })
  for (let i = 0; i < 30; i += 1) {
    assert.equal(limiter.check({ ip: '2.2.2.2', demo: false }).ok, true)
  }
  const blocked = limiter.check({ ip: '2.2.2.2', demo: false })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.reason, 'hour')
  assert.match(blocked.error, /1 小时最多 30 次/)
})

test('hitDayLimit: 24 小时内第 201 次（演示）/ 第 301 次（非演示）被拒', () => {
  let t = 1_000_000
  const limiter = createQuestionLimiter({ now: () => t })
  // 每 4 分钟一次：任意 1 小时内最多 15 次，不会触发小时上限，但 24 小时内会累计超过日上限
  for (let i = 0; i < 200; i += 1) {
    assert.equal(limiter.check({ ip: '3.3.3.3', demo: true }).ok, true)
    t += 4 * 60_000
  }
  const demoBlocked = limiter.check({ ip: '3.3.3.3', demo: true })
  assert.equal(demoBlocked.ok, false)
  assert.equal(demoBlocked.reason, 'day')
  assert.match(demoBlocked.error, /24 小时最多 200 次/)

  for (let i = 0; i < 300; i += 1) {
    assert.equal(limiter.check({ ip: '4.4.4.4', demo: false }).ok, true)
    t += 2 * 60_000
  }
  const realBlocked = limiter.check({ ip: '4.4.4.4', demo: false })
  assert.equal(realBlocked.ok, false)
  assert.equal(realBlocked.reason, 'day')
  assert.match(realBlocked.error, /24 小时最多 300 次/)

  // 24 小时滑过后恢复
  t += DAY_MS
  assert.equal(limiter.check({ ip: '4.4.4.4', demo: false }).ok, true)
})

test('按 IP 与模式隔离：不同 IP、演示与非演示互不影响', () => {
  const limiter = createQuestionLimiter({ now: () => 1_000_000 })
  for (let i = 0; i < 20; i += 1) limiter.check({ ip: '5.5.5.5', demo: true })
  assert.equal(limiter.check({ ip: '5.5.5.5', demo: true }).ok, false)
  assert.equal(limiter.check({ ip: '6.6.6.6', demo: true }).ok, true, '其他 IP 不受影响')
  assert.equal(limiter.check({ ip: '5.5.5.5', demo: false }).ok, true, '非演示配额独立')
})

test('checkQuestionLimit: 从请求头取访问 IP，同一 IP 超限', () => {
  const limiter = createQuestionLimiter({ limits: { demo: { hour: 1, day: 2 }, real: { hour: 1, day: 2 } } })
  const req = { headers: { 'x-vercel-forwarded-for': '7.7.7.7' } }
  assert.equal(limiter.check({ ip: '7.7.7.7', demo: true }).ok, true)
  assert.equal(limiter.check({ ip: '7.7.7.7', demo: true }).ok, false)
  assert.equal(limiter.check({ ip: '8.8.8.8', demo: true }).ok, true)
  // 直接导出的默认限流器使用 getClientIp
  assert.equal(checkQuestionLimit(req, true).ok, true)
})
