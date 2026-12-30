// Private desktop model-only lane. No tools, conversations, persistence or client API keys.
import { authenticatedChatOwner } from './cloud-conversations.mjs';
import { loadModelSwitch } from './env.mjs';
import { resolveChatModels } from './model-access.mjs';
import { getQuotaStore, QUOTA_MODE } from './quota-store.mjs';
import { createModelClient } from './model-client.mjs';

export const DESKTOP_INFERENCE_HEADER='x-bluecloud-desktop-inference';
const limits={plan:550,search:160,select:220,answer:3000,review:1000};
const accepted=['deepseek','zhipu'];
const reply=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
const valid=(b)=>b && Object.keys(b).length===3 && Object.hasOwn(limits,b.phase) && Array.isArray(b.providers) &&
  b.providers.length>=1 && b.providers.length<=2 && new Set(b.providers).size===b.providers.length &&
  b.providers.every(p=>accepted.includes(p)) && Array.isArray(b.messages) && b.messages.length===2 &&
  b.messages.every((m,i)=>m && Object.keys(m).length===2 && m.role===(i?'user':'system') &&
    typeof m.content==='string' && m.content.length>0 && m.content.length<=(i?170000:5000));

async function invoke(config,messages,phase,signal) {
  const state={closed:false};
  const scope={controller:{signal},state,ctx:{},modelConfigs:[config],modelIds:[],sse:()=>{},MODEL_CALL_TIMEOUT_MS:18000};
  const model=createModelClient(scope);
  const r=await model.callModelOnce(config,{messages,temperature:0,maxTokens:limits[phase],tools:undefined,timeoutMs:18000});
  if(r.toolCalls.length || r.finishReason==='length'||typeof r.text!=='string'||!r.text.trim()||r.text.length>30000) throw Error('incomplete');
  // This lane returns bounded JSON. Never load generated code or execute model tools.
  JSON.parse(r.text.trim().replace(/^`{3}(?:json)?\s*|\s*`{3}$/gi,''));
  return r.text;
}

export function createDesktopInference({ownerOf=token=>authenticatedChatOwner(token,loadModelSwitch().secret),
  select=({token,requested})=>resolveChatModels({token,requested}),
  consume=owner=>getQuotaStore().consume({subject:'account:'+owner,mode:QUOTA_MODE.FULL,points:1,ip:null}),
  run=invoke}={}) {
  return async function desktopInference(req,res) {
    if(req.method!=='POST')return reply(res,405,{error:'METHOD'});
    const auth=req.headers?.authorization;
    const token=typeof auth==='string'&&auth.startsWith('Bearer ')?auth.slice(7):'';
    let owner;try{owner=ownerOf(token);}catch{return reply(res,503,{error:'UNAVAILABLE'});}
    if(!owner)return reply(res,401,{error:'AUTH'});
    const controller=new AbortController(), stop=()=>controller.abort();
    req.once?.('aborted',stop);res.once?.('close',stop);
    try {
      let size=0;const chunks=[];
      try {for await(const chunk of req){size+=Buffer.byteLength(chunk);if(size>420000)return reply(res,413,{error:'LIMIT'});chunks.push(Buffer.from(chunk));}}
      catch{return reply(res,400,{error:'BODY'});}
      let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return reply(res,400,{error:'BODY'});}
      if(!valid(body))return reply(res,400,{error:'BODY'});
      const candidates=select({token,requested:body.providers[0]});
      const models=(candidates.models??[]).filter(m=>body.providers.includes(m.model));
      if(!models.length)return reply(res,503,{error:'UNAVAILABLE'});
      const quota=await consume(owner);
      if(!quota.ok){res.setHeader?.('Retry-After',String(quota.retryAfterSec??60));return reply(res,429,{error:'QUOTA'});}
      for(const {model,config} of models) {
        if(controller.signal.aborted)return;
        try{const text=await run(config,body.messages,body.phase,controller.signal);if(controller.signal.aborted)return;
          return reply(res,200,{text,model});}catch{ /* no document content or upstream body in logs */ }
      }
      if(!controller.signal.aborted)return reply(res,503,{error:'UNAVAILABLE'});
    }catch{if(!controller.signal.aborted && !res.headersSent)return reply(res,503,{error:'UNAVAILABLE'});}
    finally{req.removeListener?.('aborted',stop);res.removeListener?.('close',stop);}
  };
}
export const handleDesktopInference=createDesktopInference();
