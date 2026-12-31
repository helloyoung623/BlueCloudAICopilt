import { archivePublicText,archiveMetadata,evidenceOfPage,relevantPassages } from './evidence-context.mjs'
// Explicit, bounded background public research. This is not a replay of a
// foreground agent graph. Only public search and source reads may run here.
import { executeTool,isBroadTodayNewsRequest,TODAY_NEWS_QUERIES,uniqueNewsResults } from './tools.mjs'
import { readPage, validateTarget, readFailure } from './web-reader.mjs'
import { reviewNamedFinance } from './company-facts.mjs'
import { researchTaskProfile,forbidsWebResearch } from './research-task-profile.mjs'
import { researchFacets } from './research-rounds.mjs'
import { comparisonPlan } from './search-batch.mjs'
import { reportSearchQuery, deriveReportTitle, buildReportPrompt, parseReportJson, normalizeReportDetailed, fallbackReport } from './report-build.mjs'
import { loadModelConfig, loadDeepSeekConfig } from './env.mjs'
import { fetchUpstream } from './upstream.mjs'
import { startModelAttempt } from './agent-metrics.mjs'

const SOURCE_LIMIT = 36
const MAX_READS = 24
const MAX_STATE_BYTES = 240 * 1024
export const RESEARCH_WORKER_MAX_MS=120000
export function researchStepTimeout(job,startedAt,now=Date.now()){
  // Both the invocation and the claim must retain a separate reserve for DB
  // acknowledgement. A slow DB claim or expiring lease cannot extend a model call.
  const lease=job.available_at instanceof Date?job.available_at.getTime():Date.parse(job.available_at)
  if(!Number.isFinite(lease))return 0
  return Math.max(0,Math.min(90000,startedAt+RESEARCH_WORKER_MAX_MS-now-20000,lease-now-20000))
}
const clean = (s, max) => String(s ?? '').toWellFormed().replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,max)
export const durableResearchEnabled = (env=process.env) => env.AGENT_LONG_RESEARCH==='1' && env.AGENT_REPORT_JOBS==='1' && env.AGENT_JOBS==='1' && env.AGENT_JOB_QUEUE==='vercel'
export function researchQuestion(raw) {
  const m = /^\s*后台深度调研[：:]\s*([\s\S]+)$/.exec(String(raw))
  return m ? m[1].trim() : null
}
export function makeResearchPayload(question, context, modelIds) {
  if (!question || question.length>500 || !Number.isSafeInteger(context?.conversationId) || !Number.isSafeInteger(context?.runId)
      || !modelIds.length || !modelIds.every(id=>['zhipu','deepseek'].includes(id))
      || forbidsWebResearch(question) || /https?:\/\/|附件|本地|私有|不要联网|禁止搜索|仅依据|只依据|发送邮件|删除|执行命令/.test(question)) return null
  const comparison=comparisonPlan(question)
  const base=reportSearchQuery(question)
  if(!base) return null
  const today=isBroadTodayNewsRequest(question)
  const subjects=today?[...TODAY_NEWS_QUERIES]:comparison?.subjects ?? [base]
  const facets=[...new Set([...researchFacets(question),...(comparison?.dimensions??[])])]
  const focus=[...new Set([...facets,'官方资料','原始数据','独立研究','实际案例','局限与风险','最新进展'])]
  const queries=[...new Set(today?TODAY_NEWS_QUERIES:comparison?.queries ?? [base,base+' 官方资料',base+' 独立研究'])]
  // Initial work is small. Additional search branches only open after reading
  // real evidence and finding a gap; scope sets a separate finite cost guard.
  const maxSearches=Math.min(24,Math.max(6,subjects.length*(3+facets.length)))
  const maxReads=Math.min(MAX_READS,Math.max(6,subjects.length*(4+facets.length)))
  return {type:'public-research-v1',question,conversationId:context.conversationId,runId:context.runId,
    modelIds:[...modelIds],today,queries,subjects,facets,focus,maxSearches,maxReads,receipts:[],sources:[],stage:'search',formats:['md']}
}

function publicSource(raw) {
  try {
    const url=validateTarget(String(raw.url)).href
    // HTTP sources are allowed for safe reading but never admitted to the HTTPS
    // report publication contract, nor are credentials accepted.
    if (!url.startsWith('https://') || !raw.title || raw.demo) return null
    return {url:url.split('#')[0],title:clean(raw.title,100),snippet:clean(raw.snippet,360),publishedAt:clean(raw.publishedAt,64)}
  } catch {return null}
}


