// Bounded, synchronous data computation. The host never evaluates the supplied JS.
// A fresh WebAssembly QuickJS interpreter runs in each disposable worker.
import { Worker } from 'node:worker_threads'

export const DATA_TASK_LIMITS = Object.freeze({
  timeoutMs: 10_000, inputBytes: 128 * 1024, outputBytes: 64 * 1024,
  codeBytes: 16 * 1024, memoryBytes: 16 * 1024 * 1024, stackBytes: 256 * 1024,
})
const MAX_QUEUED = 2
const pending = []
let active = false
const fail = status => ({ok:false,status})

function boundedLimits(requested) {
  const result = {...DATA_TASK_LIMITS}
  for (const key of Object.keys(result)) {
    if (Number.isSafeInteger(requested?.[key]) && requested[key] > 0) result[key] = Math.min(result[key], requested[key])
  }
  return result
}

// These inputs come from the trusted material adapter, not model-written
// filesystem paths. Reject non-data values and never invoke toJSON/accessors.
function dataSnapshot(value, limit) {
  let used=0, nodes=0
  const path=new Set()
  function add(text) {
    used += Buffer.byteLength(text)
    if (used > limit) throw Error('capacity')
    return text
  }
  function visit(v,depth) {
    if(++nodes>100_000 || depth>48) throw Error('capacity')
    if(v===null || typeof v==='string'||typeof v==='boolean'||(typeof v==='number'&&Number.isFinite(v))) return add(JSON.stringify(v))
    if(!v||typeof v!=='object'||path.has(v))throw Error('non-JSON')
    const arr=Array.isArray(v), proto=Object.getPrototypeOf(v)
    if(arr?proto!==Array.prototype:proto!==Object.prototype&&proto!==null)throw Error('non-JSON')
    const own=Reflect.ownKeys(v)
    if(own.length>100_000 || own.some(k=>typeof k!=='string'))throw Error('non-JSON')
    if(arr&&(v.length>100_000||own.length!==v.length+1))throw Error('non-JSON')
    path.add(v)
    const chunks=[add(arr?'[':'{')]
    const keys=arr?Array.from({length:v.length},(_,i)=>String(i)):own
    for(const key of keys) {
      const desc=Object.getOwnPropertyDescriptor(v,key)
      if(!desc||!desc.enumerable||!Object.hasOwn(desc,'value'))throw Error('non-JSON')
      if(chunks.length>1)chunks.push(add(','))
      if(!arr)chunks.push(add(JSON.stringify(key)),add(':'))
      chunks.push(visit(desc.value,depth+1))
    }
    chunks.push(add(arr?']':'}'))
    path.delete(v)
    return chunks.join('')
  }
  return visit(value,0)
}

function pump() {
  if(active)return
  const task=pending.shift()
  if(!task)return
  active=true
  if(task.done){active=false;pump();return}
  let worker
  let ending=false
  // Hold the slot until termination actually completes: no concurrent heaps.
  const finish=async result=>{
    if(ending)return
    ending=true
    try { if(worker)await worker.terminate() } catch {}
    active=false
    task.finish(result)
    pump()
  }
  task.stop = status => { void finish(fail(status)) }
  try {
    worker=new Worker(new URL('./data-task-worker.mjs',import.meta.url), {
      workerData:{code:task.code,input:task.input,limits:task.limits,deadline:task.deadline},
      env:{},execArgv:[],resourceLimits:{maxOldGenerationSizeMb:32,maxYoungGenerationSizeMb:8,codeRangeSizeMb:16,stackSizeMb:2},
    })
    worker.once('message',message=>{
      if(Date.now()>=task.deadline)return void finish(fail('timeout'))
      if(!message?.ok)return void finish(fail(['invalid_result','timeout','resource_limit','unavailable','execution_error'].includes(message?.status)?message.status:'execution_error'))
      try {
        if(typeof message.json!=='string'||Buffer.byteLength(message.json)>task.limits.outputBytes)throw Error()
        const result=JSON.parse(message.json)
        dataSnapshot(result,task.limits.outputBytes)
        void finish({ok:true,status:'completed',result})
      } catch {void finish(fail('invalid_result'))}
    })
    worker.once('error',error=>{void finish(fail(error.code==='ERR_WORKER_OUT_OF_MEMORY'?'resource_limit':'unavailable'))})
    worker.once('exit',()=>{void finish(fail('execution_error'))})
  } catch {void finish(fail('unavailable'))}
}

export async function runDataTask({code,inputs,signal,limits:requested}={}) {
  if(signal?.aborted)return fail('cancelled')
  const limits=boundedLimits(requested)
  if(typeof code!=='string'||!code.trim()||Buffer.byteLength(code)>limits.codeBytes)return fail('invalid_input')
  if(active&&pending.length>=MAX_QUEUED)return fail('busy')
  let input
  try {input=dataSnapshot(inputs,limits.inputBytes)} catch {return fail('invalid_input')}
  return new Promise(resolve=>{
    const task={code,input,limits,deadline:Date.now()+limits.timeoutMs,done:false}
    task.finish=result=>{
      if(task.done)return
      task.done=true
      clearTimeout(timer)
      signal?.removeEventListener('abort',abort)
      resolve(result)
    }
    task.stop=status=>{
      const i=pending.indexOf(task)
      if(i>=0)pending.splice(i,1)
      task.finish(fail(status))
    }
    const abort=()=>task.stop('cancelled')
    const timer=setTimeout(()=>task.stop('timeout'),limits.timeoutMs)
    signal?.addEventListener('abort',abort,{once:true})
    pending.push(task)
    if(signal?.aborted)abort()
    pump()
  })
}
