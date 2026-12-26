import { createCloudConversationsHandler } from '../server/cloud-conversations.mjs'
const handle = createCloudConversationsHandler()
export default async function handler(req, res) { await handle(req, res) }