export function researchGaps(payload) {
  const gaps=[]
  for(const subject of payload.subjects){
    const related=payload.sources.filter(s=>s.query===subject||s.query?.startsWith(subject+' '))
    const bodies=related.filter(s=>s.body)
    const domains=new Set(bodies.map(s=>new URL(s.url).hostname.replace(/^www\./,'')))
    const corpus=bodies.map(s=>s.body).join(' ')
    if(domains.size<2)gaps.push({subject,focus:'独立研究'})
    if(!bodies.length)gaps.push({subject,focus:'官方资料'})
    for(const facet of payload.facets)if(!corpus.includes(facet))gaps.push({subject,focus:facet})
  }
  return gaps
}
function additionalQueries(payload){
  if(payload.searchStopped)return []
  const remaining=payload.maxSearches-payload.queries.length
  if(remaining<=0||payload.sources.length>=SOURCE_LIMIT||payload.receipts.filter(r=>r.kind==='read').length>=payload.maxReads)return []
  const gaps=researchGaps(payload),known=new Set(payload.queries)
  const candidates=[...gaps,...gaps.flatMap(g=>payload.focus.map(focus=>({subject:g.subject,focus})))]
  const next=[]
  for(const {subject,focus} of candidates){
    const query=subject+' '+focus
    if(known.has(query))continue
    known.add(query);next.push(query)
    if(next.length>=Math.min(remaining,3))break
  }
  return next
}

export function researchProgress(payload) {
  return {stage:payload.stage, searches:payload.receipts.filter(r=>r.kind==='search').map(({query,ok,count,code,searchProvider})=>({query,ok,count,...(code?{code}:{}),...(searchProvider?{searchProvider}:{})})),
    reads:payload.receipts.filter(r=>r.kind==='read').length,
    readSuccess:payload.receipts.filter(r=>r.kind==='read'&&r.ok).length, sources:payload.sources.length,
    queryTotal:payload.queries.length}
}
function checked(payload) {
  if(Buffer.byteLength(JSON.stringify(payload))>MAX_STATE_BYTES)throw Error('research checkpoint too large')
  return payload
}
function reportProfile(question){return researchTaskProfile({lastUserContent:'深度调研 '+question,intentMode:'research',reportFormats:['md']})}
async function synthesize(question,sources,modelIds,attempt,signal) {
  const id=modelIds[Math.min(attempt-1,modelIds.length-1)]
  const config=id==='zhipu'?loadModelConfig():loadDeepSeekConfig()
  if(!config.apiKey || !config.baseUrl) throw Error('model unavailable')
  const meter=startModelAttempt('report',config.baseUrl,config.model)
  try {
    const result=await fetchUpstream(config.baseUrl+'/chat/completions',{method:'POST',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+config.apiKey},
      body:JSON.stringify({model:config.model,messages:buildReportPrompt({question,sources,profile:reportProfile(question)}),stream:false,temperature:0.3,max_tokens:reportProfile(question).reportMaxTokens}),signal},
      meter.transportOptions)
    if(!result.ok)throw Error('model unavailable')
    const data=await result.json()
    meter.usage(data?.usage)
    const raw=data?.choices?.[0]?.message?.content
    if(typeof raw!=='string'||!raw.trim())throw Error('empty research report')
    return raw
  } finally {meter.finish()}
}

