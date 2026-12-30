// Deterministic model-only projection of public evidence. Source text is never
// summarized into invented facts. Ranges are offsets in the original string.
import { createHash } from 'node:crypto'
import { gzipSync, gunzipSync } from 'node:zlib'

const hash = text => createHash('sha256').update(text,'utf8').digest('hex')
const MAX_PUBLIC_TEXT_BYTES=1024*1024*4 // one 1MB response can expand during charset decoding
const MAX_ARCHIVE_BYTES=64*1024
const ignored=new Set(['请','帮我','调研','研究','阅读','总结','分析','网页','资料','报告','对比','the','and','for','with','from','read','research','compare'])
function searchTerms(question){
  const words=String(question??'').normalize('NFKC').toLowerCase().match(/[a-z0-9][a-z0-9.-]{2,}|[\p{Script=Han}]{2,}/gu)??[]
  return [...new Set(words.flatMap(word=>/\p{Script=Han}/u.test(word)?
    [...(word.length<=8?[word]:[]),...Array.from({length:Math.min(word.length-1,100)},(_,i)=>word.slice(i,i+2))]:[word])).values()]
    .filter(term=>!ignored.has(term)).slice(0,160)
}
function safeEnd(text,end){return end>0&&end<text.length&&/[\uD800-\uDBFF]/.test(text[end-1])?end-1:end}

// Keep selected complete-ish sentences with precise offsets and maintain
// source order. A visible ellipsis separates noncontiguous passages.
export function relevantPassages(raw,question,maxChars){
  const text=String(raw??'')
  const limit=Math.max(0,Math.floor(maxChars))
  if(text.length<=limit)return {text,ranges:text.length?[[0,text.length]]:[],omitted:false,originalChars:text.length}
  if(!limit)return {text:'',ranges:[],omitted:!!text,originalChars:text.length}
  const terms=searchTerms(question)
  const chunks=[]
  for(let start=0;start<text.length;){
    const target=Math.min(text.length,start+480)
    const part=text.slice(start,target)
    const boundary=Math.max(part.lastIndexOf('。'),part.lastIndexOf('！'),part.lastIndexOf('？'),part.lastIndexOf('\n'),part.lastIndexOf('. '))
    let end=safeEnd(text,boundary>240?start+boundary+1:target)
    if(end<=start)end=safeEnd(text,Math.min(text.length,start+2))
    const normalized=text.slice(start,end).normalize('NFKC').toLowerCase()
    const score=terms.reduce((n,term)=>n+(normalized.includes(term)?Math.min(8,term.length):0),0)
    chunks.push({start,end,score})
    start=end
  }
  if(!terms.length||!chunks.some(c=>c.score>0)){
    const end=safeEnd(text,limit)
    return {text:text.slice(0,end),ranges:[[0,end]],omitted:true,originalChars:text.length}
  }
  const selected=[]
  let remaining=limit
  for(const chunk of [...chunks].sort((a,b)=>b.score-a.score||a.start-b.start)){
    const separator=selected.length?3:0
    if(remaining<=separator)break
    const end=safeEnd(text,Math.min(chunk.end,chunk.start+remaining-separator))
    if(end<=chunk.start)continue
    selected.push({start:chunk.start,end})
    remaining-=end-chunk.start+separator
  }
  selected.sort((a,b)=>a.start-b.start)
  const ranges=[]
  for(const r of selected){
    if(ranges.length&&ranges.at(-1)[1]===r.start)ranges.at(-1)[1]=r.end
    else ranges.push([r.start,r.end])
  }
  return {text:ranges.map(([start,end])=>text.slice(start,end)).join('\n…\n'),ranges,omitted:true,originalChars:text.length}
}

// Archive only public, successfully fetched text, never private attachments or
// authorization payloads. A bounded archive is internal data, not a prompt.
export function archivePublicText(text){
  if(typeof text!=='string'||Buffer.byteLength(text,'utf8')>MAX_PUBLIC_TEXT_BYTES)return null
  const bytes=gzipSync(Buffer.from(text,'utf8'))
  if(bytes.length>MAX_ARCHIVE_BYTES)return null
  return {encoding:'gzip-base64',data:bytes.toString('base64'),sha256:hash(text),characters:text.length}
}
export function restorePublicText(archive){
  if(archive?.encoding!=='gzip-base64'||typeof archive.data!=='string'||archive.data.length>MAX_ARCHIVE_BYTES*2)return null
  try{
    const text=gunzipSync(Buffer.from(archive.data,'base64'),{maxOutputLength:MAX_PUBLIC_TEXT_BYTES}).toString('utf8')
    return text.length===archive.characters&&hash(text)===archive.sha256?text:null
  }catch{return null}
}
export function archiveMetadata(archive){
  return archive?{sha256:archive.sha256,characters:archive.characters}:undefined
}
export function evidenceOfPage(page){return restorePublicText(page?.archive)??page?.text??''}
// The caller must already hold the owner/task-scoped checkpoint or tool log.
// No lookup spans another task, account or persisted private material.
export function recoverArchivedEvidence(records,{url,sha256}){
  if(typeof url!=='string'||typeof sha256!=='string')return null
  for(const receipt of records??[]){
    if(receipt?.name&&(receipt.name!=='read_url'||receipt.ok!==true))continue
    const source=receipt?.output??receipt
    if(source?.url===url&&source.archive?.sha256===sha256)return restorePublicText(source.archive)
  }
  return null
}
export function publicToolProjection(output){
  if(!output?.archive)return output
  const {archive,...rest}=output
  return {...rest,retainedDocument:archiveMetadata(archive)}
}

