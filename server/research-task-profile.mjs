// Per-invocation protection (not a promise or maximum for the whole task).
// A task finishes as soon as its evidence is sufficient; the actual deadline,
// tool authorization, failure guards and cancellation remain authoritative.
const ordinary = Object.freeze({
  deep:false, calls:12, steps:12, pages:3, parallel:5, supplementRounds:2,
  sources:12, excerptChars:4000, pageChars:12000, readTimeoutMs:5000,
  reportSections:6, reportPointsPerSection:8, reportPointChars:400, reportMaxTokens:3000,
})
const foregroundDeep = Object.freeze({
  deep:true, calls:64, steps:48, pages:10, parallel:5, supplementRounds:4,
  sources:24, excerptChars:8000, pageChars:18000, readTimeoutMs:8000,
  reportSections:10, reportPointsPerSection:8, reportPointChars:600, reportMaxTokens:6000,
})
// Scheduled calls have a distinct, shorter deadline; don't use 5-minute caps.
const scheduledDeep = Object.freeze({
  deep:true, calls:16, steps:14, pages:4, parallel:5, supplementRounds:3,
  sources:16, excerptChars:6000, pageChars:15000, readTimeoutMs:6000,
  reportSections:8, reportPointsPerSection:8, reportPointChars:500, reportMaxTokens:4500,
})

// Only explicit limitations on external retrieval, not requests to use
// official/public sources or 'only read the URLs I supplied'.
const policyText=question=>String(question??'').normalize('NFKC').replace(/“[^”]*”|「[^」]*」|『[^』]*』|《[^》]*》|`[^`]*`/g,' ')
const attachmentOnly=/(?:仅|只)(?:能|可|允许)?\s*(?:根据|依据|使用|看|读|参考|分析|基于)\s*(?:我(?:上传|提供|给出)的?|已(?:上传|提供)的?|本轮(?:上传|提供)的?|(?:我|用户)?上传的?|提供的?|给出的?|这(?:份|些)|上述|下述|下方)?\s*(?:附件|上传文件|提供的文字|提供的材料|已有材料|所给材料|当前文档|本地文件|以下文字|以下内容|给定文本|对话内容|历史对话)/u
const internetOff=/(?:不要|不必|禁止|无需|不用|别|不允许|不得|不可)(?:再|主动)?\s*(?:联网|上网)(?!搜索|检索)|\b(?:do not|don't|without|no)\s+(?:the\s+)?internet\b/iu
export function forbidsAllWeb(question) {
  const text=policyText(question)
  return attachmentOnly.test(text)||internetOff.test(text)||/(?:仅|只)(?:能|可|允许)?\s*(?:根据|依据|使用|参考|分析|基于)\s*(?:我|用户|本轮|已)?(?:上传|提供)的?\s*(?:资料|材料|文件|文本)/u.test(text)||/\b(?:use|read|rely on)\s+(?:only|solely)\s+(?:the\s+)?(?:uploaded|attached|provided)\s+(?:files?|documents?|attachments?|text)\b/i.test(text)
}
export function forbidsWebResearch(question) {
  const text=policyText(question)
  return forbidsAllWeb(text)
    || /(?:不要|不必|禁止|无需|不用|别|不允许|不得|不可)(?:再|额外|进行|主动)?\s*(?:联网|上网|网络搜索|网上搜索|网络检索|在线搜索|搜索(?:网络|互联网|外部资料)|检索(?:网络|互联网|外部资料)|(?:搜索|检索)(?=\s*(?:[，。！？；,.!?;]|$)))/iu.test(text)
    || /(?:仅|只)(?:能|可|允许)?\s*(?:根据|依据|使用|参考|看|读)\s*(?:本轮|我(?:提供|给出)的?|给定的?|指定的?|提供的?|以下|下列|这些|上述)?\s*(?:链接|https?:\/\/)/iu.test(text)
    || /\b(?:do not|don't|without|no)\s+(?:search(?:ing)?(?: the web)?|brows(?:e|ing)|(?:online|web) (?:search|research))\b/i.test(text)
}

const depthSignal=/深度(?:调研|研究|分析|调查|检索)|深入(?:调研|研究|分析|调查|查证|核实)|全面(?:调研|研究|盘点|分析|对比|比较)|系统(?:性|地)?(?:调研|研究|分析)|详尽(?:调研|研究|分析|对比)|multi[- ]?source|in[- ]?depth\s+(?:research|analysis)|deep\s+research|thorough\s+(?:research|analysis)/iu
const evidenceSignal=/交叉验证|交叉核实|相互印证|多来源(?:核查|验证|比较)|独立来源|原始(?:资料|数据|报告|证据)|一手(?:资料|数据|报告|来源)|多轮(?:搜索|检索)|逐项(?:核验|核实|查证|验证)|证据链|cross[- ]?check|primary\s+sources?|independent\s+sources?/iu
const researchSignal=/调研|研究|调查|查证|核实|联网搜索|补充检索|竞品|市场(?:规模|份额|调研)|公开资料|官方资料|年报|research|investigat|competitor|market\s+(?:share|size)/iu
const compareSignal=/对比|比较|横向|差异|竞品|比较分析|compare|comparison|versus/iu
const facetGroups=[
  /市场规模|市场容量|市场总额|market\s+size/iu,
  /市场份额|市占率|market\s+share/iu,
  /定价|价格|收费|套餐|pricing|subscription/iu,
  /营收|营业收入|利润|财务|revenue|profit/iu,
  /典型客户|客户案例|用户画像|客户群|customer/iu,
  /功能|能力|特性|feature|capabilit/iu,
  /成本|效率|效益|性能|cost|performance/iu,
  /风险|挑战|限制|risk|limitation/iu,
  /原因|驱动因素|影响因素|因果|causal|drivers?/iu,
  /趋势|增长|变化|发展|trend|growth/iu,
  /官方公告|原始数据|统计公报|年度报告|政策原文|独立研究|案例|证据|依据|来源|evidence|sources?/iu,
]
const explicitPageTask=/(?:阅读|读取|总结|概括|提取|解读|打开|summari[sz]e|read\b)/iu
function deepTask(input) {
  const question=String(input.lastUserContent??'').normalize('NFKC')
  if (!question || input.automationSeed || input.workbenchRound || input.workbenchNeedsClarify || forbidsWebResearch(question)) return false
  const research=input.intentMode==='research' || Boolean(input.reportFormats?.length) || researchSignal.test(question)
  const facets=facetGroups.filter(group=>group.test(question)).length
  const comparison=compareSignal.test(question)
  const urls=[...new Set(question.match(/https?:\/\/[^\s<>"'，。！？；、（）【】]+/gi)??[])]
  // Direct reading of many explicitly supplied URLs is also a complex evidence
  // task; a bare URL or long prompt alone is not.
  if (urls.length>ordinary.pages && explicitPageTask.test(question.replace(/https?:\/\/[^\s<>"'，。！？；、（）【】]+/gi,''))) return true
  return Boolean(research && (depthSignal.test(question) || evidenceSignal.test(question) ||
    facets>=3 || (comparison && facets>=2) ||
    (/(?:原因|成因|因果|驱动因素).*(?:风险|影响|挑战)|(?:风险|影响|挑战).*(?:原因|成因|因果|驱动因素)/u.test(question))))
}
export function researchTaskProfile(input={}, { scheduled=false }={}) {
  const deep=deepTask(input)
  return {...(deep ? (scheduled || input.scheduled ? scheduledDeep : foregroundDeep) : ordinary)}
}
