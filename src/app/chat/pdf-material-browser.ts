import { materialFileBytes, materialPdfLimits, materialTurnLimits } from "./material-capacity.mjs";
// Bounded, byte-only extraction in a dedicated, local Vite worker. The heavy
// PDF.js module and worker asset are loaded only after a valid PDF is selected.
// No fake worker, OCR, layout rendering, active scripts, embedded files or URLs.
export const PDF_LIMITS = Object.freeze({bytes:materialFileBytes.pdf,pages:materialPdfLimits.pages,chars:materialTurnLimits.chars,items:materialPdfLimits.items,deadlineMs:materialTurnLimits.parseMs});
export type PdfPage = {page:number;status:"text";text:string}|{page:number;status:"no_text"|"unreadable"};
export type PdfMaterial = {pageCount:number;pages:PdfPage[];coverage:"complete"|"partial";reason:"text_only"|"some_pages_unreadable"|"items"|"chars"|"pages";unreadFrom?:number};
type Failure = {status:"invalid"|"unsupported"|"limit"|"not_readable"|"cancelled"|"unavailable";reason:string};
type ExtractResult = Failure|{status:"complete"|"partial";material:PdfMaterial};
export class NoExternalResources { async fetch():Promise<never>{throw new Error("PDF external resources disabled");} }
const failure=(status:Failure["status"],reason:string):Failure=>({status,reason});
export function hasPdfSignature(bytes:Uint8Array){return bytes.length>=8&&/^%PDF-[12]\.\d$/u.test(String.fromCharCode(...bytes.subarray(0,8)));}

export async function readPages(doc:import("pdfjs-dist").PDFDocumentProxy,remaining:number,signal:AbortSignal,limits?:{pages:number;items:number}):Promise<ExtractResult>{
  const pageCount=doc.numPages,pages:PdfPage[]=[];let items=limits?.items??PDF_LIMITS.items;
  const result=(coverage:PdfMaterial["coverage"],reason:PdfMaterial["reason"],unreadFrom?:number):ExtractResult=>({status:coverage,material:{pageCount,pages,coverage,reason,...(unreadFrom?{unreadFrom}:{})}});
  if(await doc.getPermissions()!==null)return failure("unsupported","encrypted");
  if(!Number.isSafeInteger(pageCount)||pageCount<1)return failure("invalid","invalid_pages");
  if(!limits&&pageCount>PDF_LIMITS.pages)return failure("limit","pages");
  for(let number=1;number<=pageCount;number++){
    if(limits&&number>limits.pages)return pages.some(p=>p.status==="text")?result("partial","pages",number):failure("limit","pages");
    signal.throwIfAborted();let page:import("pdfjs-dist").PDFPageProxy|undefined,reader:ReadableStreamDefaultReader|undefined,text="";
    try{
      page=await doc.getPage(number);
      reader=page.streamTextContent({includeMarkedContent:false,disableNormalization:true}).getReader();
      for(;;){
        signal.throwIfAborted();const {done,value}=await reader.read();if(done)break;
        if(!Array.isArray(value?.items))throw new Error("invalid text");
        for(const item of value.items){
          if(--items<0)return pages.some(p=>p.status==="text")?result("partial","items",number):failure("limit","items");
          if(typeof item.str!=="string"||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(item.str))throw new Error("invalid text");
          const part=item.str+(item.hasEOL?"\n":" ");
          if(text.length+part.length>remaining)return pages.some(p=>p.status==="text")?result("partial","chars",number):failure("limit","chars");
          text+=part;
        }
      }
      const trimmed=text.trim();if(trimmed){pages.push({page:number,status:"text",text:trimmed});remaining-=trimmed.length;}
      else pages.push({page:number,status:"no_text"});
    }catch(error){if(signal.aborted)throw error;pages.push({page:number,status:"unreadable"});}
    finally{if(reader){await reader.cancel().catch(()=>{});try{reader.releaseLock();}catch{}}page?.cleanup();}
  }
  const count=pages.filter(p=>p.status==="text").length;
  return !count?failure("not_readable","no_readable_text"):count<pageCount?result("partial","some_pages_unreadable"):result("complete","text_only");
}

export function extractBrowserPdf(bytes:Uint8Array,{signal,current,remainingChars}:{signal:AbortSignal;current:()=>boolean;remainingChars:number}):Promise<ExtractResult>{
  if(signal.aborted||!current())return Promise.resolve(failure("cancelled","aborted"));
  if(bytes.length>PDF_LIMITS.bytes||remainingChars<1||remainingChars>PDF_LIMITS.chars)return Promise.resolve(failure("limit","bytes_or_chars"));
  if(!hasPdfSignature(bytes))return Promise.resolve(failure("unsupported","not_pdf"));
  if(typeof Worker!=="function")return Promise.resolve(failure("unavailable","worker_unavailable"));
  return new Promise(resolve=>{
    const controller=new AbortController();let native:Worker|undefined,worker:import("pdfjs-dist").PDFWorker|undefined,task:import("pdfjs-dist").PDFDocumentLoadingTask|undefined,settled=false;
    const finish=(result:ExtractResult)=>{
      if(settled)return;settled=true;clearTimeout(timer);clearInterval(scopeTimer);signal.removeEventListener("abort",onAbort);
      controller.abort();void task?.destroy().catch(()=>{});try{worker?.destroy();}catch{}native?.terminate();resolve(result);
    };
    const onAbort=()=>finish(failure("cancelled","aborted"));
    const timer=setTimeout(()=>finish(failure("unavailable","deadline")),PDF_LIMITS.deadlineMs);
    const scopeTimer=setInterval(()=>{if(!current())onAbort();},50);
    signal.addEventListener("abort",onAbort,{once:true});
    if(signal.aborted||!current()){onAbort();return;}
    void(async()=>{
      try{
        const {getDocument,PDFWorker}=await import("pdfjs-dist");
        if(settled||!current()){onAbort();return;}
        native=new Worker(new URL("./pdf-material-worker.mjs",import.meta.url),{type:"module"});
        native.addEventListener("error",()=>finish(failure("unavailable","worker_failed")),{once:true});
        worker=PDFWorker.fromPort({port:native,verbosity:0});
        if(worker?.port!==native)throw new Error("PDF worker port mismatch");
        const loadingTask=getDocument({data:Uint8Array.from(bytes),worker,isEvalSupported:false,enableXfa:false,useWorkerFetch:false,disableAutoFetch:true,disableStream:true,
          stopAtErrors:true,useSystemFonts:false,disableFontFace:true,maxImageSize:0,verbosity:0,CMapReaderFactory:NoExternalResources,StandardFontDataFactory:NoExternalResources});
        task=loadingTask;
        const doc=await loadingTask.promise;
        if(settled||!current()){onAbort();return;}
        const result=await readPages(doc,remainingChars,controller.signal,materialPdfLimits);
        if(!current())onAbort();else if(!settled)finish(result);
      }catch(error){if(!settled)finish((error as {name?:string})?.name==="PasswordException"?failure("unsupported","encrypted"):failure("invalid","parse_failed"));}
    })();
  });
}
