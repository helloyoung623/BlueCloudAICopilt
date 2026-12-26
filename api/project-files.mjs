import { createCloudProjectFilesHandler } from '../server/cloud-project-files.mjs'
const handle=createCloudProjectFilesHandler()
export default async function handler(req,res){ await handle(req,res) }
