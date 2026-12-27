// Offline-only aggregation contract. A future server-owned adapter must establish the
// verified opaque request/task/target associations and monotonic task order. Never feed
// user/model-supplied identities or raw event payloads here; no production wiring exists.
const TERMINAL = ['completed', 'partial', 'failed', 'cancelled', 'unsupported']
const WAITING = ['waiting_input', 'waiting_approval', 'waiting_export', 'running']
const STATES = [...TERMINAL, ...WAITING, 'unknown']
const TARGET_STATES = new Set(['completed', 'partial', 'failed', 'unknown'])
const PHASES = ['chat', 'draft', 'report', 'followup', 'clarification', 'workbench_clarification', 'workbench']
const TOKENS = ['prompt_tokens', 'completion_tokens', 'total_tokens']
const COUNTS = ['attempts', 'settled', 'usageComplete', 'usageUnknown', 'unsettled', 'durationMs']
const count = value => Number.isSafeInteger(value) && value >= 0
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 256
const ratio = (numerator, denominator) => ({ numerator, denominator, value: denominator ? numerator / denominator : null })
const sum = (a, b) => a === null || b === null || !count(a + b) ? null : a + b
const blank = () => ({
  ...Object.fromEntries(COUNTS.map(key => [key, 0])),
  tokens: Object.fromEntries(TOKENS.map(key => [key, { knownAttempts: 0, knownSum: null }])),
})
function addCounts(total, row) {
  for (const key of COUNTS) total[key] = sum(total[key], row[key])
  for (const key of TOKENS) {
    const a = total.tokens[key], b = row.tokens[key]
    if (!b.knownAttempts) continue
    a.knownSum = a.knownAttempts === 0 ? b.knownSum : sum(a.knownSum, b.knownSum)
    a.knownAttempts = sum(a.knownAttempts, b.knownAttempts)
  }
}
function readCounts(row) {
  if (!row || !COUNTS.every(key => count(row[key]))) return null
  if (row.settled + row.unsettled !== row.attempts || row.usageComplete + row.usageUnknown !== row.attempts
      || row.usageComplete > row.settled) return null
  const tokens = {}
  for (const key of TOKENS) {
    const t = row.tokens?.[key]
    if (!t || !count(t.knownAttempts) || t.knownAttempts < row.usageComplete || t.knownAttempts > row.settled
        || (t.knownSum !== null && !count(t.knownSum))
        || (!t.knownAttempts && t.knownSum !== null)) return null
    tokens[key] = { knownAttempts: t.knownAttempts, knownSum: t.knownSum }
  }
  return { ...Object.fromEntries(COUNTS.map(key => [key, row[key]])), tokens }
}
// Accept only the existing modelCalls summary contract, validated against per-stage totals.
// A log with no modelCalls is NOT evidence of zero calls: logging may have been disabled.
function readModelCalls(row) {
  if (row.modelCalls === undefined || row.modelCalls === null) {
    return row.modelCallsKnownEmpty === true ? { kind: 'known', counts: blank(), stages: {} } : { kind: 'missing' }
  }
  const raw = row.modelCalls
  const counts = readCounts(raw)
  const stages = {}, total = blank()
  if (!counts || row.modelCallsKnownEmpty === true || !raw.stages || typeof raw.stages !== 'object' || Array.isArray(raw.stages)
      || Object.keys(raw.stages).some(key => !PHASES.includes(key))) return { kind: 'invalid' }
  for (const key of PHASES) {
    if (!Object.hasOwn(raw.stages, key)) continue
    const stage = readCounts(raw.stages[key])
    if (!stage || stage.attempts === 0) return { kind: 'invalid' }
    stages[key] = stage
    addCounts(total, stage)
  }
  if (JSON.stringify(total) !== JSON.stringify(counts)) return { kind: 'invalid' }
  return { kind: 'known', counts, stages }
}
function readOutcome(row) {
  if (row.outcomeVerified !== true) return 'unknown'
  const status = row.outcome?.status
  // Currently the server classifies unfinished queued exports as partial with this reason;
  // it is not a final partial outcome. Future adapters can send explicit waiting_export.
  if (status === 'partial' && row.outcome?.reason === 'export_pending') return 'waiting_export'
  return STATES.includes(status) ? status : 'unknown'
}
// The currently instrumented business routes only. Future or uninstrumented routes
// must not assume absence of model statistics is known zero.
const TRACKED_ROUTES = new Set(['chat', 'resume', 'automation-scheduled'])
const REQUEST_VERSION = 1
export function requestObservation({ route, taskOutcome, modelCalls, trackingComplete = false }) {
  const models = readModelCalls({ modelCalls })
  return {
    version: REQUEST_VERSION, scope: 'request',
    status: readOutcome({ outcomeVerified: true, outcome: taskOutcome }),
    clientPersistence: 'not_observed',
    modelCoverage: models.kind === 'known' ? 'observed'
      : modelCalls == null && trackingComplete && TRACKED_ROUTES.has(route) ? 'known_empty' : 'unknown',
  }
}

