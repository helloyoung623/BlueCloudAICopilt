import { materialFileBytes, materialTurnLimits } from "./material-capacity.mjs";
export type DocxMaterial = { coverage: "body_text_only"; blocks: {anchor:string;text:string}[]; truncated?:true; reason?:"chars"|"blocks"; unreadFrom?:string };
type Failure = { status: "invalid" | "unsupported" | "limit" | "not_readable" | "cancelled" | "unavailable"; reason: string };
type ExtractResult = Failure | { status:"complete"|"partial";material:DocxMaterial };
const fail=(status:Failure["status"],reason:string):Failure=>({status,reason});
export function hasDocxSignature(bytes:Uint8Array){return bytes.length>=4&&bytes[0]===0x50&&bytes[1]===0x4b&&bytes[2]===3&&bytes[3]===4;}
export function extractBrowserDocx(bytes:Uint8Array,{signal,current,remainingChars}:{signal:AbortSignal;current:()=>boolean;remainingChars:number}):Promise<ExtractResult>{
  if(signal.aborted||!current())return Promise.resolve(fail("cancelled","aborted"));
  if(!hasDocxSignature(bytes))return Promise.resolve(fail("unsupported","signature"));
  if(bytes.length>materialFileBytes.docx||remainingChars<1||remainingChars>materialTurnLimits.chars)return Promise.resolve(fail("limit","bytes_or_chars"));
  if(typeof Worker!=="function")return Promise.resolve(fail("unavailable","worker_unavailable"));
  return new Promise(resolve=>{
    let worker:Worker|undefined,settled=false;
    const finish=(result:ExtractResult)=>{
      if(settled)return;settled=true;clearTimeout(timer);clearInterval(scopeTimer);
      signal.removeEventListener("abort",onAbort);worker?.terminate();resolve(result);
    };
    const onAbort=()=>finish(fail("cancelled","aborted"));
    const timer=setTimeout(()=>finish(fail("unavailable","deadline")),materialTurnLimits.parseMs);
    const scopeTimer=setInterval(()=>{if(!current())onAbort();},50);
    signal.addEventListener("abort",onAbort,{once:true});
    if(signal.aborted||!current()){onAbort();return;}
    try{
      worker=new Worker(new URL("./docx-material-worker.mjs",import.meta.url),{type:"module"});
      worker.onmessage=({data}:MessageEvent<ExtractResult>)=>current()&&!signal.aborted?finish(data):onAbort();
      worker.onerror=()=>finish(fail("unavailable","worker_failed"));
      worker.onmessageerror=()=>finish(fail("invalid","worker_message"));
      const copy=Uint8Array.from(bytes);
      worker.postMessage({bytes:copy.buffer,remainingChars},[copy.buffer]);
    }catch{finish(fail("unavailable","worker_failed"));}
  });
}
