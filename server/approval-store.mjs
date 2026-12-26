// 审批记录与工具执行幂等的持久化存储层。
// 业务数据和图 checkpoint 分开：checkpoint 表由 PostgresSaver.setup() 建，不在这里手写。
//
// 所有写操作都是「带条件的 UPDATE + 事务」，失败必须向上抛错，绝不静默退回内存：
// 静默降级会让生产环境误以为可以重复发起危险操作。
import { randomUUID } from 'node:crypto'

export const APPROVAL_STATES = Object.freeze(['pending', 'submitted', 'in_progress', 'consumed', 'expired'])
export const EXECUTION_STATES = Object.freeze(['started', 'consumed'])
export const OUTCOMES = Object.freeze(['executed', 'not_executed', 'unknown'])
export const DEFAULT_LEASE_MS = 60_000
export const DEFAULT_EXPIRY_MS = 24 * 60 * 60 * 1000
export const DEFAULT_SCHEMA = 'public'

export function storeError(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra })
}

function clone(value) {
  return value ? JSON.parse(JSON.stringify(value)) : value
}
function validateOutcome(outcome) {
  if (!OUTCOMES.includes(outcome)) throw storeError('APPROVAL_INVALID_OUTCOME', 'outcome 必须是 executed / not_executed / unknown')
  return outcome
}
function validateId(value, label = 'approvalId') {
  if (typeof value !== 'string' || !value.trim()) throw storeError('APPROVAL_INVALID_REQUEST', `${label} 不能为空`)
  return value
}
function nowMs(now) {
  return typeof now === 'function' ? now() : Number(now ?? Date.now())
}

function assertThread(record, threadId) {
  if (!record) throw storeError('APPROVAL_NOT_FOUND', '审批记录不存在')
  if (record.threadId !== threadId) throw storeError('APPROVAL_THREAD_MISMATCH', '审批记录与 threadId 不匹配')
  return record
}

function failureForState(record) {
  if (record.state === 'in_progress') return storeError('APPROVAL_IN_PROGRESS', '该操作正在处理中，结果尚未确认')
  if (record.state === 'submitted') return storeError('APPROVAL_DECISION_SUBMITTED', '该审批的决定已提交，等待同批其他审批完成')
  if (record.state === 'consumed') return storeError('APPROVAL_ALREADY_CONSUMED', '该审批已处理', { outcome: record.outcome ?? 'unknown' })
  if (record.state === 'expired') return storeError('APPROVAL_EXPIRED', '该审批已过期', { outcome: 'not_executed' })
  return storeError('APPROVAL_INVALID_TRANSITION', '审批状态不允许该操作')
}

