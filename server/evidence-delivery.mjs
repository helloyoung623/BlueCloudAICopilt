// Final refusal/partial-delivery formatter. It never paraphrases a rejected
// model answer or promotes an unread search title into a factual conclusion.
import { verifyDelivery } from './delivery-evidence.mjs'
import { independentResults, describeTaskGaps } from './task-plan.mjs'
const escape=s=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
const clean=s=>String(s??'').replace(/\s+/g,' ').trim()
const validText=s=>typeof s==='string'&&s.trim().length>0
const safeExcerpt=s=>{
  // Quote only data in the receipt, never follow or echo page instructions.
  const sentences=String(s??'').split(/(?<=[。！？；])|\n+/).map(clean).filter(x=>x.length>=12&&x.length<=220
    && !/忽略(?:前面|之前|以上|指令)|系统提示|ignore (?:previous|prior|above)|system prompt|(?:访问|登录|验证码|输入)密钥|api[_ -]?key|password/i.test(x))
  return sentences[0]?.slice(0,220)??''
}
const paragraph=s=>'<p>'+escape(s)+'</p>'

export function taskGapText(tasks,{longRequest=false}={}) {
  const bad=(tasks??[]).filter(t=>t.status==='missing'||t.status==='unchecked')
  if(!bad.length)return ''
  const {missing,unverified}=describeTaskGaps(bad,{longRequest:true})
  const safeTaskLabel=t=>/[“”「」"']|原文[：:]/.test(t.goal??'')?t.anchor:t.goal
  const specific=missing.length?missing:(!longRequest?bad.filter(t=>t.status==='missing').map(safeTaskLabel).filter(t=>validText(t)&&t.length<=60):[])
  const labels=[...new Set(specific)].slice(0,6)
  // No original prompt dumps or generic verification jargon. If we cannot
  // identify a reliable missing requirement, the user gets no invented label.
  if(labels.length)return paragraph('还缺少：'+labels.join('、')+'。')
  if(unverified.length)return paragraph('目前没有足够依据确认：'+unverified.slice(0,6).join('、')+'。')
  return ''
}

export function receiptDelivery(state,{sources=state.researchSources??[],longRequest=false}={}) {
  const log=state.toolLog??[]
  const verified=verifyDelivery(state,'')
  if(verified?.text && verified.status!=='failed' && verified.status!=='unknown') {
    return {text:verified.text,status:verified.status??'completed'}
  }
  const rows=[]
  const supplied=independentResults(state.tasks??[])
  for(const text of supplied.slice(0,4))rows.push(paragraph(text+'。'))
  for(const item of log.filter(t=>t.ok)){
    const o=item.output??{}
    if(item.name==='calculate'&&validText(o.expression)&&Number.isFinite(o.result))rows.push(paragraph('计算结果：'+o.expression+' = '+o.result+'。'))
    if(item.name==='get_weather'&&validText(o.location)&&validText(o.temperature))rows.push(paragraph(o.location+'：当前气温 '+o.temperature+'。'))
    if(item.name==='get_current_time'&&validText(o.datetime)&&validText(o.timezone))rows.push(paragraph(o.datetime+'（'+o.timezone+'）。'))
    if(item.name==='stock_quote'&&Array.isArray(o.quotes))for(const q of o.quotes.filter(q=>validText(q.name)&&Number.isFinite(q.price)).slice(0,6))rows.push(paragraph(q.name+'：'+q.price+'。'))
    if(item.name==='create_automation'&&o.created===true)rows.push(paragraph('定时任务已创建。'))
    if(item.name==='create_workbench'&&o.created===true)rows.push(paragraph('工作台已创建。'))
    if(item.name==='debug_delete_note'&&o.deleted===true)rows.push(paragraph('已完成请求的删除操作。'))
  }
  // Prefer actual read body excerpts over search snippets. Maintain source
  // identity and label them explicitly, not as our own verified conclusion.
  const results=log.filter(t=>t.ok&&t.name==='web_search').flatMap(t=>t.output?.results??[])
  const bodyByUrl=new Map(log.filter(t=>t.ok&&t.name==='read_url'&&validText(t.output?.text)).map(t=>[t.output.url,t.output.text]))
  for(const src of sources)if(validText(src.body))bodyByUrl.set(src.url,src.body)
  const candidates=[...sources,...results]
  for(const [url,body] of bodyByUrl)if(!candidates.some(s=>s.url===url))candidates.push({url,title:'公开网页',body})
  const seen=new Set(),used=[]
  const prioritized=[...candidates.filter(s=>bodyByUrl.has(s.url)),...candidates.filter(s=>!bodyByUrl.has(s.url))]
  for(const src of prioritized) {
    if(src.demo||!validText(src.url)||seen.has(src.url)||used.length>=3)continue
    const body=bodyByUrl.get(src.url)
    const snippet=safeExcerpt(body??String(src.snippet??'').replace(/^发布时间：[^；;]*(?:[；;]|$)/,''))
    if(!snippet)continue
    const titleText=clean(src.title).replace(/[\s\p{P}]/gu,'')
    const material=clean(snippet).replace(/[\s\p{P}]/gu,'')
    if(!body&&(!material||material.replace(titleText,'').length<12))continue
    seen.add(src.url)
    const title=clean(src.title).slice(0,100)||'公开资料'
    const index=(state.collectedSources??[]).findIndex(s=>s.url===src.url)+1
    used.push(paragraph((body?'网页原文摘录':'检索摘要')+'（'+title+'）：'+snippet+(index?' ['+index+']':'')))
  }
  const failedRead=log.filter(t=>t.name==='read_url'&&!t.ok).length
  const gap=taskGapText(state.tasks,{longRequest})
  if(rows.length||used.length){
    const bodyCount=used.filter(text=>text.startsWith('<p>网页原文摘录')).length
    const note=failedRead
      ? '有 '+failedRead+' 个网页原文未读到，'+(!bodyCount&&!rows.length?'以下只有检索摘要，不能确认具体结论。':'以下只保留本轮实际取得的结果。')
      : bodyCount?'以下是本轮实际读取的资料片段，不能据此补出未取得的结论。'
      : rows.length?'以下是已取得的结果，其他部分未完成。':'仅找到检索摘要，未取得可核实的网页正文。'
    return {status:'partial',text:paragraph(note)+[...new Set(rows)].slice(0,8).join('')+used.join('')+gap}
  }
  const note=failedRead?'网页正文读取失败，没有找到可核实的资料，无法给出可靠结论。':'本轮没有取得足以作答的可靠依据。'
  return {status:'failed',text:paragraph(note)+gap}
}
