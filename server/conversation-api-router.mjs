import { createCloudConversationsHandler } from './cloud-conversations.mjs'
import { createCloudMemoryHandler } from './cloud-memory.mjs'
// Keep existing Vercel function count. Exact marker dispatch; default conversation handler unchanged.
export function createConversationApiRouter({conversations=createCloudConversationsHandler(),memory=createCloudMemoryHandler()}={}){
  return async(req,res)=>{
    const url=new URL(req.url||'/','http://localhost')
    if(url.pathname==='/api/conversations'&&url.searchParams.getAll('__bluecloud_memory').length===1&&url.searchParams.get('__bluecloud_memory')==='1')return memory(req,res)
    return conversations(req,res)
  }
}
