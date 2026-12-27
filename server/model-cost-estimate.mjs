// PURE / OFFLINE ONLY. This is a token-charge estimate under an explicit supplied
// tariff, not a provider invoice. No default prices, secret, network, DB or log access.
// Caller must already know the trusted actual config/usage and transport coverage;
// never accept client/LLM-asserted pricing or final-usage claims as evidence.
const CURRENCIES = new Set(['CNY', 'USD', 'EUR'])
const CACHE_MODES = new Set(['uniform', 'openai_cached', 'deepseek_cached'])
const BOOK_KEYS = new Set(['version','currency','tariffs'])
const TARIFF_KEYS = new Set(['baseUrl','model','effectiveFromMs','effectiveUntilMs','inputMode','tokenBillingOnly',
  'outputBilling','uncachedInputPerMillion','cachedInputPerMillion','outputPerMillion'])
const exactKeys = (value, allowed) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => allowed.has(key))
const count = value => Number.isSafeInteger(value) && value >= 0
const own = (value, key) => value !== null && typeof value === 'object' && Object.hasOwn(value, key)
const MILLION = 1_000_000n
const COST_SCALE = 1_000_000_000_000n // price microcurrency / 1M tokens => 10^-12 currency
function price(value) {
  // Exact decimal strings only; no rounding, exponent, signs or implicit defaults.
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,8})(?:\.\d{1,6})?$/.test(value)) return null
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole) * MILLION + BigInt(fraction.padEnd(6, '0'))
}
function decimal(value) {
  const remainder = String(value % COST_SCALE).padStart(12, '0').replace(/0+$/, '')
  return String(value / COST_SCALE) + (remainder ? '.' + remainder : '')
}
function endpoint(value) {
  if (typeof value !== 'string' || !value.length || value.length > 512 || value.trim() !== value) return false
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash
  } catch { return false }
}
function modelName(value) { return typeof value === 'string' && value.length > 0 && value.length <= 256 }
function tariff(row) {
  if (!exactKeys(row,TARIFF_KEYS) || !endpoint(row.baseUrl) || !modelName(row.model)
      || !count(row.effectiveFromMs) || !count(row.effectiveUntilMs) || row.effectiveFromMs >= row.effectiveUntilMs
      || !CACHE_MODES.has(row.inputMode) || row.tokenBillingOnly !== true
      || row.outputBilling !== 'completion_tokens_all') return null
  const uncached = price(row.uncachedInputPerMillion)
  const output = price(row.outputPerMillion)
  const cached = row.inputMode === 'uniform' ? uncached : price(row.cachedInputPerMillion)
  if (uncached === null || output === null || cached === null
      || (row.inputMode === 'uniform' && own(row, 'cachedInputPerMillion'))) return null
  return { baseUrl:row.baseUrl, model:row.model, effectiveFromMs:row.effectiveFromMs, effectiveUntilMs:row.effectiveUntilMs,
    inputMode:row.inputMode, uncached, cached, output }
}
function priceBook(config) {
  if (config === undefined || config === null) return { status:'missing', currency:null, tariffs:[] }
  if (!exactKeys(config,BOOK_KEYS) || config.version !== 1 || !CURRENCIES.has(config.currency) || !Array.isArray(config.tariffs)
      || !config.tariffs.length || config.tariffs.length > 100) return { status:'invalid', currency:null, tariffs:[] }
  const tariffs = Array.from(config.tariffs, tariff)
  if (tariffs.some(row => !row)) return { status:'invalid', currency:null, tariffs:[] }
  // Overlapping exact model+endpoint rates make the tariff book ambiguous.
  if (tariffs.some((a, i) => tariffs.slice(i+1).some(b => a.baseUrl === b.baseUrl && a.model === b.model
      && a.effectiveFromMs < b.effectiveUntilMs && b.effectiveFromMs < a.effectiveUntilMs))) {
    return { status:'invalid', currency:null, tariffs:[] }
  }
  return { status:'configured', currency:config.currency, tariffs }
}
function cacheBreakdown(usage, mode) {
  const prompt = usage.prompt_tokens
  if (mode === 'uniform') return { uncached:prompt, cached:0 } // explicitly same input price regardless of cache
  const openai = usage.prompt_tokens_details?.cached_tokens
  const hit = usage.prompt_cache_hit_tokens
  const miss = usage.prompt_cache_miss_tokens
  let cached
  if (mode === 'openai_cached') {
    if (!count(openai) || openai > prompt) return null
    cached = openai
  } else {
    if (!count(hit) || !count(miss) || BigInt(hit)+BigInt(miss) !== BigInt(prompt)) return null
    cached = hit
  }
  // If the provider supplies BOTH representations, they must agree.
  if (own(usage.prompt_tokens_details, 'cached_tokens') && (!count(openai) || openai !== cached)) return null
  if (own(usage, 'prompt_cache_hit_tokens') || own(usage, 'prompt_cache_miss_tokens')) {
    if (!count(hit) || !count(miss) || hit !== cached || BigInt(hit)+BigInt(miss) !== BigInt(prompt)) return null
  }
  return { uncached:prompt-cached, cached }
}
function amount(attempt, book) {
  if (attempt?.settled !== true) return { unknown:'unsettled' }
  if (book.status !== 'configured') return { unknown:'configuration' }
  if (!count(attempt.startedAtMs) || !count(attempt.endedAtMs) || attempt.endedAtMs < attempt.startedAtMs) return { unknown:'price' }
  const selected = book.tariffs.find(row => row.baseUrl === attempt.baseUrl && row.model === attempt.model
    && attempt.startedAtMs >= row.effectiveFromMs && attempt.endedAtMs < row.effectiveUntilMs)
  if (!selected) return { unknown:'price' }
  const u = attempt.usage
  if (attempt.finalUsageObserved !== true || !u || !count(u.prompt_tokens) || !count(u.completion_tokens)
      || !count(u.total_tokens) || BigInt(u.prompt_tokens)+BigInt(u.completion_tokens) !== BigInt(u.total_tokens)) return { unknown:'usage' }
  // V1 has no separate modality rates. Known nonzero modality-specific counters
  // are not priced using text-token rates even if an operator supplies a tariff.
  for (const detail of [u, u.prompt_tokens_details, u.completion_tokens_details]) {
    for (const key of ['audio_tokens','image_tokens','input_audio_tokens','output_audio_tokens']) {
      if (own(detail,key) && detail[key] !== 0) return { unknown:'usage' }
    }
  }
  const reasoning = u.completion_tokens_details?.reasoning_tokens
  if (own(u.completion_tokens_details, 'reasoning_tokens') && (!count(reasoning) || reasoning > u.completion_tokens)) return { unknown:'usage' }
  const input = cacheBreakdown(u, selected.inputMode)
  if (!input) return { unknown:'usage' }
  const value = BigInt(input.uncached)*selected.uncached + BigInt(input.cached)*selected.cached + BigInt(u.completion_tokens)*selected.output
  // A returned final usage snapshot estimates that response only. More than one
  // transport attempt (or unknown count) may have incurred unobserved charges.
  // Even failed/aborted extra requests cannot be assumed free.
  return attempt.transportAttempts === 1 ? { value } : { value, unknown:'transport' }
}

