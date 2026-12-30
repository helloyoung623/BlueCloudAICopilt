import { test } from 'node:test'
import assert from 'node:assert/strict'
import {runDataTask,DATA_TASK_LIMITS} from './data-task-runtime.mjs'

const run=(code,inputs=[],limits)=>runDataTask({code,inputs,limits})
const done=result=>({ok:true,status:'completed',result})
const fail=status=>({ok:false,status})

test('动态合成数据：清洗、去重、关联、分组、统计、异常和空值识别，不依赖预设表',async()=>{
  const raw=Array.from({length:28},(_,i)=>({id:i%13,dept:' '+['产品','销售','运营'][i%3]+' ',amount:i%5===0?null:String(i*7+19)}))
  const items=raw.map(r=>({...r,dept:r.dept.trim(),amount:r.amount===null?null:Number(r.amount)}))
  assert.deepEqual(await run('return inputs.map(r=>({...r,dept:r.dept.trim(),amount:r.amount===null?null:Number(r.amount)}))',raw),done(items))
  assert.deepEqual(await run('return [...new Map(inputs.map(r=>[r.id,r])).values()]',items),done([...new Map(items.map(r=>[r.id,r])).values()]))
  const teams=[{dept:'产品',lead:'甲'},{dept:'销售',lead:'乙'},{dept:'运营',lead:'丙'}]
  assert.deepEqual(await run('return inputs.items.map(r=>({...r,lead:inputs.teams.find(t=>t.dept===r.dept).lead}))',{items,teams}),done(items.map(r=>({...r,lead:teams.find(t=>t.dept===r.dept).lead}))))
  assert.deepEqual(await run('return inputs.reduce((a,r)=>(a[r.dept]=(a[r.dept]||0)+(r.amount??0),a),{})',items),done(Object.fromEntries(teams.map(t=>[t.dept,items.filter(r=>r.dept===t.dept).reduce((n,r)=>n+(r.amount??0),0)]))))
  const values=items.flatMap(r=>r.amount===null?[]:[r.amount])
  assert.deepEqual(await run('const n=inputs.filter(x=>x!==null);return {sum:n.reduce((a,b)=>a+b,0),min:Math.min(...n),max:Math.max(...n),mean:n.reduce((a,b)=>a+b,0)/n.length}',items.map(r=>r.amount)),done({sum:values.reduce((a,b)=>a+b,0),min:Math.min(...values),max:Math.max(...values),mean:values.reduce((a,b)=>a+b,0)/values.length}))
  assert.deepEqual(await run('return inputs.filter(x=>x.amount>180).map(x=>x.id)',items),done(items.filter(x=>x.amount>180).map(x=>x.id)))
  assert.deepEqual(await run('return inputs.reduce((n,x)=>n+(x.amount===null),0)',items),done(items.filter(x=>x.amount===null).length))
})

test('没有宿主IO、Node、网络、WASM接口或文件导入',async()=>{
  const names=['process','require','module','Buffer','fetch','XMLHttpRequest','WebSocket','Deno','Bun','fs','global','console','WebAssembly','setTimeout','std','os']
  assert.deepEqual(await run('return Object.fromEntries(inputs.map(k=>[k,typeof globalThis[k]]))',names),done(Object.fromEntries(names.map(k=>[k,'undefined']))))
  assert.deepEqual(await run('return Function("return typeof process")()'),done('undefined'))
  assert.deepEqual(await run('return import("node:fs")'),fail('invalid_result'))
  assert.deepEqual(await run('return typeof inputs[0]', ['/authorized/path/example.csv']),done('string'))
  assert.deepEqual(await run('globalThis.localMarker=123;return 1'),done(1))
  assert.deepEqual(await run('return typeof globalThis.localMarker'),done('undefined'))
})

test('严格 JSON，拒绝未定义、NaN、Infinity、循环、函数、日期、getter、Promise',async()=>{
  for(const code of ['return undefined','return NaN','return Infinity','return 1n','return ()=>42','return new Date()','return {get x(){return 3}}','return Promise.resolve(3)','const a={};a.self=a;return a','return [1,,3]','return {value:undefined}']){
    assert.deepEqual(await run(code),fail('invalid_result'),code)
  }
  assert.deepEqual(await run('return {"__proto__": null, x:["你好",0,false,null]}'),done({x:['你好',0,false,null]}))
})

test('代码、输入和输出有硬限，调用者无法扩大；非法输入不执行',async()=>{
  assert.deepEqual(await run('return 1','x'.repeat(DATA_TASK_LIMITS.inputBytes),{inputBytes:Infinity}),fail('invalid_input'))
  assert.deepEqual(await run('return '+JSON.stringify('x'.repeat(DATA_TASK_LIMITS.codeBytes))),fail('invalid_input'))
  assert.deepEqual(await run('return 1',{value:undefined}),fail('invalid_input'))
  assert.deepEqual(await run('return 1',{get x(){throw Error('should not access')}}),fail('invalid_input'))
  assert.deepEqual(await run('return "中".repeat(30000)'),fail('invalid_result'))
  assert.deepEqual(await run('return "x".repeat(70000)',[],{outputBytes:100_000}),fail('invalid_result'))
  assert.deepEqual(await run('return "1234567890"',[],{outputBytes:10}),fail('invalid_result'))
})

test('实际worker限制内存、栈、CPU；失败后可正常继续',async()=>{
  assert.deepEqual(await run('const a=[];for(let i=0;i<1000;i++)a.push(new ArrayBuffer(1024*1024));return a.length'),fail('resource_limit'))
  assert.deepEqual(await run('function f(){return f()+1}return f()'),fail('resource_limit'))
  const start=Date.now()
  assert.deepEqual(await run('while(true){}',[],{timeoutMs:300}),fail('timeout'))
  assert.ok(Date.now()-start<3000)
  assert.deepEqual(await run('return 2+3'),done(5))
})

test('有界队列、排队取消、运行取消及清理，任务不并发复用同一实例',async()=>{
  const a=new AbortController(),b=new AbortController()
  const one=runDataTask({code:'while(true){}',inputs:[],signal:a.signal})
  const two=runDataTask({code:'return 2',inputs:[],signal:b.signal})
  const three=run('return 3')
  assert.deepEqual(await run('return 4'),fail('busy'))
  b.abort()
  assert.deepEqual(await two,fail('cancelled'))
  a.abort()
  assert.deepEqual(await one,fail('cancelled'))
  assert.deepEqual(await three,done(3))
  assert.deepEqual(await runDataTask({code:'return 9',inputs:[],signal:a.signal}),fail('cancelled'))
  assert.deepEqual(await run('return 5'),done(5))
})
