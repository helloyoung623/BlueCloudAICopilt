// Only synthetic, offline observations. The pure function never establishes identity or evidence.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { aggregateTaskQuality } from './task-quality-metrics.mjs'
import { createTaskOutcome } from './task-outcome.mjs'
import { observeRun, observeEvent, startModelAttempt } from './agent-metrics.mjs'

const target = (id, status, verified = true) => ({ id, status, attemptVerified: true, outcomeVerified: verified })
const record = (taskId, sequence, status, extra = {}) => ({
  requestVerified: true, requestId: taskId + '/' + sequence, associationVerified: true, taskId, sequence,
  outcomeVerified: true, outcome: { status }, targets: [], ...extra,
})
const rate = (numerator, denominator) => ({ numerator, denominator, value: denominator ? numerator / denominator : null })

test('logical tasks are ordered and deduplicated; only known terminal statuses in completion denominator', () => {
  const input = [
    record('private-a', 2, 'completed'), record('private-a', 1, 'waiting_input'),
    record('private-b', 1, 'partial'), record('private-c', 1, 'failed'),
    record('private-d', 1, 'cancelled'), record('private-e', 1, 'unsupported'),
    record('private-f', 1, 'unknown'), record('private-g', 1, 'waiting_approval'),
    record('private-h', 1, 'partial', { outcome: { status:'partial', reason:'export_pending' } }),
    record('private-i', 1, 'running'),
    record('private-j', 1, 'completed', { outcomeVerified:false, output:'private-claim' }),
    record('private-k', 1, 'completed'), record('private-k', 2, 'waiting_input'),
    record('private-a', 2, 'completed', { body:'private ignored' }),
  ]
  const result = aggregateTaskQuality(input)
  assert.equal(result.quality.logicalTasks, 11)
  assert.equal(result.input.duplicateRows, 1)
  assert.equal(result.quality.waiting, 4)
  assert.equal(result.quality.unknown, 2)
  assert.deepEqual(result.quality.completionRate, rate(1,5))
  assert.equal(result.quality.states.waiting_export,1)
  assert.equal(result.quality.states.waiting_input,1)
  assert.doesNotMatch(JSON.stringify(result), /private/)
  assert.deepEqual(aggregateTaskQuality([...input].reverse()).quality,result.quality)
})

test('same-target verified subsequent attempt is redo; only final trusted target evidence is recovery', () => {
  const an = (taskId, seq, status, targets) => record(taskId,seq,status,{targets})
  const input = [
    an('a',1,'failed',[target('one','failed'),target('two','partial')]),
    an('a',2,'partial',[target('one','completed'),target('unrelated','completed')]),
    an('a',3,'completed',[target('two','completed',false)]),
    an('b',1,'failed',[target('one','failed')]),
    an('b',2,'completed',[target('one','completed')]),
    an('c',1,'failed',[target('one','failed')]),
    an('c',2,'completed',[target('other','completed')]),
    an('d',1,'failed',[target('one','failed')]),
    an('d',2,'completed',[target('one','completed')]),
    an('d',3,'failed',[target('one','failed')]),
    an('e',1,'failed',[target('t','failed',false)]), // failure unverified: no denominator
    an('e',2,'completed',[target('t','completed')]),
    an('f',1,'failed',[target('t','failed')]),
    an('f',2,'completed',[{id:'t',status:'completed',attemptVerified:false,outcomeVerified:true}]),
  ]
  const result = aggregateTaskQuality(input)
  assert.deepEqual(result.recovery.targetRedoRate,rate(4,6))
  assert.deepEqual(result.recovery.targetRecoveryRate,rate(2,6))
  assert.deepEqual(result.recovery.taskRecoveryRate,rate(1,5))
  assert.deepEqual(aggregateTaskQuality([...input].reverse()).recovery,result.recovery)
})

