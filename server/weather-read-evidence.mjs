// Pure domain adapter for an explicit weather-comparison target. Only the
// trusted user-intent parser may provide these target descriptors. No fetch,
// new location lookup, scheduling, model request, retry or authorization.
import { readReceipt } from './delivery-evidence.mjs'

const ZONES = Object.freeze({
  北京:'Asia/Shanghai', 上海:'Asia/Shanghai', 广州:'Asia/Shanghai', 深圳:'Asia/Shanghai',
  成都:'Asia/Shanghai', 杭州:'Asia/Shanghai', 重庆:'Asia/Shanghai', 香港:'Asia/Hong_Kong',
  里斯本:'Europe/Lisbon', 伦敦:'Europe/London', 巴黎:'Europe/Paris', 纽约:'America/New_York',
  东京:'Asia/Tokyo', 首尔:'Asia/Seoul', 新加坡:'Asia/Singapore', 悉尼:'Australia/Sydney',
})
const METRICS = new Set(['temperature','todayHigh','todayLow',null])
const normalize = value => typeof value==='string' ? value.trim().toLowerCase().replace(/\s+/gu,' ') : ''
const temp = value => typeof value==='string' && /^-?\d+(?:\.\d+)?\s*°C$/u.test(value) && Number.isFinite(Number.parseFloat(value))
const condition = value => typeof value==='string' && Boolean(value.trim()) && !/undefined|null|NaN/u.test(value)

function validTarget(target) {
  if (target?.name!=='get_weather' || !Object.hasOwn(ZONES,target.cityKey) || !normalize(target.location)
      || !Number.isInteger(target.days) || target.days<1 || target.days>7 || !METRICS.has(target.metric)) return false
  return target.period==='forecast-from-local-today' ? target.days>1 && target.metric===null
    : target.days===1 && (target.period==='local-today' || target.period==='current'&&target.metric==='temperature')
}

// The parser preserves the user's original spelling in each target. Require
// precisely that object and period in the actual invocation; no substring
// matching a city within a larger or different location, no broadening days.
export function weatherReadMatches(target,args) {
  return validTarget(target) && normalize(args?.location)===normalize(target.location)
    && (args?.days??1)===target.days
}

function sameZone(actual,expected) {
  if (typeof actual!=='string' || !actual.trim()) return false
  try {
    const canonical = value => new Intl.DateTimeFormat('en',{timeZone:value}).resolvedOptions().timeZone
    return canonical(actual)===canonical(expected)
  } catch { return false }
}

function validDay(day) {
  if (typeof day!=='string' || !/^\d{4}-\d{2}-\d{2}$/u.test(day)) return false
  const value = new Date(day+'T00:00:00Z')
  return Number.isFinite(value.getTime()) && value.toISOString().slice(0,10)===day
}
function observationDay(value) {
  const day = typeof value==='string' && /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/u.exec(value)?.[1]
  return validDay(day)?day:null
}
function daysAfter(day,offset) {
  const value = new Date(day+'T00:00:00Z')
  value.setUTCDate(value.getUTCDate()+offset)
  return value.toISOString().slice(0,10)
}

// Existing weatherLocationMatches canonicalizes ordinary supported aliases and
// requires their country in the observed result. Three parser-approved cities
// require an extra conservative qualification before invoking that very same
// verifier: CQ/HK are absent from its alias table, and Singapore has no country
// qualifier. Never use an unqualified name or accept an unrelated country.
const SPECIAL = Object.freeze({
  重庆:{names:['重庆','重庆市','chongqing'],region:['中国','china'],qualified:'重庆, China'},
  香港:{names:['香港','香港市','hong kong'],region:['香港','hong kong','香港特别行政区','hong kong sar','中国','china'],qualified:null},
  新加坡:{names:['新加坡','新加坡市','singapore'],region:['新加坡','singapore'],qualified:'新加坡, Singapore'},
})
function sameWeatherObject(target,receipt) {
  const {args,output}=receipt
  const special = SPECIAL[target.cityKey]
  if (!special) {
    // Verify both the exact argument and the canonical parsed city, using the
    // already merged domain proof rather than duplicating it here.
    return readReceipt('get_weather',output,args,target.goal)
      && readReceipt('get_weather',output,{...args,location:target.cityKey},target.goal)
  }
  const [city,...regions]=String(output?.location??'').split(/[,，]/u).map(normalize).filter(Boolean)
  if (!special.names.includes(normalize(target.location)) || !special.names.includes(city)
      || !regions.length || !special.region.includes(regions.at(-1))) return false
  // Normalize ONLY after verifying the explicit city and actual last
  // geographic qualifier. Preserve the original receipt/output in evidence.
  const qualified=special.qualified??`香港, ${regions.at(-1)}`
  const location=`${target.cityKey}, ${regions.join(', ')}`
  return readReceipt('get_weather',{...output,location},{...args,location:qualified},target.goal)
}

/** Return a verified same-object projection, or null (unknown). */
export function weatherReadProof(target,receipt) {
  if (!weatherReadMatches(target,receipt?.args) || receipt.name!=='get_weather') return null
  const output=receipt.output
  if (!output || !sameZone(output.timezone,ZONES[target.cityKey]) || !sameWeatherObject(target,receipt)) return null
  const localDay=observationDay(output.observedAt)
  if (!localDay) return null
  const proof={location:output.location,timezone:output.timezone,observedAt:output.observedAt}
  if (target.period==='forecast-from-local-today') {
    if (!Array.isArray(output.forecast) || output.forecast.length!==target.days) return null
    const forecast=[]
    for (const [index,item] of output.forecast.entries()) {
      if (item?.date!==daysAfter(localDay,index) || !temp(item.high) || !temp(item.low)
          || Number.parseFloat(item.high)<Number.parseFloat(item.low) || !condition(item.condition)) return null
      forecast.push({date:item.date,condition:item.condition,high:item.high,low:item.low,
        ...(typeof item.rainChance==='string' && /^(?:100|\d{1,2})(?:\.\d+)?%$/u.test(item.rainChance) && Number.parseFloat(item.rainChance)<=100 ? {rainChance:item.rainChance}:{})})
    }
    return {output:{...proof,forecast}}
  }
  if (target.metric) {
    if (!temp(output[target.metric])) return null
    return {output:{...proof,[target.metric]:output[target.metric]}}
  }
  // A whole local-today weather request cannot be covered by a lone observed
  // temperature. Both daily range values and an actual weather condition are needed.
  if (!temp(output.todayHigh) || !temp(output.todayLow) || Number.parseFloat(output.todayHigh)<Number.parseFloat(output.todayLow)
      || !condition(output.condition)) return null
  return {output:{...proof,todayHigh:output.todayHigh,todayLow:output.todayLow,condition:output.condition,
    ...(temp(output.temperature)?{temperature:output.temperature}:{})}}
}
