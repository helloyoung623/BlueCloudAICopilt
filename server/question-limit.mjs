// 提问次数限制：按访问 IP 统计，演示模式与非演示模式各自独立计数。
// 演示模式 1 小时最多 20 次、24 小时最多 200 次；非演示模式 1 小时最多 30 次、24 小时最多 300 次。
// 与 guards.mjs 一样，计数放在当前函数实例内存里：Vercel 多实例之间不共享，
// 是尽力而为的第一道门槛；严格跨实例限流需要外部存储。
import { getClientIp } from './guards.mjs'

export const HOUR_MS = 60 * 60 * 1000
export const DAY_MS = 24 * HOUR_MS

export const QUESTION_LIMITS = {
  demo: { hour: 20, day: 200 },
  real: { hour: 30, day: 300 },
}

function formatWait(seconds) {
  return seconds >= 60 ? `${Math.ceil(seconds / 60)} 分钟` : `${seconds} 秒`
}

/** 创建双滑动窗口（1 小时 + 24 小时）的提问限流器；now 可注入，便于测试。 */
export function createQuestionLimiter({ now = Date.now, limits = QUESTION_LIMITS } = {}) {
  const records = new Map()

  function prune(current) {
    for (const [key, record] of records) {
      const day = (record.day ?? []).filter(stamp => current - stamp < DAY_MS)
      if (!day.length) records.delete(key)
      else record.day = day
    }
  }

  return {
    check({ ip, demo = false } = {}) {
      const current = now()
      const mode = demo ? 'demo' : 'real'
      const limit = limits[mode]
      const key = `${mode}:${ip || 'unknown'}`
      const record = records.get(key) ?? { hour: [], day: [] }
      record.hour = (record.hour ?? []).filter(stamp => current - stamp < HOUR_MS)
      record.day = (record.day ?? []).filter(stamp => current - stamp < DAY_MS)

      let blocked = null
      if (record.hour.length >= limit.hour) {
        blocked = { window: 'hour', max: limit.hour, stamp: record.hour[0], windowMs: HOUR_MS }
      } else if (record.day.length >= limit.day) {
        blocked = { window: 'day', max: limit.day, stamp: record.day[0], windowMs: DAY_MS }
      }
      if (blocked) {
        records.set(key, record)
        const retryAfterSec = Math.max(1, Math.ceil((blocked.stamp + blocked.windowMs - current) / 1000))
        const period = blocked.window === 'hour' ? '1 小时' : '24 小时'
        return {
          ok: false,
          reason: blocked.window,
          retryAfterSec,
          error: `提问次数已达上限：${period}最多 ${blocked.max} 次，请 ${formatWait(retryAfterSec)}后再试`,
        }
      }

      record.hour.push(current)
      record.day.push(current)
      records.set(key, record)
      if (records.size > 1000) prune(current)
      return { ok: true }
    },
  }
}

export const questionLimiter = createQuestionLimiter()

/** 供 /api/chat 调用：从请求中取访问 IP，按当前模式（演示 / 非演示）校验提问次数。 */
export function checkQuestionLimit(req, demo = false) {
  const ip = getClientIp(req)
  // 真实 HTTP 请求总有 socket 地址或代理头；只有直接调用 handleChat 的合成测试请求才拿不到 IP，
  // 这类请求不参与限流，避免同进程内大量用例互相吃掉配额。
  if (ip === 'unknown') return { ok: true }
  return questionLimiter.check({ ip, demo })
}
