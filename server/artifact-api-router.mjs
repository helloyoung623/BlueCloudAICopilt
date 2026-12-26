import { createCloudGeneratedReportsHandler } from './cloud-generated-reports.mjs'
import { createCloudWorkbenchesHandler } from './cloud-workbenches.mjs'
const marker='__bluecloud_workbenches'
// Keep the two authenticated public URLs on one Vercel function.
export function createArtifactApiRouter({reports=createCloudGeneratedReportsHandler(),workbenches=createCloudWorkbenchesHandler()}={}){
  return async(req,res)=>{
    const url=new URL(req.url||'/', 'http://localhost'),query=req.query?.[marker]
    const isWorkbench=url.pathname==='/api/workbenches'||url.searchParams.getAll(marker).includes('1')||query==='1'||(Array.isArray(query)&&query.includes('1'))
    if(!isWorkbench)return reports(req,res)
    for(const key of ['id','after']){const value=req.query?.[key];if(!url.searchParams.has(key)&&typeof value==='string')url.searchParams.set(key,value)}
    url.searchParams.delete(marker);req.url='/api/workbenches'+url.search
    return workbenches(req,res)
  }
}
