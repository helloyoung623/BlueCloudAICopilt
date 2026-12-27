import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { MemorySaver } from '@langchain/langgraph'
import { verifyDelivery, explicitCalculation } from './delivery-evidence.mjs'
import { executablePlan, recordStep } from './executable-plan.mjs'
import { buildChatGraph, initialChatState } from './agent-graph.mjs'
import { createTaskOutcome } from './task-outcome.mjs'
import { htmlToPlain, plainToHtml, stripPlanJson } from './chat-text.mjs'
import { buildPlanRound, describeToolAction } from './chat-plan-labels.mjs'
import { selectToolSchemas, stockQueryCodes, weatherLocationMatches } from './tools.mjs'

const budget='计算8000元扣除3268元与1725元后的余额。'
const expression='8000-3268-1725'
const calc=(expression,result,raw=true)=>({name:'calculate',ok:true,output:{expression,result},...(raw?{raw:JSON.stringify({expression})}:{})})
const single=(question,toolLog)=>({input:{lastUserContent:question},toolLog})
const call=(expr)=>({id:randomUUID(),type:'function',function:{name:'calculate',arguments:JSON.stringify({expression:expr})}})

test('明确算式与预算扣减才要求当前计算证据；写作、例子、纯整理不强制工具',()=>{
  assert.equal(explicitCalculation(budget).expression,expression)
  assert.equal(explicitCalculation('请你计算 1+1 等于多少？').expression,'1+1')
  assert.equal(explicitCalculation('预算8000元，扣除3268元与1725元，计算余额，再给出建议。').extra,true)
  for(const q of ['写一篇关于计算8000-3268-1725的说明','总结以下记录：余额3007元','解释计算器如何工作','写一句办公室问候语','计算预算的流程是什么']) {
    assert.equal(explicitCalculation(q),null)
    assert.equal(verifyDelivery(single(q,[]),'余额为3007元。'),null)
  }
  const quoted=plan('总结以下文字：先计算2+2，然后计算4+5',[])
  assert.equal(verifyDelivery(quoted,'文字总结：包含两个算式。'),null)
})

test('同目标整数精确核对；3006/2000、历史或中间数字不能抵账',()=>{
  const state=single(budget,[calc(expression,3007)])
  const good='剩余预算为3,007元。'
  assert.deepEqual(verifyDelivery(state,good),{text:good})
  for(const answer of ['余额为3006元。','余额为2000元。','原始支出3007元；剩余预算2000元。','中间余额3007元，最后2000元。','如果余额3007元，后续再说。']) {
    const result=verifyDelivery(state,answer)
    assert.match(result.text,/8000-3268-1725 = 3007 元/)
    assert.doesNotMatch(result.text,/3006|2000/)
    assert.equal(result.status,undefined)
  }
  for(const toolLog of [[],[calc('3000+7',3007)],[{...calc(expression,3007),ok:false}]]) {
    const result=verifyDelivery(single(budget,toolLog),'剩余预算3007元。')
    assert.equal(result.status,'failed')
    assert.doesNotMatch(result.text,/3007/)
  }
  assert.equal(verifyDelivery(single(budget,[{name:'create_automation',ok:true,output:{created:true}}]),'任务已创建。'),null)
  const fraction=single('计算1/3，保留2位小数',[calc('1/3',1/3)])
  assert.equal(verifyDelivery(fraction,'计算结果为0.33。').text,'计算结果为0.33。')
  assert.match(verifyDelivery(fraction,'计算结果为0。').text,/保留 2 位小数为 0.33/)
  const math=single('计算2+2',[calc('2+2',4)])
  assert.match(verifyDelivery(math,'上一次2+2=4，这一次5。').text,/计算结果：2\+2 = 4/)
})

function plan(question,inputs) {
  const {tasks,steps}=executablePlan(question)
  let planSteps=steps
  const toolLog=inputs.map(({name,args,output},i)=>{
    const callId='actual-'+i
    const receipt={name,callId,ok:true,raw:JSON.stringify(args),output}
    planSteps=recordStep(planSteps,i,callId,i,{ok:true,output})
    return receipt
  })
  return {input:{lastUserContent:question},tasks,planSteps,toolLog}
}

