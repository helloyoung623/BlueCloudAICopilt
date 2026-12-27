import {test} from 'node:test'
import assert from 'node:assert/strict'
import {stockReadGoals,stockReadGoalTurn,stockReadMatches,stockReadProof} from './stock-read-goals.mjs'
import {projectReadGoalLedger} from './read-goal-ledger.mjs'
import {executionBudget} from './execution-budget.mjs'

const scope='one-trusted-server-turn'
const start=(id,args,s=scope)=>({scope:s,type:'tool.call',data:{callId:id,name:'stock_quote',args}})
const finish=(id,quotes,ok=true,s=scope)=>({scope:s,type:'tool.result',data:{callId:id,name:'stock_quote',ok,output:{quotes}}})
const quote=(code,price=10)=>({code,name:code,price})
const good=stockReadGoals('查询 usAAPL 和 usMSFT 股价')
const a=good.targets[0],b=good.targets[1]
const symbols=goals=>goals?.targets.map(t=>t.symbol)
const ledger=(targets,events)=>projectReadGoalLedger({scope,targets,events,matches:stockReadMatches,prove:stockReadProof})
const statuses=value=>value.goals.map(g=>g.status)

test('closed explicit groups use only already supported stock codes/market aliases, never guess an unknown ticker or market',()=>{
 assert.deepEqual(symbols(good),['usaapl','usmsft'])
 assert.deepEqual(symbols(stockReadGoals('查询 usAAPL、usMSFT 行情')),['usaapl','usmsft'])
 assert.deepEqual(symbols(stockReadGoals('查询美股三大指数行情')),['usixic','usdji','usinx'])
 assert.deepEqual(symbols(stockReadGoals('查询美股和纳斯达克行情')),['usixic','usdji','usinx'],'duplicate alias within one object list does not create another goal')
 for(const q of ['查询 AAPL 和 MSFT 股价','查询苹果和微软股价','查询大盘和恒生指数行情','查询 usAAPL 和 不知道的代码 行情','查询 usAAPL 股价','解释查询股票行情的步骤','总结下面文字：查询美股行情','查询 usAAPL 和 usMSFT 股价，并推荐买入时间','查询 usAAPL 和 usMSFT 股价后发送给同事'])assert.equal(stockReadGoals(q),null,q)
})

test('compound goals come only from complete existing deterministic read steps; mixed writes, unresolved and repeated dependencies are excluded',()=>{
 const plan=stockReadGoals('先查询上证指数行情，然后查询恒生指数行情')
 assert.deepEqual(symbols(plan),['sh000001','hkhsi'])
 assert.deepEqual(plan.targets.map(t=>t.allowedSymbols),[['sh000001'],['hkhsi']])
 assert.equal(stockReadMatches(plan.targets[0],{symbols:'sh000001,hkHSI'}),false,'another step does not expand this invocation')
 for(const q of ['先查询上证指数行情，然后删除测试笔记A','先查询上证指数行情，然后根据上一步结果查询恒生指数行情','如果上涨，再查询恒生指数行情','先查询上证指数行情，然后查询上证指数行情','先查询上证指数行情，然后计算2+2','先查询上证指数行情，最后总结'])assert.equal(stockReadGoals(q),null,q)
 for(const flags of [{scheduled:true},{automationRun:true},{automationSeed:{}},{continuation:{}},{workbenchRound:true},{reportFormats:['pdf']},{materials:[]}])assert.equal(stockReadGoalTurn({lastUserContent:'查询美股行情',...flags}),null)
 assert.deepEqual(symbols(stockReadGoalTurn({lastUserContent:'查询美股行情'})),['usixic','usdji','usinx'])
})

