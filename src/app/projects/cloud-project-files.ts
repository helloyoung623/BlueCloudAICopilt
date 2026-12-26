import { cloudConversationAccount } from "../chat/cloud-conversations";
import { getModelToken } from "../model-store";
import { getDemoMode } from "../mode-data";
import type { ProjectFile } from "./types";

const MAX_FILE_BYTES=2_500_000;
const pending = new Set<Promise<boolean>>();
const beforeUnload = (event: BeforeUnloadEvent) => { if(pending.size) { event.preventDefault(); event.returnValue=""; } };
async function base64Of(blob: Blob) {
  const bytes=new Uint8Array(await blob.arrayBuffer());
  let binary="";
  for(let i=0;i<bytes.length;i+=8192) binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(binary);
}
export async function uploadCloudProjectFile(projectId: number, file: ProjectFile): Promise<boolean> {
  const owner=cloudConversationAccount(), token=getModelToken();
  if (!owner || !token || getDemoMode() || !file.blob?.size || file.blob.size>MAX_FILE_BYTES) return false;
  const blob=file.blob;
  const task=(async()=>{
    const body=JSON.stringify({id:file.id,projectId,mime:blob.type,base64:await base64Of(blob)});
    for(let attempt=0;attempt<2;attempt++) {
      if(getDemoMode() || cloudConversationAccount()!==owner) return false;
      try {
        const response=await fetch("/api/project-files",{method:"PUT",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body,signal:AbortSignal.timeout(30_000)});
        if(response.ok) return (await response.json()).ok===true;
        if(response.status<500) return false;
      } catch { /* retry same object */ }
    }
    return false;
  })().catch(()=>false);
  pending.add(task);
  window.addEventListener("beforeunload",beforeUnload);
  try { return await task; } finally { pending.delete(task); if(!pending.size) window.removeEventListener("beforeunload",beforeUnload); }
}
export async function downloadCloudProjectFile(id:string): Promise<Blob|null> {
  const owner=cloudConversationAccount(),token=getModelToken();
  if(!owner || !token || getDemoMode()) return null;
  try {
    const res=await fetch("/api/project-files?id="+encodeURIComponent(id),{headers:{Authorization:"Bearer "+token},cache:"no-store"});
    if(!res.ok) return null;
    const blob=await res.blob();
    return cloudConversationAccount()===owner && !getDemoMode() && blob.size ? blob : null;
  }catch{return null}
}
