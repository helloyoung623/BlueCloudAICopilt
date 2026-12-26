import { createArtifactApiRouter } from '../server/artifact-api-router.mjs'
const handle=createArtifactApiRouter()
export default async function handler(req,res){return handle(req,res)}