test('unverified identity, unsafe order, conflicting duplicate and same-sequence ambiguity cannot inflate success', () => {
  const records = [
    record('bad',1,'completed',{requestVerified:false}),
    record('unlinked',1,'completed',{associationVerified:false}),
    record('unordered',1,'completed',{sequence:Infinity}),
    record('conflict-a',1,'completed'),
    record('conflict-b',1,'completed',{requestId:'conflict-a/1'}),
    record('conflict-a',2,'completed'),
    record('ambiguous',1,'completed'),
    record('ambiguous',1,'completed',{requestId:'another'}),
    record('valid',1,'failed',{targets:[target('x','failed')]}),
  ]
  const a=aggregateTaskQuality(records)
  assert.equal(a.input.rejectedRows,1)
  assert.equal(a.input.unlinkedRequests,2)
  assert.equal(a.input.conflictingRequests,1)
  assert.equal(a.input.ambiguousTasks,3)
  assert.equal(a.quality.states.unknown,3)
  assert.deepEqual(a.quality.completionRate,rate(0,1))
  assert.deepEqual(a.recovery.targetRecoveryRate,rate(0,1))
  assert.deepEqual(aggregateTaskQuality([...records].reverse()).quality,a.quality)
  assert.equal(a.model.requestsConflicting,1)
})

test('conflicting same-target status in a later request never proves completed', () => {
  const a=aggregateTaskQuality([
    record('a',1,'failed',{targets:[target('t','failed')]}),
    record('a',2,'completed',{targets:[target('t','completed'),target('t','failed')]}),
  ])
  assert.deepEqual(a.recovery.targetRedoRate,rate(1,1))
  assert.deepEqual(a.recovery.targetRecoveryRate,rate(0,1))
  assert.deepEqual(a.recovery.taskRecoveryRate,rate(0,1))
})

async function metrics(attempts) {
  const res={}, logs=[]
  let time=0
  await observeRun('chat',res,()=>{
    observeEvent(res,'run.start')
    for (const [phase,delta,usage,settle=true] of attempts) {
      const meter=startModelAttempt(phase)
      time+=delta
      meter.usage(usage)
      if(settle) meter.finish()
    }
    observeEvent(res,'run.end')
  },{enabled:true,now:()=>time,emit:line=>logs.push(JSON.parse(line))})
  return logs[0].modelCalls
}
const tokens=(prompt_tokens,completion_tokens,total_tokens)=>({prompt_tokens,completion_tokens,total_tokens})
test('actual existing per-request model metric output aggregates once, unknown/partial and known zero distinct', async () => {
  const first=await metrics([['chat',10,tokens(2,3,5)],['chat',5,undefined],['followup',3,{prompt_tokens:0}],['report',4,tokens(10,10,20),false]])
  const second=await metrics([['chat',7,tokens(4,6,10)],['workbench',9,tokens(1,2,3)]])
  const rows=[
    record('one',1,'failed',{modelCalls:first}),
    record('one',2,'completed',{modelCalls:second}),
    record('one',2,'completed',{modelCalls:second,private:'ignored'}),
    record('two',1,'waiting_input',{modelCallsKnownEmpty:true}),
    record('three',1,'completed'), // no summary => unknown coverage, not zero
    record('four',1,'completed',{associationVerified:false,modelCalls:second}),
  ]
  const {model}=aggregateTaskQuality(rows)
  assert.equal(model.requestsWithMetrics,4)
  assert.equal(model.requestsMissingMetrics,1)
  assert.deepEqual(model.requestMetricCoverage,rate(4,5))
  assert.equal(model.counts.attempts,8)
  assert.equal(model.counts.settled,7)
  assert.equal(model.counts.usageComplete,5)
  assert.equal(model.counts.usageUnknown,3)
  assert.equal(model.counts.unsettled,1)
  assert.equal(model.counts.durationMs,50)
  assert.deepEqual(model.counts.tokens.total_tokens,{knownAttempts:5,knownSum:31})
  assert.deepEqual(model.counts.tokens.prompt_tokens,{knownAttempts:6,knownSum:12})
  assert.equal(model.stages.chat.attempts,4)
  assert.equal(model.stages.chat.durationMs,29)
  assert.deepEqual(model.stages.followup.tokens.total_tokens,{knownAttempts:0,knownSum:null})
  assert.equal(model.stages.report.unsettled,1)
  assert.doesNotMatch(JSON.stringify(model), /private/)
})

