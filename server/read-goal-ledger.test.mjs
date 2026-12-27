import { test } from 'node:test'
import assert from 'node:assert/strict'
import { projectReadGoalLedger } from './read-goal-ledger.mjs'
import { executablePlan, matchesStep, stepArgs } from './executable-plan.mjs'
import { stockQueryCodes, weatherLocationMatches } from './tools.mjs'

const scope='trusted-current-turn'
const call=(id,name,args,s=scope)=>({scope:s,type:'tool.call',data:{callId:id,name,args}})
const result=(id,name,output,ok=true,s=scope)=>({scope:s,type:'tool.result',data:{callId:id,name,ok,output}})
const weather=(id,location)=>({id,goal:`查${location}天气`,name:'get_weather',location})
const stock=(id,symbol)=>({id,goal:`查${symbol}股价`,name:'stock_quote',symbol})
const getStatuses=ledger=>ledger.goals.map(goal=>goal.status)
// A small deterministic *fixture* adapter, not an additional production
// parser/verifier. P1b will bind existing delivery-evidence and the approved
// capability parser. Stock fixture uses explicit unambiguous code only.
const adapters={
  matches(target,args) {
    if(target.name==='get_weather')return args.location===target.location
    if(target.name==='stock_quote')return stockQueryCodes(args.symbols).includes(target.symbol)
    if(target.name==='read_url')return args.url===target.url
    if(target.name==='calculate')return args.expression===target.expression
    return false
  },
  prove(target,receipt) {
    const output=receipt.output
    if(target.name==='get_weather' && weatherLocationMatches(target.location,output?.location) && typeof output?.temperature==='string' && /\d/.test(output.temperature)) return {output:{location:output.location,temperature:output.temperature}}
    if(target.name==='stock_quote') {
      const quotes=output?.quotes?.filter(q=>q.code===target.symbol&&Number.isFinite(q.price))??[]
      if(quotes.length===1)return {output:quotes[0]}
    }
    if(target.name==='read_url'&&output?.url===target.url&&typeof output.text==='string'&&output.text.trim())return {output:{url:output.url,text:output.text}}
    if(target.name==='calculate'&&output?.expression===receipt.args.expression&&Number.isFinite(output.result))return {output}
    return null
  },
}
const project=(targets,events,extra={})=>projectReadGoalLedger({scope,targets,events,...adapters,...extra})
const beijing=weather('bj','北京'), shanghai=weather('sh','上海')
const bcall=id=>call(id,'get_weather',{location:'北京'}), scall=id=>call(id,'get_weather',{location:'上海'})
const br=id=>result(id,'get_weather',{location:'北京,中国',temperature:'25°C'}), sr=id=>result(id,'get_weather',{location:'上海,中国',temperature:'18°C'})

test('one successful city cannot settle the other; failed independent read remains missing',()=>{
  const events=[bcall('a'),br('a'),scall('b'),result('b','get_weather',{error:'offline'},false)]
  const ledger=project([beijing,shanghai],events)
  assert.deepEqual(getStatuses(ledger),['done','missing'])
  assert.equal(ledger.goals[0].evidence.callId,'a')
  assert.deepEqual(ledger.goals[0].evidence.args,{location:'北京'})
  assert.deepEqual(ledger.goals[0].evidence.output,{location:'北京,中国',temperature:'25°C'})
  assert.equal(ledger.goals[1].reason,'read-failed')
  assert.equal(ledger.goals[1].evidence,undefined)
  const independent=project([shanghai,beijing],[scall('b'),result('b','get_weather',{error:'offline'},false),bcall('a'),br('a')])
  assert.deepEqual(getStatuses(independent),['missing','done'])
  const recovered=project([beijing,shanghai],[...events,scall('c'),sr('c'),bcall('d'),br('d')])
  assert.deepEqual(getStatuses(recovered),['done','done'])
  assert.deepEqual(recovered.goals.map(g=>g.evidence.callId),['a','c'],'later receipts do not duplicate settled objective evidence')
})

test('grouped stock call needs separately proven output for every explicit ticker',()=>{
  const A=stock('a','usaapl'),B=stock('b','usmsft')
  const events=[call('stocks','stock_quote',{symbols:'usaapl,usmsft'}),result('stocks','stock_quote',{quotes:[{code:'usaapl',price:100},{code:'usnvda',price:50}]})]
  const ledger=project([A,B],events)
  assert.deepEqual(getStatuses(ledger),['done','unknown'])
  assert.deepEqual(ledger.goals[0].evidence.output,{code:'usaapl',price:100})
  assert.equal(ledger.goals[1].evidence,undefined)
  const full=project([A,B],[events[0],result('stocks','stock_quote',{quotes:[{code:'usaapl',price:100},{code:'usmsft',price:200}]})])
  assert.deepEqual(getStatuses(full),['done','done'])
  assert.deepEqual(full.goals.map(g=>g.evidence.output.code),['usaapl','usmsft'])
  const subset=project([A,B],[call('stocks','stock_quote',{symbols:'usaapl'}),result('stocks','stock_quote',{quotes:[{code:'usaapl',price:100},{code:'usmsft',price:200}]})])
  assert.deepEqual(getStatuses(subset),['done','missing'],'tool output alone cannot prove an unrequested argument')
})

