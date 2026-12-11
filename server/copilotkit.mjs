// CopilotKit Runtime：工作台页面用它的生成式 UI（组件目录 + surface）。
//
// 为什么服务端也要有：前端 <CopilotKitProvider> 必须指向一个 runtimeUrl，
// 否则直接抛 "Missing required prop: 'runtimeUrl'"。这里把 runtime 挂在同一个
// 服务的 /api/copilotkit 上，前端用同源相对路径即可。
//
// 模型走智谱的 OpenAI 兼容端点（open.bigmodel.cn），和主聊天同一份 key，
// 不额外申请。当前工作台页面由主聊天的结构驱动（surface 由前端 ingest），
// agent 只是为将来「把主聊天也迁到 CopilotKit」预留通路。

import { BuiltInAgent, CopilotRuntime } from '@copilotkit/runtime/v2'
import { createCopilotNodeListener } from '@copilotkit/runtime/v2/node'
import { createOpenAI } from '@ai-sdk/openai'

const WORKBENCH_PROMPT = [
  '你是 BlueCloud 的工作台助手。',
  '用户的主聊天负责理解需求，这里只在需要时把工作台页面拆成模块卡片。',
].join('')

/**
 * 造一个挂在我们自己 HTTP 服务上的 CopilotKit 请求监听器。
 * @param {{ apiKey: string, baseUrl: string, model: string }} config
 */
export function createCopilotListener(config) {
  // 智谱只提供 Chat Completions，所以用 provider.chat(model)，不要用 provider(model)
  const provider = createOpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseUrl,
  })

  const runtime = new CopilotRuntime({
    agents: {
      default: new BuiltInAgent({
        model: provider.chat(config.model),
        prompt: WORKBENCH_PROMPT,
      }),
    },
  })

  return createCopilotNodeListener({
    runtime,
    basePath: '/api/copilotkit',
    cors: true,
  })
}