// TRUST BOUNDARY: only called with rows obtained from the server-owned observer/sink;
// an object from a client or model cannot establish request authenticity. No DB or log
// reader is installed. The observer's existing random row.id is the request identity.
export function adaptTrustedRequestObservation(row) {
  if (row?.event !== 'agent.run.v1' || typeof row.id !== 'string' || typeof row.taskOutcome?.status !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(row.id ?? '')
      || !row.requestObservation || row.requestObservation.version !== REQUEST_VERSION
      || row.requestObservation.scope !== 'request' || row.requestObservation.clientPersistence !== 'not_observed') return null
  const observation = row.requestObservation
  const expected = requestObservation({
    route: row.route, taskOutcome: row.taskOutcome, modelCalls: row.modelCalls,
    trackingComplete: observation.modelCoverage === 'known_empty',
  })
  if (observation.status !== expected.status || observation.modelCoverage !== expected.modelCoverage) return null
  const models = readModelCalls({ modelCalls: row.modelCalls })
  return {
    requestId: row.id, requestVerified: true, associationVerified: false,
    outcomeVerified: true, outcome: { status: expected.status },
    clientPersistence: 'not_observed',
    ...(expected.modelCoverage === 'known_empty' ? { modelCallsKnownEmpty: true }
      : models.kind === 'known' ? { modelCalls: { ...models.counts, stages: models.stages } }
      : models.kind === 'invalid' ? { modelCalls: {} } : {}),
  }
}

export function aggregateTrustedRequestObservations(rows) {
  // A rejected/unversioned record is explicit rejected input, not a successful request.
  return aggregateTaskQuality(Array.isArray(rows) ? rows.map(adaptTrustedRequestObservation) : [])
}

function readTargets(row) {
  const grouped = new Map()
  for (const target of Array.isArray(row.targets) ? row.targets : []) {
    if (!id(target?.id) || target.attemptVerified !== true) continue
    // Completion/partial/failure need evidence from the trusted adapter, not the model's wording.
    const state = target.outcomeVerified === true && TARGET_STATES.has(target.status) ? target.status : 'unknown'
    if (!grouped.has(target.id)) grouped.set(target.id, state)
    else if (grouped.get(target.id) !== state) grouped.set(target.id, 'unknown')
  }
  return Array.from(grouped, ([key, status]) => ({ key, status })).sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
}
function normalize(row) {
  const linked = row.associationVerified === true && id(row.taskId) && count(row.sequence)
  return {
    task: linked ? row.taskId : null,
    sequence: linked ? row.sequence : null,
    requestOutcome: readOutcome(row),
    clientPersistence: row.clientPersistence === 'not_observed' ? 'not_observed' : 'unknown',
    outcome: linked ? readOutcome(row) : 'unknown',
    targets: linked ? readTargets(row) : [],
    models: readModelCalls(row),
  }
}

