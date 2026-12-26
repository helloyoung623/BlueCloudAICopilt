// 密码校验 → Supabase Google 授权 → 签发应用凭证。
import { createModelAuthHandler } from '../server/model-access.mjs'

const handleModelAuth = createModelAuthHandler()

export default async function handler(req, res) {
  await handleModelAuth(req, res)
}