test('one grouped actual receipt can prove a single object, not another market, unrelated code or a missing quote',()=>{
 const args={symbols:'usAAPL,usMSFT'}
 const call=start('group',args), partial=finish('group',[quote('AAPL',5),quote('NVDA',7)])
 const value=ledger(good.targets,[call,partial])
 assert.deepEqual(statuses(value),['done','unknown'])
 assert.deepEqual(value.goals[0].evidence.output,{quotes:[quote('AAPL',5)]})
 assert.equal(value.goals[1].evidence,undefined)
 const subset=ledger(good.targets,[start('one',{symbols:'usAAPL'}),finish('one',[quote('AAPL'),quote('MSFT')])])
 assert.deepEqual(statuses(subset),['done','missing'],'an unsolicited output cannot substitute for an actual object invocation')
 assert.deepEqual(statuses(ledger(good.targets,[start('bad',{symbols:'usAAPL,usMSFT,usNVDA'}),finish('bad',[quote('AAPL'),quote('MSFT')])])),['missing','missing'])
 assert.equal(stockReadMatches(a,{symbols:'usAAPL,未知'}),false)
 assert.equal(stockReadProof(b,{name:'stock_quote',args,output:{quotes:[quote('MSFT',NaN)]}}),null)
})

test('ambiguous short ticker across multiple markets is unknown; actual unambiguous full code proves only itself',()=>{
 const goals=stockReadGoals('查询 sh000001 和 sz000001 行情').targets
 const args={symbols:'sh000001,sz000001'},call=start('same-short',args)
 assert.deepEqual(statuses(ledger(goals,[call,finish('same-short',[quote('000001')])])),['unknown','unknown'])
 const full=ledger(goals,[call,finish('same-short',[quote('sh000001',100),quote('sz000001',200)])])
 assert.deepEqual(statuses(full),['done','done'])
 assert.deepEqual(full.goals.map(t=>t.evidence.output.quotes[0].price),[100,200])
 assert.deepEqual(statuses(ledger(goals,[call,finish('same-short',[quote('sh000001'),quote('sh000001'),quote('sz000001')])])),['unknown','done'])
 const independent=ledger(goals,[start('one',{symbols:'sh000001'}),finish('one',[quote('000001')])])
 assert.deepEqual(statuses(independent),['done','missing'],'same suffix is unambiguous only when actual invocation asked one object')
})

test('only trusted same-turn paired receipts count; stop or unknown completion creates no retry, dispatch or new permission',()=>{
 assert.deepEqual(statuses(ledger(good.targets,[start('a',{symbols:'usAAPL'},'old'),finish('a',[quote('AAPL')],true,'old')])),['missing','missing'])
 assert.deepEqual(statuses(ledger(good.targets,[start('a',{symbols:'usAAPL'}),{scope,type:'close'},finish('a',[quote('AAPL')]),start('b',{symbols:'usMSFT'}),finish('b',[quote('MSFT')])])),['unknown','missing'])
 const partial=ledger(good.targets,[start('a',{symbols:'usAAPL'}),finish('a',[],false)])
 assert.deepEqual(statuses(partial),['missing','missing'])
 assert.equal(partial.goals[0].reason,'read-failed')
 assert.equal(partial.goals[1].reason,'no-matching-receipt')
 assert.equal(Object.hasOwn(partial,'nextCall'),false)
 assert.equal(Object.hasOwn(partial.goals[1],'retry'),false)
 const mixed=ledger(good.targets,[{scope,type:'tool.call',data:{callId:'write',name:'create_automation',args:{goal:'anything'}}}])
 assert.equal(mixed.supported,false)
})

test('existing execution budget remains authoritative even if pure evidence has another missing independent target',async()=>{
 const state={input:{lastUserContent:'查询 usAAPL 和 usMSFT 股价'},toolLog:[]}
 const ctx={executionLimits:{calls:1},isClosed:()=>false}
 let invoked=0
 const budget=executionBudget(ctx,state)
 const first=await budget.run('stock_quote',{symbols:'usAAPL'},{},async()=>{invoked++;return {ok:true,output:{quotes:[quote('AAPL')]}}})
 assert.equal(invoked,1)
 assert.equal(first.ok,true)
 const later=executionBudget(ctx,{...state,execution:budget.snapshot()})
 const value=ledger(good.targets,[start('a',{symbols:'usAAPL'}),finish('a',first.output.quotes)])
 assert.deepEqual(statuses(value),['done','missing'])
 assert.equal(later.canRun('stock_quote',{symbols:'usMSFT'}),false,'missing goal cannot override existing budget')
 const stopped=executionBudget({...ctx,isClosed:()=>true},state)
 assert.equal(stopped.canRun('stock_quote',{symbols:'usMSFT'}),false,'stop precedes any future attempt')
 assert.equal(invoked,1)
})
