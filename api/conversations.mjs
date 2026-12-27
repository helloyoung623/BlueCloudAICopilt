import { createConversationApiRouter } from '../server/conversation-api-router.mjs'
const handle = createConversationApiRouter()
export default async function handler(req, res) { await handle(req, res) }