// attempts is one final record per observed model-configuration attempt; its
// identity/deduplication and coverage must be established by a future trusted
// adapter, not inferred by this pure function. Repeated SSE snapshots are NOT
// separate attempts. No real provider adapter or pricing source is installed.
export function estimateModelRequestCost({ config, attempts, requestCoverageComplete = false } = {}) {
  const book = priceBook(config)
  const list = Array.isArray(attempts) ? attempts : []
  const covered = Array.isArray(attempts) && requestCoverageComplete === true
  const unknownReasons = { configuration:0, price:0, usage:0, unsettled:0, transport:0 }
  let subtotal = 0n, known = 0, complete = 0
  for (const attempt of list) {
    const result = amount(attempt, book)
    if (result.value !== undefined) { subtotal += result.value; known++ }
    if (result.unknown) unknownReasons[result.unknown]++
    else complete++
  }
  const completeTotal = book.status === 'configured' && covered && complete === list.length
  return {
    configuration:book.status, currency:book.currency,
    coverageComplete:covered, observedAttempts:list.length,
    attemptsWithEstimatedUsage:known, fullyEstimatedAttempts:complete,
    unknownAttempts:list.length-complete, unknownReasons,
    estimatedKnownSubtotal: known > 0 || completeTotal ? decimal(subtotal) : null,
    estimatedTotal:completeTotal ? decimal(subtotal) : null,
  }
}
