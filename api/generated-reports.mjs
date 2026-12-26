import { createCloudGeneratedReportsHandler } from '../server/cloud-generated-reports.mjs'
import { createCloudWorkbenchesHandler } from '../server/cloud-workbenches.mjs'
const handleReports=createCloudGeneratedReportsHandler(),handleWorkbenches=createCloudWorkbenchesHandler()
export default async function handler(req,res) {
  const url=new URL(req.url||'/', 'http://localhost');
  return (url.pathname==='/api/workbenches'||url.searchParams.get('__workbenches')==='1'?handleWorkbenches:handleReports)(req,res)
}
