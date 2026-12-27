// Ephemeral, read-only goal evidence. This is deliberately not a planner,
// authorization mechanism, retry scheduler, or persistence contract.
// The caller must supply targets from a trusted current-user deterministic
// parser and events from the same server-side execution, never model/client
// JSON or conversation history. Domain matching and result proof belong to
// that parser / the existing delivery-evidence verifier, not to this ledger.
import { validToolArgs } from './tools.mjs'

const READ_TOOLS = new Set(['calculate', 'get_weather', 'get_current_time', 'stock_quote', 'web_search', 'read_url'])
const TERMINAL_EVENTS = new Set(['run.end', 'run.error', 'cancelled', 'close'])
const validId = value => (typeof value === 'string' && Boolean(value.trim())) || Number.isSafeInteger(value)
const hasObject = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const base = target => ({ id: target.id, goal: target.goal, name: target.name, status: 'unknown' })

function readPairs(events, scope) {
  const pairs = new Map()
  let terminal = false
  for (const [index,event] of events.entries()) {
    if (event?.scope !== scope || terminal) continue
    if (TERMINAL_EVENTS.has(event.type)) { terminal = true; continue }
    if (event.type !== 'tool.call' && event.type !== 'tool.result') continue
    const data = event.data
    // A mixed execution is not eligible for this read-only projection, even
    // if all of the requested read targets happened to finish successfully.
    if (!READ_TOOLS.has(data?.name)) return null
    if (typeof data.callId !== 'string' || !data.callId.trim()) continue
    const pair = pairs.get(data.callId) ?? { id: data.callId, calls: [], results: [] }
    pair[event.type === 'tool.call' ? 'calls' : 'results'].push({index,data})
    pairs.set(data.callId,pair)
  }
  return [...pairs.values()]
}

/**
 * Project explicit targets onto actual read receipts, with per-object proof.
 * `matches(target, args, dependencies)` must be the existing trusted exact
 * domain argument matcher; `prove(target, receipt, dependencies)` returns
 * { output: same-object verified result } or null. A grouped read may prove
 * multiple objects only when the verifier separately projects each object.
 * `dependencies` contains already-verified, strictly earlier read receipts.
 * No target/receipt supplied in an untrusted HTTP request is eligible here.
 */
export function projectReadGoalLedger({scope, targets, events, matches, prove}) {
  // Do not crop, guess a dependency, or silently count an unknown tool as read.
  const safeTargets = Array.isArray(targets) && targets.every(hasObject) ? targets : []
  const unsupported = reason => ({ supported: false, goals: safeTargets.map(target=>({...base(target),reason})), reason })
  if (typeof scope !== 'string' || !scope.trim() || !Array.isArray(targets) || !targets.length || targets.length > 12
      || targets !== safeTargets || !Array.isArray(events) || typeof matches !== 'function' || typeof prove !== 'function'
      || targets.some(target=>!validId(target.id) || (target.name != null && !READ_TOOLS.has(target.name)))
      || new Set(targets.map(target=>String(target.id))).size !== targets.length) return unsupported('unsupported-input')
  const pairs = readPairs(events,scope)
  if (!pairs) return unsupported('mixed-execution')
  const goals = []
  const known = new Map()
  for (const target of targets) {
    const initial = base(target)
    let result
    if (!target.name) result = {...initial,reason:'unrecognized-target'}
    else if (target.blocked || (target.dependsOn !== undefined && !Array.isArray(target.dependsOn))) {
      result = {...initial,status:'blocked',reason:'unresolved-dependency'}
    } else {
      const dependencyIds = target.dependsOn ?? []
      const dependencies = dependencyIds.map(id => known.get(id))
      if (new Set(dependencyIds).size !== dependencyIds.length || dependencies.some(dep=>dep?.status !== 'done')) {
        result = {...initial,status:'blocked',reason:'unresolved-dependency'}
      } else {
        const evidence = dependencies.map(dep=>dep.evidence)
        let uncertain = false
        let failed = false
        const candidates = []
        for (const pair of pairs) {
          // A result without an actual matching call cannot identify the object.
          // Treat it as uncertainty for this tool, never as another object's proof.
          if (!pair.calls.length) {
            if (pair.results.some(record=>record.data.name===target.name)) uncertain = true
            continue
          }
          for (const call of pair.calls) {
            const args = call.data.args
            if (call.data.name !== target.name || !validToolArgs(target.name,args)) continue
            let matchesTarget
            try { matchesTarget = matches(target,args,evidence) === true } catch { uncertain = true; continue }
            if (!matchesTarget) continue
            const completion = pair.results[0]
            if (pair.calls.length !== 1 || pair.results.length !== 1 || completion.data.name !== target.name
                || completion.index <= call.index || evidence.some(dep=>dep.resultIndex >= call.index)) {
              uncertain = true; continue
            }
            if (completion.data.ok === false) { failed = true; continue }
            if (completion.data.ok !== true) { uncertain = true; continue }
            const receipt = { callId:pair.id, name:target.name, args, output:completion.data.output,
              callIndex:call.index, resultIndex:completion.index }
            let verified
            try { verified = prove(target,receipt,evidence) } catch { uncertain = true; continue }
            if (!hasObject(verified) || !Object.hasOwn(verified,'output') || verified.output == null) { uncertain = true; continue }
            // Keep only the separately verified projection, not unrelated rows
            // in the same tool's output. The receipt stays in memory this turn.
            candidates.push({...receipt, output:verified.output})
          }
        }
        candidates.sort((a,b)=>a.resultIndex-b.resultIndex || a.callIndex-b.callIndex)
        result = candidates.length ? {...initial,status:'done',evidence:candidates[0]}
          : {...initial,status:uncertain?'unknown':'missing',reason:uncertain?'unverified-receipt':failed?'read-failed':'no-matching-receipt'}
      }
    }
    goals.push(result)
    known.set(target.id,result)
  }
  return { supported:true,goals }
}
