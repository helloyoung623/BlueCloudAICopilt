// Trusted worker bootstrap. Only QuickJS evaluates code; no host callbacks,
// dynamic module loader, timers, console, filesystem, network or globals are
// exposed into the guest. No host errors or code/input are logged.
import { parentPort,workerData } from 'node:worker_threads'

const {code,input,limits,deadline}=workerData
let vm,runtime
const send=status=>parentPort.postMessage({ok:false,status})
try {
  const {newQuickJSWASMModuleFromVariant,newVariant,RELEASE_SYNC}=await import('quickjs-emscripten')
  // QuickJS allocator limit is not the same as the WASM linear-memory cap.
  // Fixed host-supplied 32 MiB memory blocks any further WASM growth.
  const memory=new WebAssembly.Memory({initial:512,maximum:512})
  const quickJS=await newQuickJSWASMModuleFromVariant(newVariant(RELEASE_SYNC,{wasmMemory:memory}))
  if(quickJS.getWasmMemory()!==memory)throw Error('WASM memory not isolated')
  if(Date.now()>=deadline)send('timeout')
  else {
    runtime=quickJS.newRuntime()
    runtime.setMemoryLimit(limits.memoryBytes)
    runtime.setMaxStackSize(limits.stackBytes)
    runtime.setInterruptHandler(()=>Date.now()>=deadline)
    vm=runtime.newContext()
    // Compile the body as a guest function, never concatenate executable code into
    // the trusted serialization wrapper. Capture pristine intrinsic references
    // before running it. Reject non-JSON results rather than silently dropping
    // fields; count characters before crossing the WASM/host boundary.
    const program=`(() => {
      const parse=JSON.parse, quote=JSON.stringify, own=Reflect.ownKeys,
        desc=Object.getOwnPropertyDescriptor, proto=Object.getPrototypeOf,
        isArray=Array.isArray, finite=Number.isFinite, FunctionCtor=Function,
        apply=Reflect.apply, includes=Array.prototype.includes,
        push=Array.prototype.push, pop=Array.prototype.pop,
        plain=Object.prototype, array=Array.prototype, failure=Error;
      const fn=FunctionCtor('inputs','"use strict";\\n'+${JSON.stringify(code)});
      const value=fn(parse(${JSON.stringify(input)}));
      let size=0,nodes=0;
      const seen=[];
      const add=s=>{size+=s.length;if(size>${limits.outputBytes})throw new failure('capacity');return s};
      function encode(v,d){
        if(++nodes>100000||d>48)throw new failure('capacity');
        if(v===null||typeof v==='boolean'||typeof v==='string'||(typeof v==='number'&&finite(v)))return add(quote(v));
        if(!v||typeof v!=='object'||apply(includes,seen,[v]))throw new failure('invalid');
        const arr=isArray(v),p=proto(v),keys=own(v);
        if(arr?p!==array:p!==plain&&p!==null)throw new failure('invalid');
        if(keys.length>100000||(arr&&(v.length>100000||keys.length!==v.length+1)))throw new failure('invalid');
        apply(push,seen,[v]);let text=add(arr?'[':'{');
        for(let i=0;i<(arr?v.length:keys.length);i++){
          const k=arr?''+i:keys[i];
          if(typeof k!=='string')throw new failure('invalid');
          const a=desc(v,k);
          if(!a||!a.enumerable||!('value' in a))throw new failure('invalid');
          if(i)text+=add(',');
          if(!arr)text+=add(quote(k))+add(':');
          text+=encode(a.value,d+1);
        }
        apply(pop,seen,[]);
        return text+add(arr?']':'}');
      }
      try{return 'ok:'+encode(value,0)}catch(e){return 'invalid'}
    })()`
    const result=vm.evalCode(program,'data-task.js',{type:'global'})
    try {
      if(result.error) {
        // Only classify controlled resource messages; never expose guest error.
        let message=''
        try {
          const field=vm.getProp(result.error,'message')
          try {if(vm.typeof(field)==='string')message=vm.getString(field).slice(0,120)}finally{field.dispose()}
        }catch{}
        send(Date.now()>=deadline||message==='interrupted'?'timeout':/out of memory|stack overflow|allocation/i.test(message)?'resource_limit':'execution_error')
      } else if(vm.typeof(result.value)!=='string')send('invalid_result')
      else {
        const tagged=vm.getString(result.value)
        if(!tagged.startsWith('ok:'))send('invalid_result')
        else if(Buffer.byteLength(tagged.slice(3))>limits.outputBytes)send('invalid_result')
        else parentPort.postMessage({ok:true,json:tagged.slice(3)})
      }
    } finally {result.error?.dispose();result.value?.dispose()}
  }
} catch {send('unavailable')}
finally {
  try{vm?.dispose()}catch{}
  try{runtime?.dispose()}catch{}
}