test('多目标绑定实际 callId/logIndex、表达式和对应文字；已证实子项保留',()=>{
  const q='先计算2+2，然后计算4+5'
  const payload=[{name:'calculate',args:{expression:'2+2'},output:{expression:'2+2',result:4}},
    {name:'calculate',args:{expression:'4+5'},output:{expression:'4+5',result:9}}]
  const state=plan(q,payload)
  const correct='第一步结果为 4，第二步结果为 9。'
  assert.equal(verifyDelivery(state,correct).text,correct)
  const wrong=verifyDelivery(state,'第一步结果为9，第二步结果为4。')
  assert.match(wrong.text,/第1步计算结果：2\+2 = 4/)
  assert.match(wrong.text,/第2步计算结果：4\+5 = 9/)
  assert.equal(wrong.status,undefined)
  const partial=verifyDelivery(plan(q,payload.slice(0,1)),'第一步4，第二步9，全部完成。')
  assert.equal(partial.status,'partial')
  assert.match(partial.text,/2\+2 = 4/)
  assert.doesNotMatch(partial.text,/4\+5 = 9|全部完成/)
  const broken=plan(q,payload)
  broken.toolLog[0].callId='foreign'
  broken.toolLog[1].callId='different'
  assert.equal(verifyDelivery(broken,correct).status,'unknown')
})

test('绑定查询结果只用各自目标的实际回执；别城市的气温不能证明本目标',()=>{
  const q='先查北京天气，然后查上海天气'
  const payload=[{name:'get_weather',args:{location:'北京'},output:{location:'北京,中国',temperature:'25°C'}},
    {name:'get_weather',args:{location:'上海'},output:{location:'上海,中国',temperature:'18°C'}}]
  const state=plan(q,payload)
  const good='北京25°C；上海18°C。'
  assert.equal(verifyDelivery(state,good).text,good)
  const wrong=verifyDelivery(state,'北京18°C；上海25°C。')
  assert.match(wrong.text,/北京：当前气温 25°C/)
  assert.match(wrong.text,/上海：当前气温 18°C/)
  assert.equal(wrong.status,'partial')
  state.toolLog[1].raw=JSON.stringify({location:'北京'})
  const result=verifyDelivery(state,good)
  assert.equal(result.status,'partial')
  assert.doesNotMatch(result.text,/上海：当前气温/)
})

async function realRound(question,replies,{stop=false,active=['calculate'], executionLimits}={}) {
  const events=[], outcome=createTaskOutcome(), controller=new AbortController()
  let requests=0,rewrites=0
  const ctx={executionLimits,isClosed:()=>controller.signal.aborted,signal:controller.signal,activeTools:selectToolSchemas({activeToolNames:active},false),
    callModel:async()=>{ requests++; assert.ok(replies.length,'unexpected model call'); return replies.shift() },
    rewriteAnswer:async()=>{ rewrites++; return '' }, generateFollowUps:async()=>[],
    taskSignal:signal=>outcome.event('task.signal',signal),
    emit(type,data){events.push({type,data});outcome.event(type,data);if(stop&&type==='tool.result')controller.abort()},
    htmlToPlain,plainToHtml,stripPlanJson,buildPlanRound,describeToolAction}
  await buildChatGraph(ctx,{checkpointer:new MemorySaver()}).invoke(initialChatState({lastUserContent:question,activeToolNames:active},[
    {role:'system',content:''},{role:'user',content:question},
  ]),{configurable:{thread_id:randomUUID()}})
  if(stop) outcome.event('close')
  return {events,outcome:outcome.finish(),requests,rewrites,end:events.find(e=>e.type==='run.end')?.data}
}
const answer=text=>({text,textChunks:[text],toolCalls:[]})
const tools=(...toolCalls)=>({text:'',textChunks:[],toolCalls})

test('真实graph：错误数值不流出，已验真值确定性纠正，不增加工具或模型调用',async()=>{
  for(const wrong of ['剩余预算为3006元。','剩余预算为2000元。','原始支出3007元；剩余预算2000元。']) {
    const r=await realRound(budget,[tools(call(expression)),answer(wrong)])
    assert.equal(r.outcome.status,'completed')
    assert.equal(r.requests,2)
    assert.equal(r.rewrites,0)
    assert.equal(r.events.filter(e=>e.type==='tool.call').length,1)
    assert.match(r.end.plainText,/3007/)
    assert.doesNotMatch(r.end.plainText,/3006|2000/)
    assert.ok(r.events.filter(e=>e.type==='message.delta').every(e=>!/(?:3006|2000)/.test(e.data.text)))
  }
})