// Strip internal archive payloads and fit only public source excerpts to a
// bounded serialized budget. Full originals remain in the caller's ledger.
export function fitEvidenceSources(sources,question,budget=64000){
  const projected=(sources??[]).map(({archive,...source})=>source)
  if(JSON.stringify(projected).length<=budget)return projected
  const bodies=projected.filter(s=>typeof s.body==='string'&&s.body.length)
  for(const size of [5000,3000,1800,1000,500,240]){
    for(const source of bodies){
      const original=sources[projected.indexOf(source)]
      const selected=relevantPassages(original.body,question,size)
      if(selected.omitted){source.body=selected.text;source.contextExcerpt={ranges:selected.ranges,originalChars:selected.originalChars}}
    }
    if(JSON.stringify(projected).length<=budget)return projected
  }
  throw Object.assign(new Error('资料来源及必要证据超过模型上下文限制'),{code:'CONTEXT_LIMIT'})
}

// Only successful read_url/web_search receipts matching their assistant tool
// call can be compacted. Never match user-supplied lookalike JSON or approvals.
export function compactToolEvidence(messages,tools,limit,question,cost){
  const next=[...messages],calls=new Map(),duplicates=new Set(),resultCounts=new Map()
  for(const [i,m] of messages.entries()){
    if(m.role!=='assistant'||!Array.isArray(m.tool_calls))continue
    for(const call of m.tool_calls){
      if(typeof call.id!=='string')continue
      if(calls.has(call.id))duplicates.add(call.id)
      let args
      try{args=JSON.parse(call.function?.arguments)}catch{continue}
      calls.set(call.id,{i,name:call.function?.name,args})
    }
  }
  for(const m of messages)if(m.role==='tool')resultCounts.set(m.tool_call_id,(resultCounts.get(m.tool_call_id)??0)+1)
  const eligible=[]
  const cachedSuffix='\n（这条结果本轮已经拿到过，不要重复调用同一工具，直接用已有结果回答。）'
  for(const [i,m] of messages.entries()){
    if(m.role!=='tool'||typeof m.content!=='string'||duplicates.has(m.tool_call_id)||resultCounts.get(m.tool_call_id)!==1)continue
    const call=calls.get(m.tool_call_id)
    if(!call||call.i>=i||!messages.slice(call.i+1,i).every(item=>item.role==='tool'))continue
    let output
    const suffix=m.content.endsWith(cachedSuffix)?cachedSuffix:''
    try{output=JSON.parse(suffix?m.content.slice(0,-suffix.length):m.content)}catch{continue}
    if(!output||typeof output!=='object'||output.error||output.code||output.ok===false||output.rejected||output.notExecuted||output.idempotent||output.approvalId)continue
    if(call.name==='read_url'&&typeof output.text==='string'&&output.url===call.args?.url&&
      Array.isArray(output.sources)&&output.sources.some(s=>s.url===output.url)) eligible.push({i,output,kind:'page',suffix})
    else if(call.name==='web_search'&&typeof output.query==='string'&&typeof call.args?.query==='string'&&
      Array.isArray(output.results)&&Array.isArray(output.sources)&&output.results.every(r=>r&&typeof r==='object'&&typeof r.url==='string'))
      eligible.push({i,output,kind:'search',suffix})
  }
  // Oldest first; the most recent tool result is kept unchanged until necessary.
  for(const size of [6000,3000,1800,1000,500]){
    for(const {i,output,kind,suffix} of eligible){
      if(cost(next,tools)<=limit)return next
      let data
      if(kind==='page'&&output.text.length>size){
        const selected=relevantPassages(output.text,question,size)
        data={...output,text:selected.text,truncated:true,contextExcerpt:{ranges:selected.ranges,originalChars:selected.originalChars}}
      }else if(kind==='search'){
        const results=output.results.map(r=>typeof r.snippet==='string'&&r.snippet.length>Math.max(160,size/8)?
          {...r,snippet:relevantPassages(r.snippet,question,Math.max(160,size/8)).text,contextExcerpt:true}:r)
        if(results.some((r,index)=>r!==output.results[index]))data={...output,results}
      }
      if(data){
        const content=JSON.stringify(data)+suffix
        if(content.length<next[i].content.length)next[i]={...next[i],content}
      }
    }
  }
  return next
}
