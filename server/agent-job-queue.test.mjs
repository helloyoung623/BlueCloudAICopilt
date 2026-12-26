import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {QueueClient} from '@vercel/queue'
import {JOB_TOPIC, createJobNotifier, consumeJobMessage, queueRetry, vercelQueueEnabled} from './agent-job-queue.mjs'

test('SDK supports native Node callback; mode is disabled unless both explicit flags set', () => {
  assert.equal(typeof new QueueClient({region:'hkg1'}).handleNodeCallback,'function')
  assert.equal(vercelQueueEnabled({}),false)
  assert.equal(vercelQueueEnabled({AGENT_JOBS:'1'}),false)
  assert.equal(vercelQueueEnabled({AGENT_JOB_QUEUE:'vercel'}),false)
  assert.equal(vercelQueueEnabled({AGENT_JOB_QUEUE:'vercel',AGENT_JOBS:'1'}),true)
})
test('outbox notification never sends payload, retries same key and avoids repeat writes after marked', async () => {
  const id=randomUUID(), owner=randomUUID(), dispatch_id=randomUUID(), calls=[]
  const delivery={id,dispatch_id,dispatch_sent_at:null}
  const store={
    dispatch(o,i) { assert.deepEqual([o,i],[owner,id]); return delivery },
    markDispatched(o,i,d) { assert.deepEqual([o,i,d],[owner,id,dispatch_id]); delivery.dispatch_sent_at=new Date(); return {id} },
  }
  const notify=createJobNotifier(store,{send(...args){
    calls.push(args)
    if(calls.length===1) throw Error('lost send reply')
    return {messageId:'test'}
  }})
  const job={id,state:'queued',payload:{secret:'private'}}
  await assert.rejects(notify(owner,job))
  assert.equal(delivery.dispatch_sent_at,null)
  assert.equal(await notify(owner,job),'accepted')
  assert.equal(await notify(owner,job),'accepted')
  assert.equal(await notify(owner,{...job,state:'succeeded'}),'not_needed')
  assert.equal(calls.length,2)
  assert.deepEqual(calls[0],calls[1])
  assert.equal(calls[0][0],JOB_TOPIC)
  assert.deepEqual(calls[0][1],{jobId:id})
  assert.ok(!JSON.stringify(calls).includes('private'))
})
test('invalid notification is acknowledged without touching store; pending jobs request retry with bounded delay', async () => {
  await consumeJobMessage({jobId:'not-uuid'},null,null)
  await consumeJobMessage({jobId:randomUUID(),payload:'private'},null,null)
  const id=randomUUID()
  let state={state:'running',wait_seconds:320}
  const store={claim(onlyId){assert.equal(onlyId,id);return undefined},deliveryState(onlyId){assert.equal(onlyId,id);return state}}
  await assert.rejects(consumeJobMessage({jobId:id},store,null), error => {
    assert.deepEqual(queueRetry(error),{afterSeconds:120}); return true
  })
  state={state:'succeeded'}
  await consumeJobMessage({jobId:id},store,null)
  assert.deepEqual(queueRetry(Error('temporary')),{afterSeconds:60})
})