test('真实graph：独立轮次的历史结果不能借作当前证据，停止仍优先，不影响写作',async()=>{
  const first=await realRound(budget,[tools(call(expression)),answer('剩余预算为3007元。')])
  assert.equal(first.outcome.status,'completed')
  const second=await realRound(budget,[answer('剩余预算为3007元。')],{active:[]})
  assert.equal(second.outcome.status,'failed')
  assert.equal(second.outcome.reason,'missing_delivery_evidence')
  assert.doesNotMatch(second.end.plainText,/3007/)
  const other=await realRound(budget,[tools(call('3000+7')),answer('剩余预算为3007元。')],{executionLimits:{calls:1}})
  assert.equal(other.outcome.status,'failed')
  assert.equal(other.events.filter(e=>e.type==='tool.call').length,1)
  const stopped=await realRound(budget,[tools(call(expression))],{stop:true})
  assert.equal(stopped.outcome.status,'cancelled')
  assert.equal(stopped.end,undefined)
  const plain=await realRound('写一句办公室问候语',[answer('大家早上好，祝工作顺利。')],{active:[]})
  assert.equal(plain.outcome.status,'completed')
  assert.equal(plain.end.plainText,'大家早上好，祝工作顺利。')
})

test('明确单项漏算、算错对象时按原话补做一次，核验前不输出模型猜测', async () => {
  for (const [question, expected, result, earlier] of [
    [budget, expression, '3007', []],
    ['预算8000元，扣除3268元和1725元，还剩多少钱？', expression, '3007', [tools(call('3000+7'))]],
    ['请计算 1500 × 12.5%', '1500*12.5%', '187.5', []],
    ['计算 1÷3，保留2位小数', '1/3', '0.33', []],
  ]) {
    const round = await realRound(question, [...earlier, answer('计算结果是999999。')])
    assert.equal(round.outcome.status, 'completed')
    assert.equal(round.requests, earlier.length + 1)
    assert.equal(round.rewrites, 0)
    const calls = round.events.filter(e => e.type === 'tool.call')
    assert.equal(calls.length, earlier.length + 1)
    assert.deepEqual(calls.at(-1).data.args, { expression: expected })
    assert.ok(round.end.plainText.includes(result))
    assert.ok(!round.events.some(e => e.type === 'message.delta' && e.data.text.includes('999999')))
  }
})

test('补算不重试失败工具，不绕过取消或预算，也不从文案、否定和复合指令中抽算式', async () => {
  const failed = await realRound('计算1/0', [tools(call('1/0')), answer('计算结果是123。')])
  assert.equal(failed.events.filter(e => e.type === 'tool.call').length, 1)
  assert.equal(failed.outcome.status, 'failed')
  assert.match(failed.end.plainText, /除数为零/)
  const invalid = await realRound('计算200+15%', [answer('答案是230。')])
  assert.equal(invalid.outcome.status, 'failed')
  assert.match(invalid.end.plainText, /百分比运算有歧义/)
  assert.doesNotMatch(invalid.end.plainText, /230/)
  const stopped = await realRound(budget, [answer('计算完毕。')], { stop: true })
  assert.equal(stopped.outcome.status, 'cancelled')
  assert.equal(stopped.end, undefined)
  for (const q of ['请改写“计算1+2”', '不要计算1+2', '计算 1 2+3', '计算1+2并写一段说明']) {
    const round = await realRound(q, [answer('这是按要求整理的说明。')])
    assert.ok(!round.events.some(e => e.type === 'tool.call'))
  }
})

