import { MemorySaver } from '@langchain/langgraph'
let checkpointerPromise
let localCheckpointer
let checkpointerOverride = null
// 仅供测试注入：模拟外部 checkpoint 存储，验证进程重启后仍可恢复；生产不会设置。
export function setCheckpointerForTests(saver) { checkpointerOverride = saver }
export async function getLocalCheckpointer() {
  if (!localCheckpointer) localCheckpointer = Promise.resolve(new MemorySaver())
  return localCheckpointer
}
export function hasPersistentCheckpointConfig(env = process.env) {
  return env.AGENT_APPROVAL_PERSISTENCE === '1' && Boolean(String(env.DATABASE_URL ?? '').trim())
}
export async function getCheckpointer(env = process.env) {
  if (checkpointerOverride) return checkpointerOverride
  if (!hasPersistentCheckpointConfig(env)) {
    if (env.AGENT_APPROVAL_PERSISTENCE === '1' || env.VERCEL_ENV === 'production') {
      throw Object.assign(new Error('审批持久化需要 DATABASE_URL'), { code: 'PERSISTENCE_REQUIRED' })
    }
    return getLocalCheckpointer()
  }
  if (!checkpointerPromise) {
    checkpointerPromise = import('@langchain/langgraph-checkpoint-postgres').then(async ({ PostgresSaver }) => {
      const saver = PostgresSaver.fromConnString(String(env.DATABASE_URL).trim())
      await saver.setup()
      return saver
    }).catch(error => { checkpointerPromise = undefined; throw error })
  }
  return checkpointerPromise
}
export function resetCheckpointerForTests() { checkpointerPromise = undefined; localCheckpointer = undefined; checkpointerOverride = null }
