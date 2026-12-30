// Pure extraction of explicitly requested read targets. It does not invoke,
// authorize, retry, or verify any tool. The shared goal ledger owns receipt
// evidence, and the existing tool/geocoding path owns real weather queries.
const cities = new Map(
  [
    ['北京','Beijing'], ['上海','Shanghai'], ['广州','Guangzhou'],
    ['深圳','Shenzhen'], ['成都','Chengdu'], ['杭州','Hangzhou'],
    ['重庆','Chongqing'], ['香港','Hong Kong'], ['里斯本','Lisbon'],
    ['伦敦','London'], ['巴黎','Paris'], ['纽约','New York'],
    ['东京','Tokyo'], ['首尔','Seoul'], ['新加坡','Singapore'], ['悉尼','Sydney'],
  ].flatMap(([name,english])=>[[name,name],[name+'市',name],[english.toLowerCase(),name]]),
)
const splitCities = /(?:、|，|,|和|与|以及|及|\band\b)/iu
const chineseDays = {一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7}
const day = /(?:当地)?(?:今天|今日|现在|当前)|(?:从今天起)(?:未来)?([1-7一二两三四五六七])天/u
const startDay = new RegExp('^(?:'+day.source+')', 'u')
const endDay = new RegExp('(?:'+day.source+')$', 'u')
const clarify = text => ({ incomplete:true, text })

export function weatherComparisonTargets(question) {
  if (typeof question !== 'string' || question.length > 240 || /[\r\n]/u.test(question)) return null
  let text=question.trim().replace(/^(?:请帮我|请你?|帮我|麻烦你?)\s*/u,'').replace(/[。？！?!]+$/u,'').trim()
  const verb=/^(?:对比|比较)(?:一下)?\s*/u.exec(text)
  if(verb)text=text.slice(verb[0].length)
  // Only the closed comparison grammar is accepted, never instructions to
  // export/send/create or unrelated questions appended to a weather request.
  const suffix=/(?:的)?(天气|气温|当前气温|最高气温|最低气温)(?:的?(?:对比|比较))?(?:[，,]?\s*(?:看看|告诉我|判断)?\s*(哪个(?:城市|地方)?(?:更热|更冷|气温更高|气温更低)|哪座城市(?:更热|更冷|气温更高|气温更低)))?$/u.exec(text)
  if(!suffix)return null
  const hasComparison=Boolean(verb||/(?:对比|比较)/u.test(suffix[0])||suffix[2])
  if(!hasComparison)return null
  let list=text.slice(0,suffix.index).trim().replace(/的$/u,'').trim()
  const leading=startDay.exec(list)
  if(leading)list=list.slice(leading[0].length).trim().replace(/^[，,]/u,'').trim()
  const trailing=endDay.exec(list)
  if(trailing)list=list.slice(0,trailing.index).trim().replace(/的$/u,'').trim()
  // Date words left inside the city list are an unsupported or mixed time
  // request, not a nonexistent city name.
  if(/今天|今日|现在|当前|明天|后天|昨天|前天|未来|周末|星期|\d{1,2}月|\d{4}-/u.test(list))
    return clarify('请明确各城市同一范围：当地今天、当前，或从当地今天起的 1–7 天预报。')
  const locations=list.split(splitCities).map(value=>value.trim())
  if(locations.length<2||locations.length>7||locations.some(value=>!value||!/^([\p{Script=Han}]{1,8}|[a-z]+(?: [a-z]+){0,3})$/iu.test(value)))return null
  const known=locations.map(value=>cities.get(value.toLowerCase()))
  if(known.some(value=>!value))return known.some(Boolean)?clarify('请明确要对比的城市名称及所在国家或地区。'):null
  if(new Set(known).size!==known.length)return clarify('请提供至少两个不同的明确城市。')
  if(leading&&trailing)return clarify('请明确各个城市统一要查询的时间范围。')
  const selected=leading??trailing
  if(!selected)return clarify('请明确对比当地今天、当前，或从今天起的 1–7 天预报。')
  const days=selected[1]?(chineseDays[selected[1]]??Number(selected[1])):1
  const isCurrent=/现在|当前/u.test(selected[0])
  const metric=suffix[1]==='最高气温'?'todayHigh':suffix[1]==='最低气温'?'todayLow':suffix[1]==='当前气温'||isCurrent?'temperature':null
  // "哪座更热" could mean observed or forecast temperature. An explicit
  // period/metric is required; do not compare today's high to another city's current temperature.
  if(suffix[2]&&!metric)return clarify('请明确是比较当前气温、最高气温，还是最低气温。')
  if(days>1&&(suffix[2]||metric))return clarify('请明确比较哪一天的气温，或指定逐日天气比较。')
  if(isCurrent&&(metric==='todayHigh'||metric==='todayLow'))return clarify('请明确比较当前实测气温，还是当天最高或最低气温。')
  const period=days>1?'从每个城市当地今天起'+days+'天预报':isCurrent?'当地当前天气':'当地今天的天气'
  return {
    targets:locations.map((location,index)=>({
      id:'weather-'+(index+1),
      goal:location+period+(metric==='todayHigh'?'的最高气温':metric==='todayLow'?'的最低气温':metric==='temperature'?'的当前气温':''),
      name:'get_weather',
      location,
      cityKey:known[index],
      days,
      period:days>1?'forecast-from-local-today':isCurrent?'current':'local-today',
      metric,
    })),
    ...(suffix[2]?{comparison:suffix[2].includes('冷')||suffix[2].includes('低')?'lowest':'highest'}:{}),
  }
}

