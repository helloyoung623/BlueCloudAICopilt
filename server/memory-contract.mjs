// Pure v1 memory contract. No I/O, model call, or database access here.
// authenticatedScope and explicitUserAction must be constructed by a trusted
// adapter AFTER verifying account/project lifetime and actual user confirmation.
// This pure function cannot authenticate caller-supplied JSON or infer intent.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const uuid = value => typeof value === 'string' && UUID.test(value)
const plain = value => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
const keysAre = (value, keys) => plain(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max
const choices = Object.freeze({
  answerLanguage: Object.freeze(['zh-CN', 'en', 'pt-PT']),
  answerLength: Object.freeze(['concise', 'standard', 'detailed']),
  answerFormat: Object.freeze(['paragraphs', 'bullets', 'table']),
  measurementUnits: Object.freeze(['metric', 'imperial']),
  dateFormat: Object.freeze(['YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY']),
})
export const MEMORY_PREFERENCE_KEYS = Object.freeze(Object.keys(choices))
const validKey = key => typeof key === 'string' && Object.hasOwn(choices, key)
const validPreference = (key, value) => validKey(key) && choices[key].includes(value)
// All scope identities are canonical server-issued UUIDs, never user-supplied
// project display ids or chat titles. Demo has an isolated local instance id.
function validScope(scope) {
  if (!plain(scope) || !['account', 'demo'].includes(scope.mode) || !uuid(scope.subjectId)) return false
  if (scope.kind === 'personal') return keysAre(scope, ['mode', 'subjectId', 'kind'])
  return scope.kind === 'project' && keysAre(scope, ['mode', 'subjectId', 'kind', 'projectInstanceId']) && uuid(scope.projectInstanceId)
}
function sameScope(a, b) {
  return validScope(a) && validScope(b) && a.mode === b.mode && a.subjectId === b.subjectId
    && a.kind === b.kind && a.projectInstanceId === b.projectInstanceId
}
// Provisional offline limits. No production entitlement or storage policy.
export const DEFAULT_MEMORY_LIMITS = Object.freeze({ maxRecords: 5, maxIssuedIds: 2048, maxReadRecords: 5, maxReadBytes: 2048 })
function validLimits(limits) {
  return keysAre(limits, Object.keys(DEFAULT_MEMORY_LIMITS))
    && integer(limits.maxRecords, 1, MEMORY_PREFERENCE_KEYS.length)
    && integer(limits.maxIssuedIds, limits.maxRecords, 10000)
    && integer(limits.maxReadRecords, 1, limits.maxRecords)
    && integer(limits.maxReadBytes, 1, 8192)
}
const reply = code => ({ ok: false, code })
const validRevision = n => integer(n, 0, Number.MAX_SAFE_INTEGER - 1)
const validReceipt = source => keysAre(source, ['kind', 'confirmationId']) && source.kind === 'explicit_user' && uuid(source.confirmationId)
function validRecord(record, revision) {
  return keysAre(record, ['id', 'key', 'value', 'source', 'revision'])
    && uuid(record.id) && validPreference(record.key, record.value) && validReceipt(record.source)
    && integer(record.revision, 1, revision)
}
function validState(state, limits) {
  if (!keysAre(state, ['scope', 'enabled', 'revision', 'records', 'retiredIds']) || !validScope(state.scope)
    || typeof state.enabled !== 'boolean' || !validRevision(state.revision)
    || !Array.isArray(state.records) || !Array.isArray(state.retiredIds)
    || state.records.length > limits.maxRecords || state.records.length + state.retiredIds.length > limits.maxIssuedIds
    || !state.records.every(record => validRecord(record, state.revision)) || !state.retiredIds.every(uuid)) return false
  const ids = [...state.records.map(record => record.id), ...state.retiredIds]
  return new Set(ids).size === ids.length && new Set(state.records.map(record => record.key)).size === state.records.length
}
export function createMemoryState(authenticatedScope) {
  if (!validScope(authenticatedScope)) return reply('INVALID_SCOPE')
  return { ok: true, state: { scope: { ...authenticatedScope }, enabled: false, revision: 0, records: [], retiredIds: [] } }
}
// Every mutation requires an explicit independently confirmed user action.
// CAS prevents stale devices/late responses from repeating writes. If the
// receipt was lost, re-read the scope and compare the record; never guess success.
export function changeMemory(state, authenticatedScope, explicitUserAction, limits = DEFAULT_MEMORY_LIMITS) {
  if (!validLimits(limits) || !validState(state, limits)) return reply('INVALID_STATE')
  if (!sameScope(state.scope, authenticatedScope)) return reply('SCOPE_MISMATCH')
  const action = explicitUserAction
  if (!plain(action) || !validReceipt(action.source) || !validRevision(action.expectedRevision)
    || !sameScope(action.scope, authenticatedScope)) return reply('INVALID_ACTION')
  const base = ['scope', 'source', 'expectedRevision', 'type']
  const required = { enable: base, disable: base, remember: [...base, 'id', 'key', 'value'], correct: [...base, 'id', 'value'], forget: [...base, 'id'], clear: base }
  if (typeof action.type !== 'string' || !Object.hasOwn(required, action.type) || !keysAre(action, required[action.type])) return reply('INVALID_ACTION')
  if (action.expectedRevision !== state.revision) return reply('REVISION_CONFLICT')
  if (state.revision >= Number.MAX_SAFE_INTEGER - 2) return reply('REVISION_LIMIT')
  const next = { scope: { ...state.scope }, enabled: state.enabled, revision: state.revision + 1,
    records: state.records.map(record => ({ ...record, source: { ...record.source } })), retiredIds: [...state.retiredIds] }
  const index = next.records.findIndex(record => record.id === action.id)
  switch (action.type) {
    case 'enable': next.enabled = true; break
    case 'disable': next.enabled = false; break
    case 'remember':
      if (!state.enabled) return reply('DISABLED')
      if (!uuid(action.id) || !validPreference(action.key, action.value)) return reply('INVALID_VALUE')
      if (index !== -1 || next.retiredIds.includes(action.id)) return reply('ID_ALREADY_USED')
      if (next.records.some(record => record.key === action.key)) return reply('EXPLICIT_CORRECTION_REQUIRED')
      if (next.records.length >= limits.maxRecords || next.records.length + next.retiredIds.length >= limits.maxIssuedIds) return reply('LIMIT_REACHED')
      next.records.push({ id: action.id, key: action.key, value: action.value, source: { ...action.source }, revision: next.revision })
      break
    case 'correct':
      if (!state.enabled) return reply('DISABLED')
      if (!uuid(action.id) || index === -1) return reply('RECORD_NOT_FOUND')
      if (!validPreference(next.records[index].key, action.value)) return reply('INVALID_VALUE')
      next.records[index] = { ...next.records[index], value: action.value, source: { ...action.source }, revision: next.revision }
      break
    case 'forget':
      if (!uuid(action.id) || index === -1) return reply('RECORD_NOT_FOUND')
      next.retiredIds.push(action.id)
      next.records.splice(index, 1)
      break
    case 'clear':
      next.retiredIds.push(...next.records.map(record => record.id))
      next.records = []
      break
  }
  return { ok: true, state: next }
}
// Read projection: never return raw provenance, ids, account/project scope,
// authority or executable instructions. Caller must classify relevance ONLY
// from the current user request and ensure a tool-free text-only response.
// A project does not automatically inherit a person's unrelated memories.
export function projectMemory(state, authenticatedScope, query, limits = DEFAULT_MEMORY_LIMITS) {
  if (!validLimits(limits) || !validState(state, limits) || !sameScope(state.scope, authenticatedScope)
    || !state.enabled || !keysAre(query, ['purpose', 'requestedKeys', 'currentOverrideKeys']) || query.purpose !== 'text_only'
    || !Array.isArray(query.requestedKeys) || !Array.isArray(query.currentOverrideKeys)
    || query.requestedKeys.length > MEMORY_PREFERENCE_KEYS.length || query.currentOverrideKeys.length > MEMORY_PREFERENCE_KEYS.length
    || !query.requestedKeys.every(validKey) || !query.currentOverrideKeys.every(validKey)) return []
  const selected = []
  for (const key of new Set(query.requestedKeys)) {
    if (query.currentOverrideKeys.includes(key)) continue
    const record = state.records.find(record => record.key === key)
    if (!record) continue
    const candidate = [...selected, { key: record.key, value: record.value }]
    if (candidate.length > limits.maxReadRecords || Buffer.byteLength(JSON.stringify(candidate), 'utf8') > limits.maxReadBytes) break
    selected.push(candidate.at(-1))
  }
  return selected
}

// Explicit settings command grammar. No extraction from conversation history,
// quoted/compound requests, assistant output, documents, or arbitrary free text.
const labels = Object.freeze({
  answerLanguage: ['回答语言', 'answer language'], answerLength: ['回答长度', 'answer length'],
  answerFormat: ['回答格式', 'answer format'], measurementUnits: ['计量单位', 'measurement units'], dateFormat: ['日期格式', 'date format'],
})
const localized = Object.freeze({
  answerLanguage: { 'zh-CN': ['中文', 'chinese'], en: ['英文', '英语', 'english'], 'pt-PT': ['葡萄牙语', 'portuguese'] },
  answerLength: { concise: ['简洁', 'concise'], standard: ['标准', 'standard'], detailed: ['详细', 'detailed'] },
  answerFormat: { paragraphs: ['段落', 'paragraphs'], bullets: ['列表', 'bullets'], table: ['表格', 'table'] },
  measurementUnits: { metric: ['公制', 'metric'], imperial: ['英制', 'imperial'] },
  dateFormat: { 'YYYY-MM-DD': ['yyyy-mm-dd'], 'DD/MM/YYYY': ['dd/mm/yyyy'], 'MM/DD/YYYY': ['mm/dd/yyyy'] },
})
export function parseExplicitMemoryCommand(raw) {
  if (typeof raw !== 'string' || raw.length > 100) return null
  const text = raw.trim().replace(/[。！!]?$/, '').toLowerCase()
  if (['清空记忆','忘记所有记忆','clear memory','forget all memories'].includes(text)) return { type:'clear' }
  for (const [key, names] of Object.entries(labels)) {
    if (names.some(name => [`忘记${name}`,`forget ${name}`].includes(text))) return { type:'forget', key }
    for (const [value, values] of Object.entries(localized[key])) {
      for (const name of names) for (const item of [...values, value.toLowerCase()]) {
        if ([`记住${name}为${item}`,`记住${name}是${item}`,`remember ${name} as ${item}`].includes(text)) return { type:'remember',key,value }
        if ([`更正${name}为${item}`,`将${name}改为${item}`,`correct ${name} to ${item}`].includes(text)) return { type:'correct',key,value }
        if (key === 'answerLength' && [`记住回答要${item}`,`remember answers should be ${item}`].includes(text)) return { type:'remember',key,value }
      }
    }
  }
  return null
}

// API/UI adapter: use the exact current record ID to modify it, never infer a
// target from old history. Caller generates confirmationId and newId securely.
export function applyMemoryCommand(state, scope, { command, expectedRevision, confirmationId, newId } = {}, limits = DEFAULT_MEMORY_LIMITS) {
  if (!validLimits(limits) || !validState(state, limits) || !sameScope(state.scope, scope)) return reply('INVALID_STATE')
  if (!uuid(confirmationId) || !validRevision(expectedRevision)) return reply('INVALID_ACTION')
  if (expectedRevision !== state.revision) return reply('REVISION_CONFLICT')
  const parsed = command === 'enable' || command === 'disable' ? {type:command} : parseExplicitMemoryCommand(command)
  if (!parsed) return reply('UNSUPPORTED_COMMAND')
  const action = { scope, source:{kind:'explicit_user',confirmationId}, expectedRevision, type:parsed.type }
  if (parsed.type === 'remember') Object.assign(action,{id:newId,key:parsed.key,value:parsed.value})
  else if (parsed.type === 'correct' || parsed.type === 'forget') {
    const record = state.records.find(record => record.key === parsed.key)
    if (!record) return reply('RECORD_NOT_FOUND')
    action.id = record.id
    if (parsed.type === 'correct') action.value = parsed.value
  }
  return changeMemory(state,scope,action,limits)
}
export function memorySettingsSnapshot(state, scope, limits=DEFAULT_MEMORY_LIMITS) {
  if (!validLimits(limits) || !validState(state,limits) || !sameScope(state.scope,scope)) return null
  return { enabled:state.enabled, revision:state.revision, entries:state.records.map(({id,key,value})=>({id,key,value})) }
}

// Only opt-in commands for familiar text-only writing/rewriting. Any additional
// condition, unknown verb, attachment, external action or current override falls
// outside this exact grammar and must use the original, memory-free flow.
export function personalMemoryQuery(raw) {
  if(typeof raw!=='string')return null
  const match=/^按我的(偏好|日期格式偏好|计量单位偏好)[，,]?(?:继续|接着)?(?:写|撰写|改写|润色|扩写|缩写|总结|概括|梳理|整理)(?:一下)?(?:这篇|这份|刚才的|上面的|之前的|前面的|上述|以上|本次|当前|前文|上文|原)?(?:内容|文字|文案|文章|草稿|方案|计划|对话|要求|条件|要点|总结|下一段|下一节|下一章|未完成事项|剩余部分)[。！!]?$/u.exec(raw.trim())
  if(!match)return null
  const requestedKeys=match[1]==='日期格式偏好'?['dateFormat']:match[1]==='计量单位偏好'?['measurementUnits']:['answerLanguage','answerLength','answerFormat']
  return {purpose:'text_only',requestedKeys,currentOverrideKeys:[]}
}