test('different scope, wrong call id or name, duplicate and incomplete receipts cannot prove completion',()=>{
  for(const events of [
    [bcall('x'),sr('x')],
    [bcall('x'),br('different')],
    [bcall('x'),br('x'),br('x')],
    [bcall('x'),bcall('x'),br('x')],
    [bcall('x')],
    [br('x'),bcall('x')],
    [br('x')],
  ])assert.deepEqual(getStatuses(project([beijing],events)),['unknown'])
  const other=[call('x','get_weather',{location:'北京'},'previous-turn'),result('x','get_weather',{location:'北京,中国',temperature:'25°C'},true,'previous-turn')]
  assert.deepEqual(getStatuses(project([beijing],other)),['missing'])
  assert.deepEqual(getStatuses(project([beijing],[bcall('x'),result('x','get_weather',{location:'北京,中国',temperature:'25°C'},true,'previous-turn')])),['unknown'])
  assert.deepEqual(getStatuses(project([{...beijing,status:'done'}],[])),['missing'],'a claimed target status is not a receipt')
  assert.deepEqual(getStatuses(project([beijing],[{scope:'previous-turn',type:'close'},bcall('x'),br('x')])),['done'])
  assert.deepEqual(getStatuses(project([beijing],[bcall('x'),result('x','read_url',{url:'https://www.iana.org',text:'row'})])),['unknown'])
  assert.deepEqual(getStatuses(project([beijing],[bcall('x'),{scope,type:'run.end'},br('x')])),['unknown'])
  assert.deepEqual(getStatuses(project([beijing],[{scope,type:'close'},bcall('x'),br('x')])),['missing'])
})

test('URL proof binds exact explicit URL and actual nonempty read content',()=>{
  const urls=['https://www.iana.org/domains','https://www.iana.org/time-zones']
  const targets=urls.map((url,id)=>({id,name:'read_url',goal:url,url}))
  const events=[call('u','read_url',{url:urls[0]}),result('u','read_url',{url:urls[1],text:'different page'}),call('v','read_url',{url:urls[1]}),result('v','read_url',{url:urls[1],text:'actual content'})]
  assert.deepEqual(getStatuses(project(targets,events)),['unknown','done'])
})

test('existing executable-plan dependency must use strictly earlier exact successful prior receipt',()=>{
  const question='先计算2+2，然后计算上一步加5'
  const plan=executablePlan(question)
  const targets=plan.steps.map((step,index)=>({...step,goal:plan.tasks[index].goal,dependsOn:step.suffix?[plan.steps[index-1].id]:[]}))
  const calcAdapters={matches(target,args,deps){return matchesStep(target,target.goal,'calculate',args,deps.map(d=>({name:d.name,ok:true,output:d.output})),question)},
    prove(target,receipt,deps){const expected=stepArgs(target,deps.map(d=>({name:d.name,ok:true,output:d.output})))?.expression;return expected===receipt.output?.expression&&Number.isFinite(receipt.output.result)?{output:receipt.output}:null}}
  const a=call('first','calculate',{expression:'2+2'}), b=result('first','calculate',{expression:'2+2',result:4})
  const c=call('second','calculate',{expression:'4+5'}), d=result('second','calculate',{expression:'4+5',result:9})
  assert.deepEqual(getStatuses(project(targets,[a,b,c,d],calcAdapters)),['done','done'])
  assert.deepEqual(getStatuses(project(targets,[a,result('first','calculate',{error:'failed'},false),c,d],calcAdapters)),['missing','blocked'])
  assert.deepEqual(getStatuses(project(targets,[a,c,d,b],calcAdapters)),['done','unknown'])
  assert.deepEqual(getStatuses(project(targets,[a,b,call('second','calculate',{expression:'400+5'}),d],calcAdapters)),['done','missing'])
})

test('unknown/forward dependency, unsupported targets and mixed writes fail closed; no execution callbacks',()=>{
  let proofCalls=0
  const extra={prove(){proofCalls++;return {output:{}}}}
  const unknown={id:'x',goal:'未知目标'}
  const forward={...beijing,dependsOn:['sh']}
  assert.deepEqual(getStatuses(project([unknown,forward,shanghai],[bcall('a'),br('a')],extra)),['unknown','blocked','missing'])
  assert.equal(proofCalls,0)
  assert.equal(project([{id:'write',name:'create_automation'}],[],extra).supported,false)
  assert.equal(project([beijing],[bcall('a'),br('a'),call('w','create_automation',{goal:'x'})],extra).supported,false)
  assert.equal(project([beijing,{...shanghai,id:'bj'}],[],extra).supported,false)
  assert.equal(proofCalls,0)
  assert.deepEqual(getStatuses(project([beijing],[bcall('a'),br('a')],{prove:()=>true})),['unknown'],'boolean is not same-object evidence')
  assert.deepEqual(getStatuses(project([beijing],[bcall('a'),br('a')],{prove:()=>({output:null})})),['unknown'])
  assert.deepEqual(getStatuses(project([beijing],[call('a','get_weather',{location:'北京',unexpected:true}),br('a')],extra)),['missing'])
})

test('ledger neither mutates caller state nor grants tool access or retries',()=>{
  const targets=[beijing,shanghai],events=[bcall('a'),br('a')]
  const prior=structuredClone({targets,events})
  const ledger=project(targets,events)
  assert.deepEqual({targets,events},prior)
  assert.deepEqual(getStatuses(ledger),['done','missing'])
  assert.equal(Object.hasOwn(ledger,'nextCall'),false)
  assert.equal(Object.hasOwn(ledger.goals[1],'retry'),false)
})