export async function advanceResearch(job, {search=executeTool,reader=readPage,answer=synthesize,signal=AbortSignal.timeout(90000)}={}) {
  signal.throwIfAborted()
  const payload=structuredClone(job.payload)
  if(payload?.type!=='public-research-v1')throw Error('unknown research checkpoint')
  let {sources,receipts,question}=payload
  if(payload.stage==='search'){
    const query=payload.queries[receipts.filter(r=>r.kind==='search').length]
    if(!query)throw Error('invalid search checkpoint')
    const result=await search('web_search',{query,count:8,...(payload.today?{freshness:'today'}:{})},
      {signal,searchTimeoutMs:15000,userText:payload.today&&!TODAY_NEWS_QUERIES.includes(query)?query:question,
        access:{allows:name=>name==='web_search'}})
    signal.throwIfAborted()
    const code=result.output?.code
    const hardStop=['SEARCH_PROVIDER_NOT_CONFIGURED','SEARCH_PROVIDER_AUTH','SEARCH_PROVIDER_LIMIT'].includes(code)
    const nonRetry=hardStop||['SEARCH_QUERY_REJECTED','SEARCH_NO_RESULTS'].includes(code)
    if(!result.ok && !nonRetry && job.attempts<3) throw Error('public search unavailable')
    const rawItems=result.output?.results??[]
    const items=payload.today?uniqueNewsResults([...sources,...rawItems]).filter(s=>!sources.includes(s)):rawItems
    const old=new Set(sources.map(s=>s.url))
    // Round-robin breadth: reserve at least two entries for every query.
    const added=items.map(publicSource).filter(Boolean).filter(s=>{if(old.has(s.url))return false;old.add(s.url);return true}).slice(0,Math.max(2,Math.min(4, Math.floor((SOURCE_LIMIT-sources.length)/Math.max(1,payload.queries.length-receipts.length)))))
    sources.push(...added.slice(0,SOURCE_LIMIT-sources.length).map(s=>({...s,query})))
    receipts.push({kind:'search',query,ok:result.ok===true,count:items.length,
      ...(['exa_lite','tavily','brave','news_rss','none'].includes(result.output?.searchProvider)?{searchProvider:result.output.searchProvider}:{}),
      ...(['SEARCH_PROVIDER_NOT_CONFIGURED','SEARCH_PROVIDER_AUTH','SEARCH_PROVIDER_LIMIT','SEARCH_QUERY_REJECTED','SEARCH_NO_RESULTS','SEARCH_TIMEOUT','SEARCH_PROVIDER_UNAVAILABLE','SEARCH_PROVIDER_RESPONSE'].includes(code)?{code}:{})})
    if(hardStop&&!result.ok){payload.searchStopped=code;payload.stage='read'}
    else if(receipts.filter(r=>r.kind==='search').length===payload.queries.length)payload.stage='read'
  } else if(payload.stage==='read'){
    const url=sources.find(s=>!receipts.some(r=>r.kind==='read'&&r.url===s.url))?.url
    if(url){
      let page,failure
      try{page=await reader(url,{signal,timeoutMs:5000,question,retainText:true})}catch(error){failure=readFailure(error,signal)}
      signal.throwIfAborted()
      const full=evidenceOfPage(page)
      const selected=relevantPassages(full,question,2000)
      const body=selected.text
      receipts.push({kind:'read',url,ok:Boolean(body),...(failure?{code:failure.code}:{}),truncated:Boolean(page?.truncated || selected.omitted)})
      if(body){
        const source=sources.find(s=>s.url===url)
        source.body=body
        source.bodyRanges=selected.ranges
        source.bodyOriginalChars=selected.originalChars
        const archive=page?.archive??(!page?.truncated&&page?.fullTextRetained!==false?archivePublicText(full):null)
        if(archive)source.archive=archive
        if(Buffer.byteLength(JSON.stringify(payload))>MAX_STATE_BYTES)delete source.archive
        receipts.at(-1).fullRetained=!!source.archive
        if(source.archive)receipts.at(-1).evidence=archiveMetadata(source.archive)
        if(Buffer.byteLength(JSON.stringify(payload))>MAX_STATE_BYTES){
          delete source.body;delete source.bodyRanges;delete source.bodyOriginalChars
          receipts.at(-1).ok=false;receipts.at(-1).truncated=true
        }
      }
    }
    const reads=receipts.filter(r=>r.kind==='read').length
    if(reads>=payload.maxReads||reads>=sources.length){
      const next=additionalQueries(payload)
      if(next.length){payload.queries.push(...next);payload.stage='search'}
      else payload.stage='synthesize'
    }
  } else if(payload.stage==='synthesize'){
    if(!sources.length)throw Error('no evidence')
    sources=sources.map((s,index)=>({...s,index:index+1}))
    let report
    try {
      const raw=await answer(question,sources,payload.modelIds,job.attempts,signal)
      signal.throwIfAborted()
      report=normalizeReportDetailed(parseReportJson(raw),{question,sources,profile:reportProfile(question),reviewFacts:reviewNamedFinance(question,sources)}).report
    }catch(error){
      // A transient upstream failure keeps the durable receipts and retries this
      // stage only. On the bounded final attempt, an honest partial report is
      // preferable to discarding gathered evidence.
      if(job.attempts<3||signal.aborted)throw error
    }
    if(!report)report=fallbackReport({question,sources,profile:{...reportProfile(question),sources:sources.length}})
    const progress=researchProgress(payload)
    const notRetained=receipts.filter(r=>r.kind==='read'&&r.ok&&r.fullRetained===false).length
    if(notRetained)report.limitations=[...(report.limitations??[]),`另有 ${notRetained} 篇正文因检查点容量只保留相关摘录，未保存完整可读文本。`]
    const gaps=researchGaps(payload)
    if(gaps.length||payload.searchStopped)report.complete=false
    if(payload.searchStopped)report.limitations=[...(report.limitations??[]),'通用网页搜索未能继续，本报告仅使用此前取得的资料，未完成全部计划检索。']
    report.limitations=[...(report.limitations??[]),...gaps.slice(0,6).map(g=>`${g.subject} 的${g.focus}仍缺少足够独立正文依据。`),`共检索 ${progress.searches.length} 次，取得 ${progress.sources} 条去重资料；成功读取 ${progress.readSuccess}/${progress.reads} 篇网页摘录。未读正文的资料仅依据摘要。`]
    const output={conversationId:payload.conversationId,runId:payload.runId,formats:payload.formats,report,
      sources:sources.map(({index,title,url,body})=>({index,title,url,...(body?{body:true}:{})}))}
    return {payload:checked(output),progress:{...progress,stage:'export'}}
  }else throw Error('unknown research stage')
  return {payload:checked(payload),progress:researchProgress(payload)}
}
export function researchProduct(payload) {
  return {conversationId:payload.conversationId,title:deriveReportTitle(payload.question),formats:payload.formats,researchProgress:researchProgress(payload)}
}
