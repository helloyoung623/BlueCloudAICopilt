import { QueueClient } from '@vercel/queue'
import { runStep } from './agent-job-runner.mjs'

export const JOB_TOPIC = 'bluecloud-report-job-v1'
const RETENTION_SECONDS = 86400
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)

export function vercelQueueEnabled(env = process.env) {
  return env.AGENT_JOBS === '1' && env.AGENT_JOB_QUEUE === 'vercel'
}

let client
export function vercelQueueClient() {
  client ??= new QueueClient({ region: process.env.VERCEL_REGION || 'hkg1' })
  return client
}

// The database row is the durable outbox. Never store report contents in
// the message or mark delivery sent before a successful SDK response.
export function createJobNotifier(store, {
  send = (...args) => {
    if (process.env.VERCEL !== '1') throw Error('queue mode requires Vercel runtime')
    return vercelQueueClient().send(...args)
  },
} = {}) {
  return async (owner, job) => {
    if (!job || !['queued','running'].includes(job.state)) return 'not_needed'
    const delivery = await store.dispatch(owner,job.id)
    if (!delivery) return 'not_needed'
    if (delivery.dispatch_sent_at) return 'accepted'
    await send(JOB_TOPIC,{jobId: delivery.id},{
      retentionSeconds: RETENTION_SECONDS,
      idempotencyKey: 'job:' + delivery.id + ':' + delivery.dispatch_id,
    })
    if (!await store.markDispatched(owner,delivery.id,delivery.dispatch_id)) {
      // A concurrent retry superseded this generation. Its outbox is still
      // independently recoverable; do not promise that it was notified.
      throw Error('dispatch superseded')
    }
    return 'accepted'
  }
}

class JobPending extends Error {
  constructor(seconds) {
    super('job has additional work')
    this.seconds = Math.max(5, Math.min(120, Number(seconds) || 5))
  }
}

// One queue delivery advances at most one fenced step. Keep the same
// message unacknowledged until the database reaches a terminal state.
export async function consumeJobMessage(message, store, reports, options) {
  if (!message || Object.keys(message).length !== 1 || !uuid(message.jobId)) return
  await runStep({...store, claim: () => store.claim(message.jobId)},reports,options)
  const state = await store.deliveryState(message.jobId)
  if (!state || ['failed','succeeded','cancelled'].includes(state.state)) return
  throw new JobPending(state.wait_seconds)
}
export function queueRetry(error) {
  return { afterSeconds: error instanceof JobPending ? error.seconds : 60 }
}

// A private scheduler wake sends only durable job IDs. It never claims,
// executes, retries a failed business stage, or calls a model.
export async function sweepResearchOutbox(store,notify=createJobNotifier(store)) {
  const jobs=await store.pendingResearchDispatch(2)
  let accepted=0,unresolved=0
  for(const job of jobs){
    try{
      const result=await notify(job.owner_id,job)
      if(result==='accepted')accepted++
      else if(result!=='not_needed')unresolved++
    }catch{unresolved++}
  }
  return {accepted,unresolved}
}
