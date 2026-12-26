import { setTimeout as delay } from 'node:timers/promises'
import { jobPool, jobStore } from '../server/agent-job-store.mjs'
import { generatedReportStore } from '../server/cloud-generated-reports.mjs'
import { runStep } from '../server/agent-job-runner.mjs'

const pool = jobPool()
let stopping = false
for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => { stopping = true })
try {
  const reports = generatedReportStore()
  if (!pool || !reports || !['--once','--watch'].includes(process.argv[2])) throw Error()
  const store = jobStore(pool)
  let nextCleanup = 0
  do {
    if (Date.now() >= nextCleanup) {
      await store.purge()
      nextCleanup = Date.now() + 3600000
    }
    const result = await runStep(store,reports)
    if (result !== 'idle') console.log(JSON.stringify({ event: 'agent.job.step', result }))
    if (process.argv[2] === '--once') break
    if (result === 'idle') await delay(3000)
  } while (!stopping)
} catch {
  console.error('Agent worker unavailable. Check mode, credentials, database and migration.')
  process.exitCode = 1
} finally {
  await pool?.end()
}