test('已绑定的时间与报价不能只调用而不交付对应数值',()=>{
  const time=plan('先查询当前时间，然后计算2+2',[
    {name:'get_current_time',args:{},output:{datetime:'2026/12/27星期日 17:25:30',timezone:'Asia/Shanghai'}},
    {name:'calculate',args:{expression:'2+2'},output:{expression:'2+2',result:4}},
  ])
  // The result is the real minute, not a value from another goal.
  const good='北京时间17:25，第二步计算结果为4。'
  assert.equal(verifyDelivery(time,good).text,good)
  const wrong=verifyDelivery(time,'北京时间17:15，第二步计算结果为4。')
  assert.match(wrong.text,/17:25:30/)
  assert.doesNotMatch(wrong.text,/17:15/)
  assert.equal(wrong.status,'partial')
  const stocks=plan('先查询usAAPL股价，然后查询usMSFT股价',[
    {name:'stock_quote',args:{symbols:'usAAPL'},output:{quotes:[{name:'苹果',code:'AAPL',price:120}]}},
    {name:'stock_quote',args:{symbols:'usMSFT'},output:{quotes:[{name:'微软',code:'MSFT',price:220}]}},
  ])
  const accurate='苹果股价120；微软股价220。'
  assert.equal(verifyDelivery(stocks,accurate).text,accurate)
  const swapped=verifyDelivery(stocks,'苹果股价220；微软股价120。')
  assert.match(swapped.text,/苹果：120/)
  assert.match(swapped.text,/微软：220/)
  assert.equal(swapped.status,'partial')
})

test('规范化地名和标准ticker严格绑定；相同数量、不同地点、时区或秒数不抵账',()=>{
  assert.equal(weatherLocationMatches('北京市','Beijing, China'),true)
  assert.equal(weatherLocationMatches('北京','北京,北京市,中国'),true)
  assert.equal(weatherLocationMatches('巴黎','Paris, Texas, United States'),false)
  assert.equal(weatherLocationMatches('北京','上海,中国'),false)
  assert.deepEqual(stockQueryCodes('纳指'),['usIXIC'])
  const w=plan('先查北京天气，然后查上海天气',[
    {name:'get_weather',args:{location:'北京'},output:{location:'Shanghai, China',temperature:'25°C'}},
    {name:'get_weather',args:{location:'上海'},output:{location:'上海,上海市,中国',temperature:'18°C'}},
  ])
  const weather=verifyDelivery(w,'北京25°C；上海18°C。')
  assert.equal(weather.status,'partial')
  assert.doesNotMatch(weather.text,/北京：当前气温/)
  const s=plan('先查询usAAPL股价，然后查询usMSFT股价',[
    {name:'stock_quote',args:{symbols:'usAAPL'},output:{quotes:[{name:'微软',code:'MSFT',price:120}]}},
    {name:'stock_quote',args:{symbols:'usMSFT'},output:{quotes:[{name:'微软',code:'MSFT',price:220}]}},
  ])
  const stock=verifyDelivery(s,'苹果股价120；微软股价220。')
  assert.equal(stock.status,'partial')
  assert.doesNotMatch(stock.text,/120/)
  const t=plan('先查询当前时间（精确到秒），然后计算2+2',[
    {name:'get_current_time',args:{},output:{datetime:'2026/12/27星期日 17:25:30',timezone:'Asia/Shanghai'}},
    {name:'calculate',args:{expression:'2+2'},output:{expression:'2+2',result:4}},
  ])
  for(const wrong of ['北京时间17:25，第二步计算结果为4。','北京时间17:25:09，第二步计算结果为4。']) {
    const result=verifyDelivery(t,wrong)
    assert.match(result.text,/17:25:30/)
    assert.doesNotMatch(result.text,/17:25:09/)
  }
  const tzone=plan('先查询当前时间 Asia/Tokyo，然后查询北京时间',[
    {name:'get_current_time',args:{timezone:'Asia/Tokyo'},output:{datetime:'2026/12/27星期日 17:25:30',timezone:'Asia/Tokyo'}},
    {name:'get_current_time',args:{timezone:'Asia/Shanghai'},output:{datetime:'2026/12/27星期日 17:25:30',timezone:'Asia/Shanghai'}},
  ])
  const same='当前时间17:25:30。'
  const substituted=verifyDelivery(tzone,same)
  assert.notEqual(substituted.text,same)
  assert.match(substituted.text,/Asia\/Tokyo/)
  assert.match(substituted.text,/Asia\/Shanghai/)
  tzone.toolLog[0].output.timezone='Asia/Shanghai'
  assert.equal(verifyDelivery(tzone,same).status,'partial')
})
