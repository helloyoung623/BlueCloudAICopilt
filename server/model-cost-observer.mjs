// Request-scoped, optional model cost observation. All identity/rate data is local
// to this closed-over scope; only the pure estimator's fixed aggregate can escape.
import { estimateModelRequestCost } from './model-cost-estimate.mjs'

const TRACKED = new Set(['chat','resume','automation-scheduled'])
const FIELDS = ['prompt_tokens','completion_tokens','total_tokens','prompt_cache_hit_tokens','prompt_cache_miss_tokens',
  'audio_tokens','image_tokens','input_audio_tokens','output_audio_tokens']
const DETAILS = ['cached_tokens','reasoning_tokens','audio_tokens','image_tokens','input_audio_tokens','output_audio_tokens']
const valid = value => Number.isSafeInteger(value) && value >= 0
const own = (value,key) => value && typeof value === 'object' && Object.hasOwn(value,key)
function scalars(raw, keys) {
  return Object.fromEntries(keys.filter(key => own(raw,key)).map(key => [key,valid(raw[key]) ? raw[key] : null]))
}
function snapshot(raw) {
  if (!raw || typeof raw !== 'object') return undefined
  const usage = scalars(raw,FIELDS)
  for (const key of ['prompt_tokens_details','completion_tokens_details']) {
    if (own(raw,key)) usage[key] = scalars(raw[key],DETAILS)
  }
  return usage
}

export const emptyCostAttempt = Object.freeze({ jsonUsage(){}, streamFrame(){}, streamMalformed(){}, streamDone(){}, endStream(){}, finish(){} })

export function createModelCostObserver({ enabled, tariffJson, route, now = Date.now }) {
  if (enabled !== true || typeof tariffJson !== 'string' || !tariffJson.length || tariffJson.length > 128*1024) return null
  let config
  try {
    config = JSON.parse(tariffJson)
    if (estimateModelRequestCost({config}).configuration !== 'configured') return null
  } catch { return null } // no config contents or additional diagnostic logs
  const attempts = []
  let closed = false
  const safeNow = () => {
    try { const value=now(); return valid(value) ? value : undefined } catch { return undefined }
  }
  return {
    start(baseUrl, model) {
      if (closed) return emptyCostAttempt
      const entry = { baseUrl, model, startedAtMs:safeNow(), settled:false, finalUsageObserved:false, transportAttempts:0 }
      attempts.push(entry)
      let ended = false, redirected = false, finalCandidate = false, sawDone = false, malformed = false
      const active = () => !closed && !ended
      return {
        transportOptions: {
          onAttempt() {
            if (active()) entry.transportAttempts++
          },
          onResponse(response) {
            if (active() && (response?.redirected !== false || response?.type === 'opaqueredirect')) redirected=true
          },
        },
        jsonUsage(usage) {
          if (!active()) return
          entry.usage=snapshot(usage)
          // Successful complete JSON parse is noted by the caller, even if format validation later fails.
          entry.finalUsageObserved=true
        },
        streamFrame(frame) {
          if (!active()) return
          if (sawDone || frame?.error || !frame || typeof frame !== 'object') malformed=true
          const choices=frame?.choices
          if (own(frame,'usage') && frame.usage != null) {
            entry.usage=snapshot(frame.usage)
            // Final usage frame (empty choices) or usage attached to explicit finish.
            // An ordinary delta with usage is not evidence that billing usage is final.
            finalCandidate=Array.isArray(choices) && (choices.length===0
              || (typeof choices[0]?.finish_reason === 'string' && choices[0].finish_reason.trim().length>0))
          } else finalCandidate=false
        },
        streamMalformed() { if(active()) malformed=true },
        streamDone() { if(active()) { if(sawDone) malformed=true; sawDone=true } },
        endStream() {
          if (active() && sawDone && finalCandidate && !malformed) entry.finalUsageObserved=true
        },
        finish() {
          if (!active()) return
          ended=true
          entry.settled=true
          entry.endedAtMs=safeNow()
          if (redirected) entry.transportAttempts=undefined
        },
      }
    },
    finish() {
      if (closed) return null
      closed=true
      try {
        return estimateModelRequestCost({config,attempts,requestCoverageComplete:TRACKED.has(route)})
      } finally {
        // ALS may outlive an abandoned operation; do not leave identity/tariff or
        // scalar usage attached to a sealed request, even if a callback arrives late.
        for (const entry of attempts) {
          delete entry.baseUrl; delete entry.model; delete entry.usage
        }
        attempts.length=0
        config=null
      }
    },
  }
}
