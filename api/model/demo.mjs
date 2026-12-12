// Vercel Serverless：/api/model/demo —— 签发「演示模式」凭证。
// 无需密码，但凭证带 scope:"demo"，/api/chat 校验后只允许智谱，不能借此调用 DeepSeek 或进入非演示模式。
// 密码与模型 key 仍只存在 Vercel 项目环境变量里，前端拿到的是短期凭证而不是明文密钥。
import { createDemoModelAuthHandler } from '../../server/model-access.mjs'

const handleDemoModelAuth = createDemoModelAuthHandler()

export default async function handler(req, res) {
  await handleDemoModelAuth(req, res)
}
