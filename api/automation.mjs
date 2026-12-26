import { createCloudAutomationHandler } from '../server/cloud-automation.mjs'
const handle = createCloudAutomationHandler()
export default async function handler(req, res) { await handle(req, res) }
