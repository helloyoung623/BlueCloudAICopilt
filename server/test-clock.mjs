import { after, afterEach } from 'node:test'

/** Run timeout tests on a virtual clock, with short waits between timer callbacks. */
export function installAcceleratedClock(scale = 0.1) {
  if (!Number.isFinite(scale) || scale <= 0 || scale > 1) throw new Error('scale must be in (0, 1]')

  const realNow = Date.now
  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  const realAbortSignalTimeout = AbortSignal.timeout
  const pending = new Set()
  let virtualNow = realNow()
  let driver
  let scheduled

  // Use one native timer so callbacks still run in virtual deadline order when the loop stalls.
  function armNextTimer() {
    let next
    let hasRef = false
    for (const timer of pending) {
      if (!next || timer.dueAt < next.dueAt) next = timer
      hasRef ||= timer.hasRef()
    }
    if (next !== scheduled) {
      realClearTimeout(driver)
      scheduled = next
      driver = next ? realSetTimeout(() => {
        driver = scheduled = undefined
        pending.delete(next)
        virtualNow = next.dueAt
        try {
          next.run()
        } finally {
          armNextTimer()
        }
      }, Math.max(1, Math.ceil((next.dueAt - virtualNow) * scale))) : undefined
    }
    if (hasRef) driver?.ref()
    else driver?.unref()
  }

  Date.now = () => virtualNow
  globalThis.setTimeout = (callback, delay = 0, ...args) => {
    let ref = true
    const timer = {
      dueAt: virtualNow + Math.max(1, Math.trunc(Number(delay)) || 1),
      run: () => callback.apply(timer, args),
      hasRef: () => ref,
      ref() { ref = true; armNextTimer(); return timer },
      unref() { ref = false; armNextTimer(); return timer },
    }
    pending.add(timer)
    armNextTimer()
    return timer
  }
  globalThis.clearTimeout = timer => {
    if (pending.delete(timer)) armNextTimer()
    else realClearTimeout(timer)
  }
  AbortSignal.timeout = milliseconds => {
    const controller = new AbortController()
    globalThis.setTimeout(() => {
      controller.abort(new DOMException('The operation was aborted due to timeout.', 'TimeoutError'))
    }, milliseconds).unref()
    return controller.signal
  }

  // Unref'ed abort signals can outlive their request. Clear them between test cases.
  afterEach(() => {
    pending.clear()
    armNextTimer()
  })
  after(() => {
    Date.now = realNow
    globalThis.setTimeout = realSetTimeout
    globalThis.clearTimeout = realClearTimeout
    AbortSignal.timeout = realAbortSignalTimeout
  })
}
