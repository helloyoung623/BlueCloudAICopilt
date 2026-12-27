import { LocalArtifactStore, type Artifact, type ArtifactStore, type ArtifactOperation, type AppendOpsOptions, type CreateArtifactInput, type StorageLike } from './artifact';
import { cloudConversationAccount } from '../chat/cloud-conversations';
import { getDemoMode } from '../mode-data';
import { getModelToken } from '../model-store';
import type { CloudWorkbenchReference } from './cloud-library-references';

type Row={artifact_id:string;revision:number;payload:Artifact;deleted:boolean};
type Scope={owner:string;token:string};
const deletedByOwner=new Map<string,Set<string>>();
export const isCloudWorkbenchDeleted=(owner:string,id:string)=>deletedByOwner.get(owner)?.has(id)===true;
function scope():Scope|null { const owner=getDemoMode()?null:cloudConversationAccount(); if(!owner)return null; const token=getModelToken(); if(!token)throw Error('请重新登录');return {owner,token}; }
function same(s:Scope){return !getDemoMode()&&cloudConversationAccount()===s.owner;}
// JSONB may change object key order; array order is part of the artifact.
const canonical=(value:unknown):string=>JSON.stringify(value,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
function memory(artifact?:Artifact):LocalArtifactStore {
  let data=artifact?JSON.stringify({schemaVersion:1,artifacts:[artifact]}):null;
  const storage:StorageLike={getItem:()=>data,setItem:(_k,v)=>{data=v},removeItem:()=>{data=null}};
  return new LocalArtifactStore(storage);
}
export class AccountArtifactStore implements ArtifactStore {
  private adopted = new Set<string>();
  private readonly local:LocalArtifactStore;
  constructor(local:LocalArtifactStore){this.local=local;}
  deletedIds(owner:string){return deletedByOwner.get(owner)??new Set<string>();}
  private async request(s:Scope,method:string,id?:string,body?:unknown,after?:string){
    if(!same(s))throw Error('账号已变更');
    const q=new URLSearchParams();if(id)q.set('id',id);if(after)q.set('after',after);
    const response=await fetch('/api/workbenches'+(q.size?'?'+q:''),{method,headers:{Authorization:'Bearer '+s.token,'Content-Type':'application/json'},cache:'no-store',signal:AbortSignal.timeout(15000),...(body?{body:JSON.stringify(body)}:{})});
    if(!same(s))throw Error('账号已变更');return response;
  }
  private async read(s:Scope,id:string):Promise<{row:Row|null;deleted:boolean}>{
    const r=await this.request(s,'GET',id);if(r.status===404||r.status===410)return {row:null,deleted:r.status===410};if(!r.ok)throw Error('工作台加载失败');const b=await r.json();
    if(b?.ok!==true||b.row?.artifact_id!==id||!Number.isSafeInteger(b.row.revision)||b.row.revision<0||b.row.deleted!==false||b.row.payload?.id!==id)throw Error('工作台读取结果未确认');
    return {row:b.row,deleted:false};
  }
  private async put(s:Scope,artifact:Artifact,revision:number|null){
    const expected=revision===null?0:revision+1;
    for(let attempt=0;attempt<2;attempt++){
      let status:number|undefined;
      try {
        const r=await this.request(s,'PUT',undefined,{artifact,revision});
        status=r.status;
        if(r.ok){
          const receipt=await r.json();
          if(receipt?.ok===true&&receipt.revision===expected&&same(s))return artifact;
        }
      } catch { /* a lost/malformed response does not prove that the write failed */ }
      if(!same(s))throw Error('账号已变更');
      // Only the exact persisted row and expected revision can establish an ambiguous write.
      // Do not replay merely because the transport failed or an HTTP status was successful.
      const {row,deleted}=await this.read(s,artifact.id);
      if(!same(s))throw Error('账号已变更');
      if(!deleted&&row?.artifact_id===artifact.id&&row.revision===expected&&canonical(row.payload)===canonical(artifact))return artifact;
      const unchanged=!deleted&&(revision===null?!row:row?.artifact_id===artifact.id&&row.revision===revision);
      // A definite conflict/client rejection is never retried. The original CAS/insert
      // retry is retained only when a read proves the previous revision is unchanged.
      if(!unchanged||(status!==undefined&&status>=400&&status<500))break;
    }
    throw Error('工作台云端保存未确认，请先查看资料库');
  }
  async create(input:CreateArtifactInput):Promise<Artifact>{
    const s=scope();if(!s){if(input.cloudOwner)throw Error('账号已变更');const artifact=await this.local.create(input);const saved=await this.local.get(artifact.id);if(!saved||canonical(saved)!==canonical(artifact))throw Error('工作台本地保存未确认');return artifact}
    if(input.cloudOwner&&input.cloudOwner!==s.owner)throw Error('账号已变更');if(!input.source)throw Error('缺少工作台来源');
    const artifact=await memory().create({...input,id:input.id??'artifact-'+crypto.randomUUID(),visibility:'private',ownerId:undefined});return this.put(s,artifact,null);
  }
  async get(id:string){const s=scope();if(!s)return this.local.get(id);return (await this.read(s,id)).row?.payload??null;}
  async list(){
    const s=scope();if(!s)return this.local.list();
    const artifacts:Artifact[]=[];const deleted=new Set<string>(deletedByOwner.get(s.owner));let after:string|undefined;
    do {
      const r=await this.request(s,'GET',undefined,undefined,after);if(!r.ok)throw Error('资料库加载失败');
      const b=await r.json();if(!Array.isArray(b.rows)||(b.next!==null&&(typeof b.next!=='string'||(after!==undefined&&b.next<=after))))throw Error('资料库响应无效');
      for(const row of b.rows as Row[]) {if(row.deleted)deleted.add(row.artifact_id);else artifacts.push(row.payload);}
      after=b.next??undefined;
    }while(after);
    for(const id of deletedByOwner.get(s.owner)??[])deleted.add(id);
    deletedByOwner.set(s.owner,deleted);return artifacts.filter(a=>!deleted.has(a.id)).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
  }

  // Only explicitly referenced old artifacts of the current loaded account can be adopted.
  // This never scans or uploads detached orphan workbenches. Original local bytes untouched.
  async adoptLegacy(owner:string,refs:ReadonlyMap<string,CloudWorkbenchReference>){
    const s=scope();if(!s||s.owner!==owner||refs.size===0)return false;
    let checked=false;
    for(const artifact of await this.local.list()){
      const link=refs.get(artifact.id),key=owner+"/"+artifact.id;
      if(!link||!same(s)||this.adopted.has(key))continue;
      this.adopted.add(key);
      try {
        const existing=await this.read(s,artifact.id);checked=true;if(existing.row||existing.deleted)continue;
        const {ownerId:_,...safe}=artifact;
        await this.put(s,{...safe,visibility:'private',source:{conversationId:link.conversationId,taskTitle:link.taskTitle}},null);
      } catch(error) {
        this.adopted.delete(key);throw error;
      }
    }
    return checked;
  }

  private async mutate(id:string,local:(s:ArtifactStore)=>Promise<Artifact>){const s=scope();if(!s)return local(this.local);const {row}=await this.read(s,id);if(!row)throw Error('工作台不存在');return this.put(s,await local(memory(row.payload)),row.revision);}
  appendOps(id:string,ops:ArtifactOperation[],opts?:AppendOpsOptions){return this.mutate(id,s=>s.appendOps(id,ops,opts));}
  revert(id:string,v:number){return this.mutate(id,s=>s.revert(id,v));}
  updateMeta(id:string,patch:{title?:string;purpose?:string}){return this.mutate(id,s=>s.updateMeta(id,patch));}
  async remove(id:string){const s=scope();if(!s)return this.local.remove(id);const r=await this.request(s,'DELETE',id);if(!r.ok)throw Error('工作台删除失败');const deleted=deletedByOwner.get(s.owner)??new Set<string>();deleted.add(id);deletedByOwner.set(s.owner,deleted);return true;}
}
