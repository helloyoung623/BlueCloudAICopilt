import { createCloudConversationsHandler } from './cloud-conversations.mjs'
import { createCloudMemoryHandler } from './cloud-memory.mjs'
import { createCloudNavigationHandler } from './cloud-navigation.mjs'
// Keep existing Vercel function count. Exact marker dispatch; default conversation handler unchanged.
export function createConversationApiRouter({conversations=createCloudConversationsHandler(),memory=createCloudMemoryHandler(),navigation=createCloudNavigationHandler()}={}){
  return async(req,res)=>{
    const url=new URL(req.url||'/','http://localhost')
    if(url.pathname==='/api/conversations'&&url.searchParams.getAll('__bluecloud_memory').length===1&&url.searchParams.get('__bluecloud_memory')==='1')return memory(req,res)
    if(url.pathname==='/api/conversations'&&url.searchParams.getAll('__bluecloud_navigation').length===1&&url.searchParams.get('__bluecloud_navigation')==='1'&&!url.searchParams.has('__bluecloud_memory'))return navigation(req,res)
    return conversations(req,res)
  }
}
