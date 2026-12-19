// 审批存储层单元测试：内存实现与 Postgres 实现共用同一套状态机语义。
// 这里不连接任何数据库、不调用 Supabase，只验证条件更新 / 租约 / 幂等 / fail-closed。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createMemoryApprovalStore, createPostgresApprovalStore, storeError, idempotencyKeyFor,
  DEFAULT_LEASE_MS, OUTCOMES,
} from './approval-store.mjs'

const THREAD = '11111111-1111-4111-8111-111111111111'
const OTHER_THREAD = '22222222-2222-4222-8222-222222222222'
const APPROVAL = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SECOND = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

function setup({ faults = [], start = 1_000_000 } = {}) {
  let clock = start
  const store = createMemoryApprovalStore({ now: () => clock, faults })
  const advance = ms => { clock += ms }
  const base = {
    approvalId: APPROVAL, threadId: THREAD, toolName: 'debug_delete_note',
    targetName: 'alpha.txt', label: '删除 alpha.txt', summary: '删除前确认',
    risk: 'dangerous', createdAt: clock, expiresAt: clock + 86_400_000, metadata: {},
  }
  return { store, advance, base, clock: () => clock }
}

test('pending 可被原子认领，带 decision 与 lease；thread 不匹配不能读或操作', async () => {
  const { store, base } = setup()
  await store.createApproval(base)
  assert.equal((await store.getApproval({ approvalId: APPROVAL, threadId: OTHER_THREAD })), null)
  await assert.rejects(
    store.claimApproval({ approvalId: APPROVAL, threadId: OTHER_THREAD, owner: 'worker-1', decision: 'approve' }),
    { code: 'APPROVAL_THREAD_MISMATCH' },
  )
  const claimed = await store.claimApproval({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-1', decision: 'approve' })
  assert.equal(claimed.state, 'in_progress')
  assert.equal(claimed.decision, 'approve')
  assert.equal(claimed.leaseOwner, 'worker-1')
  assert.ok(claimed.leaseExpiresAt > claimed.updatedAt)
})

test('同一 approval 并发认领只有一个成功，另一个拿到 APPROVAL_IN_PROGRESS', async () => {
  const { store, base } = setup()
  await store.createApproval(base)
  const results = await Promise.allSettled([
    store.claimApproval({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-1', decision: 'approve' }),
    store.claimApproval({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-2', decision: 'approve' }),
  ])
  assert.deepEqual(results.map(r => r.status), ['fulfilled', 'rejected'])
  assert.equal(results[0].value.state, 'in_progress')
  assert.equal(results[1].reason.code, 'APPROVAL_IN_PROGRESS')
})

test('submitted 不可重复确认；consumed 返回原 outcome，不覆盖', async () => {
  const { store, base } = setup()
  await store.createApproval(base)
  await store.claimApproval({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-1', decision: 'approve' })
  await store.markSubmitted({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-1' })
  await assert.rejects(
    store.claimApproval({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-2', decision: 'approve' }),
    { code: 'APPROVAL_DECISION_SUBMITTED' },
  )
  await store.markExecutionResult({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-1', outcome: 'executed' })
  const final = await store.markExecutionResult({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-1', outcome: 'unknown' })
  assert.equal(final.outcome, 'executed', '已收口记录不可被 later unknown 覆盖')
  assert.equal((await store.getApproval({ approvalId: APPROVAL })).outcome, 'executed')
})

test('consumed 再 claim 返回 APPROVAL_ALREADY_CONSUMED 且带原 outcome', async () => {
  const { store, base } = setup()
  await store.createApproval(base)
  await store.claimApproval({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-1', decision: 'approve' })
  await store.markExecutionResult({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-1', outcome: 'executed' })
  await assert.rejects(
    store.claimApproval({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-2', decision: 'approve' }),
    error => error.code === 'APPROVAL_ALREADY_CONSUMED' && error.outcome === 'executed',
  )
})

test('只有 pending 才能过期，且过期 outcome 固定 not_executed', async () => {
  const { store, base, advance } = setup()
  await store.createApproval({ ...base, expiresAt: base.createdAt + 100 })
  advance(200)
  const expired = await store.markExpired({ approvalId: APPROVAL, threadId: THREAD })
  assert.equal(expired.state, 'expired')
  assert.equal(expired.outcome, 'not_executed')
  await assert.rejects(
    store.claimApproval({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-1', decision: 'approve' }),
    { code: 'APPROVAL_EXPIRED' },
  )
  await store.createApproval({ ...base, approvalId: SECOND })
  await store.claimApproval({ approvalId: SECOND, threadId: THREAD, owner: 'worker-1', decision: 'approve' })
  await assert.rejects(
    store.markExpired({ approvalId: SECOND, threadId: THREAD }),
    { code: 'APPROVAL_IN_PROGRESS' },
  )
})

test('unknown 结果是真实终态，不会被租约兜底降级成 pending 或 not_executed', async () => {
  const { store, base, advance } = setup()
  await store.createApproval(base)
  await store.claimApproval({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-1', decision: 'approve' })
  await store.markExecutionResult({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-1', outcome: 'unknown' })
  advance(DEFAULT_LEASE_MS + 10_000)
  await store.releaseExpiredLease()
  const final = await store.getApproval({ approvalId: APPROVAL })
  assert.equal(final.state, 'consumed')
  assert.equal(final.outcome, 'unknown')
})

test('租约过期后失主不能写终态；工具未启动时可回 pending，已启动则留在 in_progress', async () => {
  const { store, base, advance } = setup()
  await store.createApproval(base)
  await store.claimApproval({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-1', decision: 'approve' })
  advance(DEFAULT_LEASE_MS + 1)
  await assert.rejects(
    store.markExecutionResult({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-1', outcome: 'executed' }),
    { code: 'APPROVAL_LEASE_LOST' },
  )
  await store.releaseExpiredLease()
  assert.equal((await store.getApproval({ approvalId: APPROVAL })).state, 'pending')

  await store.claimApproval({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-2', decision: 'approve' })
  await store.markExecutionStarted({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-2', toolCallId: 'call-1' })
  advance(DEFAULT_LEASE_MS + 1)
  await store.releaseExpiredLease()
  const afterCrash = await store.getApproval({ approvalId: APPROVAL })
  assert.equal(afterCrash.state, 'in_progress', '工具已启动后崩溃不能声称未执行')
  assert.equal(afterCrash.outcome, null)
})

test('工具执行幂等键按 thread/approval/toolCall 唯一，重复开始返回同一条', async () => {
  const { store, base } = setup()
  await store.createApproval(base)
  await store.claimApproval({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-1', decision: 'approve' })
  const key = idempotencyKeyFor({ threadId: THREAD, approvalId: APPROVAL, toolCallId: 'call-1' })
  assert.equal(key, `approval:${THREAD}:${APPROVAL}:call-1`)
  const first = await store.beginToolExecution({ approvalId: APPROVAL, threadId: THREAD, toolCallId: 'call-1', idempotencyKey: key, leaseOwner: 'worker-1' })
  const second = await store.beginToolExecution({ approvalId: APPROVAL, threadId: THREAD, toolCallId: 'call-1', idempotencyKey: key, leaseOwner: 'worker-1' })
  assert.equal(first.created, true, '第一次开始必须明确 created=true')
  assert.equal(first.state, 'started')
  assert.equal(second.created, false, '重复开始不能再次触发副作用')
  assert.equal(second.execution.idempotencyKey, first.execution.idempotencyKey)
  assert.equal(second.state, 'started')
  const done = await store.finishToolExecution({ idempotencyKey: key, outcome: 'executed' })
  assert.equal(done.outcome, 'executed')
  const replay = await store.beginToolExecution({ approvalId: APPROVAL, threadId: THREAD, toolCallId: 'call-1', idempotencyKey: key, leaseOwner: 'worker-1' })
  assert.equal(replay.created, false)
  assert.equal(replay.state, 'consumed', '已收口的调用直接返回已有结果')
  assert.equal(replay.execution.outcome, 'executed')
  assert.equal((await store.finishToolExecution({ idempotencyKey: key, outcome: 'unknown' })).outcome, 'executed')
  assert.ok(OUTCOMES.includes(done.outcome))
})

test('数据库错误抛出 APPROVAL_STORE_UNAVAILABLE，不返回可重试删除信号', async () => {
  const { store, base } = setup({ faults: ['claimApproval', 'createApproval', 'getApproval'] })
  await assert.rejects(store.createApproval(base), { code: 'APPROVAL_STORE_UNAVAILABLE' })
  await assert.rejects(
    store.claimApproval({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-1', decision: 'approve' }),
    error => error.code === 'APPROVAL_STORE_UNAVAILABLE' && error.retryable === undefined && error.outcome === undefined,
  )
  await assert.rejects(store.getApproval({ approvalId: APPROVAL, threadId: THREAD }), { code: 'APPROVAL_STORE_UNAVAILABLE' })
  assert.deepEqual(storeError('APPROVAL_STORE_UNAVAILABLE', 'x').code, 'APPROVAL_STORE_UNAVAILABLE')
})

test('过期租约原子回收：工具未开始时并发认领只有一个成功', async () => {
  const { store, base, advance } = setup()
  await store.createApproval(base)
  await store.claimApproval({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-1', decision: 'approve' })
  advance(DEFAULT_LEASE_MS + 1)
  const results = await Promise.allSettled([
    store.claimApproval({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-2', decision: 'approve' }),
    store.claimApproval({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-3', decision: 'approve' }),
  ])
  assert.deepEqual(results.map(r => r.status), ['fulfilled', 'rejected'], '过期租约回收同样只能有一个赢家')
  assert.equal(results[0].value.leaseOwner, 'worker-2')
  assert.equal(results[1].reason.code, 'APPROVAL_IN_PROGRESS')
  assert.equal((await store.getApproval({ approvalId: APPROVAL })).executionStartedAt, null)
})

test('execution_started_at 非空 / started 写前记录 / consumed 都不得回收', async () => {
  const { store, base, advance } = setup()
  // 1. 已写入 execution_started_at
  await store.createApproval({ ...base, approvalId: SECOND })
  await store.claimApproval({ approvalId: SECOND, threadId: THREAD, owner: 'worker-1', decision: 'approve' })
  await store.markExecutionStarted({ approvalId: SECOND, threadId: THREAD, owner: 'worker-1', toolCallId: 'call-1' })
  advance(DEFAULT_LEASE_MS + 1)
  await assert.rejects(
    store.claimApproval({ approvalId: SECOND, threadId: THREAD, owner: 'worker-2', decision: 'approve' }),
    { code: 'APPROVAL_IN_PROGRESS' },
  )
  assert.ok((await store.getApproval({ approvalId: SECOND })).executionStartedAt, '已开始执行不能被回收成 pending')
  // 2. 有 started 写前记录但尚未到 markExecutionStarted
  await store.createApproval(base)
  await store.claimApproval({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-1', decision: 'approve' })
  await store.beginToolExecution({ approvalId: APPROVAL, threadId: THREAD, toolCallId: 'call-1', leaseOwner: 'worker-1' })
  await assert.rejects(
    store.claimApproval({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-2', decision: 'approve' }),
    { code: 'APPROVAL_IN_PROGRESS' },
  )
  // 3. consumed 不能被回收
  const third = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  await store.createApproval({ ...base, approvalId: third })
  await store.claimApproval({ approvalId: third, threadId: THREAD, owner: 'worker-1', decision: 'approve' })
  await store.markExecutionResult({ approvalId: third, threadId: THREAD, owner: 'worker-1', outcome: 'executed' })
  await assert.rejects(
    store.claimApproval({ approvalId: third, threadId: THREAD, owner: 'worker-2', decision: 'approve' }),
    error => error.code === 'APPROVAL_ALREADY_CONSUMED' && error.outcome === 'executed',
  )
})

test('claim 后初始化失败：未开始时 releaseClaim 可恢复 pending；有写前记录时拒绝释放', async () => {
  const { store, base } = setup()
  await store.createApproval(base)
  await store.claimApproval({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-1', decision: 'approve' })
  const released = await store.releaseClaim({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-1' })
  assert.equal(released.state, 'pending')
  assert.equal(released.leaseOwner, null)
  await store.claimApproval({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-2', decision: 'approve' })
  await assert.rejects(
    store.releaseClaim({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-1' }),
    { code: 'APPROVAL_LEASE_LOST' },
  )
  await store.beginToolExecution({ approvalId: APPROVAL, threadId: THREAD, toolCallId: 'call-1', leaseOwner: 'worker-2' })
  await assert.rejects(
    store.releaseClaim({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-2' }),
    { code: 'APPROVAL_EXECUTION_STARTED' },
  )
})

// ---- Postgres adapter 的 SQL 合同（fake pool，不连接任何数据库） -----------
function fakePgPool(handle) {
  const queries = []
  const run = async (sql, params) => {
    queries.push({ sql, params })
    return handle(sql, params, queries)
  }
  const client = { query: run, release() {} }
  return { queries, connect: async () => client, query: run, end: async () => {} }
}
function pgRecord(overrides = {}) {
  return {
    approval_id: APPROVAL, thread_id: THREAD, tool_name: 'debug_delete_note', target_name: 'alpha.txt',
    label: '', summary: '', risk: 'dangerous', state: 'in_progress', decision: 'approve', outcome: null,
    created_at: 1_000, updated_at: 1_000, expires_at: 900_000, lease_owner: 'worker-1',
    lease_expires_at: 2_000, checkpoint_namespace: null, execution_started_at: null,
    completed_at: null, metadata: {}, ...overrides,
  }
}
function pgTool(overrides = {}) {
  return {
    idempotency_key: `approval:${THREAD}:${APPROVAL}:call-1`, approval_id: APPROVAL,
    thread_id: THREAD, tool_call_id: 'call-1', state: 'consumed', outcome: 'executed',
    started_at: 1_000, completed_at: 1_100, ...overrides,
  }
}

test('Postgres claim 条件更新包含过期租约回收与写前记录 NOT EXISTS；rowCount=0 不返回可重试', async () => {
  const pool = fakePgPool(sql => {
    if (sql.startsWith('UPDATE "public"."agent_approval_records"')) return { rows: [], rowCount: 0 }
    if (sql.includes('FROM "public"."agent_approval_records"')) return { rows: [pgRecord()], rowCount: 1 }
    return { rows: [], rowCount: 0 }
  })
  const store = await createPostgresApprovalStore({ pool })
  const at = 3_000
  await assert.rejects(
    store.claimApproval({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-2', decision: 'approve', now: at }),
    error => error.code === 'APPROVAL_IN_PROGRESS' && error.retryable === undefined,
  )
  const update = pool.queries.find(q => q.sql.startsWith('UPDATE "public"."agent_approval_records"'))
  assert.match(update.sql, /state = 'in_progress'/)
  assert.match(update.sql, /state = 'pending' AND expires_at > \$6/)
  assert.match(update.sql, /lease_expires_at <= \$6/)
  assert.match(update.sql, /execution_started_at IS NULL/)
  assert.match(update.sql, /NOT EXISTS/)
  assert.match(update.sql, /t\.state IN \('started','consumed'\)/)
  assert.deepEqual(update.params, [APPROVAL, THREAD, 'approve', 'worker-2', at + DEFAULT_LEASE_MS, at])
  assert.ok(pool.queries.some(q => q.sql === 'BEGIN'))
  assert.ok(pool.queries.some(q => q.sql === 'COMMIT'))
})

test('Postgres createApproval 参数写入 expiresAt，且不写 conversationKey', async () => {
  const pool = fakePgPool(sql => sql.startsWith('INSERT INTO "public"."agent_approval_records"')
    ? { rows: [pgRecord({ state: 'pending', lease_owner: null, lease_expires_at: null })], rowCount: 1 }
    : { rows: [], rowCount: 0 })
  const store = await createPostgresApprovalStore({ pool })
  const created = await store.createApproval({ approvalId: APPROVAL, threadId: THREAD, createdAt: 500, expiresAt: 77_777, metadata: {} })
  assert.equal(created.expiresAt, 900_000, 'fake pool 返回行的 expiresAt 原样映射')
  const insert = pool.queries.find(q => q.sql.startsWith('INSERT INTO "public"."agent_approval_records"'))
  assert.equal(insert.params[11], 500)
  assert.equal(insert.params[12], 77_777)
  assert.equal(insert.params[18], '{}', 'metadata 只有安全的可序列化数据')
})

test('Postgres beginToolExecution：INSERT 带 thread_id，重复开始读已有结果且校验 lease owner', async () => {
  const pool = fakePgPool((sql, params) => {
    if (sql.startsWith('INSERT INTO "public"."agent_tool_executions"')) return { rows: [], rowCount: 0 }
    if (sql.includes('FROM "public"."agent_tool_executions"')) return { rows: [pgTool()], rowCount: 1 }
    if (sql.includes('FROM "public"."agent_approval_records"')) return { rows: [pgRecord()], rowCount: 1 }
    return { rows: [{ '?column?': 1 }], rowCount: params?.length ? 1 : 0 }
  })
  const store = await createPostgresApprovalStore({ pool })
  const begun = await store.beginToolExecution({
    approvalId: APPROVAL, threadId: THREAD, toolCallId: 'call-1', leaseOwner: 'worker-1', now: 1_500,
  })
  assert.equal(begun.created, false)
  assert.equal(begun.state, 'consumed')
  assert.equal(begun.execution.outcome, 'executed')
  const insert = pool.queries.find(q => q.sql.startsWith('INSERT INTO "public"."agent_tool_executions"'))
  assert.match(insert.sql, /thread_id/)
  assert.deepEqual(insert.params, [pgTool().idempotency_key, APPROVAL, THREAD, 'call-1', 1_500])
  const lease = pool.queries.find(q => q.sql.includes('lease_owner = $2 AND lease_expires_at > $3'))
  assert.ok(lease, '写前记录必须校验 lease owner')
  assert.equal(lease.params[1], 'worker-1')
})

test('Postgres write-ahead 失败时事务 ROLLBACK，不能留下半成品 started 记录', async () => {
  const pool = fakePgPool((sql, params) => {
    if (sql.startsWith('INSERT INTO "public"."agent_tool_executions"')) throw storeError('APPROVAL_STORE_UNAVAILABLE', '模拟写前失败')
    if (sql.includes('FROM "public"."agent_approval_records"')) return { rows: [pgRecord()], rowCount: 1 }
    return { rows: [{ '?column?': 1 }], rowCount: params?.length ? 1 : 0 }
  })
  const store = await createPostgresApprovalStore({ pool })
  await assert.rejects(
    store.beginToolExecution({ approvalId: APPROVAL, threadId: THREAD, toolCallId: 'call-1', leaseOwner: 'worker-1' }),
    { code: 'APPROVAL_STORE_UNAVAILABLE' },
  )
  assert.ok(pool.queries.some(q => q.sql === 'ROLLBACK'), '失败必须回滚，不能半提交')
})

test('幂等键 id / thread / toolCall 不匹配时阻断，不能借用其他审批的写前记录', async () => {
  const { store, base } = setup()
  await store.createApproval(base)
  await store.claimApproval({ approvalId: APPROVAL, threadId: THREAD, owner: 'worker-1', decision: 'approve' })
  const key = idempotencyKeyFor({ threadId: THREAD, approvalId: APPROVAL, toolCallId: 'call-1' })
  await store.beginToolExecution({ approvalId: APPROVAL, threadId: THREAD, toolCallId: 'call-1', idempotencyKey: key, leaseOwner: 'worker-1' })
  await store.createApproval({ ...base, approvalId: SECOND })
  await store.claimApproval({ approvalId: SECOND, threadId: THREAD, owner: 'worker-1', decision: 'approve' })
  await assert.rejects(
    store.beginToolExecution({ approvalId: SECOND, threadId: THREAD, toolCallId: 'call-1', idempotencyKey: key, leaseOwner: 'worker-1' }),
    error => error.code === 'APPROVAL_THREAD_MISMATCH' || error.code === 'TOOL_IDEMPOTENCY_CONFLICT',
  )
  await assert.rejects(
    store.beginToolExecution({ approvalId: APPROVAL, threadId: OTHER_THREAD, toolCallId: 'call-1', idempotencyKey: key, leaseOwner: 'worker-1' }),
    error => error.code === 'APPROVAL_THREAD_MISMATCH' || error.code === 'TOOL_IDEMPOTENCY_CONFLICT',
  )
  await assert.rejects(
    store.beginToolExecution({ approvalId: APPROVAL, threadId: THREAD, toolCallId: 'call-2', idempotencyKey: key, leaseOwner: 'worker-1' }),
    { code: 'TOOL_IDEMPOTENCY_CONFLICT' },
  )
})

test('迁移 schema 参数化：生产输出保持 public 原文，隔离 schema 全部对象落在目标 schema', async () => {
  const {
    assertIntegrationSchemaName, buildApprovalIntegrationPlan, generateIntegrationSchemaName,
    isIntegrationSchemaName, loadApprovalMigrationSql, renderApprovalMigrationSql,
  } = await import('./approval-schema.mjs')
  const raw = loadApprovalMigrationSql()
  assert.equal(renderApprovalMigrationSql('public'), raw, '生产迁移渲染必须与迁移文件逐字一致')
  assert.match(raw, /create table if not exists public\.agent_approval_records/)
  assert.match(raw, /create table if not exists public\.agent_tool_executions/)

  const schema = generateIntegrationSchemaName()
  assert.ok(isIntegrationSchemaName(schema))
  const rendered = renderApprovalMigrationSql(schema)
  assert.ok(!rendered.includes('public.'), '隔离迁移不得残留 public 目标')
  assert.ok(rendered.includes(`create table if not exists "${schema}".agent_approval_records`))
  assert.ok(rendered.includes(`create table if not exists "${schema}".agent_tool_executions`))
  assert.ok(rendered.includes(`references "${schema}".agent_approval_records`))
  assert.ok(rendered.includes(`alter table "${schema}".agent_approval_records enable row level security`))
  assert.ok(rendered.includes(`alter table "${schema}".agent_tool_executions enable row level security`))
  assert.ok(rendered.includes(`on "${schema}".agent_approval_records`))
  assert.ok(rendered.includes(`on "${schema}".agent_tool_executions`))
  assert.ok(!/create\s+policy/i.test(rendered), '不得创建浏览器可访问的 policy')

  const plan = buildApprovalIntegrationPlan({ schema })
  assert.equal(plan.productionSqlUnchanged, true)
  assert.equal(plan.targetsOnlyIsolatedSchema, true)
  assert.equal(plan.rlsInTargetSchema, true)
  assert.equal(plan.foreignKeyInTargetSchema, true)
  assert.equal(plan.indexesInTargetSchema, true)
  assert.equal(plan.noBrowserPolicies, true)
  assert.equal(plan.rejectsUnsafeSchemaNames, true)
})

test('隔离 schema 安全校验拒绝 public / 系统 schema / 注入 / 大小写错误', async () => {
  const { assertIntegrationSchemaName, isIntegrationSchemaName, renderApprovalMigrationSql } = await import('./approval-schema.mjs')
  for (const bad of [
    'public', 'auth', 'storage', 'extensions', 'vault', 'approval_integration_',
    'approval_integration_UPPER', 'approval_integration_abc', 'approval_integration_0123456789abcdef-extra',
    'public; drop schema x; --', 'approval_integration_0123456789abcdef"; drop schema public; --',
    '', null, undefined, 123,
  ]) {
    assert.equal(isIntegrationSchemaName(bad), false, `必须拒绝非法 schema：${String(bad)}`)
    assert.throws(() => assertIntegrationSchemaName(bad), { code: 'APPROVAL_INTEGRATION_SCHEMA_INVALID' })
    if (bad !== 'public') assert.throws(() => renderApprovalMigrationSql(bad), { code: 'APPROVAL_INTEGRATION_SCHEMA_INVALID' })
  }
  assert.equal(isIntegrationSchemaName('approval_integration_0123456789abcdef'), true)
})