test('malformed metrics or inconsistent stage accounting is invalid not zero, no unapproved stage names or text', async () => {
  const source=await metrics([['chat',3,tokens(1,2,3)]])
  const invalid=[
    {...source,attempts:999},
    {...source,stages:{'PRIVATE-stage':source.stages.chat}},
    {...source,tokens:{...source.tokens,total_tokens:{knownAttempts:2,knownSum:4}}},
    {...source,stages:{chat:{...source.stages.chat, durationMs:-1}}},
    {...source,usageComplete:2,usageUnknown:0},
  ]
  const rows=invalid.map((modelCalls,i)=>record('i'+i,1,'completed',{modelCalls}))
  rows.push(record('contradictory',1,'completed',{modelCalls:source,modelCallsKnownEmpty:true}))
  const result=aggregateTaskQuality(rows)
  assert.equal(result.model.requestsInvalidMetrics,6)
  assert.equal(result.model.requestsWithMetrics,0)
  assert.deepEqual(result.model.requestMetricCoverage,rate(0,6))
  assert.equal(result.model.counts.tokens.total_tokens.knownSum,null)
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE/)
})

test('absence of evidence yields null rates; stable order and private identifiers cannot change output schema', () => {
  for(const rows of [[],null,[record('PRIVATE',1,'waiting_approval')]]) {
    const a=aggregateTaskQuality(rows)
    assert.deepEqual(a.quality.completionRate,rate(0,0))
    assert.deepEqual(a.recovery.targetRedoRate,rate(0,0))
    assert.deepEqual(a.recovery.targetRecoveryRate,rate(0,0))
    assert.deepEqual(a.recovery.taskRecoveryRate,rate(0,0))
    assert.doesNotMatch(JSON.stringify(a), /PRIVATE/)
  }
})

test('repeated conflicting observations have order-independent counters and no false completion', () => {
  const a=record('task-a',1,'failed')
  const b=record('task-b',1,'completed',{requestId:a.requestId})
  const rows=[a,a,b,b,b]
  const result=aggregateTaskQuality(rows)
  assert.deepEqual(result,aggregateTaskQuality([...rows].reverse()))
  assert.equal(result.input.duplicateRows,3)
  assert.equal(result.input.conflictingRequests,1)
  assert.equal(result.quality.unknown,2)
  assert.deepEqual(result.quality.completionRate,rate(0,0))
})

test('actual task-outcome facts keep queued reports and approval outside final denominator, evidence result determines terminal', () => {
  const run = (...events) => {
    const tracker=createTaskOutcome()
    for(const event of events) tracker.event(...event)
    return tracker.finish()
  }
  const end=['run.end',{text:'private body',plainText:'private body'}]
  const waiting=run(['task.export','queued'],end)
  assert.deepEqual(waiting,{status:'partial',reason:'export_pending'})
  const completed=run(['task.export','succeeded'],end)
  const failed=run(['task.signal','delivery_failed'],end)
  const approval=run(['run.paused'])
  const unknown=run(['task.signal','delivery_unknown'],end)
  const result=aggregateTaskQuality([
    record('report',1,'partial',{outcome:waiting}),
    record('report',2,'completed',{outcome:completed}),
    record('queued',1,'partial',{outcome:waiting}),
    record('failed',1,'failed',{outcome:failed}),
    record('approval',1,'waiting_approval',{outcome:approval}),
    record('unknown',1,'unknown',{outcome:unknown}),
  ])
  assert.equal(result.quality.states.waiting_export,1)
  assert.equal(result.quality.states.waiting_approval,1)
  assert.equal(result.quality.unknown,1)
  assert.deepEqual(result.quality.completionRate,rate(1,2))
  assert.doesNotMatch(JSON.stringify(result),/private body/)
})