// Input rows are one final observation per verified request, with task-local monotonic
// sequence numbers (not wall-clock or array ordering). All IDs are temporary grouping keys;
// the return value contains ONLY aggregate numbers and fixed categories.
export function aggregateTaskQuality(rows) {
  const requests = new Map(), taintedTasks = new Set(), tasks = new Map()
  let rejectedRows = 0, duplicateRows = 0, conflictingRequests = 0, unlinkedRequests = 0
  const input = Array.isArray(rows) ? rows : []
  for (const row of input) {
    if (row?.requestVerified !== true || !id(row.requestId)) { rejectedRows++; continue }
    const entry = normalize(row), signature = JSON.stringify(entry)
    if (!requests.has(row.requestId)) requests.set(row.requestId, new Map())
    const variants = requests.get(row.requestId)
    if (variants.has(signature)) duplicateRows++
    else variants.set(signature, entry)
  }
  const requestStates = Object.fromEntries(STATES.map(state => [state, 0]))
  let clientPersistenceNotObserved = 0
  const model = { requestsWithMetrics: 0, requestsKnownEmpty: 0, requestsWithAttempts: 0, requestsMissingMetrics: 0, requestsInvalidMetrics: 0,
    counts: blank(), stages: {} }
  for (const variants of requests.values()) {
    if (variants.size !== 1) {
      conflictingRequests++
      requestStates.unknown++
      for (const entry of variants.values()) if (entry.task !== null) taintedTasks.add(entry.task)
      continue
    }
    const entry = variants.values().next().value
    requestStates[entry.requestOutcome]++
    if (entry.clientPersistence === 'not_observed') clientPersistenceNotObserved++
    if (entry.models.kind === 'known') {
      model.requestsWithMetrics++
      if (entry.models.counts.attempts === 0) model.requestsKnownEmpty++
      else model.requestsWithAttempts++
      addCounts(model.counts, entry.models.counts)
      for (const [phase, values] of Object.entries(entry.models.stages)) addCounts(model.stages[phase] ??= blank(), values)
    } else if (entry.models.kind === 'missing') model.requestsMissingMetrics++
    else model.requestsInvalidMetrics++
    if (entry.task === null) { unlinkedRequests++; continue }
    if (!tasks.has(entry.task)) tasks.set(entry.task, [])
    tasks.get(entry.task).push(entry)
  }
  for (const task of taintedTasks) if (!tasks.has(task)) tasks.set(task, [])
  const states = Object.fromEntries(STATES.map(state => [state, 0]))
  let ambiguousTasks = 0
  let eligibleTargets = 0, retriedTargets = 0, recoveredTargets = 0
  let eligibleTasks = 0, recoveredTasks = 0
  for (const [task, observations] of tasks) {
    observations.sort((a, b) => a.sequence - b.sequence)
    if (taintedTasks.has(task) || observations.some((item, i) => i > 0 && observations[i-1].sequence === item.sequence)) {
      ambiguousTasks++; states.unknown++; continue
    }
    const current = observations.at(-1)?.outcome ?? 'unknown'
    states[current]++
    const targets = new Map()
    for (const event of observations) for (const target of event.targets) {
      const previous = targets.get(target.key)
      if (previous) { previous.retried = true; previous.status = target.status }
      else if (target.status === 'failed' || target.status === 'partial') targets.set(target.key, { retried: false, status: target.status })
    }
    if (targets.size) {
      eligibleTasks++
      let allRecovered = true
      for (const target of targets.values()) {
        eligibleTargets++
        if (target.retried) retriedTargets++
        if (target.retried && target.status === 'completed') recoveredTargets++
        else allRecovered = false
      }
      if (allRecovered && current === 'completed') recoveredTasks++
    }
  }
  const knownTerminal = TERMINAL.reduce((total, state) => total + states[state], 0)
  const waiting = WAITING.reduce((total, state) => total + states[state], 0)
  const knownRequestTerminal = TERMINAL.reduce((total,state) => total + requestStates[state],0)
  const requestWaiting = WAITING.reduce((total,state) => total + requestStates[state],0)
  return {
    input: { rows: input.length, uniqueRequests: requests.size, rejectedRows, duplicateRows, conflictingRequests, unlinkedRequests, ambiguousTasks },
    requestQuality: { requests: requests.size, states: requestStates, knownTerminal: knownRequestTerminal,
      waiting: requestWaiting, unknown: requestStates.unknown, clientPersistenceNotObserved,
      clientPersistenceUnknown: requests.size - clientPersistenceNotObserved,
      completionRate: ratio(requestStates.completed, knownRequestTerminal) },
    quality: { logicalTasks: tasks.size, states, knownTerminal, waiting, unknown: states.unknown,
      completionRate: ratio(states.completed, knownTerminal) },
    recovery: {
      targetRedoRate: ratio(retriedTargets, eligibleTargets),
      targetRecoveryRate: ratio(recoveredTargets, eligibleTargets),
      taskRecoveryRate: ratio(recoveredTasks, eligibleTasks),
    },
    model: { ...model, requestsConflicting: conflictingRequests, requestMetricCoverage: ratio(model.requestsWithMetrics, requests.size) },
  }
}
