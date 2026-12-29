import { cloudConversationAccount } from '../chat/cloud-conversations.ts';
import { getDemoMode, loadJSON, saveJSON } from "../mode-data.ts";
import { getModelToken } from '../model-store.ts';
import { toast } from '../toast.ts';
import type { NavLayout, NavWorkbench } from './navigation-store.ts';

export type NavigationState = { items: NavWorkbench[]; layout: NavLayout; icons: Record<string,string> };
type Snapshot = { revision: number|null; prefs: NavigationState|null };
const url = '/api/conversations?__bluecloud_navigation=1';
const isArtifact = (id:string) => /^artifact-[a-zA-Z0-9-]{1,100}$/.test(id);
const builtin=new Set(['projects','automation','library','meeting','extensions']);
const allowedIcons=new Set(['app','book','user','group','team','table','date','region','goods','phone','mail','webhook','upload','company','global','bot']);
const permissionPayload = (state:NavigationState) => ({
  items:state.items.filter(i=>i&&isArtifact(i.id)).slice(0,200).map(({id,icon})=>({id,icon:allowedIcons.has(icon)?icon:'app'})),
  layout:{displayed:Math.max(0,Math.min(5,Number.isFinite(state.layout.displayed)?Math.round(state.layout.displayed):3)),order:state.layout.order.filter(id=>typeof id==='string'&&(builtin.has(id)||(id.startsWith('wb:')&&isArtifact(id.slice(3))))).slice(0,205)},
  icons:Object.fromEntries(Object.entries(state.icons).filter(([id,icon])=>isArtifact(id)&&allowedIcons.has(icon)).slice(0,200)),
});
async function request(token:string, method='GET', body?:unknown):Promise<Snapshot> {
  const res=await fetch(url,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},cache:'no-store',signal:AbortSignal.timeout(12000),...(body?{body:JSON.stringify(body)}:{})});
  if(res.status===409)throw Object.assign(Error('其他设备已更新导航，请刷新后重试。'),{conflict:true});
  if(!res.ok)throw Error('导航设置同步失败，请重试。');
  const data=await res.json();
  if(data?.ok!==true||!(data.revision===null||Number.isSafeInteger(data.revision))||!(data.prefs===null||(Array.isArray(data.prefs?.items)&&Array.isArray(data.prefs?.layout?.order)&&data.prefs?.icons)))throw Error('导航设置同步结果未确认。');
  return {revision:data.revision,prefs:data.prefs};
}
let owner:string|null=null,revision:number|null=null,desired:NavigationState|null=null,running:Promise<boolean>|null=null;
let apply:(state:NavigationState|null)=>void=()=>{};
let timer:ReturnType<typeof setTimeout>|undefined;
let dirty=false; let warning=false; let initialized=false;
let legacyState:NavigationState|null=null;
let applyRaw:(state:NavigationState|null)=>void=()=>{};
let loading:Promise<void>|null=null;
const cacheKey=(id:string)=>"bluecloud.account-navigation:"+id;
const same=(id:string)=>!getDemoMode()&&cloudConversationAccount()===id&&owner===id;
const showError=(error:unknown)=>{if(warning)return;warning=true;toast.error(error instanceof Error?error.message:'导航设置同步失败，请重试。')};
export function loadAccountNavigation(legacy:NavigationState|null, applyState:(state:NavigationState|null)=>void):Promise<void> {
  const id=cloudConversationAccount(),token=getModelToken();if(!id||!token)return Promise.resolve();
  if(loading&&owner===id)return loading;
  owner=id;legacyState=legacy;applyRaw=applyState;apply=state=>{saveJSON(cacheKey(id),state);applyState(state)};desired=null;dirty=false;warning=false;initialized=false;
  const fallback=(error:unknown)=>{if(!same(id))return;const saved=loadJSON<NavigationState>(cacheKey(id));applyState(saved&&Array.isArray(saved.items)&&Array.isArray(saved.layout?.order)&&saved.icons?saved:null);showError(error)};
  const task=(async()=>{try {
  let snapshot:Snapshot;
  try{snapshot=await request(token)}catch(error){fallback(error);return;}
  if(!same(id))return;
  revision=snapshot.revision;
  let state=snapshot.prefs;
  // A legacy unscoped device cache can only be adopted if it references a workbench owned by the signed account.
  // A clean Mac never writes its defaults over an existing Web account.
  if(!state&&legacy&&(permissionPayload(legacy).items.length || Object.keys(permissionPayload(legacy).icons).length)){
    try{const migrated=await request(token,'PUT',{revision:null,prefs:permissionPayload(legacy),migration:true});if(!same(id))return;revision=migrated.revision;state=migrated.prefs}
    catch(error){if(!same(id))return;if((error as {conflict?:boolean}).conflict){const now=await request(token);if(!same(id))return;revision=now.revision;state=now.prefs}else {fallback(error);return;}}
  }
  initialized=true;apply(state);
  }catch(error){fallback(error)}})();
  loading=task;void task.finally(()=>{if(loading===task)loading=null});return task;
}
export function queueAccountNavigation(state:NavigationState){
  const id=cloudConversationAccount();if(!id||!same(id))return;
  if(!initialized){showError(Error("导航设置暂时无法同步，请在网络恢复后重试。"));return;}
  desired=state;dirty=true;warning=false;clearTimeout(timer);timer=setTimeout(()=>void flushAccountNavigation(),200);
}
export function pendingAccountNavigation(){return Boolean(owner&&same(owner)&&dirty)}
export function flushAccountNavigation():Promise<boolean>{
  if(running)return running;
  clearTimeout(timer);const id=owner,token=getModelToken();if(!id||!token||!same(id))return Promise.resolve(!dirty);
  running=(async()=>{
    while(desired&&same(id)){
      const sent=desired;desired=null;
      try{
        const result=await request(token,'PUT',{revision,prefs:permissionPayload(sent)});
        if(!same(id))return false;
        if(result.revision!==(revision===null?0:revision+1)||!result.prefs)throw Error('导航设置同步结果未确认。');
        revision=result.revision;
        if(!desired)apply(result.prefs);
      }catch(error){
        if(!same(id))return false;
        // Stale devices never silently overwrite the newer cloud snapshot. Retain their local attempt until refreshed.
        if((error as {conflict?:boolean}).conflict){
          try{const latest=await request(token);if(!same(id))return false;revision=latest.revision;desired=null;dirty=false;apply(latest.prefs);showError(error);return false}catch{/* retain the local attempt when current server state is unavailable */}
        }
        desired??=sent;showError(error);return false;
      }
    }
    if(!same(id))return false;dirty=false;warning=false;return true;
  })().finally(()=>{running=null});return running;
}
export async function refreshAccountNavigation(){
  const id=owner,token=getModelToken();if(!id||!token||!same(id)||running||loading)return;
  if(!initialized){await loadAccountNavigation(legacyState,applyRaw);return;}
  if(dirty){await flushAccountNavigation();return;}
  try{const result=await request(token);if(!same(id)||dirty||running)return;revision=result.revision;apply(result.prefs)}catch{/* retain the last confirmed snapshot during a transient network outage */}
}
