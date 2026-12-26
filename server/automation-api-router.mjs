import { createCloudAutomationHandler } from './cloud-automation.mjs'
import { createAgentJobsHandler } from './agent-jobs.mjs'

const marker = '__bluecloud_agent_jobs'

// The two authenticated APIs share one Vercel function to fit Hobby's
// 12-function deployment limit. Original paths/methods/body stay intact.
export function createAutomationApiRouter({
  automation = createCloudAutomationHandler(), jobs = createAgentJobsHandler(),
} = {}) {
  return async (req,res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    const markerQuery = req.query?.[marker]
    const isJobs = url.pathname === '/api/agent-jobs'
      || url.searchParams.getAll(marker).includes('1')
      || markerQuery === '1'
      || (Array.isArray(markerQuery) && markerQuery.includes('1'))
    if (!isJobs) return automation(req,res)
    // Vercel Node exposes parsed query fields on req.query as well as the
    // request URL; restore missing fields if rewrite gave one shape only.
    for (const key of ['id','action','conversationId']) {
      const value = req.query?.[key]
      if (!url.searchParams.has(key) && typeof value === 'string') url.searchParams.set(key,value)
    }
    url.searchParams.delete(marker)
    req.url = '/api/agent-jobs' + url.search
    return jobs(req,res)
  }
}
