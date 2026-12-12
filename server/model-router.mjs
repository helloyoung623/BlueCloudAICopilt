// 按任务类型给「已解锁的模型」排顺序。只排序，不增不减：
// 哪些模型可用由 resolveChatModels（凭证 + 开关）决定，这里绝不放进新的模型。
const MODEL_IDS = new Set(['zhipu', 'deepseek'])
const CONNECTOR_WORDS = ['然后', '并且', '同时', '再', '另外', '以及', '；']
const STRONG_INTENTS = new Set(['research', 'workbench', 'automation'])

export const MODEL_ROUTE_DEFAULTS = Object.freeze({ fast: 'zhipu', strong: 'deepseek' })
const ROUTE_ENV_KEYS = Object.freeze({ fast: 'MODEL_ROUTE_FAST', strong: 'MODEL_ROUTE_STRONG' })

/** 读路径分档配置；非法值按默认值处理，绝不把未知模型传给 orderModels。 */
export function readModelRouteConfig(env = process.env) {
  const read = (key, fallback) => {
    const raw = String(env?.[key] ?? '').trim().toLowerCase()
    return MODEL_IDS.has(raw) ? raw : fallback
  }
  return {
    fast: read('MODEL_ROUTE_FAST', MODEL_ROUTE_DEFAULTS.fast),
    strong: read('MODEL_ROUTE_STRONG', MODEL_ROUTE_DEFAULTS.strong),
  }
}

/** 给 server/env.mjs 的 --check 用：非法分档配置只提示，不影响启动。 */
export function modelRouteWarnings(env = process.env) {
  const warnings = []
  for (const [tier, key] of Object.entries(ROUTE_ENV_KEYS)) {
    const raw = String(env?.[key] ?? '').trim()
    if (!raw) continue
    if (!MODEL_IDS.has(raw.toLowerCase())) {
      warnings.push(`${key} 只能是 zhipu 或 deepseek，当前值无效，已按 ${MODEL_ROUTE_DEFAULTS[tier]} 处理`)
    }
  }
  return warnings
}

/** 本轮任务偏快还是偏强；reason 是固定文案，供 model.selected 使用，不含用户输入和密钥。 */
export function classifyTask({ intentMode, automationRun = false, hasAutomationSeed = false, userText = '', skillRoute = null } = {}) {
  if (STRONG_INTENTS.has(intentMode)) {
    return { tier: 'strong', reason: `intent:${intentMode}` }
  }
  // 1D：本轮意图命中的 Skill 声明了 model_tier: strong 时，同样按复杂任务处理。
  // 放在意图判定之后，已经由意图命中的场景保持原来的 reason（research / automation 两个技能
  // 本来就命中上面的规则），既有事件的 model.selected 一个字都不变。
  if (skillRoute?.tier === 'strong' && skillRoute.skill) {
    return { tier: 'strong', reason: `skill:${skillRoute.skill}` }
  }
  if (automationRun === true) {
    return { tier: 'strong', reason: 'automation-run' }
  }
  if (hasAutomationSeed) {
    return { tier: 'strong', reason: 'automation-seed' }
  }
  const text = String(userText ?? '')
  // 按 Unicode 码点计数，不是 UTF-16 码元：一个表情（如 😀）在 .length 里占 2，
  // 会把「120 个中文+表情」误判成超过 120 字。展开成数组后一个表情只算一个字。
  const compact = [...text.replace(/\s/g, '')]
  if (compact.length > 120) {
    return { tier: 'strong', reason: 'long-input' }
  }
  const connectorCount = CONNECTOR_WORDS.reduce((sum, word) => sum + text.split(word).length - 1, 0)
  if (connectorCount >= 2) {
    return { tier: 'strong', reason: 'multi-step' }
  }
  return { tier: 'fast', reason: 'default-fast' }
}

/**
 * models 是 resolveChatModels 返回的 [{ model, config }]。
 * 把 tier 对应的模型挪到最前面，其余保持原有相对顺序；目标模型不在列表里时原样返回。
 */
export function orderModels(models, tier, { fast = MODEL_ROUTE_DEFAULTS.fast, strong = MODEL_ROUTE_DEFAULTS.strong } = {}) {
  const list = Array.isArray(models) ? models : []
  const target = tier === 'strong' ? strong : fast
  const index = list.findIndex(item => item?.model === target)
  if (index <= 0) return list.slice()
  return [list[index], ...list.slice(0, index), ...list.slice(index + 1)]
}
