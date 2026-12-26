import { jobPool, jobStore } from '../server/agent-job-store.mjs'
import { consumeJobMessage, queueRetry, vercelQueueClient, vercelQueueEnabled } from '../server/agent-job-queue.mjs'
import { generatedReportStore } from '../server/cloud-generated-reports.mjs'

// This function is private on Vercel by the queue/v2beta trigger in vercel.json.
// Do not expose it as an ordinary HTTP endpoint in the local server.
let handler
export default async function consume(req,res) {
  if (!vercelQueueEnabled() || process.env.VERCEL !== '1') {
    res.writeHead(404, {'Cache-Control':'no-store'}); res.end(); return
  }
  if (!handler) {
    const pool = jobPool()
    const reports = generatedReportStore()
    if (!pool || !reports) {
      await pool?.end()
      res.writeHead(503, {'Cache-Control':'no-store'}); res.end(); return
    }
    const store = jobStore(pool)
    handler = vercelQueueClient().handleNodeCallback(
      message => consumeJobMessage(message,store,reports),
      { visibilityTimeoutSeconds: 180, retry: queueRetry }
    )
  }
  await handler(req,res)
}
