// Vercel Serverless：/api/model —— 校验模型开关密码（6 位字母或数字，不区分大小写），通过后签发「已解锁」凭证。
// 密码与两套模型 key 都只存在 Vercel 项目环境变量里，前端拿到的是短期凭证而不是明文密码。
import { createModelAuthHandler } from '../server/model-access.mjs'

const handleModelAuth = createModelAuthHandler()

export default async function handler(req, res) {
  await handleModelAuth(req, res)
}
