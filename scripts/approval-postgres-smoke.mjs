#!/usr/bin/env node
// 审批持久化：隔离 Postgres/Supabase 集成测试准备与运行入口。
// 默认不连接数据库；--prepare-only 只做纯本地校验并输出布尔结果。
// 真实连接只在 AGENT_APPROVAL_INTEGRATION_TEST=1 且临时 DATABASE_URL 非空时发生，
// 且只使用 approval_integration_<hex> 隔离 schema，不输出、不落盘任何连接串。
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Readable } from 'node:stream'
import { pathToFileURL } from 'node:url'
import {
  APPROVAL_BUSINESS_TABLES, APPROVAL_CHECKPOINT_TABLES, buildApprovalIntegrationPlan,
  generateIntegrationSchemaName,
} from '../server/approval-schema.mjs'
import {
  createIntegrationPool, createIntegrationRuntime, isApprovalIntegrationEnabled,
  readApprovalIntegrationConnection, scanIntegrationSensitiveData, setupPostgresSaverOnce,
} from '../server/approval-integration.mjs'
import { createPostgresApprovalStore, idempotencyKeyFor } from '../server/approval-store.mjs'
import { setCheckpointerForTests, resetCheckpointerForTests } from '../server/checkpointer.mjs'

const PREPARE_ONLY = process.argv.includes('--prepare-only')
const WORKER_INDEX = process.argv.indexOf('--worker')

