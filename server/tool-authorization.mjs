import {DATA_COMPUTE_NAME,dataTaskExecutionEnabled,dataTaskProductionEnabled} from './data-task-policy.mjs'
import { continuesAutomationCreation, detectIntent, requestsAutomationCreation } from './intent.mjs'
import { riskOf, testToolsEnabled } from './tool-policy.mjs'
import { userUrls } from './web-reader.mjs'
import { forbidsWebResearch, forbidsAllWeb } from './research-task-profile.mjs'

// 模式只取服务端校验过的身份及入口。模型可见的 schema 是候选集，执行还要核对意图和来源。
const scheduledReads = new Set(['get_current_time', 'calculate', 'get_weather', 'web_search', 'read_url', 'stock_quote'])
export function modeAllows(name, input) {
  const risk = riskOf(name)
  if(name===DATA_COMPUTE_NAME)return dataTaskExecutionEnabled()&&(!dataTaskProductionEnabled()||input.dataTaskProduction===true)&&input.dataTaskMode===true&&!input.scheduled&&!input.automationRun&&!input.automationSeed&&!input.demoMode&&!input.operationUnconfirmed&&!input.continuation
  if(input.dataTaskMode===true)return false
  if (risk === 'unclassified' || (input.operationUnconfirmed && risk !== 'read')) return false
  if (input.scheduled) return risk === 'read' && scheduledReads.has(name)
  if (name === 'create_automation' && input.automationRun) return false
  if (risk === 'dangerous') return !input.demoMode && testToolsEnabled()
  return true
}

// 前置保存失败只允许无副作用的问答。报告和工作台有独立执行路径，不能仅依赖工具表。
export function needsSavedOperation({ reportRound, workbenchRound, workbenchNeedsClarify, intentMode, automationSeed, messages, continuation, lastUserText }) {
  // 澄清判定可能直接转入构建，必须在调用判定模型之前拦截。
  return Boolean(reportRound || workbenchRound || workbenchNeedsClarify || intentMode === 'workbench' || automationSeed
    || requestsAutomationCreation(lastUserText) || continuesAutomationCreation(messages, { continuation }))
}

// 两种恢复存储都必须核对原先的模式和账号。owner 来自服务端验签，不能由恢复请求指定。
export function matchesApprovalScope(input, scope, owner) {
  return !input.scheduled && scope !== 'scheduled' && Boolean(input.demoMode) === (scope === 'demo')
    && (input.approvalOwner ?? null) === owner
}

// 每个节点从 checkpoint 和本次服务端能力取交集。闭包只活在本次调用中，不写入图。
export function toolAccess(state, ctx = {}) {
  const { input, flags = {}, toolLog = [], collectedSources = [] } = state
  const names = new Set(Array.isArray(input.activeToolNames) ? input.activeToolNames : [])
  const text = input.lastUserContent ?? ''
  const readOnly = flags.repair || toolLog.some(t => t.name === 'read_url' && t.ok)
  const urls = forbidsAllWeb(text) ? [] : userUrls(text)
  const enabled = name => names.has(name) && (!ctx.toolNames || ctx.toolNames.has(name))
    && modeAllows(name, input) && (!readOnly || riskOf(name) === 'read')
    && (name !== 'web_search' || !forbidsWebResearch(text))
    && (name !== 'load_skill' || ctx.skillToolEnabled === true)
    && (name !== DATA_COMPUTE_NAME || (ctx.dataTaskEnabled===true&&(!input.dataTaskProduction||ctx.dataTaskLeaseVerified===true)&&typeof ctx.runAuthorizedDataTask==='function'))
  const mayCreate = enabled('create_automation') && !flags.automationBlocked
    && (!input.continuation || input.continuation.source === 'automation')
  const automationRequested = mayCreate
    && (Boolean(input.automationSeed) || requestsAutomationCreation(text))
  const automationAllowed = automationRequested || (mayCreate
    && (input.continuation?.source === 'automation' || continuesAutomationCreation(input.messages ?? [])))

  // read_url 是动态能力，不能从模型参数或历史对话授予。调研可读本轮已授权检索得到的来源。
  const canReadSource = url => enabled('web_search') && typeof url === 'string' && Boolean(url)
  const readableUrls = [...urls, ...collectedSources.filter(s => s.kind === 'web' && canReadSource(s.url)).map(s => s.url)]
  function allows(name, args) {
    if (name === 'read_url') return modeAllows(name, input) && !forbidsAllWeb(text)
      && (args ? readableUrls.includes(args.url) : readableUrls.length > 0)
    if (!enabled(name)) return false
    if (name === 'create_automation') return automationAllowed
    if (name === 'create_workbench') return detectIntent(text).mode === 'workbench'
    return true
  }
  // 结构化调用需要保留已有失败回执：禁用的技能、已进入审批后被撤销的工具。
  // 这两类只能进入拒绝路径，executeTool 执行时仍必须通过 allows。
  function accepts(name, args) {
    if (name === 'load_skill' && !input.scheduled && !ctx.skillToolEnabled) return true
    if (riskOf(name) === 'dangerous' && names.has(name) && !input.scheduled && !readOnly
        && (state.pending || (input.demoMode && testToolsEnabled()))) return true
    return allows(name, args)
  }
  return { enabled, allows, accepts, automationRequested, automationAllowed, readableUrls, canReadSource }
}
