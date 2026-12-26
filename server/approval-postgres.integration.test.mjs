// 真实 Postgres/Supabase 隔离集成测试。
// 默认跳过：只有同时设置 AGENT_APPROVAL_INTEGRATION_TEST=1 与临时 DATABASE_URL 才执行。
// 只使用 approval_integration_<hex> 隔离 schema；结束时只删除本次创建且带标记表的 schema。
// 测试不打印连接串，不修改 public，不启用生产开关。
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  APPROVAL_BUSINESS_TABLES, APPROVAL_CHECKPOINT_TABLES, generateIntegrationSchemaName,
} from './approval-schema.mjs'
import {
  INTEGRATION_SCHEMA_META_TABLE, createIntegrationRuntime, isApprovalIntegrationEnabled,
  readApprovalIntegrationConnection, scanIntegrationSensitiveData,
} from './approval-integration.mjs'
import { createPostgresApprovalStore, idempotencyKeyFor } from './approval-store.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SMOKE_SCRIPT = fileURLToPath(new URL('../scripts/approval-postgres-smoke.mjs', import.meta.url))
const DUMMY_ZHIPU_KEY = 'integration-zhipu-api-key-sentinel-000000'
const DUMMY_DEEPSEEK_KEY = 'integration-deepseek-api-key-sentinel-000000'
const DUMMY_SWITCH_SECRET = 'integration-model-switch-secret-sentinel-000000000000'

const enabled = isApprovalIntegrationEnabled()

function integrationChildEnv() {
  const env = {
    ...process.env,
    AGENT_APPROVAL_INTEGRATION_TEST: '1',
    AGENT_APPROVAL_PERSISTENCE: '1',
    AGENT_TEST_TOOLS: '1',
    ZHIPU_API_KEY: DUMMY_ZHIPU_KEY,
    ZHIPU_BASE_URL: 'https://zhipu.integration.invalid',
    DEEPSEEK_API_KEY: DUMMY_DEEPSEEK_KEY,
    DEEPSEEK_BASE_URL: 'https://deepseek.integration.invalid',
    MODEL_SWITCH_PASSWORD: '483927',
    MODEL_SWITCH_SECRET: DUMMY_SWITCH_SECRET,
  }
  delete env.VERCEL_ENV
  return env
}

function runWorkerProcess(taskFile) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [SMOKE_SCRIPT, '--worker', taskFile], {
      cwd: ROOT, env: integrationChildEnv(), timeout: 90_000, maxBuffer: 2 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      if (error && typeof error.code !== 'number') { reject(error); return }
      resolve({ code: error?.code ?? 0, stdout, stderr })
    })
  })
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