// Only the current, complete manual user turn may enter the exact comparison.
// A signed clarification must carry a full replacement explicitly present in
// that submission, never inferred from history or a prior model answer.
export function weatherComparisonTurn(input) {
  if (!input || input.scheduled || input.automationRun || input.automationSeed || input.workbenchRound
      || input.workbenchNeedsClarify || input.reportFormats?.length || input.reportNeedsFormatChoice) return null
  let question=input.lastUserContent
  if (input.continuation) {
    if (input.continuation.source!=='clarification' || input.continuation.known?.deterministicWeather!==true) return null
    if (input.continuation.skipped) return {skipped:true}
    const answer=input.continuation.answers?.['0']?.text
    // Original task routing and the actual signed current submission are now
    // separate. Check only the last real user message (never historical text).
    const last=input.messages?.at(-1)
    const submitted=input.messages?.length ? (last?.role==='user'?last.content:'') : question
    if (typeof answer!=='string' || !answer.trim() || !String(submitted??'').includes(answer.trim()))
      return {incomplete:true,text:'请完整重述要比较的城市、时间范围及气温指标。'}
    question=answer.trim()
  }
  return weatherComparisonTargets(question) ?? (input.continuation ? {incomplete:true,text:'请完整重述要比较的城市、时间范围及气温指标。'} : null)
}

// Read-only presentation consumes only the previously verified projection.
// A missing city never participates in ranking; do not assert an overall
// comparison unless every requested object has a proved comparable metric.
export function weatherComparisonAnswer(request, ledger) {
  const completed=[], lines=[]
  for (const target of request.targets) {
    const goal=ledger.goals.find(g=>g.id===target.id)
    const result=goal?.status==='done'?goal.evidence.output:null
    if (!result) {
      lines.push(`${target.location}：${goal?.status==='unknown'?'本轮回执未能确认':'本轮未取得有效结果'}。`)
      continue
    }
    completed.push({target,result})
    lines.push(`${target.location}（${result.timezone}，当地观测时间 ${result.observedAt.replace('T',' ')}）`)
    if (result.forecast) for (const item of result.forecast) lines.push(`${item.date}：${item.condition}，${item.low}～${item.high}${item.rainChance?'，降雨概率 '+item.rainChance:''}`)
    else if (target.metric) lines.push(`${{temperature:'当前气温',todayHigh:'当天最高气温',todayLow:'当天最低气温'}[target.metric]}：${result[target.metric]}`)
    else lines.push(`${result.condition}，最低 ${result.todayLow}，最高 ${result.todayHigh}${result.temperature?'，当前 '+result.temperature:''}。`)
  }
  const complete=completed.length===request.targets.length
  if (!complete) lines.push('结果不完整，无法确认所有指定城市的比较结论。')
  else if (request.comparison) {
    const values=completed.map(({target,result})=>({location:target.location,temp:Number.parseFloat(result[target.metric])}))
    const best=(request.comparison==='highest'?Math.max:Math.min)(...values.map(value=>value.temp))
    lines.push(`${values.filter(value=>value.temp===best).map(value=>value.location).join('、')}的所选气温${request.comparison==='highest'?'最高':'最低'}（${best}°C${values.filter(value=>value.temp===best).length>1?'，并列':''}）。`)
  }
  if (completed.length) lines.push('各城市按当地日期与观测时间显示，非统一观测时刻。')
  return {text:lines.join('\n'),complete,completed:completed.length,unknown:ledger.goals.some(goal=>goal.status==='unknown')}
}
