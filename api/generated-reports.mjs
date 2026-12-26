import { createCloudGeneratedReportsHandler } from '../server/cloud-generated-reports.mjs'
const handle = createCloudGeneratedReportsHandler()
export default async function handler(req,res) { await handle(req,res) }