function output(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`)
}

export function prepareOnlyResult() {
  const schema = generateIntegrationSchemaName()
  const plan = buildApprovalIntegrationPlan({ schema })
  return {
    prepareOnly: true,
    schemaFormatValid: /^approval_integration_[a-f0-9]{12,32}$/.test(schema),
    migrationParameterized: plan.migrationParameterized,
    productionSqlUnchanged: plan.productionSqlUnchanged,
    productionTargetsPublic: plan.productionTargetsPublic,
    targetsOnlyIsolatedSchema: plan.targetsOnlyIsolatedSchema,
    rlsInTargetSchema: plan.rlsInTargetSchema,
    foreignKeyInTargetSchema: plan.foreignKeyInTargetSchema,
    indexesInTargetSchema: plan.indexesInTargetSchema,
    noBrowserPolicies: plan.noBrowserPolicies,
    rejectsUnsafeSchemaNames: plan.rejectsUnsafeSchemaNames,
    businessTables: [...APPROVAL_BUSINESS_TABLES],
    checkpointTables: [...APPROVAL_CHECKPOINT_TABLES],
    wouldConnect: false,
    wouldCreateSchema: false,
    wouldApplyMigration: false,
    databaseUrlPresent: Boolean(String(process.env.DATABASE_URL ?? '').trim()),
  }
}

// ---- 独立 Node 进程 worker：真实数据库中模拟重启/并发/崩溃 --------------------
const sseLine = obj => `data: ${JSON.stringify(obj)}\n\n`
function stream(delta, finishReason) {
  let payload = sseLine({ choices: [{ delta, ...(finishReason ? { finish_reason: finishReason } : {}) }] })
  payload += 'data: [DONE]\n\n'
  return new Response(payload)
}
const followUp = () => Response.json({ choices: [{ message: { content: JSON.stringify({ questions: [] }) }, finish_reason: 'stop' }] })
const toolDelta = calls => ({
  tool_calls: calls.map((c, i) => ({
    index: i, id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) },
  })),
})
const delCall = (id, noteId) => ({ id, name: 'debug_delete_note', args: { noteId } })

function fakeReq(body) {
  return Readable.from([Buffer.from(JSON.stringify(body))])
}
function fakeRes() {
  const res = new EventEmitter()
  res.statusCode = 200
  res.headersSent = false
  res.chunks = []
  res.writeHead = (status, headers) => {
    res.statusCode = status
    res.headers = headers
    res.headersSent = true
    return res
  }
  res.write = chunk => { res.chunks.push(String(chunk)); return true }
  res.end = chunk => { if (chunk) res.chunks.push(String(chunk)); res.ended = true; return res }
  res.raw = () => res.chunks.join('')
  return res
}
function parseSse(text) {
  const out = []
  for (const block of text.split('\n\n')) {
    let type = 'message'
    let data
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) type = line.slice(6).trim()
      else if (line.startsWith('data:')) data = line.slice(5).trim()
    }
    if (data) {
      try { out.push({ type, data: JSON.parse(data) }) } catch { /* 忽略非 JSON */ }
    }
  }
  return out
}
function summarizeEvents(events) {
  return events.map(e => ({
    type: e.type,
    ...(e.data?.approvalId ? { approvalId: e.data.approvalId } : {}),
    ...(e.data?.code ? { code: e.data.code } : {}),
    ...(e.data?.outcome ? { outcome: e.data.outcome } : {}),
    ...(e.data?.approvalStatus ? { approvalStatus: e.data.approvalStatus } : {}),
    ...(e.data?.approvalDecision ? { approvalDecision: e.data.approvalDecision } : {}),
  }))
}
function countExecutedDeletes(events) {
  return events.filter(e => e.type === 'tool.result'
    && e.data?.name === 'debug_delete_note'
    && e.data?.approvalStatus === 'approved'
    && e.data?.output?.deleted === true).length
}

function installScriptedUpstream(task) {
  const original = globalThis.fetch
  const noteIds = task.noteIds?.length ? task.noteIds : [task.noteId ?? 'alpha.txt']
  let calls = 0
  globalThis.fetch = async (input, init) => {
    const url = new URL(input)
    const body = init?.body ? JSON.parse(init.body) : {}
    if (!url.pathname.endsWith('/chat/completions')) return new Response('')
    if (Number(task.delayMs) > 0) await new Promise(resolve => setTimeout(resolve, Number(task.delayMs)))
    if (body.stream === true) {
      // The task planner/reviewer also uses callModelOnce with stream:true. Route
      // these by their specific instructions, not by stream flag, or multi-file
      // approval fixtures accidentally consume the first main tool-call round.
      const instruction = body.messages?.[0]?.content ?? ''
      if (instruction.startsWith('只提取用户原话中需要交付的2至6项')) {
        return stream({ content: JSON.stringify({ tasks: noteIds.map(id => '删除' + id) }) }, 'stop')
      }
      if (instruction.startsWith('按原始要求逐项检查最终答复')) {
        return stream({ content: JSON.stringify({ checks: noteIds.map((_, i) => ({ id: i + 1, done: false })) }) }, 'stop')
      }
      const idx = calls++
      if (idx === 0) return stream(toolDelta(noteIds.map((id, i) => delCall(`call-integration-${i + 1}`, id))), 'tool_calls')
      return stream({ content: '<p>处理完成。</p>' })
    }
    return followUp()
  }
  return { restore: () => { globalThis.fetch = original } }
}

async function createWorkerContext(task) {
  const { handleChat, handleChatResume, handleApprovalStatus, setApprovalStoreForTests, setResumeFailureStageForTests, resetApprovalStoreForTests } = await import('../server/index.mjs')
  const { issueModelToken } = await import('../server/model-access.mjs')
  const connection = readApprovalIntegrationConnection()
  const pool = await createIntegrationPool(connection.connectionString, { max: task.max ?? 2 })
  const saverHandle = await setupPostgresSaverOnce(pool, task.schema)
  const store = await createPostgresApprovalStore({ pool, schema: task.schema, leaseMs: task.leaseMs })
  const effectiveStore = task.fault === 'beginToolExecution'
    ? Object.assign(Object.create(store), {
      beginToolExecution: async () => {
        throw Object.assign(new Error('模拟写前失败'), { code: 'APPROVAL_STORE_UNAVAILABLE' })
      },
    })
    : task.fault === 'markExecutionResult'
      ? Object.assign(Object.create(store), {
        markExecutionResult: async () => {
          throw Object.assign(new Error('模拟结果写入失败'), { code: 'APPROVAL_STORE_UNAVAILABLE' })
        },
      })
      : store
  setApprovalStoreForTests(effectiveStore)
  setCheckpointerForTests(saverHandle.saver)
  if (task.fault === 'checkpointer') setResumeFailureStageForTests('checkpointer')
  const token = issueModelToken({
    secret: process.env.MODEL_SWITCH_SECRET,
    ttlMs: 48 * 60 * 60 * 1000,
    ...(task.demo ? { scope: 'demo' } : {}),
  })
  return {
    handleChat, handleChatResume, handleApprovalStatus, store, pool, token,
    cleanup: async () => {
      setResumeFailureStageForTests(null)
      resetApprovalStoreForTests()
      resetCheckpointerForTests()
      await pool.end().catch(() => {})
    },
  }
}

async function runWorkerScenario(task) {
  const ctx = await createWorkerContext(task)
  let result
  if (task.scenario === 'pause') {
    const upstream = installScriptedUpstream(task)
    const res = fakeRes()
    try {
      await ctx.handleChat(fakeReq({
        model: task.demo ? 'zhipu' : 'deepseek',
        modelToken: ctx.token,
        messages: [{ role: 'user', content: task.demo ? '删除测试文件' : `删除${(task.noteIds ?? [task.noteId ?? 'alpha.txt']).join('和')}` }],
        ...(task.demo ? { demo: true } : {}),
      }), res)
    } finally { upstream.restore() }
    const events = parseSse(res.raw())
    const approval = events.find(e => e.type === 'approval.required')?.data
    result = {
      status: res.statusCode,
      approval: approval ? { approvalId: approval.approvalId, threadId: approval.threadId, targetName: approval.targetName } : null,
      executedDeletes: countExecutedDeletes(events),
      events: summarizeEvents(events),
    }
  } else if (task.scenario === 'resume') {
    const upstream = installScriptedUpstream(task)
    const res = fakeRes()
    try {
      await ctx.handleChatResume(fakeReq({
        threadId: task.threadId, approvalId: task.approvalId,
        decision: task.decision, scope: task.scope ?? 'once',
        model: task.demo ? 'zhipu' : 'deepseek', modelToken: ctx.token,
      }), res)
    } finally { upstream.restore() }
    const isJson = res.statusCode >= 400 || String(res.headers?.['Content-Type'] ?? '').includes('json')
    const json = isJson ? JSON.parse(res.raw()) : null
    const events = isJson ? [] : parseSse(res.raw())
    result = {
      status: res.statusCode,
      code: json?.code ?? null,
      outcome: json?.outcome ?? null,
      executedDeletes: countExecutedDeletes(events),
      events: summarizeEvents(events),
    }
  } else if (task.scenario === 'status') {
    const res = fakeRes()
    await ctx.handleApprovalStatus({
      url: `/api/approval-status?threadId=${encodeURIComponent(task.threadId)}&approvalId=${encodeURIComponent(task.approvalId)}`,
    }, res)
    const json = JSON.parse(res.raw())
    result = {
      status: res.statusCode,
      approvalStatus: json.status ?? null,
      outcome: json.outcome ?? null,
      code: json.code ?? null,
    }
  } else if (task.scenario === 'direct') {
    const owner = task.owner ?? 'integration-worker'
    const steps = Array.isArray(task.steps) ? task.steps : []
    const stepsDone = []
    const key = task.toolCallId ? idempotencyKeyFor({ threadId: task.threadId, approvalId: task.approvalId, toolCallId: task.toolCallId }) : undefined
    for (const step of steps) {
      if (step === 'claim') {
        await ctx.store.claimApproval({ approvalId: task.approvalId, threadId: task.threadId, owner, decision: task.decision ?? 'approve' })
      } else if (step === 'begin') {
        await ctx.store.beginToolExecution({
          approvalId: task.approvalId, threadId: task.threadId, toolCallId: task.toolCallId,
          idempotencyKey: key, leaseOwner: owner,
        })
      } else if (step === 'markStarted') {
        await ctx.store.markExecutionStarted({
          approvalId: task.approvalId, threadId: task.threadId, owner, toolCallId: task.toolCallId,
        })
      } else if (step === 'finish') {
        await ctx.store.finishToolExecution({
          idempotencyKey: key, approvalId: task.approvalId, threadId: task.threadId, outcome: task.outcome ?? 'executed',
        })
      } else if (step === 'markResult') {
        await ctx.store.markExecutionResult({
          approvalId: task.approvalId, threadId: task.threadId, owner, outcome: task.outcome ?? 'executed',
        })
      } else {
        throw new Error(`未知 direct 步骤：${step}`)
      }
      stepsDone.push(step)
    }
    result = { stepsDone, crashed: task.crash === true }
    if (task.crash === true) {
      output(result)
      process.exit(0)
    }
  } else if (task.scenario === 'scan') {
    result = await scanIntegrationSensitiveData(ctx.pool, task.schema, task.options ?? {})
  } else {
    throw new Error(`未知 worker 场景：${task.scenario}`)
  }
  await ctx.cleanup()
  return result
}

async function runFullSmoke() {
  const connection = readApprovalIntegrationConnection()
  const schema = generateIntegrationSchemaName()
  const runtime = await createIntegrationRuntime({ connectionString: connection.connectionString, schema, max: 2 })
  try {
    await runtime.applyMigrationAgain()
    const approvalId = randomUUID()
    const threadId = randomUUID()
    const now = Date.now()
    await runtime.store.createApproval({
      approvalId, threadId, toolName: 'debug_delete_note', targetName: 'smoke.txt',
      label: '删除 smoke.txt', summary: 'smoke', risk: 'dangerous',
      createdAt: now, expiresAt: now + 60_000, metadata: {},
    })
    const pending = await runtime.store.getApproval({ approvalId, threadId })
    await runtime.store.claimApproval({ approvalId, threadId, owner: 'smoke-1', decision: 'approve' })
    const key = idempotencyKeyFor({ threadId, approvalId, toolCallId: 'call-smoke' })
    const begun = await runtime.store.beginToolExecution({
      approvalId, threadId, toolCallId: 'call-smoke', idempotencyKey: key, leaseOwner: 'smoke-1',
    })
    await runtime.store.markExecutionStarted({ approvalId, threadId, owner: 'smoke-1', toolCallId: 'call-smoke' })
    await runtime.store.finishToolExecution({ idempotencyKey: key, approvalId, threadId, outcome: 'executed' })
    await runtime.store.markExecutionResult({ approvalId, threadId, owner: 'smoke-1', outcome: 'executed' })
    const consumed = await runtime.store.getApproval({ approvalId, threadId })
    const scan = await scanIntegrationSensitiveData(runtime.pool, schema, {
      markers: { response: ['[object Response]'], abortSignal: ['AbortSignal'], function: ['()=>__marker__'] },
    })
    output({
      smoke: true,
      schema,
      setupCalls: runtime.getSetupCalls(),
      schemaPredicate: /^approval_integration_[a-f0-9]{12,32}$/.test(schema),
      pendingState: pending?.state === 'pending',
      begunState: begun?.state === 'started',
      consumedState: consumed?.state === 'consumed',
      consumedOutcome: consumed?.outcome === 'executed',
      scanClean: scan.clean,
      appliedToPublic: false,
    })
  } finally {
    await runtime.close({ dropSchema: true })
  }
}

async function main() {
  if (PREPARE_ONLY) {
    output(prepareOnlyResult())
    return
  }
  if (WORKER_INDEX !== -1) {
    const taskPath = process.argv[WORKER_INDEX + 1]
    if (!taskPath) throw new Error('缺少 worker 任务文件路径')
    const task = JSON.parse(readFileSync(taskPath, 'utf8'))
    const result = await runWorkerScenario(task)
    output(result)
    return
  }
  if (!isApprovalIntegrationEnabled()) {
    output({ skipped: true, reason: '默认跳过：需要 AGENT_APPROVAL_INTEGRATION_TEST=1 与临时 DATABASE_URL' })
    return
  }
  await runFullSmoke()
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  main().catch(error => {
    // 只输出脱敏错误码/消息，绝不输出连接串。
    output({ ok: false, code: error?.code ?? 'APPROVAL_INTEGRATION_SMOKE_FAILED', message: String(error?.message ?? '执行失败').slice(0, 200) })
    process.exitCode = 1
  })
}
