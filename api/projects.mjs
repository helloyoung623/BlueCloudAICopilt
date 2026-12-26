import { createCloudProjectsHandler } from '../server/cloud-projects.mjs'
const handle = createCloudProjectsHandler()
export default async function handler(req,res) { await handle(req,res) }