test('真实 Postgres/Supabase 审批持久化集成（隔离 schema）', {
  skip: enabled ? false : '默认跳过：需要 AGENT_APPROVAL_INTEGRATION_TEST=1 与临时 DATABASE_URL',
}, async (t) => {
  const connection = readApprovalIntegrationConnection()
  const schema = generateIntegrationSchemaName()
  const runtime = await createIntegrationRuntime({ connectionString: connection.connectionString, schema, max: 2 })
  let workerSeq = 0

  async function worker(task) {
    workerSeq += 1
    const dir = mkdtempSync(join(tmpdir(), 'approval-pg-'))
    const file = join(dir, `task-${workerSeq}.json`)
    writeFileSync(file, JSON.stringify({ ...task, schema }))
    try {
      const { code, stdout, stderr } = await runWorkerProcess(file)
      const last = stdout.trim().split('\n').filter(Boolean).pop()
      let parsed = null
      try { parsed = last ? JSON.parse(last) : null } catch { parsed = null }
      if (code !== 0) {
        throw new Error(`worker ${task.scenario} 退出码 ${code}：${parsed?.code ?? ''} ${String(parsed?.message ?? stderr).slice(0, 200)}`)
      }
      if (!parsed) throw new Error(`worker ${task.scenario} 未返回 JSON`)
      return parsed
    } finally {
      unlinkSync(file)
      rmdirSync(dir)
    }
  }

  async function pause(noteIds, extra = {}) {
    const result = await worker({ scenario: 'pause', noteIds, ...extra })
    assert.equal(result.status, 200)
    assert.ok(result.approval?.approvalId, '应返回真实审批记录: ' + JSON.stringify(result.events))
    return result.approval
  }
  async function resume(threadId, approvalId, decision, extra = {}) {
    return worker({ scenario: 'resume', threadId, approvalId, decision, scope: 'once', ...extra })
  }
  async function status(threadId, approvalId) {
    return worker({ scenario: 'status', threadId, approvalId })
  }
  async function toolRows(approvalIds) {
    const { rows } = await runtime.pool.query(
      `SELECT approval_id, idempotency_key, state, outcome FROM "${schema}".agent_tool_executions
       WHERE approval_id = ANY($1::text[]) ORDER BY approval_id`,
      [approvalIds],
    )
    return rows
  }
  async function record(approvalId) {
    const store = await createPostgresApprovalStore({ pool: runtime.pool, schema })
    return store.getApproval({ approvalId })
  }
  async function finishBatch(alpha, decisionA, decisionB) {
    const first = await resume(alpha.threadId, alpha.approvalId, decisionA)
    assert.equal(first.status, 200)
    const betaId = first.events.find(e => e.type === 'approval.required')?.approvalId
    assert.ok(betaId, '同批第二项应产生真实审批记录')
    const second = await resume(alpha.threadId, betaId, decisionB)
    assert.equal(second.status, 200)
    return { first, second, betaId, executedDeletes: first.executedDeletes + second.executedDeletes }
  }

  try {
    await t.test('A 结构：业务迁移、RLS、约束、索引与 PostgresSaver setup/跨实例 checkpoint', async () => {
      const { rows: tableRows } = await runtime.pool.query(
        'SELECT table_name FROM information_schema.tables WHERE table_schema = $1', [schema],
      )
      const names = new Set(tableRows.map(row => row.table_name))
      for (const table of [
        ...APPROVAL_BUSINESS_TABLES, ...APPROVAL_CHECKPOINT_TABLES, INTEGRATION_SCHEMA_META_TABLE,
      ]) assert.ok(names.has(table), `缺少表：${table}`)

      const { rows: threadCol } = await runtime.pool.query(
        `SELECT udt_name FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'agent_approval_records' AND column_name = 'thread_id'`,
        [schema],
      )
      assert.equal(threadCol[0]?.udt_name, 'uuid', 'thread_id 必须是 UUID')

      const { rows: rels } = await runtime.pool.query(
        `SELECT c.relname, c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = $1 AND c.relname = ANY($2::text[])`,
        [schema, [...APPROVAL_BUSINESS_TABLES]],
      )
      assert.equal(rels.length, 2)
      for (const rel of rels) assert.equal(rel.relrowsecurity, true, `${rel.relname} 必须开启 RLS`)

      const { rows: policyRows } = await runtime.pool.query(
        'SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = $1', [schema],
      )
      assert.equal(policyRows[0].n, 0, '不得存在浏览器可访问 policy')

      const { rows: constraints } = await runtime.pool.query(
        `SELECT con.conname, con.contype, c.relname FROM pg_constraint con
         JOIN pg_class c ON c.oid = con.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = $1 AND c.relname = ANY($2::text[])`,
        [schema, [...APPROVAL_BUSINESS_TABLES]],
      )
      const conNames = new Set(constraints.map(row => row.conname))
      for (const expected of [
        'agent_approval_records_pkey', 'agent_tool_executions_pkey',
        'agent_approval_state_check', 'agent_approval_decision_check', 'agent_approval_outcome_check',
        'agent_approval_consumed_has_outcome', 'agent_approval_pending_submitted_not_executed',
        'agent_approval_expired_not_executed', 'agent_approval_lease_pair_check',
        'agent_tool_execution_state_check', 'agent_tool_execution_outcome_check',
        'agent_tool_execution_consumed_has_outcome',
      ]) assert.ok(conNames.has(expected), `缺少约束：${expected}`)
      assert.ok(constraints.some(row => row.relname === 'agent_tool_executions' && row.contype === 'f'), '缺少外键')

      const { rows: indexes } = await runtime.pool.query(
        `SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND tablename = ANY($2::text[])`,
        [schema, [...APPROVAL_BUSINESS_TABLES]],
      )
      const indexNames = new Set(indexes.map(row => row.indexname))
      for (const expected of [
        'agent_approval_records_thread_id_idx', 'agent_approval_records_state_idx',
        'agent_approval_records_expires_at_idx', 'agent_approval_records_lease_expires_at_idx',
        'agent_approval_records_thread_state_idx',
        'agent_tool_executions_approval_id_idx', 'agent_tool_executions_approval_state_idx',
      ]) assert.ok(indexNames.has(expected), `缺少索引：${expected}`)

      // 非法状态 / consumed 缺 outcome / expired 非 not_executed 必须被 CHECK 拒绝。
      const baseInsert = `INSERT INTO "${schema}".agent_approval_records
        (approval_id, thread_id, state, outcome, created_at, updated_at, expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7)`
      const t0 = Date.now()
      await assert.rejects(
        runtime.pool.query(baseInsert, [randomUUID(), randomUUID(), 'bogus', null, t0, t0, t0 + 1000]),
        error => error.code === '23514',
      )
      await assert.rejects(
        runtime.pool.query(baseInsert, [randomUUID(), randomUUID(), 'consumed', null, t0, t0, t0 + 1000]),
        error => error.code === '23514',
      )
      await assert.rejects(
        runtime.pool.query(baseInsert, [randomUUID(), randomUUID(), 'expired', 'executed', t0, t0, t0 + 1000]),
        error => error.code === '23514',
      )

      // 迁移可重复执行；setup 只执行一次并缓存。
      await runtime.applyMigrationAgain()
      await runtime.applyMigrationAgain()
      const setupCalls = runtime.getSetupCalls()
      await runtime.ensureSetup()
      await runtime.ensureSetup()
      assert.equal(runtime.getSetupCalls(), setupCalls, 'setup 不得随请求重复执行')

      // 真实 PostgresSaver 读写 + 新实例（模拟重启）读回。
      const { StateGraph, START, END, Annotation } = await import('@langchain/langgraph')
      const { PostgresSaver } = await import('@langchain/langgraph-checkpoint-postgres')
      const TestState = Annotation.Root({ hits: Annotation({ reducer: (_a, b) => b, default: () => 0 }) })
      const makeGraph = saver => new StateGraph(TestState)
        .addNode('inc', state => ({ hits: state.hits + 1 }))
        .addEdge(START, 'inc').addEdge('inc', END).compile({ checkpointer: saver })
      const threadId = randomUUID()
      const config = { configurable: { thread_id: threadId } }
      const out = await makeGraph(runtime.saver).invoke({ hits: 0 }, config)
      assert.equal(out.hits, 1)
      const otherSaver = new PostgresSaver(runtime.pool, undefined, { schema })
      const snapshot = await makeGraph(otherSaver).getState(config)
      assert.equal(snapshot.values.hits, 1, '新 saver 实例应能在隔离 schema 读回 checkpoint')
      assert.ok(runtime.saver.options.schema === schema, 'saver 必须指向隔离 schema')
    })

    await t.test('B 状态恢复：pending 跨 store 实例可读，状态机与过期语义正确', async () => {
      const approvalId = randomUUID()
      const threadId = randomUUID()
      const t0 = Date.now()
      await runtime.store.createApproval({
        approvalId, threadId, toolName: 'debug_delete_note', targetName: 'b.txt',
        createdAt: t0, expiresAt: t0 + 60_000, metadata: {},
      })
      const fresh = await createPostgresApprovalStore({ pool: runtime.pool, schema })
      assert.equal((await fresh.getApproval({ approvalId, threadId })).state, 'pending', '换 store 实例仍可读 pending')

      await fresh.claimApproval({ approvalId, threadId, owner: 'b-1', decision: 'approve' })
      const submitted = await fresh.markSubmitted({ approvalId, threadId, owner: 'b-1' })
      assert.equal(submitted.state, 'submitted')
      await assert.rejects(
        fresh.claimApproval({ approvalId, threadId, owner: 'b-2', decision: 'approve' }),
        { code: 'APPROVAL_DECISION_SUBMITTED' },
      )
      await fresh.markExecutionStarted({ approvalId, threadId, owner: 'b-1', toolCallId: 'call-b' })
      const terminal = await fresh.markExecutionResult({
        approvalId, threadId, owner: 'b-1', outcome: 'executed',
      })
      assert.equal(terminal.state, 'consumed')
      assert.equal(terminal.outcome, 'executed')
      const rereadStore = await createPostgresApprovalStore({ pool: runtime.pool, schema })
      const reread = await rereadStore.getApproval({ approvalId, threadId })
      assert.equal(reread.outcome, 'executed', 'consumed 返回原 outcome')

      const expiredId = randomUUID()
      await runtime.store.createApproval({
        approvalId: expiredId, threadId, createdAt: t0 - 2000, expiresAt: t0 - 1000, metadata: {},
      })
      await assert.rejects(
        fresh.claimApproval({ approvalId: expiredId, threadId, owner: 'b-3', decision: 'approve' }),
        error => error.code === 'APPROVAL_EXPIRED' && error.outcome === 'not_executed',
      )
      const expired = await fresh.getApproval({ approvalId: expiredId, threadId })
      assert.equal(expired.state, 'expired')
      assert.equal(expired.outcome, 'not_executed')
      await assert.rejects(
        fresh.markExpired({ approvalId, threadId }),
        { code: 'APPROVAL_ALREADY_CONSUMED' },
        '已 consumed 的记录不得再被改成 expired',
      )
    })

    await t.test('C 两个独立 Node 进程：重启查询 pending、并发批准只有一个 200', async () => {
      const paused = await pause(['integration-c.txt'])
      const s1 = await status(paused.threadId, paused.approvalId)
      assert.equal(s1.approvalStatus, 'pending', '进程 A 退出后进程 B 仍能查到 pending')

      const [r1, r2] = await Promise.all([
        resume(paused.threadId, paused.approvalId, 'approve', { delayMs: 800 }),
        resume(paused.threadId, paused.approvalId, 'approve', { delayMs: 800 }),
      ])
      assert.deepEqual([r1.status, r2.status].sort(), [200, 409])
      const loser = r1.status === 409 ? r1 : r2
      assert.equal(loser.code, 'APPROVAL_IN_PROGRESS')
      const totalExecuted = (r1.executedDeletes ?? 0) + (r2.executedDeletes ?? 0)
      assert.equal(totalExecuted, 1, '并发批准只能执行一次测试工具')
      const rows = await toolRows([paused.approvalId])
      assert.equal(rows.length, 1, '只能写入一次工具执行记录')
      assert.equal(rows[0].state, 'consumed')
      assert.equal(rows[0].outcome, 'executed')
      const finalRecord = await record(paused.approvalId)
      assert.equal(finalRecord.state, 'consumed')
      assert.equal(finalRecord.outcome, 'executed')
      const s2 = await status(paused.threadId, paused.approvalId)
      assert.equal(s2.approvalStatus, 'consumed')
      assert.equal(s2.outcome, 'executed')
    })

    await t.test('D 写前屏障与失败 fail-closed：begin 幂等、写前失败零执行', async () => {
      const approvalId = randomUUID()
      const threadId = randomUUID()
      const t0 = Date.now()
      await runtime.store.createApproval({
        approvalId, threadId, createdAt: t0, expiresAt: t0 + 60_000, metadata: {},
      })
      await runtime.store.claimApproval({ approvalId, threadId, owner: 'd-1', decision: 'approve' })
      const key = idempotencyKeyFor({ threadId, approvalId, toolCallId: 'call-d' })
      const first = await runtime.store.beginToolExecution({
        approvalId, threadId, toolCallId: 'call-d', idempotencyKey: key, leaseOwner: 'd-1',
      })
      assert.equal(first.created, true)
      assert.equal(first.state, 'started')
      const second = await runtime.store.beginToolExecution({
        approvalId, threadId, toolCallId: 'call-d', idempotencyKey: key, leaseOwner: 'd-1',
      })
      assert.equal(second.created, false)
      assert.equal(second.state, 'started', 'created=false+started 不得再次执行工具')
      await runtime.store.finishToolExecution({ idempotencyKey: key, approvalId, threadId, outcome: 'executed' })
      const third = await runtime.store.beginToolExecution({
        approvalId, threadId, toolCallId: 'call-d', idempotencyKey: key, leaseOwner: 'd-1',
      })
      assert.equal(third.created, false)
      assert.equal(third.state, 'consumed')
      assert.equal(third.execution.outcome, 'executed', 'created=false+consumed 返回已有结果')

      const paused = await pause(['integration-d.txt'])
      const failed = await resume(paused.threadId, paused.approvalId, 'approve', { fault: 'beginToolExecution' })
      assert.equal(failed.status, 200)
      assert.ok(failed.events.some(e => e.code === 'APPROVAL_STORE_UNAVAILABLE'), '写前失败必须返回明确错误')
      assert.ok(failed.events.some(e => e.outcome === 'unknown'), '写前失败不得声称 not_executed')
      assert.equal(failed.executedDeletes, 0, '写前失败时工具零执行')
      const rec = await record(paused.approvalId)
      assert.equal(rec.state, 'pending', '写前失败释放未开始的 claim')
      assert.equal(rec.executionStartedAt, null)
      assert.equal((await toolRows([paused.approvalId])).length, 0)
    })

    await t.test('E 崩溃场景：未开始可回收、已 started/已执行不可重复、checkpoint 失败释放', async () => {
      // claim 后崩溃：租约过期可回收，恢复执行一次。
      const claimedCrash = await pause(['integration-e-claim.txt'])
      await worker({
        scenario: 'direct', threadId: claimedCrash.threadId, approvalId: claimedCrash.approvalId,
        steps: ['claim'], owner: 'crash-claim', leaseMs: 5000, crash: true,
      })
      await sleep(5250)
      const recovered = await resume(claimedCrash.threadId, claimedCrash.approvalId, 'approve')
      assert.equal(recovered.status, 200)
      assert.equal(recovered.executedDeletes, 1)
      assert.equal((await record(claimedCrash.approvalId)).outcome, 'executed')

      // started 已创建但工具未执行：不得再次执行。
      const startedCrash = await pause(['integration-e-start.txt'])
      await worker({
        scenario: 'direct', threadId: startedCrash.threadId, approvalId: startedCrash.approvalId,
        toolCallId: 'call-e-start', owner: 'crash-start', leaseMs: 5000, crash: true,
        steps: ['claim', 'begin'],
      })
      await sleep(5250)
      const blockedStart = await resume(startedCrash.threadId, startedCrash.approvalId, 'approve')
      assert.equal(blockedStart.status, 409)
      assert.ok(['APPROVAL_IN_PROGRESS', 'APPROVAL_TOOL_EXECUTION_IN_PROGRESS'].includes(blockedStart.code))
      assert.equal(blockedStart.executedDeletes, 0)
      assert.equal((await record(startedCrash.approvalId)).state, 'in_progress')
      assert.equal((await toolRows([startedCrash.approvalId])).length, 1)

      // 工具已执行但结果未写入：保持 in_progress/unknown，绝不重试或声称完成/未执行。
      const unrecordedCrash = await pause(['integration-e-result.txt'])
      await worker({
        scenario: 'direct', threadId: unrecordedCrash.threadId, approvalId: unrecordedCrash.approvalId,
        toolCallId: 'call-e-result', owner: 'crash-result', leaseMs: 5000, crash: true,
        steps: ['claim', 'begin', 'markStarted'],
      })
      await sleep(5250)
      const blockedResult = await resume(unrecordedCrash.threadId, unrecordedCrash.approvalId, 'approve')
      assert.equal(blockedResult.status, 409)
      const stuck = await record(unrecordedCrash.approvalId)
      assert.equal(stuck.state, 'in_progress')
      assert.notEqual(stuck.outcome, 'executed')
      assert.notEqual(stuck.outcome, 'not_executed')
      const stuckStatus = await status(unrecordedCrash.threadId, unrecordedCrash.approvalId)
      assert.equal(stuckStatus.approvalStatus, 'in_progress')

      // claim 后 checkpoint 获取失败：释放 claim，工具零执行。
      const checkpointFail = await pause(['integration-e-checkpoint.txt'])
      const failed = await resume(checkpointFail.threadId, checkpointFail.approvalId, 'approve', { fault: 'checkpointer' })
      assert.equal(failed.status, 503)
      assert.equal(failed.code, 'APPROVAL_STORE_UNAVAILABLE')
      const released = await record(checkpointFail.approvalId)
      assert.equal(released.state, 'pending')
      assert.equal(released.leaseOwner, null)
      assert.equal((await toolRows([checkpointFail.approvalId])).length, 0)
    })

    await t.test('F 同批审批矩阵：approve/reject、工具失败、submitted 跨进程回填', async () => {
      const batchCases = [
        { name: 'approve+approve', notes: ['batch-aa-1.txt', 'batch-aa-2.txt'], a: 'approve', b: 'approve', expected: ['executed', 'executed'], toolCount: 2 },
        { name: 'approve+reject', notes: ['batch-ar-1.txt', 'batch-ar-2.txt'], a: 'approve', b: 'reject', expected: ['executed', 'not_executed'], toolCount: 1 },
        { name: 'reject+approve', notes: ['batch-ra-1.txt', 'batch-ra-2.txt'], a: 'reject', b: 'approve', expected: ['not_executed', 'executed'], toolCount: 1 },
        { name: 'alpha 工具失败 + beta 成功', notes: ['batch-fail-__test_fail__.txt', 'batch-fail-ok.txt'], a: 'approve', b: 'approve', expected: ['unknown', 'executed'], toolCount: 2 },
        { name: 'alpha 成功 + beta 工具失败', notes: ['batch-ok.txt', 'batch-__test_fail__.txt'], a: 'approve', b: 'approve', expected: ['executed', 'unknown'], toolCount: 2 },
      ]
      for (const c of batchCases) {
        const alpha = await pause(c.notes)
        const done = await finishBatch(alpha, c.a, c.b)
        assert.ok(done.executedDeletes <= c.toolCount)
        const alphaRecord = await record(alpha.approvalId)
        const betaRecord = await record(done.betaId)
        assert.equal(alphaRecord.state, 'consumed', `${c.name}: alpha consumed`)
        assert.equal(betaRecord.state, 'consumed', `${c.name}: beta consumed`)
        assert.equal(alphaRecord.outcome, c.expected[0], `${c.name}: alpha outcome`)
        assert.equal(betaRecord.outcome, c.expected[1], `${c.name}: beta outcome`)
        const rows = await toolRows([alpha.approvalId, done.betaId])
        assert.equal(rows.length, c.toolCount, `${c.name}: 写前记录数`)
        for (const row of rows) assert.equal(row.state, 'consumed')
      }

      // 第一项 approve 后进程退出，第二项批准时按 approvalId 回填第一项。
      const alpha = await pause(['batch-restart-a.txt', 'batch-restart-b.txt'])
      const first = await resume(alpha.threadId, alpha.approvalId, 'approve')
      assert.equal(first.status, 200)
      const betaId = first.events.find(e => e.type === 'approval.required')?.approvalId
      assert.ok(betaId)
      assert.equal((await record(alpha.approvalId)).state, 'submitted', '等待同批时应为 submitted')
      const midStatus = await status(alpha.threadId, alpha.approvalId)
      assert.equal(midStatus.approvalStatus, 'submitted')
      const second = await resume(alpha.threadId, betaId, 'approve')
      assert.equal(second.status, 200)
      assert.equal((await record(alpha.approvalId)).outcome, 'executed', '旧 alpha 必须按自身 approvalId 回填')
      assert.equal((await record(betaId)).outcome, 'executed')
    })

    await t.test('G 数据安全：checkpoint 与业务表不含 Key/Secret/token/conversationKey/URL/运行时对象', async () => {
      const scan = await scanIntegrationSensitiveData(runtime.pool, schema, {
        secrets: {
          zhipuApiKey: DUMMY_ZHIPU_KEY,
          deepseekApiKey: DUMMY_DEEPSEEK_KEY,
          modelSwitchSecret: DUMMY_SWITCH_SECRET,
        },
        markers: { response: ['[object Response]'], abortSignal: ['AbortSignal'], function: ['()=>__marker__'] },
      })
      for (const table of [...APPROVAL_BUSINESS_TABLES, ...APPROVAL_CHECKPOINT_TABLES]) {
        assert.ok(scan.scannedTables.includes(table), `安全扫描应覆盖表：${table}`)
      }
      assert.equal(scan.containsZhipuApiKey, false)
      assert.equal(scan.containsDeepseekApiKey, false)
      assert.equal(scan.containsModelSwitchSecret, false)
      assert.equal(scan.containsModelToken, false)
      assert.equal(scan.containsConversationKey, false)
      assert.equal(scan.containsDatabaseUrl, false)
      assert.equal(scan.containsResponseObject, false)
      assert.equal(scan.containsFunction, false)
      assert.equal(scan.containsAbortSignal, false)
      assert.equal(scan.clean, true)
    })

    await t.test('H 连接池与事务：小并发受控、异常 ROLLBACK、client 释放、setup 单次', async () => {
      assert.ok(runtime.pool.options.max <= 2, 'pool max 必须是受控小值')
      const reads = await Promise.all(Array.from({ length: 20 }, (_, i) => runtime.store.getApproval({
        approvalId: randomUUID(), threadId: randomUUID(),
      })))
      assert.ok(reads.every(item => item === null))
      assert.ok(runtime.pool.totalCount <= 2, '并发请求后连接数不得超出 pool max')
      assert.equal(runtime.pool.waitingCount, 0)
      assert.equal(runtime.getSetupCalls(), 1, 'setup 只运行一次')

      const events = []
      const spyPool = {
        connect: async () => {
          const client = await runtime.pool.connect()
          return new Proxy(client, {
            get(target, prop) {
              if (prop === 'release') return () => { events.push('release'); return target.release() }
              if (prop === 'query') {
                return (...args) => {
                  const keyword = String(args[0] ?? '').trim().split(/\s+/)[0].toUpperCase()
                  if (['BEGIN', 'ROLLBACK', 'COMMIT'].includes(keyword)) events.push(keyword)
                  return target.query(...args)
                }
              }
              const value = target[prop]
              return typeof value === 'function' ? value.bind(target) : value
            },
          })
        },
        query: (...args) => runtime.pool.query(...args),
        end: () => runtime.pool.end(),
      }
      const spyStore = await createPostgresApprovalStore({ pool: spyPool, schema })
      await assert.rejects(
        spyStore.markSubmitted({ approvalId: randomUUID(), threadId: randomUUID(), owner: 'pool-test' }),
        error => error?.code === 'APPROVAL_NOT_FOUND' || error?.code === 'APPROVAL_INVALID_TRANSITION',
      )
      assert.ok(events.includes('BEGIN'))
      assert.ok(events.includes('ROLLBACK'), '事务异常必须 ROLLBACK')
      assert.ok(!events.includes('COMMIT'), '失败事务不得 COMMIT')
      assert.ok(events.includes('release'), 'client 最终必须 release')
      assert.ok(runtime.pool.totalCount <= 2)
    })
  } finally {
    await runtime.close({ dropSchema: true })
  }
})