// ---- 内存实现：本地/测试用，接口与 Postgres 完全一致 ------------------------
// 所有方法内部同步完成检查与写入（没有 await 让出事件循环），因此并发调用天然串行：
// 只有第一个 claim 能把 pending 改成 in_progress，其余拿到 APPROVAL_IN_PROGRESS。
export function createMemoryApprovalStore(options = {}) {
  const records = new Map()
  const tools = new Map()
  const leases = new Map() // owner -> { threadId, expiresAt }
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS
  const now = () => nowMs(options.now)

  function publicRecord(record) {
    return clone(record)
  }
  function threadLease(threadId, owner, at) {
    const lease = leases.get(owner)
    return lease && lease.threadId === threadId && lease.expiresAt > at ? lease : null
  }
  function assertWriteOwner(record, owner, at) {
    if (threadLease(record.threadId, owner, at)) return
    if (record.leaseOwner === owner && record.leaseExpiresAt > at) return
    throw storeError('APPROVAL_LEASE_LOST', '租约已失效，不能继续写入审批结果')
  }

  const store = {
    kind: 'memory',
    async expiredCandidates() {
      const at = now()
      const batch = [...records.values()].filter(r => (r.state === 'pending' && r.expiresAt <= at)
        || (r.state === 'expired' && !r.metadata.checkpointReleased)
        || (r.state === 'consumed' && r.metadata.terminalCheckpoint && !r.metadata.checkpointReleased))
        .sort((a, b) => (a.metadata.cleanupAttempt ?? 0) - (b.metadata.cleanupAttempt ?? 0) || a.expiresAt - b.expiresAt)
        .slice(0, 4)
      for (const r of batch) r.metadata.cleanupAttempt = (r.metadata.cleanupAttempt ?? 0) + 1
      return batch.map(({ approvalId, threadId, state }) => ({ approvalId, threadId, state }))
    },
    async settleExpiredBatch({ approvalId, threadId }) {
      const expired = assertThread(records.get(approvalId), threadId)
      const rows = [...records.values()].filter(r => r.threadId === threadId)
      if (expired.state !== 'expired' || expired.metadata.checkpointReleased
          || rows.some(r => ['pending', 'in_progress'].includes(r.state))) return false
      const at = now()
      for (const r of rows) {
        if (r.state !== 'submitted' || r.executionStartedAt !== null
            || [...tools.values()].some(t => t.approvalId === r.approvalId)) continue
        Object.assign(r, { state: 'consumed', outcome: 'not_executed', updatedAt: at, completedAt: at,
          leaseOwner: null, leaseExpiresAt: null })
      }
      return true
    },
    async reserveTerminalCleanup({ approvalId, threadId }, checkpointId, retry) {
      const r = assertThread(records.get(approvalId), threadId)
      if (r.state !== 'consumed' || r.metadata.checkpointReleased
          || ((retry || r.metadata.terminalCheckpoint) && r.metadata.terminalCheckpoint !== checkpointId)
          || [...records.values()].some(other => other.threadId === threadId && !['expired', 'consumed'].includes(other.state))
          || [...tools.values()].some(tool => tool.threadId === threadId && tool.state === 'started')) return false
      r.metadata.terminalCheckpoint = checkpointId
      return true
    },
    async acknowledgeCleanup({ approvalId, threadId }) {
      const r = assertThread(records.get(approvalId), threadId)
      if (r.state === 'expired' || (r.state === 'consumed' && r.metadata.terminalCheckpoint)) r.metadata.checkpointReleased = true
    },
    async createApproval(input) {
      const approvalId = validateId(input.approvalId)
      validateId(input.threadId, 'threadId')
      if (records.has(approvalId)) {
        const existing = records.get(approvalId)
        if (existing.threadId !== input.threadId) throw storeError('APPROVAL_THREAD_MISMATCH', 'approvalId 已属于其他 thread')
        return publicRecord(existing)
      }
      const at = now()
      const record = {
        approvalId,
        threadId: input.threadId,
        toolName: input.toolName ?? '',
        targetName: input.targetName ?? '',
        label: input.label ?? '',
        summary: input.summary ?? '',
        risk: input.risk ?? 'dangerous',
        state: 'pending',
        decision: null,
        outcome: null,
        createdAt: input.createdAt ?? at,
        updatedAt: at,
        expiresAt: input.expiresAt ?? (input.createdAt ?? at) + DEFAULT_EXPIRY_MS,
        leaseOwner: null,
        leaseExpiresAt: null,
        checkpointNamespace: input.checkpointNamespace ?? null,
        executionStartedAt: null,
        completedAt: null,
        metadata: clone(input.metadata ?? {}),
      }
      records.set(approvalId, record)
      return publicRecord(record)
    },
    async getApproval({ approvalId, threadId }) {
      const record = records.get(validateId(approvalId))
      if (!record || (threadId && record.threadId !== threadId)) return null
      return publicRecord(record)
    },
    async claimApproval({ approvalId, threadId, owner, decision, now: at = now() }) {
      const record = assertThread(records.get(validateId(approvalId)), threadId)
      const hasToolRecord = [...tools.values()].some(tool => tool.approvalId === approvalId)
      const claim = () => {
        record.state = 'in_progress'
        record.decision = decision ?? record.decision ?? null
        record.leaseOwner = owner
        record.leaseExpiresAt = at + leaseMs
        record.updatedAt = at
        leases.set(owner, { threadId, expiresAt: record.leaseExpiresAt })
        return publicRecord(record)
      }
      if (record.state === 'pending' && record.expiresAt > at) return claim()
      // 过期租约原子回收：仅在工具写前记录与 execution_started_at 都不存在时允许。
      // 内存实现里检查与写入之间没有 await，两个并发请求仍然只有一个能认领。
      if (record.state === 'in_progress' && record.leaseExpiresAt !== null && record.leaseExpiresAt <= at
        && record.executionStartedAt === null && !hasToolRecord && record.expiresAt > at) return claim()
      if (record.state === 'pending' && record.expiresAt <= at) {
        record.state = 'expired'
        record.outcome = 'not_executed'
        record.updatedAt = at
        throw storeError('APPROVAL_EXPIRED', '确认已过期', { outcome: 'not_executed' })
      }
      throw failureForState(record)
    },
    async markSubmitted({ approvalId, threadId, owner, now: at = now() }) {
      const record = assertThread(records.get(validateId(approvalId)), threadId)
      assertWriteOwner(record, owner, at)
      if (record.state !== 'in_progress') throw failureForState(record)
      record.state = 'submitted'
      record.outcome = null
      record.updatedAt = at
      return publicRecord(record)
    },
    async markExecutionStarted({ approvalId, threadId, owner, toolCallId, now: at = now() }) {
      const record = assertThread(records.get(validateId(approvalId)), threadId)
      assertWriteOwner(record, owner, at)
      if (!['submitted', 'in_progress'].includes(record.state)) throw failureForState(record)
      record.state = 'in_progress'
      record.executionStartedAt = record.executionStartedAt ?? at
      record.updatedAt = at
      return publicRecord(record)
    },
    async markExecutionResult({ approvalId, threadId, owner, outcome, now: at = now() }) {
      const record = assertThread(records.get(validateId(approvalId)), threadId)
      validateOutcome(outcome)
      if (record.state === 'consumed') return publicRecord(record)
      assertWriteOwner(record, owner, at)
      if (!['in_progress', 'submitted'].includes(record.state)) throw failureForState(record)
      record.state = 'consumed'
      record.outcome = outcome
      record.completedAt = at
      record.updatedAt = at
      return publicRecord(record)
    },
    async markExpired({ approvalId, threadId, now: at = now() }) {
      const record = assertThread(records.get(validateId(approvalId)), threadId)
      if (record.state !== 'pending') throw failureForState(record)
      if (record.expiresAt > at) throw storeError('APPROVAL_INVALID_TRANSITION', '审批尚未过期')
      record.state = 'expired'
      record.outcome = 'not_executed'
      record.updatedAt = at
      return publicRecord(record)
    },
    async releaseExpiredLease({ now: at = now() } = {}) {
      const released = []
      for (const record of records.values()) {
        if (record.state !== 'in_progress' || !record.leaseExpiresAt || record.leaseExpiresAt > at) continue
        const hasToolRecord = [...tools.values()].some(tool => tool.approvalId === record.approvalId)
        // 工具已经启动过的结果不可回退为 pending/not_executed，只能留在 in_progress 等待人工确认。
        if (!record.executionStartedAt && !hasToolRecord) {
          record.state = 'pending'
          record.outcome = null
        }
        record.leaseOwner = null
        record.leaseExpiresAt = null
        record.updatedAt = at
        released.push(publicRecord(record))
      }
      for (const [owner, lease] of leases) if (lease.expiresAt <= at) leases.delete(owner)
      return released
    },
    // claim 后初始化失败且工具尚未开始时立刻释放；有写前记录则拒绝释放，绝不声称未执行。
    async releaseClaim({ approvalId, threadId, owner, now: at = now() }) {
      const record = assertThread(records.get(validateId(approvalId)), threadId)
      if (record.state !== 'in_progress') return publicRecord(record)
      if (owner && record.leaseOwner !== owner) throw storeError('APPROVAL_LEASE_LOST', '租约不属于该请求')
      const hasToolRecord = [...tools.values()].some(tool => tool.approvalId === approvalId)
      if (record.executionStartedAt || hasToolRecord) {
        throw storeError('APPROVAL_EXECUTION_STARTED', '工具写前记录已存在，不能释放认领')
      }
      record.state = 'pending'
      record.outcome = null
      record.leaseOwner = null
      record.leaseExpiresAt = null
      record.updatedAt = at
      if (owner) leases.delete(owner)
      return publicRecord(record)
    },
    async getClaim({ approvalId, threadId, owner }) {
      const record = assertThread(records.get(validateId(approvalId)), threadId)
      const active = owner ? threadLease(threadId, owner, now()) : Boolean(record.leaseOwner && record.leaseExpiresAt > now())
      return {
        approvalId,
        threadId,
        state: record.state,
        owner: active ? (owner ?? record.leaseOwner) : null,
        expiresAt: active ? (owner ? leases.get(owner)?.expiresAt : record.leaseExpiresAt) : null,
      }
    },
    async beginToolExecution({ approvalId, threadId, toolCallId, idempotencyKey, leaseOwner, now: at = now() }) {
      const record = assertThread(records.get(validateId(approvalId)), threadId)
      assertWriteOwner(record, leaseOwner, at)
      const key = idempotencyKey ?? `approval:${threadId}:${approvalId}:${toolCallId}`
      const existing = tools.get(key)
      if (existing) {
        if (existing.approvalId !== approvalId || existing.threadId !== threadId
          || existing.toolCallId !== (toolCallId ?? '')) {
          throw storeError('TOOL_IDEMPOTENCY_CONFLICT', '幂等键与审批 / thread / 工具调用不匹配')
        }
        // created=false 让调用方明确知道：不能再次触发工具副作用；consumed 可直接读取结果。
        return { created: false, execution: clone(existing), state: existing.state }
      }
      const entry = {
        idempotencyKey: key,
        approvalId,
        threadId,
        toolCallId: toolCallId ?? '',
        state: 'started',
        startedAt: at,
        completedAt: null,
        outcome: null,
      }
      tools.set(key, entry)
      return { created: true, execution: clone(entry), state: 'started' }
    },
    async finishToolExecution({ idempotencyKey, approvalId, threadId, outcome, now: at = now() }) {
      validateOutcome(outcome)
      const entry = tools.get(idempotencyKey)
      if (!entry) throw storeError('TOOL_EXECUTION_NOT_FOUND', '工具执行记录不存在')
      if (approvalId && entry.approvalId !== approvalId) throw storeError('APPROVAL_THREAD_MISMATCH', '工具记录与审批不匹配')
      if (threadId && entry.threadId !== threadId) throw storeError('APPROVAL_THREAD_MISMATCH', '工具记录与 thread 不匹配')
      if (entry.state === 'consumed') return clone(entry)
      entry.state = 'consumed'
      entry.outcome = outcome
      entry.completedAt = at
      return clone(entry)
    },
    async resetForTests() {
      records.clear(); tools.clear(); leases.clear()
    },
  }
  // 故障注入：用于验证 handler 遇到数据库错误时 fail-closed，绝不降级为内存恢复。
  const faults = new Set(options.faults ?? [])
  for (const method of faults) {
    if (typeof store[method] === 'function') {
      store[method] = async () => { throw storeError('APPROVAL_STORE_UNAVAILABLE', `模拟数据库故障：${method}`) }
    }
  }
  return store
}

