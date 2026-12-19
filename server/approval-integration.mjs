// 真实 Postgres/Supabase 隔离集成测试基础设施。
// 只允许在 approval_integration_<hex> 隔离 schema 内运行；不修改 public 或其他 schema。
// 该模块不记录、不返回连接串；调用方只从临时进程环境变量读取 DATABASE_URL。
import {
  APPROVAL_BUSINESS_TABLES, APPROVAL_CHECKPOINT_TABLES,
  assertIntegrationSchemaName, assertMigrationTargetsSchema,
  generateIntegrationSchemaName, quoteSchemaIdentifier, renderApprovalMigrationSql,
} from './approval-schema.mjs'
import { createPostgresApprovalStore } from './approval-store.mjs'

export const INTEGRATION_SCHEMA_META_TABLE = 'approval_integration_meta'

export function isApprovalIntegrationEnabled(env = process.env) {
  return env.AGENT_APPROVAL_INTEGRATION_TEST === '1' && Boolean(String(env.DATABASE_URL ?? '').trim())
}

export function readApprovalIntegrationConnection(env = process.env) {
  if (env.AGENT_APPROVAL_INTEGRATION_TEST !== '1') {
    throw Object.assign(new Error('真实 Postgres 集成测试默认跳过：需要 AGENT_APPROVAL_INTEGRATION_TEST=1'), {
      code: 'APPROVAL_INTEGRATION_DISABLED',
    })
  }
  const connectionString = String(env.DATABASE_URL ?? '').trim()
  if (!connectionString) {
    throw Object.assign(new Error('真实 Postgres 集成测试缺少临时 DATABASE_URL'), {
      code: 'APPROVAL_INTEGRATION_DISABLED',
    })
  }
  return { connectionString }
}

function quotedTable(schema, table) {
  return `${quoteSchemaIdentifier(schema)}."${table}"`
}

