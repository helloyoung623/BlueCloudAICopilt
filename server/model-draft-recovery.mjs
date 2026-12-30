// Classify an unexecuted draft; recovery never authorizes or executes tools.
// Keep the original per-kind bounded checkpoint flags for resume compatibility.
const JSON_DELIVERY = /(?:(?:输出|返回|给出|生成|提供|写成|整理成|转换成|格式为|格式是|只要|必须是)[^。！？；\n]{0,18}JSON|JSON\s*(?:格式|对象|数组|示例|代码)|(?:output|return|respond\s+with)\s+(?:only\s+)?JSON)/iu
const DEFERRED_TOOL = /(?:调用[^，。；？！]{0,12}工具|工具[^，。；？！]{0,10}(?:查询|查找|搜索|检索|获取)|需要[^，。；]{0,6}(查|搜索|检索|获取)|无法(提供|获取)[^，。；？！]{0,8}最新|(?:要不要|是否需要|需要我)[^，。；？！]{0,18}(?:查询|查找|搜索|检索|获取))/u

// An explicit capability limitation is not an unexecuted promise. Match
// only the actual available tool labels/names, never example use cases in
// descriptions (e.g. automation can schedule email but cannot read mail).
const LIMITATION = /(?:没有|未接入|缺少|不支持)([^，。；？！]{0,18})工具[，。；]\s*(?:无法|不能|没办法)/u
export function capabilityLimitation(plain,available) {
  const match=LIMITATION.exec(plain)
  if(!match)return null
  const capability=match[1].replace(/接入|真实|可用|相关|专门|指定|实时|查询|读取|获取|检索|搜索|调用|的|\s/g,'')
  if(capability.length<2)return null
  return { available:available.some(({name,label})=>name.includes(capability)||label.includes(capability)) }
}

function hasExplicitJsonDelivery(question,text,htmlToPlain) {
  if (!JSON_DELIVERY.test(String(question??''))) return false
  const body=htmlToPlain(String(text??'')).trim().replace(/^`{3}(?:json)?\s*/i,'').replace(/\s*`{3}$/,'')
  try {
    const value=JSON.parse(body)
    return value!==null&&typeof value==='object'
  } catch { return false }
}

export function classifyModelDraft({text,question,tasks,reportRound,stripPlanJson,htmlToPlain,available=[]}) {
  const explicitJson=hasExplicitJsonDelivery(question,text,htmlToPlain)
  let rawAnswer=explicitJson?String(text??''):stripPlanJson(text)
  if (!explicitJson&&tasks?.length&&!reportRound&&/^\s*(?:`{3}(?:json)?\s*)?\{\s*"(?:tasks|steps|plan)"\s*:/.test(rawAnswer)) rawAnswer=''
  const plainNow=htmlToPlain(rawAnswer)
  const fakeBody=plainNow.trim().replace(/^`{3}[a-z]*\s*/i,'').replace(/\s*`{3}$/i,'')
  const fakeMatch=explicitJson?null:/^([a-z_]+)\s*[:：]?\s*(\{[\s\S]*\})\s*$/.exec(fakeBody)
  const limitation=!explicitJson?capabilityLimitation(plainNow,available):null
  return {rawAnswer,plainNow,fakeMatch,empty:!rawAnswer.trim(),limitation,
    deferredTool:!explicitJson&&(limitation?limitation.available:DEFERRED_TOOL.test(plainNow))}
}

export function draftRetry(kind,{conversation,flags,step,capped,rawAnswer}) {
  const plan=kind==='empty'
  const key=plan?'jsonRetried':'toolMentionRetried'
  if(flags[key])return null
  const message=plan
    ?'（系统提示：你刚才只输出了计划 JSON，既没调用工具也没写正文。现在立刻发起 tool_calls 去执行（如果还需要查数据），或者直接用中文写回答正文；不要再输出任何 JSON、代码块或英文键名。）'
    :'（系统提示：你刚才的回答在「提工具」但没有调用任何工具，这是不允许的。要么现在就发起 tool_calls 调用合适的工具（实时行情、新闻、价格用 web_search），要么直接基于已有知识用中文写完整回答，不许反问用户「要不要查」、不许在正文里提「调用工具」。二选一，现在就做。）'
  return {conversation:[...conversation,{role:'assistant',content:plan?'（只输出了计划，没有写正文）':rawAnswer},{role:'user',content:message}],
    flags:{...flags,[key]:true},capped,step:step+1,next:'agent'}
}
