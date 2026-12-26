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
    const r=await this.request(s,'GET',id);if(r.status===404||r.status===410)return {row:null,deleted:r.status===410};if(!r.ok)throw Error('工作台加载失败');const b=await r.json();return {row:b.row,deleted:false};
  }
  private async put(s:Scope,artifact:Artifact,revision:number|null){
    for(let attempt=0;attempt<2;attempt++){
      let r:Response;
      try{r=await this.request(s,'PUT',undefined,{artifact,revision});}catch(error){if(attempt===0&&same(s))continue;throw error;}
      if(r.ok)return artifact;
      if(r.status<500||attempt===1)break;
    }
    throw Error('工作台未保存或已在另一设备修改');
  }
  async create(input:CreateArtifactInput):Promise<Artifact>{
    const s=scope();if(!s){if(input.cloudOwner)throw Error('账号已变更');return this.local.create(input)}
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
    const s=scope();if(!s||s.owner!==owner)return;
    for(const artifact of await this.local.list()){
      const link=refs.get(artifact.id),key=owner+"/"+artifact.id;
      if(!link||!same(s)||this.adopted.has(key))continue;
      this.adopted.add(key);
      try {
        const existing=await this.read(s,artifact.id);if(existing.row||existing.deleted)continue;
        const {ownerId:_,...safe}=artifact;
        await this.put(s,{...safe,visibility:'private',source:{conversationId:link.conversationId,taskTitle:link.taskTitle}},null);
      } catch(error) {
        this.adopted.delete(key);throw error;
      }
    }
  }

  private async mutate(id:string,local:(s:ArtifactStore)=>Promise<Artifact>){const s=scope();if(!s)return local(this.local);const {row}=await this.read(s,id);if(!row)throw Error('工作台不存在');return this.put(s,await local(memory(row.payload)),row.revision);}
  appendOps(id:string,ops:ArtifactOperation[],opts?:AppendOpsOptions){return this.mutate(id,s=>s.appendOps(id,ops,opts));}
  revert(id:string,v:number){return this.mutate(id,s=>s.revert(id,v));}
  updateMeta(id:string,patch:{title?:string;purpose?:string}){return this.mutate(id,s=>s.updateMeta(id,patch));}
  async remove(id:string){const s=scope();if(!s)return this.local.remove(id);const r=await this.request(s,'DELETE',id);if(!r.ok)throw Error('工作台删除失败');const deleted=deletedByOwner.get(s.owner)??new Set<string>();deleted.add(id);deletedByOwner.set(s.owner,deleted);return true;}
}