async function withTransaction(pool, fn) {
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

export async function createIntegrationPool(connectionString, { max = 2, PoolClass } = {}) {
  if (!String(connectionString ?? '').trim()) throw new Error('缺少数据库连接配置')
  let Pool = PoolClass
  if (!Pool) ({ Pool } = await import('pg'))
  // 不覆盖 ssl 配置：沿用连接串自身（Supabase serverless pooler 要求 SSL），不降级。
  return new Pool({ connectionString, max: Math.max(1, Math.min(Number(max) || 2, 5)) })
}

export async function createIsolatedSchema(pool, schema) {
  assertIntegrationSchemaName(schema)
  const quoted = quoteSchemaIdentifier(schema)
  try {
    return await withTransaction(pool, async client => {
      await client.query(`CREATE SCHEMA ${quoted}`)
      await client.query(
        `CREATE TABLE ${quoted}."${INTEGRATION_SCHEMA_META_TABLE}" (
          run_id text PRIMARY KEY,
          created_at timestamptz NOT NULL DEFAULT now()
        )`,
      )
      await client.query(
        `INSERT INTO ${quoted}."${INTEGRATION_SCHEMA_META_TABLE}" (run_id) VALUES ($1)`,
        [schema],
      )
      return { schema, created: true }
    })
  } catch (error) {
    if (error?.code === '42P06') {
      throw Object.assign(new Error('隔离 schema 已存在，拒绝复用或覆盖'), { code: 'APPROVAL_INTEGRATION_SCHEMA_EXISTS' })
    }
    throw error
  }
}

export async function applyApprovalMigration(pool, schema = 'public') {
  const sql = renderApprovalMigrationSql(schema)
  if (schema !== 'public') assertIntegrationSchemaName(schema)
  assertMigrationTargetsSchema(sql, schema)
  await withTransaction(pool, async client => {
    await client.query(sql)
  })
  return { applied: true, schema, businessTables: [...APPROVAL_BUSINESS_TABLES] }
}

export async function setupPostgresSaverOnce(pool, schema, { SaverClass } = {}) {
  assertIntegrationSchemaName(schema)
  const PostgresSaver = SaverClass ?? (await import('@langchain/langgraph-checkpoint-postgres')).PostgresSaver
  const saver = new PostgresSaver(pool, undefined, { schema })
  let setupPromise = null
  let setupCalls = 0
  const ensureSetup = () => {
    if (!setupPromise) {
      setupCalls += 1
      setupPromise = saver.setup().catch(error => { setupPromise = null; throw error })
    }
    return setupPromise
  }
  await ensureSetup()
  return { saver, ensureSetup, getSetupCalls: () => setupCalls }
}

export async function dropIntegrationSchemaSafely(pool, schema) {
  // 删除前再次校验固定前缀格式，并确认标记表证明该 schema 由本次测试创建。
  assertIntegrationSchemaName(schema)
  const quoted = quoteSchemaIdentifier(schema)
  await withTransaction(pool, async client => {
    const { rows } = await client.query(
      `SELECT 1 FROM ${quoted}."${INTEGRATION_SCHEMA_META_TABLE}" WHERE run_id = $1 LIMIT 1`,
      [schema],
    )
    if (!rows.length) {
      throw Object.assign(new Error('拒绝删除非本次测试创建的 schema'), { code: 'APPROVAL_INTEGRATION_SCHEMA_NOT_OWNED' })
    }
    await client.query(`DROP SCHEMA ${quoted} CASCADE`)
  })
  return { dropped: true }
}

export async function createIntegrationRuntime({
  connectionString, schema = generateIntegrationSchemaName(), max = 2,
  leaseMs, now, migrate = true, createSchema = true,
  PoolClass, SaverClass,
} = {}) {
  assertIntegrationSchemaName(schema)
  if (!String(connectionString ?? '').trim()) throw new Error('缺少数据库连接配置')
  const pool = await createIntegrationPool(connectionString, { max, PoolClass })
  let schemaCreated = false
  try {
    if (createSchema) {
      await createIsolatedSchema(pool, schema)
      schemaCreated = true
    }
    if (migrate) await applyApprovalMigration(pool, schema)
    const saverHandle = await setupPostgresSaverOnce(pool, schema, { SaverClass })
    const store = await createPostgresApprovalStore({ pool, schema, leaseMs, now })
    return {
      schema, pool, saver: saverHandle.saver, store,
      ensureSetup: saverHandle.ensureSetup,
      getSetupCalls: saverHandle.getSetupCalls,
      applyMigrationAgain: () => applyApprovalMigration(pool, schema),
      dropSchema: () => dropIntegrationSchemaSafely(pool, schema),
      async close({ dropSchema = true } = {}) {
        try {
          if (dropSchema && schemaCreated) await dropIntegrationSchemaSafely(pool, schema)
        } finally {
          await pool.end()
        }
      },
    }
  } catch (error) {
    if (schemaCreated) await dropIntegrationSchemaSafely(pool, schema).catch(() => {})
    await pool.end().catch(() => {})
    throw error
  }
}

// 只读扫描：只返回布尔结果，不返回任何命中片段或敏感值。
export async function scanIntegrationSensitiveData(pool, schema, { secrets = {}, markers = {} } = {}) {
  assertIntegrationSchemaName(schema)
  const quoted = quoteSchemaIdentifier(schema)
  const candidateTables = [...APPROVAL_BUSINESS_TABLES, ...APPROVAL_CHECKPOINT_TABLES]
  const { rows: present } = await pool.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_name = ANY($2::text[])`,
    [schema, candidateTables],
  )
  const scannedTables = present.map(row => row.table_name).sort()
  const chunks = []
  for (const table of scannedTables) {
    const { rows: cols } = await pool.query(
      `SELECT column_name, data_type FROM information_schema.columns
       WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position`,
      [schema, table],
    )
    if (!cols.length) continue
    const exprs = cols.map(({ column_name: columnName, data_type: dataType }) => {
      const col = `"${String(columnName).replace(/"/g, '""')}"`
      return dataType === 'bytea'
        ? `coalesce(encode(${col}, 'escape'), '')`
        : `coalesce(${col}::text, '')`
    })
    const { rows } = await pool.query(
      `SELECT concat_ws(E'\\n', ${exprs.join(', ')}) AS text FROM ${quoted}."${table}"`,
    )
    for (const row of rows) if (row.text) chunks.push(String(row.text))
  }
  const haystack = chunks.join('\n')
  const containsValue = value => {
    const text = typeof value === 'string' ? value.trim() : ''
    return text.length >= 8 && haystack.includes(text)
  }
  const candidateSecrets = {
    zhipuApiKey: secrets.zhipuApiKey ?? process.env.ZHIPU_API_KEY,
    deepseekApiKey: secrets.deepseekApiKey ?? process.env.DEEPSEEK_API_KEY,
    modelSwitchSecret: secrets.modelSwitchSecret ?? process.env.MODEL_SWITCH_SECRET,
    modelToken: secrets.modelToken,
    conversationKey: secrets.conversationKey,
    databaseUrl: secrets.databaseUrl ?? process.env.DATABASE_URL,
  }
  const candidateMarkers = {
    response: markers.response ?? ['[object Response]'],
    function: markers.function ?? [],
    abortSignal: markers.abortSignal ?? ['AbortSignal'],
  }
  const containsAny = list => Array.isArray(list) && list.some(containsValue)
  const result = {
    scannedTables,
    containsZhipuApiKey: containsValue(candidateSecrets.zhipuApiKey) || /"apiKey"\s*:/.test(haystack),
    containsDeepseekApiKey: containsValue(candidateSecrets.deepseekApiKey),
    containsModelSwitchSecret: containsValue(candidateSecrets.modelSwitchSecret),
    containsModelToken: containsValue(candidateSecrets.modelToken) || /"modelToken"\s*:/.test(haystack),
    containsConversationKey: containsValue(candidateSecrets.conversationKey) || /"conversationKey"\s*:/.test(haystack),
    containsDatabaseUrl: containsValue(candidateSecrets.databaseUrl) || /postgres(?:ql)?:\/\//.test(haystack),
    containsResponseObject: containsAny(candidateMarkers.response) || /\[object Response\]/.test(haystack),
    containsFunction: containsAny(candidateMarkers.function)
      || /(?:=>\s*\{|function\s*\([^)]*\)\s*\{)/.test(haystack),
    containsAbortSignal: containsAny(candidateMarkers.abortSignal) || /AbortSignal/.test(haystack),
  }
  result.clean = !result.containsZhipuApiKey && !result.containsDeepseekApiKey
    && !result.containsModelSwitchSecret && !result.containsModelToken
    && !result.containsConversationKey && !result.containsDatabaseUrl
    && !result.containsResponseObject && !result.containsFunction && !result.containsAbortSignal
  return result
}
