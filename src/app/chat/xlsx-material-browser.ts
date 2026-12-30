import { materialFileBytes, materialTurnLimits } from "./material-capacity.mjs";
type CellValue = {kind:"text"|"number"|"boolean"|"error";value:string;formulaCache?:"stored"}|{kind:"unknown";formulaCache:"missing"};
export type XlsxMaterial = {
  coverage:"visible_cells_only";
  truncated?:true;reason?:"chars"|"cells";unreadFrom?:{sheet:string;cell:string};
  formulaPolicy:"stored_cache_may_be_stale_no_recalculation";
  excludedHiddenSheets:number;
  sheets:{name:string;cells:({address:string}&CellValue)[];excludedHidden:{rows:number;columnRanges:number;cells:number}}[];
};
type Failure = { status:"invalid"|"unsupported"|"limit"|"not_readable"|"cancelled"|"unavailable";reason:string };
type ExtractResult = Failure | {status:"complete"|"partial";material:XlsxMaterial};
const fail=(status:Failure["status"],reason:string):Failure=>({status,reason});
export function hasXlsxSignature(bytes:Uint8Array){return bytes.length>=4&&bytes[0]===0x50&&bytes[1]===0x4b&&bytes[2]===3&&bytes[3]===4;}
export function extractBrowserXlsx(bytes:Uint8Array,{signal,current,remainingChars}:{signal:AbortSignal;current:()=>boolean;remainingChars:number}):Promise<ExtractResult>{
  if(signal.aborted||!current())return Promise.resolve(fail("cancelled","aborted"));
  if(!hasXlsxSignature(bytes))return Promise.resolve(fail("unsupported","signature"));
  if(bytes.length>materialFileBytes.xlsx||remainingChars<1||remainingChars>materialTurnLimits.chars)return Promise.resolve(fail("limit","bytes_or_chars"));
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
      worker=new Worker(new URL("./xlsx-material-worker.mjs",import.meta.url),{type:"module"});
      worker.onmessage=({data}:MessageEvent<ExtractResult>)=>current()&&!signal.aborted?finish(data):onAbort();
      worker.onerror=()=>finish(fail("unavailable","worker_failed"));
      worker.onmessageerror=()=>finish(fail("invalid","worker_message"));
      const copy=Uint8Array.from(bytes);
      worker.postMessage({bytes:copy.buffer,remainingChars},[copy.buffer]);
    }catch{finish(fail("unavailable","worker_failed"));}
  });
}
