import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { applyMemoryCommand, createMemoryState, memorySettingsSnapshot, type MemoryState, type MemorySnapshot, type MemoryEntry } from '../../../server/memory-contract.mjs';
import { cloudConversationAccount } from '../chat/cloud-conversations';
import { sendOperation } from '../chat/send-operation.ts';
import { getModelToken, useModelAccess } from '../model-store';
import { getDemoMode } from '../mode-data.ts';
import { toast } from '../toast';
import { useLocale } from '../i18n';
const route='/api/conversations?__bluecloud_memory=1';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const id=()=>sendOperation().operationId;
const names={answerLanguage:'回答语言',answerLength:'回答长度',answerFormat:'回答格式',measurementUnits:'计量单位',dateFormat:'日期格式'};
const values:Record<string,string>={'zh-CN':'中文',en:'英文','pt-PT':'葡萄牙语',concise:'简洁',standard:'标准',detailed:'详细',paragraphs:'段落',bullets:'列表',table:'表格格式',metric:'公制',imperial:'英制','YYYY-MM-DD':'YYYY-MM-DD','DD/MM/YYYY':'DD/MM/YYYY','MM/DD/YYYY':'MM/DD/YYYY'};
const validValues:Record<MemoryEntry['key'],string[]>={answerLanguage:['zh-CN','en','pt-PT'],answerLength:['concise','standard','detailed'],answerFormat:['paragraphs','bullets','table'],measurementUnits:['metric','imperial'],dateFormat:['YYYY-MM-DD','DD/MM/YYYY','MM/DD/YYYY']};
const englishNames={answerLanguage:'Answer language',answerLength:'Answer length',answerFormat:'Answer format',measurementUnits:'Measurement units',dateFormat:'Date format'};
const englishValues:Record<string,string>={'zh-CN':'Chinese',en:'English','pt-PT':'Portuguese',concise:'Concise',standard:'Standard',detailed:'Detailed',paragraphs:'Paragraphs',bullets:'Bullets',table:'Table',metric:'Metric',imperial:'Imperial'};
export function memoryEntryLabel(entry:MemoryEntry, locale:string){return locale==='en'?{title:englishNames[entry.key],content:englishValues[entry.value]??entry.value}:{title:names[entry.key],content:values[entry.value]};}
function parseSnapshot(data:unknown):MemorySnapshot|null {
  const s=data as Partial<MemorySnapshot> & {ok?:boolean};
  if(!s||s.ok!==true||typeof s.enabled!=='boolean'||typeof s.revision!=='number'||!Number.isSafeInteger(s.revision)||s.revision<0||!Array.isArray(s.entries)||s.entries.length>5)return null;
  if(!s.entries.every(e=>e&&uuid.test(e.id)&&Object.prototype.hasOwnProperty.call(validValues,e.key)&&validValues[e.key].includes(e.value)))return null;
  if(new Set(s.entries.map(e=>e.key)).size!==s.entries.length||new Set(s.entries.map(e=>e.id)).size!==s.entries.length)return null;
  return {enabled:s.enabled,revision:s.revision,entries:s.entries};
}
function errorMessage(code:string){switch(code){
  case 'UNSUPPORTED_COMMAND':return '暂只支持明确的回答偏好，例如「记住回答要简洁」、「忘记回答长度」';
  case 'EXPLICIT_CORRECTION_REQUIRED':return '已有此记忆，请明确更正，例如「更正回答长度为详细」';
  case 'RECORD_NOT_FOUND':return '没有找到这条记忆';
  case 'DISABLED':return '记忆已关闭，仍可删除或清空记忆';
  case 'REVISION_CONFLICT':return '记忆已在其他设备更新，请重新确认';
  case 'LIMIT_REACHED':return '记忆已达到上限';
  default:return '记忆更新未确认，请重试';
}}
export function useMemorySettings(demo:boolean,active:boolean){
  const {t}=useLocale();const access=useModelAccess();const account=demo?null:cloudConversationAccount();
  const token=demo?null:access.token;const scopeKey=demo?'demo':account?`account:${account}:${token??''}`:'unavailable';
  const [stored,setStored]=useState<{scope:string;snapshot:MemorySnapshot|null}>({scope:'',snapshot:null});
  const [busy,setBusy]=useState(false);const inFlight=useRef(false);const epoch=useRef(0);const loadSequence=useRef(0);const demoState=useRef<MemoryState|null>(null);
  const current=useCallback((e:number)=>e===epoch.current&&getDemoMode()===demo&&(demo||(cloudConversationAccount()===account&&getModelToken()===token)),[demo,account,token]);
  const snapshot=stored.scope===scopeKey?stored.snapshot:null;
  useLayoutEffect(()=>{epoch.current++;inFlight.current=false;setBusy(false);setStored({scope:scopeKey,snapshot:null});demoState.current=null;return()=>{epoch.current++}},[scopeKey]);
  const load=useCallback(async()=>{
    const e=epoch.current; const sequence=++loadSequence.current;
    if(demo){
      if(!demoState.current){const state=createMemoryState({mode:'demo',subjectId:id(),kind:'personal'});if(!state.ok)return;demoState.current=state.state}
      if(current(e))setStored({scope:scopeKey,snapshot:memorySettingsSnapshot(demoState.current,demoState.current.scope)});return;
    }
    if(!token||!account||!uuid.test(account))return;
    try{const response=await fetch(route,{headers:{Authorization:`Bearer ${token}`},cache:'no-store'});const data=response.ok?parseSnapshot(await response.json()):null;
      if(current(e)&&sequence===loadSequence.current&&!inFlight.current)setStored({scope:scopeKey,snapshot:data});
    }catch{if(current(e)&&sequence===loadSequence.current&&!inFlight.current)setStored({scope:scopeKey,snapshot:null});}
  },[demo,token,account,scopeKey,current]);
  useEffect(()=>{if(active)void load()},[active,load]);
  const change=useCallback(async(command:string,notifySwitch=false):Promise<boolean>=>{
    if(!snapshot||inFlight.current){toast.error(t('记忆暂不可用'));return false;}
    const e=epoch.current;if(!current(e))return false;++loadSequence.current;inFlight.current=true;setBusy(true);
    const fail=(code:string)=>{if(current(e))toast.error(t(errorMessage(code)));return false;};
    let refresh=false;
    const requestedEnabled=command==='enable'?true:command==='disable'?false:undefined;
    const confirmSwitch=(next:MemorySnapshot)=>{
      if(requestedEnabled!==undefined && next.enabled!==requestedEnabled)return false;
      if(notifySwitch&&requestedEnabled!==undefined&&snapshot.enabled!==next.enabled)toast.success(t(next.enabled?'记忆开启':'记忆关闭'));
      return true;
    };
    try{
      if(demo){const state=demoState.current;if(!state)return fail('UNKNOWN');const result=applyMemoryCommand(state,state.scope,{command,expectedRevision:snapshot.revision,confirmationId:id(),newId:id()});
        if(!result.ok)return fail(result.code);if(!current(e))return false;const next=memorySettingsSnapshot(result.state,state.scope);if(!next||!confirmSwitch(next))return fail('UNKNOWN');demoState.current=result.state;setStored({scope:scopeKey,snapshot:next});return true;}
      if(!token)return fail('UNKNOWN');
      const response=await fetch(route,{method:'PUT',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({command,expectedRevision:snapshot.revision,confirmationId:id()})});
      const data=await response.json(); if(!current(e))return false;
      if(!response.ok){refresh=response.status===409||response.status===503;return fail(typeof data?.code==='string'?data.code:'UNKNOWN');}
      const next=parseSnapshot(data);if(!next||next.revision!==snapshot.revision+1||!confirmSwitch(next)){refresh=true;return fail('UNKNOWN');}
      setStored({scope:scopeKey,snapshot:next});return true;
    }catch{refresh=true;return fail('UNKNOWN');}finally{if(current(e)){inFlight.current=false;setBusy(false);if(refresh){setStored({scope:scopeKey,snapshot:null});void load();}}}
  },[snapshot,demo,token,scopeKey,current,t,load]);
  return {snapshot,busy,change,available:!!snapshot,identity:demo?"demo":account??"unavailable",demo};
}
