import { evidenceOfPage, publicToolProjection, relevantPassages } from './evidence-context.mjs'
import { executionBudget } from './execution-budget.mjs'
import { toolAccess } from './tool-authorization.mjs'
import { readPage, validateTarget, readFailure } from './web-reader.mjs'
import { researchTaskProfile, forbidsAllWeb, forbidsWebResearch } from './research-task-profile.mjs'
import { uniqueNewsResults } from './tools.mjs'

// This is representative article reading, not a crawl of every returned
// publisher. No cookies or credentials, and all redirects go through readPage.
const credential = /^(?:access[_-]?token|auth(?:orization)?|api[_-]?key|token|session(?:id)?|sig(?:nature)?|password|credential|secret|code)$/i
function publicArticle(raw) {
  try {
    const url=validateTarget(raw)
    if([...url.searchParams.keys()].some(k=>credential.test(k)))return null
    // Do not use search/landing URLs as though they were article text. Allow
    // known article-shaped aggregator URLs only as a last resort. The reader
    // still pins public DNS and revalidates every HTTP redirect.
    const aggregator=/(?:^|\.)(?:news\.google\.com|bing\.com)$/i.test(url.hostname)
    if(aggregator&&!/\/(?:rss\/)?articles?\//i.test(url.pathname))return null
    if(!url.pathname.split('/').filter(Boolean).length)return null
    return {url:raw,host:url.hostname,aggregator}
  } catch {return null}
}

export function newsArticleCandidates(log,access,limit) {
  const items=uniqueNewsResults(log.filter(t=>t.name==='web_search'&&t.ok).flatMap(t=>
    (t.output?.results??[]).map(item=>({...item,category:t.output?.category??'补充来源'}))))
    .map(item=>({item,target:publicArticle(item.url)}))
    .filter(({item,target})=>target && access.allows('read_url',{url:item.url}))
  const chosen=[],categories=new Set(),publishers=new Set()
  // Prefer publisher pages and different actual categories/publishers. Fill
  // unused slots from other verified URLs; never invent/resolve links ourselves.
  const primary=items.filter(x=>!x.target.aggregator),secondary=items.filter(x=>x.target.aggregator)
  const take=(pool,diverse)=>{
    for(const x of pool) {
      if(chosen.length>=limit)break
      if(chosen.includes(x))continue
      const publisher=x.item.publisher||x.target.host
      if(diverse&&(categories.has(x.item.category)||publishers.has(publisher)))continue
      categories.add(x.item.category);publishers.add(publisher);chosen.push(x)
    }
  }
  take(primary,true);take(primary,false);take(secondary,true);take(secondary,false)
  return chosen.map(x=>x.item)
}
const normalized=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')
export function articleExcerpt(page,item,limit) {
  if(!page||page.url!==item.url||typeof page.text!=='string'||page.text.length<160)return null
  // Login, anti-bot and subscription interruption are not article evidence.
  if(/(?:access denied|verify you are human|checking your browser|sign in to (?:continue|read)|subscribe to (?:continue|read)|请输入验证码|登录后(?:阅读|查看|继续)|订阅后(?:阅读|查看)|付费后(?:阅读|查看))/i.test(page.text.slice(0,600)))return null
  const text=normalized(page.text),title=normalized(item.title)
  const summary=normalized(item.summary??String(item.snippet??'').replace(/^发布时间：[^；;]*(?:[；;]|$)/,''))
  const chunks=[]
  for(let i=0;i+8<=summary.length;i+=8)chunks.push(summary.slice(i,i+8))
  const matches=[...new Set(chunks)].filter(chunk=>text.includes(chunk)).length
  if(matches<2 && !(title.length>=8&&text.includes(title)&&matches>=1))return null
  const extra=(title?text.replaceAll(title,''):text).replaceAll(summary,'')
  if(extra.length<80)return null
  const selected=relevantPassages(evidenceOfPage(page),item.title+' '+(item.summary??''),limit)
  return {url:item.url,text:selected.text,truncated:Boolean(page.truncated||selected.omitted),sources:[{title:item.title,url:item.url,kind:'web'}],
    ...(page.archive?{archive:page.archive}:{}),...(selected.omitted?{passages:selected.ranges,originalChars:selected.originalChars}:{})}
}

export function newsArticleNote(log) {
  const attempts=log.filter(t=>t.name==='read_url'&&t.newsArticle===true)
  const read=attempts.filter(t=>t.ok&&t.output?.text)
  if(!read.length)return '本轮未取得可匹配的新闻网页正文，仅依据今日发布的报道摘要，不能确认摘要之外的细节。'
  return '本轮实际读取并匹配了 '+read.length+' 篇公开新闻网页的正文摘录，其余报道仅依据摘要；网页摘录不等于已读全部原文。'
    +(attempts.length>read.length?'另有 '+(attempts.length-read.length)+' 篇未能可靠读取正文。':'')
}

export async function readNewsArticles(ctx,state,{reader=readPage}={}) {
  const access=toolAccess(state,ctx),budget=executionBudget(ctx,state)
  const profile=researchTaskProfile(state.input,{scheduled:ctx.scheduled})
  const log=[...state.toolLog]
  const report=Boolean(state.input.reportFormats?.length)
  const scheduled=Boolean(ctx.scheduled||state.input.scheduled)
  const reserve=report?(ctx.reportReserveMs??22_000):20_000
  const remaining=Math.min(ctx.toolRemainingMs?.()??Infinity,report?(ctx.reportRemainingMs?.()??Infinity):Infinity)-reserve
  const timeoutMs=Math.floor(Math.min(scheduled?3500:5000,profile.readTimeoutMs,remaining))
  const priorReads=log.filter(t=>t.name==='read_url').length
  const max=Math.min(scheduled?2:3,profile.pages-priorReads,budget.remaining())
  const blocked=forbidsAllWeb(state.input.lastUserContent)||forbidsWebResearch(state.input.lastUserContent)
  const stopped=()=>ctx.isClosed()||ctx.signal?.aborted
  const candidates=blocked||stopped()||timeoutMs<1000||max<=0 ? [] :
    newsArticleCandidates(log,access,max).filter(item=>budget.canRun('read_url',{url:item.url}))
  if(!candidates.length)return {execution:budget.snapshot(),toolLog:log,conversation:state.conversation,step:state.step}
  const round=state.step
  const calls=candidates.map((item,i)=>({id:'news-article-'+round+'-'+i,type:'function',function:{name:'read_url',arguments:JSON.stringify({url:item.url})}}))
  const labels=candidates.map(item=>'阅读「'+item.title.slice(0,70)+'」')
  const eventIds=calls.map(c=>c.id)
  ctx.emit('plan.summary',{title:'核对新闻正文',text:'选取不同类别的代表报道阅读公开网页正文，核对真实进展。无法读取的只使用摘要。',round,
    intents:labels.map(text=>({type:'read',text,status:'running'})),slots:labels.map((_,i)=>i)})
  candidates.forEach((item,i)=>ctx.emit('tool.call',{callId:eventIds[i],name:'read_url',round,label:labels[i],icon:'search',running:'正在'+labels[i],args:{url:item.url}}))
  const results=await Promise.all(candidates.map(async item=>{
    if(stopped()||!access.allows('read_url',{url:item.url}))return {ok:false,output:{error:'本次阅读未执行'}}
    return budget.run('read_url',{url:item.url},{access,searchTimeoutMs:timeoutMs},async(_name,args,options)=>{
      try {
        const page=await reader(args.url,{signal:options.toolSignal,timeoutMs:options.searchTimeoutMs,maxTimeoutMs:profile.readTimeoutMs,maxChars:profile.pageChars,retainText:true})
        const excerpt=articleExcerpt(page,item,profile.excerptChars)
        return excerpt?{ok:true,output:excerpt}:{ok:false,output:readFailure({code:'READ_MISMATCH'})}
      } catch(error) {return {ok:false,output:readFailure(error,options.toolSignal)}}
    })
  }))
  if(stopped())return {execution:budget.snapshot(),toolLog:log,next:'end'}
  const conversation=[...state.conversation,{role:'assistant',content:'',tool_calls:calls}]
  results.forEach((result,i)=>{
    const item=candidates[i],call=calls[i]
    const output=result.output
    ctx.emit('tool.result',{callId:call.id,name:'read_url',round,label:labels[i],ok:Boolean(result.ok),
      output:result.ok?{url:item.url,characters:output.text.length,truncated:output.truncated,readStatus:'article'}:{...output,readStatus:output?.readStatus??'failed'}})
    log.push({name:'read_url',ok:Boolean(result.ok),output,raw:call.function.arguments,newsArticle:true})
    conversation.push({role:'tool',tool_call_id:call.id,content:JSON.stringify(result.ok?publicToolProjection(output):output)})
  })
  return {execution:budget.snapshot(),toolLog:log,conversation,step:round+1}
}
