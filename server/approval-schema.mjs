// 审批业务迁移的 schema 参数化与隔离测试命名规则。
// 生产迁移文件保持原样（目标 public）；隔离集成测试只允许
// approval_integration_<随机 hex> 形式的 schema，且必须先通过严格正则。
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const APPROVAL_SCHEMA_PREFIX = 'approval_integration_'
export const APPROVAL_INTEGRATION_SCHEMA_RE = /^approval_integration_[a-f0-9]{12,32}$/
export const APPROVAL_MIGRATION_PATH = fileURLToPath(
  new URL('../supabase/migrations/20261218000000_agent_approval_persistence.sql', import.meta.url),
)
export const APPROVAL_BUSINESS_TABLES = Object.freeze(['agent_approval_records', 'agent_tool_executions'])
export const APPROVAL_CHECKPOINT_TABLES = Object.freeze([
  'checkpoint_migrations', 'checkpoints', 'checkpoint_blobs', 'checkpoint_writes',
])
export const FORBIDDEN_SCHEMAS = Object.freeze([
  'public', 'auth', 'storage', 'extensions', 'vault', 'graphql', 'graphql_public',
  'realtime', 'supabase_migrations', 'supabase_functions', 'pg_catalog',
  'information_schema', 'pg_toast', 'cron', 'net', 'pgsodium', 'pgsodium_masks',
])

export function schemaError(message) {
  return Object.assign(new Error(message), { code: 'APPROVAL_INTEGRATION_SCHEMA_INVALID' })
}

export function generateIntegrationSchemaName() {
  return `${APPROVAL_SCHEMA_PREFIX}${randomBytes(8).toString('hex')}`
}

export function isIntegrationSchemaName(value) {
  return typeof value === 'string'
    && APPROVAL_INTEGRATION_SCHEMA_RE.test(value)
    && !FORBIDDEN_SCHEMAS.includes(value)
}

export function assertIntegrationSchemaName(value) {
  if (!isIntegrationSchemaName(value)) {
    throw schemaError('隔离 schema 必须匹配 approval_integration_<12-32 位小写十六进制>')
  }
  return value
}

// 只对通过校验的隔离 schema 或生产 public 加引号；其余标识符一律拒绝。
export function quoteSchemaIdentifier(schema) {
  if (schema === 'public') return 'public'
  assertIntegrationSchemaName(schema)
  return `"${schema}"`
}

export function loadApprovalMigrationSql() {
  return readFileSync(APPROVAL_MIGRATION_PATH, 'utf8')
}

// 不设默认参数：调用方必须显式传 'public'（生产）或已校验的隔离 schema，避免误用落到 public。
export function renderApprovalMigrationSql(schema) {
  const raw = loadApprovalMigrationSql()
  if (schema === 'public') return raw
  assertIntegrationSchemaName(schema)
  const quoted = quoteSchemaIdentifier(schema)
  const rendered = raw.replace(/\bpublic\./g, `${quoted}.`)
  if (/\bpublic\./.test(rendered)) {
    throw schemaError('迁移渲染后仍残留 public 目标')
  }
  for (const table of APPROVAL_BUSINESS_TABLES) {
    if (!rendered.includes(`${quoted}.${table}`)) {
      throw schemaError(`迁移渲染结果缺少目标 schema 表：${table}`)
    }
  }
  if (/create\s+policy/i.test(rendered)) {
    throw schemaError('审批业务迁移不得创建浏览器可访问的 policy')
  }
  return rendered
}

export function assertMigrationTargetsSchema(sql, schema) {
  if (schema === 'public') {
    if (!/public\.agent_approval_records/.test(sql) || !/public\.agent_tool_executions/.test(sql)) {
      throw schemaError('生产迁移必须指向 public 业务表')
    }
    return true
  }
  assertIntegrationSchemaName(schema)
  const quoted = quoteSchemaIdentifier(schema)
  if (/\bpublic\./.test(sql)) throw schemaError('隔离迁移不得指向 public')
  const required = [
    `create table if not exists ${quoted}.agent_approval_records`,
    `create table if not exists ${quoted}.agent_tool_executions`,
    `alter table ${quoted}.agent_approval_records enable row level security`,
    `alter table ${quoted}.agent_tool_executions enable row level security`,
    `references ${quoted}.agent_approval_records`,
    `on ${quoted}.agent_approval_records`,
    `on ${quoted}.agent_tool_executions`,
  ]
  for (const needle of required) {
    if (!sql.includes(needle)) throw schemaError(`隔离迁移缺少目标 schema 结构：${needle}`)
  }
  return true
}

// 纯函数准备计划：不连接数据库、不读写环境、不包含任何敏感值。
export function buildApprovalIntegrationPlan({ schema = generateIntegrationSchemaName() } = {}) {
  assertIntegrationSchemaName(schema)
  const productionSql = renderApprovalMigrationSql('public')
  const migrationSql = renderApprovalMigrationSql(schema)
  assertMigrationTargetsSchema(productionSql, 'public')
  assertMigrationTargetsSchema(migrationSql, schema)
  const rejected = ['public', 'auth', 'storage', 'extensions', 'vault', 'approval_integration_', 'approval_integration_UPPER', 'public; drop schema x; --']
    .every(name => {
      try { assertIntegrationSchemaName(name); return false } catch { return true }
    })
  return {
    schema,
    migrationSql,
    productionSqlUnchanged: productionSql === loadApprovalMigrationSql(),
    migrationParameterized: true,
    productionTargetsPublic: true,
    targetsOnlyIsolatedSchema: !migrationSql.includes('public.'),
    rlsInTargetSchema: migrationSql.includes(`alter table ${quotedFor(schema)}.agent_approval_records enable row level security`)
      && migrationSql.includes(`alter table ${quotedFor(schema)}.agent_tool_executions enable row level security`),
    foreignKeyInTargetSchema: migrationSql.includes(`references ${quotedFor(schema)}.agent_approval_records`),
    indexesInTargetSchema: migrationSql.includes(`on ${quotedFor(schema)}.agent_approval_records`)
      && migrationSql.includes(`on ${quotedFor(schema)}.agent_tool_executions`),
    noBrowserPolicies: !/create\s+policy/i.test(migrationSql),
    rejectsUnsafeSchemaNames: rejected,
  }
}

function quotedFor(schema) {
  return quoteSchemaIdentifier(schema)
}
