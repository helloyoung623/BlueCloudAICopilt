import {test} from 'node:test'
import assert from 'node:assert/strict'
import {weatherReadMatches,weatherReadProof} from './weather-read-evidence.mjs'
import {projectReadGoalLedger} from './read-goal-ledger.mjs'

const target=(cityKey='北京',location=cityKey,period='local-today',metric=null,days=1)=>({id:cityKey,name:'get_weather',goal:location+'天气',cityKey,location,period,metric,days})
const sample={location:'北京, 北京, 中国',timezone:'Asia/Shanghai',observedAt:'2026-12-27T15:00',condition:'晴',temperature:'12°C',todayHigh:'15°C',todayLow:'3°C'}
const receipt=(t,output=sample,args={location:t.location,days:t.days})=>({name:'get_weather',callId:'actual',args,output})
const forecast=[{date:'2026-12-27',condition:'晴',high:'15°C',low:'3°C',rainChance:'0%'},{date:'2026-12-28',condition:'小雨',high:'12°C',low:'4°C',rainChance:'80%'},{date:'2026-12-29',condition:'阴',high:'9°C',low:'-2°C',rainChance:'10%'}]

test('weather adapter requires exact original argument and original forecast span',()=>{
 const t=target()
 assert.equal(weatherReadMatches(t,{location:'北京'}),true)
 assert.equal(weatherReadMatches(t,{location:'北京西站'}),false)
 assert.equal(weatherReadMatches(t,{location:'上海'}),false)
 assert.equal(weatherReadMatches(t,{location:'Beijing'}),false,'no model-generated alias substitution')
 assert.equal(weatherReadMatches(t,{location:'北京',days:3}),false)
 assert.equal(weatherReadMatches(target('北京','北京','forecast-from-local-today',null,3),{location:'北京',days:2}),false)
 assert.equal(weatherReadMatches(target('北京','北京','forecast-from-local-today',null,3),{location:'北京',days:3}),true)
 assert.equal(weatherReadMatches(target('未知','未知'),{location:'未知'}),false)
})

test('same-object receipt, local-time zone/observation and requested exact metric cannot be substituted',()=>{
 const t=target('北京','北京','local-today','todayHigh')
 const verified=weatherReadProof(t,receipt(t));assert.equal(verified.output.todayHigh,'15°C');assert.equal(verified.output.temperature,undefined)
 for(const output of [{...sample,location:'上海, 中国'},{...sample,location:'Beijing, United States'},{...sample,timezone:'America/New_York'},{...sample,observedAt:'2026-02-31T09:30'},{...sample,todayHigh:undefined},{...sample,todayHigh:'undefined°C'}]) assert.equal(weatherReadProof(t,receipt(t,output)),null)
 const current=target('北京','北京','current','temperature')
 assert.equal(weatherReadProof(current,receipt(current,{...sample,temperature:undefined})),null)
 assert.equal(weatherReadProof(current,receipt(current)).output.temperature,'12°C')
 assert.equal(weatherReadProof(target(),receipt(target(),{...sample,todayLow:undefined})),null)
})

test('explicit three-day forecast needs all consecutive local dates and genuine per-day values',()=>{
 const t=target('北京','北京','forecast-from-local-today',null,3)
 assert.deepEqual(weatherReadProof(t,receipt(t,{...sample,forecast})).output.forecast,forecast)
 for(const bad of [forecast.slice(0,2),[forecast[0],forecast[0],forecast[2]],[forecast[1],forecast[2],{...forecast[2],date:'2026-12-30'}],
   [forecast[0],{...forecast[1],high:undefined},forecast[2]],[forecast[0],{...forecast[1],low:'19°C'},forecast[2]],
   [forecast[0],{...forecast[1],condition:'天气代码 undefined'},forecast[2]]]) assert.equal(weatherReadProof(t,receipt(t,{...sample,forecast:bad})),null)
 assert.equal(weatherReadProof(t,receipt(t,sample)),null,'current temperature is not a forecast')
 const endOfMonth={...sample,observedAt:'2026-12-31T23:00',forecast:forecast.map((row,index)=>({...row,date:['2026-12-31','2027-01-01','2027-01-02'][index]}))}
 assert.equal(weatherReadProof(t,receipt(t,endOfMonth)).output.forecast[2].date,'2027-01-02')
})

test('strict geographic qualification for Chongqing, Hong Kong and Singapore avoids unqualified or different-region matches',()=>{
 const cq=target('重庆','Chongqing','current','temperature')
 const h=target('香港','Hong Kong','current','temperature')
 const sg=target('新加坡','Singapore','current','temperature')
 assert.ok(weatherReadProof(cq,receipt(cq,{...sample,location:'重庆, 重庆, 中国'})))
 assert.ok(weatherReadProof(cq,receipt(cq,{...sample,location:'Chongqing, Chongqing, China'})))
 assert.equal(weatherReadProof(cq,receipt(cq,{...sample,location:'Chongqing, United States'})),null)
 assert.equal(weatherReadProof(cq,receipt(cq,{...sample,location:'重庆'})),null)
 assert.ok(weatherReadProof(h,receipt(h,{...sample,location:'香港, 香港特别行政区, 中国',timezone:'Asia/Hong_Kong'})))
 assert.ok(weatherReadProof(h,receipt(h,{...sample,location:'Hong Kong, Hong Kong',timezone:'Asia/Hong_Kong'})))
 assert.equal(weatherReadProof(h,receipt(h,{...sample,location:'香港, United States',timezone:'Asia/Hong_Kong'})),null)
 assert.ok(weatherReadProof(sg,receipt(sg,{...sample,location:'Singapore, Singapore',timezone:'Asia/Singapore'})))
 assert.equal(weatherReadProof(sg,receipt(sg,{...sample,location:'Singapore, United States',timezone:'Asia/Singapore'})),null)
})

test('actual pure weather adapter + goal ledger: one city or a mismatched forecast cannot prove both',()=>{
 const a=target('北京','北京','forecast-from-local-today',null,3),b=target('上海','Shanghai','forecast-from-local-today',null,3)
 const scope='one-trusted-turn'
 const call=(id,t)=>({scope,type:'tool.call',data:{callId:id,name:t.name,args:{location:t.location,days:t.days}}})
 const result=(id,output)=>({scope,type:'tool.result',data:{callId:id,name:'get_weather',ok:true,output}})
 const events=[call('one',a),result('one',{...sample,forecast}),call('two',b),result('two',{...sample,location:'上海, 中国',forecast:forecast.slice(0,2)})]
 const project=events=>projectReadGoalLedger({scope,targets:[a,b],events,matches:weatherReadMatches,prove:weatherReadProof})
 assert.deepEqual(project(events).goals.map(g=>g.status),['done','unknown'])
 const complete=project([...events,call('three',b),result('three',{...sample,location:'上海, 中国',forecast})])
 assert.deepEqual(complete.goals.map(g=>g.status),['done','done'])
 assert.deepEqual(complete.goals.map(g=>g.evidence.callId),['one','three'])
 assert.equal(complete.goals[1].evidence.output.location,'上海, 中国')
})
