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