// ---- Postgres 实现：事务 + 条件更新 ---------------------------------------
function identifier(value, fallback) {
  const name = String(value ?? fallback)
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw storeError('APPROVAL_STORE_UNAVAILABLE', '非法的 schema 名称')
  return `"${name}"`
}

export async function createPostgresApprovalStore(options = {}) {
  let PoolClass = options.Pool
  if (!PoolClass) ({ Pool: PoolClass } = await import('pg'))
  if (!PoolClass) throw storeError('APPROVAL_STORE_UNAVAILABLE', 'pg 不可用')
  const pool = options.pool ?? new PoolClass({ connectionString: options.connectionString, max: options.max ?? 5 })
  const schema = identifier(options.schema, DEFAULT_SCHEMA)
  const recordsTable = `${schema}."agent_approval_records"`
  const toolsTable = `${schema}."agent_tool_executions"`
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS
  const now = () => nowMs(options.now)

  const COLUMNS = `approval_id, thread_id, tool_name, target_name, label, summary, risk, state, decision, outcome,
    created_at, updated_at, expires_at, lease_owner, lease_expires_at, checkpoint_namespace,
    execution_started_at, completed_at, metadata`
  function mapRow(row) {
    if (!row) return null
    return {
      approvalId: row.approval_id,
      threadId: row.thread_id,
      toolName: row.tool_name,
      targetName: row.target_name,
      label: row.label,
      summary: row.summary,
      risk: row.risk,
      state: row.state,
      decision: row.decision,
      outcome: row.outcome,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      expiresAt: Number(row.expires_at),
      leaseOwner: row.lease_owner,
      leaseExpiresAt: row.lease_expires_at === null ? null : Number(row.lease_expires_at),
      checkpointNamespace: row.checkpoint_namespace,
      executionStartedAt: row.execution_started_at === null ? null : Number(row.execution_started_at),
      completedAt: row.completed_at === null ? null : Number(row.completed_at),
      metadata: row.metadata ?? {},
    }
  }
  function mapToolRow(row) {
    if (!row) return null
    return {
      ...row,
      idempotencyKey: row.idempotency_key,
      approvalId: row.approval_id,
      threadId: row.thread_id,
      toolCallId: row.tool_call_id,
      state: row.state,
      startedAt: row.started_at === null ? null : Number(row.started_at),
      completedAt: row.completed_at === null ? null : Number(row.completed_at),
      outcome: row.outcome,
    }
  }
  async function withClient(fn) {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const result = await fn(client)
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
  }
  async function read(client, { approvalId, threadId }) {
    const { rows } = await client.query(`SELECT ${COLUMNS} FROM ${recordsTable} WHERE approval_id = $1`, [validateId(approvalId)])
    const record = mapRow(rows[0])
    if (threadId && record && record.threadId !== threadId) throw storeError('APPROVAL_THREAD_MISMATCH', '审批记录与 threadId 不匹配')
    return record
  }
  async function assertThreadLease(client, threadId, owner, at) {
    const { rowCount } = await client.query(
      `SELECT 1 FROM ${recordsTable} WHERE thread_id = $1 AND lease_owner = $2 AND lease_expires_at > $3 LIMIT 1`,
      [threadId, owner, at],
    )
    if (!rowCount) throw storeError('APPROVAL_LEASE_LOST', '租约已失效，不能继续写入审批结果')
  }

  return {
    kind: 'postgres',
    async expiredCandidates() {
      // 通过现有 metadata 轮转，每轮最多四项。中断或删除失败不写完成标记。
      const { rows } = await pool.query(
        `WITH candidates AS (
           SELECT approval_id FROM ${recordsTable}
           WHERE (state = 'pending' AND expires_at <= $1)
              OR (state = 'expired' AND metadata->>'checkpointReleased' IS DISTINCT FROM 'true')
              OR (state = 'consumed' AND metadata ? 'terminalCheckpoint' AND metadata->>'checkpointReleased' IS DISTINCT FROM 'true')
           ORDER BY COALESCE((metadata->>'cleanupAttempt')::bigint, 0), expires_at
           LIMIT 4 FOR UPDATE SKIP LOCKED
         )
         UPDATE ${recordsTable} r SET metadata = r.metadata ||
           jsonb_build_object('cleanupAttempt', COALESCE((r.metadata->>'cleanupAttempt')::bigint, 0) + 1)
         FROM candidates c WHERE r.approval_id = c.approval_id
         RETURNING r.approval_id, r.thread_id, r.state`, [now()])
      return rows.map(row => ({ approvalId: row.approval_id, threadId: row.thread_id, state: row.state }))
    },
    async settleExpiredBatch({ approvalId, threadId }) {
      return withClient(async client => {
        const { rows } = await client.query(
          `SELECT approval_id, state, metadata FROM ${recordsTable}
           WHERE thread_id = $1 ORDER BY approval_id FOR UPDATE`, [threadId])
        if (!rows.some(r => r.approval_id === approvalId && r.state === 'expired' && !r.metadata.checkpointReleased)
            || rows.some(r => ['pending', 'in_progress'].includes(r.state))) return false
        await client.query(
          `UPDATE ${recordsTable} r SET state = 'consumed', outcome = 'not_executed',
             completed_at = $2, updated_at = $2, lease_owner = NULL, lease_expires_at = NULL
           WHERE r.thread_id = $1 AND r.state = 'submitted' AND r.execution_started_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM ${toolsTable} t WHERE t.approval_id = r.approval_id)`, [threadId, now()])
        return true
      })
    },
    async reserveTerminalCleanup({ approvalId, threadId }, checkpointId, retry) {
      const { rowCount } = await pool.query(
        `UPDATE ${recordsTable} r
         SET metadata = r.metadata || jsonb_build_object('terminalCheckpoint', $3::text)
         WHERE r.approval_id = $1 AND r.thread_id = $2 AND r.state = 'consumed'
           AND r.metadata->>'checkpointReleased' IS DISTINCT FROM 'true'
           AND (r.metadata->>'terminalCheckpoint' = $3 OR (NOT $4::boolean AND NOT (r.metadata ? 'terminalCheckpoint')))
           AND NOT EXISTS (SELECT 1 FROM ${recordsTable} a
                           WHERE a.thread_id = $2 AND a.state NOT IN ('expired','consumed'))
           AND NOT EXISTS (SELECT 1 FROM ${toolsTable} t WHERE t.thread_id = $2 AND t.state = 'started')`,
        [approvalId, threadId, checkpointId, retry])
      return rowCount === 1
    },
    async acknowledgeCleanup({ approvalId, threadId }) {
      await pool.query(
        `UPDATE ${recordsTable} SET metadata = metadata || '{"checkpointReleased":true}'::jsonb
         WHERE approval_id = $1 AND thread_id = $2
           AND (state = 'expired' OR (state = 'consumed' AND metadata ? 'terminalCheckpoint'))`, [approvalId, threadId])
    },
    async createApproval(input) {
      const approvalId = validateId(input.approvalId)
      const at = Number(input.createdAt ?? now())
      const { rows } = await pool.query(
        `INSERT INTO ${recordsTable} (${COLUMNS}) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
         ON CONFLICT (approval_id) DO UPDATE SET approval_id = EXCLUDED.approval_id
         RETURNING ${COLUMNS}`,
        [
          approvalId, validateId(input.threadId, 'threadId'), input.toolName ?? '', input.targetName ?? '',
          input.label ?? '', input.summary ?? '', input.risk ?? 'dangerous', 'pending', null, null,
          at, at, Number(input.expiresAt ?? at + DEFAULT_EXPIRY_MS), null, null,
          input.checkpointNamespace ?? null, null, null, JSON.stringify(input.metadata ?? {}),
        ],
      )
      if (rows[0].thread_id !== input.threadId) throw storeError('APPROVAL_THREAD_MISMATCH', 'approvalId 已属于其他 thread')
      return mapRow(rows[0])
    },
    async getApproval(query) {
      const { rows } = await pool.query(`SELECT ${COLUMNS} FROM ${recordsTable} WHERE approval_id = $1`, [validateId(query.approvalId)])
      const record = mapRow(rows[0])
      if (query.threadId && record && record.threadId !== query.threadId) return null
      return record
    },
    async claimApproval({ approvalId, threadId, owner, decision, now: at = now() }) {
      const result = await withClient(async client => {
        // 一条条件 UPDATE 同时覆盖 pending 与「过期租约且工具未开始」回收；
        // NOT EXISTS 保证有 started/consumed 写前记录时绝不回收。两个 worker 只有一个能 UPDATE 成功。
        const { rows } = await client.query(
          `UPDATE ${recordsTable}
           SET state = 'in_progress', decision = $3, lease_owner = $4, lease_expires_at = $5, updated_at = $6
           WHERE approval_id = $1 AND thread_id = $2 AND (
             (state = 'pending' AND expires_at > $6)
             OR (state = 'in_progress' AND lease_expires_at IS NOT NULL AND lease_expires_at <= $6
                 AND execution_started_at IS NULL
                 AND NOT EXISTS (SELECT 1 FROM ${toolsTable} t
                                 WHERE t.approval_id = ${recordsTable}.approval_id AND t.state IN ('started','consumed')))
           ) RETURNING ${COLUMNS}`,
          [approvalId, threadId, decision ?? null, owner, at + leaseMs, at],
        )
        if (rows.length) return { record: mapRow(rows[0]) }
        const record = await read(client, { approvalId, threadId })
        if (!record) throw storeError('APPROVAL_NOT_FOUND', '审批记录不存在')
        if (record.state === 'pending' && record.expiresAt <= at) {
          // 过期写入要在事务里提交，错误在 withClient 之后抛出（在事务内抛会 ROLLBACK）。
          await client.query(
            `UPDATE ${recordsTable} SET state = 'expired', outcome = 'not_executed', updated_at = $2
             WHERE approval_id = $1 AND thread_id = $3 AND state = 'pending' AND expires_at <= $2`,
            [approvalId, at, threadId],
          )
          return { expired: true }
        }
        return { failure: failureForState(record) }
      })
      if (result.expired) throw storeError('APPROVAL_EXPIRED', '确认已过期', { outcome: 'not_executed' })
      if (result.failure) throw result.failure
      return result.record
    },
    async markSubmitted({ approvalId, threadId, owner, now: at = now() }) {
      return withClient(async client => {
        const { rows } = await client.query(
          `UPDATE ${recordsTable} SET state = 'submitted', outcome = NULL, updated_at = $4
           WHERE approval_id = $1 AND thread_id = $2 AND lease_owner = $3 AND lease_expires_at > $4 AND state = 'in_progress'
           RETURNING ${COLUMNS}`,
          [validateId(approvalId), threadId, owner, at],
        )
        if (rows.length) return mapRow(rows[0])
        const record = await read(client, { approvalId, threadId })
        if (!record) throw storeError('APPROVAL_NOT_FOUND', '审批记录不存在')
        if (record.leaseOwner !== owner || !record.leaseExpiresAt || record.leaseExpiresAt <= at) {
          throw storeError('APPROVAL_LEASE_LOST', '租约已失效，不能继续写入审批结果')
        }
        throw failureForState(record)
      })
    },
    async markExecutionStarted({ approvalId, threadId, owner, toolCallId, now: at = now() }) {
      return withClient(async client => {
        const record = await read(client, { approvalId, threadId })
        if (!record) throw storeError('APPROVAL_NOT_FOUND', '审批记录不存在')
        await assertThreadLease(client, threadId, owner, at)
        if (!['submitted', 'in_progress'].includes(record.state)) throw failureForState(record)
        const { rows } = await client.query(
          `UPDATE ${recordsTable} SET state = 'in_progress', execution_started_at = COALESCE(execution_started_at, $3), updated_at = $3
           WHERE approval_id = $1 AND thread_id = $2 RETURNING ${COLUMNS}`,
          [approvalId, threadId, at],
        )
        return mapRow(rows[0])
      })
    },
    async markExecutionResult({ approvalId, threadId, owner, outcome, now: at = now() }) {
      validateOutcome(outcome)
      return withClient(async client => {
        const record = await read(client, { approvalId, threadId })
        if (!record) throw storeError('APPROVAL_NOT_FOUND', '审批记录不存在')
        if (record.state === 'consumed') return record
        await assertThreadLease(client, threadId, owner, at)
        if (!['in_progress', 'submitted'].includes(record.state)) throw failureForState(record)
        const { rows } = await client.query(
          `UPDATE ${recordsTable} SET state = 'consumed', outcome = $3, completed_at = $4, updated_at = $4,
             lease_owner = NULL, lease_expires_at = NULL
           WHERE approval_id = $1 AND thread_id = $2 AND state IN ('in_progress','submitted') RETURNING ${COLUMNS}`,
          [approvalId, threadId, outcome, at],
        )
        if (!rows.length) throw storeError('APPROVAL_INVALID_TRANSITION', '审批状态已被其他进程修改')
        return mapRow(rows[0])
      })
    },
    async markExpired({ approvalId, threadId, now: at = now() }) {
      return withClient(async client => {
        const { rows } = await client.query(
          `UPDATE ${recordsTable} SET state = 'expired', outcome = 'not_executed', updated_at = $3
           WHERE approval_id = $1 AND thread_id = $2 AND state = 'pending' AND expires_at <= $3 RETURNING ${COLUMNS}`,
          [validateId(approvalId), threadId, at],
        )
        if (rows.length) return mapRow(rows[0])
        const record = await read(client, { approvalId, threadId })
        if (!record) throw storeError('APPROVAL_NOT_FOUND', '审批记录不存在')
        throw failureForState(record)
      })
    },
    async releaseExpiredLease({ now: at = now() } = {}) {
      return withClient(async client => {
        const { rows } = await client.query(
          `UPDATE ${recordsTable}
           SET state = CASE WHEN execution_started_at IS NULL THEN 'pending' ELSE state END,
               outcome = CASE WHEN execution_started_at IS NULL THEN NULL ELSE outcome END,
               lease_owner = NULL, lease_expires_at = NULL, updated_at = $1
           WHERE state = 'in_progress' AND lease_expires_at IS NOT NULL AND lease_expires_at <= $1
             AND (execution_started_at IS NOT NULL
                  OR NOT EXISTS (SELECT 1 FROM ${toolsTable} t
                                 WHERE t.approval_id = ${recordsTable}.approval_id AND t.state IN ('started','consumed')))
           RETURNING ${COLUMNS}`,
          [at],
        )
        return rows.map(mapRow)
      })
    },
    async releaseClaim({ approvalId, threadId, owner, now: at = now() }) {
      return withClient(async client => {
        const { rows } = await client.query(
          `UPDATE ${recordsTable} SET state = 'pending', outcome = NULL, lease_owner = NULL, lease_expires_at = NULL, updated_at = $4
           WHERE approval_id = $1 AND thread_id = $2 AND lease_owner = $3 AND state = 'in_progress'
             AND execution_started_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM ${toolsTable} t WHERE t.approval_id = ${recordsTable}.approval_id)
           RETURNING ${COLUMNS}`,
          [validateId(approvalId), threadId, owner, at],
        )
        if (rows.length) return mapRow(rows[0])
        const record = await read(client, { approvalId, threadId })
        if (!record) throw storeError('APPROVAL_NOT_FOUND', '审批记录不存在')
        throw storeError('APPROVAL_EXECUTION_STARTED_OR_NOT_CLAIMED', '工具写前记录已存在或租约不属于该请求')
      })
    },
    async getClaim({ approvalId, threadId, owner }) {
      const record = await this.getApproval({ approvalId, threadId })
      if (!record) throw storeError('APPROVAL_NOT_FOUND', '审批记录不存在')
      const active = owner
        ? record.leaseOwner === owner && record.leaseExpiresAt > now()
        : Boolean(record.leaseOwner && record.leaseExpiresAt > now())
      return {
        approvalId, threadId, state: record.state,
        owner: active ? (owner ?? record.leaseOwner) : null,
        expiresAt: active ? record.leaseExpiresAt : null,
      }
    },
    async beginToolExecution({ approvalId, threadId, toolCallId, idempotencyKey, leaseOwner, now: at = now() }) {
      const key = idempotencyKey ?? `approval:${threadId}:${approvalId}:${toolCallId}`
      return withClient(async client => {
        await read(client, { approvalId, threadId })
        await assertThreadLease(client, threadId, leaseOwner, at)
        const { rows } = await client.query(
          `INSERT INTO ${toolsTable} (idempotency_key, approval_id, thread_id, tool_call_id, state, started_at, completed_at, outcome)
           VALUES ($1,$2,$3,$4,'started',$5,NULL,NULL) ON CONFLICT (idempotency_key) DO NOTHING RETURNING *`,
          [key, approvalId, threadId, toolCallId ?? '', at],
        )
        const created = rows.length > 0
        let execution = created ? mapToolRow(rows[0]) : null
        if (!created) {
          const { rows: existing } = await client.query(`SELECT * FROM ${toolsTable} WHERE idempotency_key = $1`, [key])
          execution = mapToolRow(existing[0])
          if (!execution) throw storeError('TOOL_EXECUTION_NOT_FOUND', '工具执行记录不存在')
        }
        // 重复开始时直接返回已有结果；不匹配 id / thread / toolCallId 一律阻断。
        if (execution.approvalId !== approvalId || execution.threadId !== threadId
          || execution.toolCallId !== (toolCallId ?? '')) {
          throw storeError('TOOL_IDEMPOTENCY_CONFLICT', '幂等键与审批 / thread / 工具调用不匹配')
        }
        return { created, execution, state: execution.state }
      })
    },
    async finishToolExecution({ idempotencyKey, approvalId, threadId, outcome, now: at = now() }) {
      validateOutcome(outcome)
      const { rows } = await pool.query(
        `UPDATE ${toolsTable} SET state = 'consumed', outcome = $2, completed_at = $3
         WHERE idempotency_key = $1 AND state = 'started' RETURNING *`,
        [idempotencyKey, outcome, at],
      )
      if (rows.length) return mapToolRow(rows[0])
      const { rows: existing } = await pool.query(`SELECT * FROM ${toolsTable} WHERE idempotency_key = $1`, [idempotencyKey])
      if (!existing.length) throw storeError('TOOL_EXECUTION_NOT_FOUND', '工具执行记录不存在')
      const execution = mapToolRow(existing[0])
      if ((approvalId && execution.approvalId !== approvalId) || (threadId && execution.threadId !== threadId)) {
        throw storeError('TOOL_IDEMPOTENCY_CONFLICT', '工具执行记录与审批 / thread 不匹配')
      }
      return execution
    },
    async close() { await pool.end() },
  }
}

export function idempotencyKeyFor({ threadId, approvalId, toolCallId }) {
  return `approval:${validateId(threadId, 'threadId')}:${validateId(approvalId)}:${String(toolCallId ?? '')}`
}

export function newLeaseOwner() { return randomUUID() }
