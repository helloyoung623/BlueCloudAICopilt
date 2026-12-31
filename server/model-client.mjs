import { setTimeout as waitFor } from 'node:timers/promises'
import { startModelAttempt } from './agent-metrics.mjs'
import { modelContext } from './turn-context.mjs'
import { withModelFallback } from './model-access.mjs'
import { fetchUpstream, describeUpstreamResponse } from './upstream.mjs'
import { agentCallTimeoutMs, shouldStopAgentForReport, foregroundModelCallMs } from './turn-budget.mjs'
import { buildRewritePrompt } from './verify.mjs'
import { NEWS_CHECK_SYSTEM_PROMPT } from './chat-prompts.mjs'
import { htmlToPlain, stripPlanJson } from './chat-text.mjs'
import { uniqueNewsResults } from './tools.mjs'

/**
 * fetch 抛出时 error.message 只有一句「fetch failed」，真正原因藏在 error.cause 里
 * （ENOTFOUND 解析失败 / ECONNREFUSED 对端拒绝 / UND_ERR_CONNECT_TIMEOUT 连不上 / 证书校验失败）。
 * 不透出来的话，线上只能看到「模型调用失败」，分不清是 key、模型 ID 还是网络，
 * 排查时只能靠猜 —— 52op 那条 DeepSeek 链路就是这么卡住的。
 */
export function describeUpstreamError(error, baseUrl) {
  const message = String(error?.message ?? '').trim() || '模型调用失败'
  const cause = error?.cause
  const code = cause?.code ?? cause?.errno ?? ''
  const detail = typeof cause?.message === 'string' && cause.message !== message ? cause.message : ''
  const suffix = [code, detail].filter(Boolean).join('；')
  if (!suffix) return message
  return `${message}：${suffix}${baseUrl ? `（${baseUrl}）` : ''}`
}

// model.fallback 只下发固定分类，不把上游异常原文 / baseUrl / Key 带进 SSE。
function fallbackReason(error) {
  const code = error?.code
  if (code === 'STREAM_ENDED_EARLY') return '模型响应提前结束'
  if (code === 'EMPTY_MODEL_RESPONSE') return '模型返回空内容'
  if (code === 429) return '模型访问繁忙'
  if (typeof code === 'number' && code >= 400) return '模型服务返回错误'
  return '模型调用失败'
}

// Fixed non-sensitive diagnostics; never record the provider's original text.
function modelFailureReason(error) {
  const code=error?.code
  if(['MODEL_CALL_TIMEOUT','STREAM_ENDED_EARLY','EMPTY_MODEL_RESPONSE'].includes(code))return code
  if(code===429)return 'HTTP_429'
  if(code===401||code===403)return 'HTTP_AUTH'
  if(code===404)return 'HTTP_404'
  if(typeof code==='number'&&code>=400&&code<500)return 'HTTP_4XX'
  if(typeof code==='number'&&code>=500&&code<600)return 'HTTP_5XX'
  if(error instanceof TypeError||error?.cause?.code||['ECONNRESET','ECONNREFUSED','ETIMEDOUT','ENOTFOUND','EAI_AGAIN','UND_ERR_SOCKET'].includes(code))return 'NETWORK'
  return 'MODEL_OTHER'
}

// 模型调用共用调用方传入的 state 与实时 ctx；不复制运行状态或 usage。
export function createModelClient(scope) {
  const { res, controller, modelConfigs, modelIds, state, sse, MODEL_CALL_TIMEOUT_MS, LONG_MODEL_CALL_TIMEOUT_MS = MODEL_CALL_TIMEOUT_MS, scheduled = false } = scope
  let preferredModel = modelConfigs[0]
  const blockedForTurn = new Set()
  // At most two bounded pauses per foreground turn; never spin against a provider limit.
  let rateRetries = 0
  // One extra attempt per foreground turn after all authorized fallback models
  // fail and the last model merely times out. No new tool dispatch, no new provider.
  let timeoutRecoveryUsed = false
  const limitedUntil = new Map()
  const rateDelay = (header, now=Date.now()) => {
    if (header == null || !String(header).trim()) return null
    const seconds=Number(header)
    const ms=Number.isFinite(seconds) ? seconds*1000 : Date.parse(header)-now
    return Number.isFinite(ms) && ms>=0 ? Math.max(250,ms) : null
  }
  /** 用指定模型配置调一次模型（流式），把这一轮的正文 chunk 收进 textChunks，把 tool_calls 按 index 拼完整。
   * messages / tools 必须显式传入（节点里传 state.conversation），不再读闭包里的 conversation / activeTools。 */
  async function callModelOnce(modelConfig, options = {}) {
    const tools = options.tools
    const messages = modelContext(options.messages, tools)
    // 单模型超时用独立的 AbortController：到点只 abort 这一次调用，让 withModelFallback 换模型重试；
    // 整轮超时 / 用户停止走外层 controller.signal，二者不能混成一个信号。
    const callController = new AbortController()
    const callStartedAt = Date.now()
    // 到点只 abort 这一次调用。打上 MODEL_CALL_TIMEOUT 标记：报告轮次靠它区分
    // 「我们自己掐断的一次调用」（可以带着已有资料降级）与「上游 4xx/5xx」（必须如实报错）。
    const callTimer = setTimeout(
      () => callController.abort(Object.assign(new Error('模型调用超时'), { code: 'MODEL_CALL_TIMEOUT' })),
      foregroundModelCallMs({requestedMs:options.timeoutMs ?? MODEL_CALL_TIMEOUT_MS,remainingMs:scope.ctx?.toolRemainingMs?.()}),
    )
    const signal = typeof AbortSignal.any === 'function'
      ? AbortSignal.any([controller.signal, callController.signal])
      : controller.signal
    // 诊断用：首字节时间、收到的字节数。只用于 run.error 里说明「卡在哪个阶段」，
    // 不含模型名 / 地址 / 密钥，也不进正常事件的正文。
    let firstByteAt = 0
    let receivedBytes = 0
    const meter = startModelAttempt(options.phase === 'draft' ? 'draft' : 'chat', modelConfig.baseUrl, modelConfig.model)
    try {
      // 连不上（跨境丢包）时自动再试一次：握手阶段失败还没消费任何流，重试是安全的。
      const upstream = await fetchUpstream(`${modelConfig.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${modelConfig.apiKey}`,
        },
        body: JSON.stringify({
          model: modelConfig.model,
          messages,
          ...(Array.isArray(tools) && tools.length ? { tools, tool_choice: 'auto' } : {}),
          stream: !options.nonStreaming,
          temperature: options.temperature ?? 0.6,
          ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
        }),
        signal,
      }, meter.transportOptions)

      if (!upstream.ok || !upstream.body) {
        const detail = await upstream.text().catch(() => '')
        const error = new Error(describeUpstreamResponse(upstream.status, detail))
        error.code = upstream.status
        if (upstream.status===429) error.retryAfterMs=rateDelay(upstream.headers.get('Retry-After'))
        throw error
      }

      // Private structured replies are buffered anyway. Accept a complete
      // OpenAI-style JSON response rather than requiring the provider's SSE
      // framing. Never infer success from a truncated or tool-bearing result.
      if(options.nonStreaming) {
        let payload;
        try {
          const chunks=[];let bytes=0;
          for await(const chunk of upstream.body){bytes+=chunk.byteLength;if(bytes>150000)throw Error('response too large');chunks.push(chunk);}
          payload=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch(error) { if(signal.aborted)throw error;throw Object.assign(new Error('Invalid model response envelope'),{code:'MODEL_ENVELOPE_INVALID'}); }
        if(payload?.usage){scope.ctx.usage=payload.usage;meter.usage(payload.usage);meter.jsonUsage(payload.usage);}
        const choice=payload?.choices?.[0], message=choice?.message;
        // Opt-in only for a single declared, non-executing capability signal.
        // All existing structured/text callers still reject tool responses.
        if(options.nonStreamingSignalTool && choice?.finish_reason==='tool_calls'){
          const calls=message?.tool_calls;
          if(!Array.isArray(calls)||calls.length!==1||message.function_call||
            (message.content!==null&&message.content!==undefined&&message.content!=='')||
            calls[0]?.type!=='function'||typeof calls[0]?.id!=='string'||!calls[0].id||
            calls[0]?.function?.name!==options.nonStreamingSignalTool||
            typeof calls[0]?.function?.arguments!=='string'||calls[0].function.arguments.length>500)
            throw Object.assign(new Error('Unexpected model capability signal'),{code:'MODEL_UNEXPECTED_TOOL'});
          return {text:'',textChunks:[],toolCalls:calls,finishReason:choice.finish_reason};
        }
        if(!choice||typeof message?.content!=='string')throw Object.assign(new Error('Missing model response content'),{code:'MODEL_ENVELOPE_INVALID'});
        if(choice.finish_reason!=='stop')throw Object.assign(new Error('Incomplete model response'),{code:'MODEL_INCOMPLETE'});
        if(message.tool_calls?.length||message.function_call)throw Object.assign(new Error('Unexpected model tool call'),{code:'MODEL_UNEXPECTED_TOOL'});
        if(!message.content.trim())throw Object.assign(new Error('Empty model response'),{code:'EMPTY_MODEL_RESPONSE'});
        return {text:message.content,textChunks:[message.content],toolCalls:[],finishReason:choice.finish_reason};
      }

      const decoder = new TextDecoder()
      let buffer = ''
      const textChunks = []
      const toolCalls = new Map() // index -> { id, type, function:{ name, arguments } }
      let finishReason = null
      let sawDone = false

      modelStream: for await (const chunk of upstream.body) {
        if (state.closed) break
        if (!firstByteAt) firstByteAt = Date.now()
        receivedBytes += chunk.length
        buffer += decoder.decode(chunk, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const raw of lines) {
          const line = raw.trim()
          if (!line.startsWith('data:')) continue
          const data = line.slice(5).trim()
          if (data === '[DONE]') { sawDone = true; meter.streamDone(); break modelStream }
          if (!data) continue
          let parsed
          try { parsed = JSON.parse(data) } catch { meter.streamMalformed(); continue }
          meter.streamFrame(parsed)
          if (parsed?.usage) {
            scope.ctx.usage = parsed.usage
            meter.usage(parsed.usage)
          }
          if (parsed?.choices?.[0]?.finish_reason) finishReason = parsed.choices[0].finish_reason
          const delta = parsed?.choices?.[0]?.delta ?? {}

          // 正文先缓冲，不在流中途推送：工具轮里模型偶尔也会带一句过渡文字，
          // 只有当整轮结束确认没有 tool_calls 时，才能把正文交给前端（保证「处理完才出正文」）。
          if (typeof delta.content === 'string' && delta.content.length) textChunks.push(delta.content)

          // 流式 tool_calls：同一 index 的 arguments 会分片到达，必须按 index 累加拼接
          if (Array.isArray(delta.tool_calls)) {
            for (const part of delta.tool_calls) {
              const idx = Number.isInteger(part.index) ? part.index : 0
              const prev = toolCalls.get(idx) ?? { id: '', type: 'function', function: { name: '', arguments: '' } }
              if (part.id) prev.id = part.id
              if (part.type) prev.type = part.type
              if (part.function?.name) prev.function.name += part.function.name
              if (part.function?.arguments) prev.function.arguments += part.function.arguments
              toolCalls.set(idx, prev)
            }
          }
        }
      }

      if (callController.signal.aborted && !controller.signal.aborted) throw callController.signal.reason

      // 流提前结束：既没收到 [DONE] 也没收到 finish_reason，且不是主动停止 / 整轮超时 →
      // 视为上游异常断流，抛错让 withModelFallback 换模型，绝不把半截内容当成功返回。
      if (!sawDone && finishReason === null && !controller.signal.aborted) {
        const error = new Error('模型响应提前中断')
        error.code = 'STREAM_ENDED_EARLY'
        throw error
      }

      if (sawDone && !state.closed && !signal.aborted) meter.endStream()
      const text = textChunks.join('')
      const calls = [...toolCalls.values()].filter(tc => tc.function.name)
      if (!text.trim() && calls.length === 0 && !controller.signal.aborted) {
        const error = new Error('模型没有输出内容')
        error.code = 'EMPTY_MODEL_RESPONSE'
        throw error
      }
      return { text, textChunks, toolCalls: calls, finishReason }
    } catch (error) {
      // undici/stream adapters may throw a generic AbortError instead of the
      // timer's reason. Distinguish the local attempt deadline from a stopped turn.
      if (callController.signal.aborted && !controller.signal.aborted) error = callController.signal.reason
      // 补一条诊断：这次调用在哪个阶段、跑了多久、上游有没有开始吐字节。
      // 报告轮次靠 phase 区分「草稿被掐断」（可降级）与「报告整理超时」（走兜底报告）。
      if (error && typeof error === 'object' && !error.diagnostic) {
        error.diagnostic = {
          phase: options.phase ?? 'chat',
          elapsedMs: Date.now() - callStartedAt,
          firstByteMs: firstByteAt ? firstByteAt - callStartedAt : null,
          receivedBytes,
          reason: modelFailureReason(error),
        }
      }
      throw error
    } finally {
      meter.finish()
      clearTimeout(callTimer)
    }
  }

  /**
   * 调一次模型，带降级：首选模型失败时按顺序换下一个模型。
   * 只在「本次模型调用抛错且连接未被关闭」时降级 —— 此时还没有任何工具被调用，
   * 重试不会重复执行工具或重复写入；用户主动停止（res 关闭 / abort）不降级。
   *
   * 报告轮次额外传 budget：每次换下一个候选模型之前重新算「此刻剩余预算 - 报告预留」，
   * 不能把同一个截止时间重复用在每个模型上（两个模型各用满 25s 就把报告阶段吃光）。
   * 预算不够再试一次时直接抛 AGENT_BUDGET_EXHAUSTED，由图带着已有资料进报告阶段。
   * 非报告轮次不传 budget，行为与之前完全一致（仍然只有 isAborted / onFallback）。
   */
  async function callModel(options = {}) {
    const { budget, longAnswer = false, reserveMs = 0, ...callOptions } = options
    const budgetBlocksNextAttempt = () => Boolean(budget)
      && shouldStopAgentForReport({
        remainingMs: budget.remainingMs(),
        reserveMs: budget.reserveMs,
        minAgentMs: budget.minAgentMs,
      })
    let attempt = 0
    // 记住上一次尝试真正失败的原因。预算拦住「换下一个模型」时，要把这个原因原样带出去：
    // 401 / 500 / 断流不能被内部的 AGENT_BUDGET_EXHAUSTED 盖掉（盖上就等于把真实错误伪装成
    // 「预算不足、正常降级」）。只有上一次是被我们自己的截止时间掐断时，才允许走降级。
    let lastAttemptError = null
    let lastAttemptCandidate = null
    const allowed = modelConfigs.filter(candidate=>!blockedForTurn.has(candidate))
    const candidates = allowed.length ? allowed : modelConfigs
    const ordered = preferredModel && candidates.includes(preferredModel)
      ? [preferredModel,...candidates.filter(candidate=>candidate!==preferredModel)]
      : candidates
    const runCandidate = candidate => {
      const attemptOptions = { ...callOptions }
      if (budget) {
        // 第一次尝试由图上先判；这里只拦「失败后还要换下一个模型」的重复消费。
        if (attempt > 0 && budgetBlocksNextAttempt()) {
          const error = new Error('本轮预算不足，停止继续尝试模型')
          error.code = 'AGENT_BUDGET_EXHAUSTED'
          error.cause = lastAttemptError
          error.budgetRemainingMs = budget.remainingMs()
          throw error
        }
        attemptOptions.timeoutMs = agentCallTimeoutMs({
          remainingMs: budget.remainingMs(),
          reserveMs: budget.reserveMs,
          modelTimeoutMs: budget.modelTimeoutMs,
        })
      } else {
        attemptOptions.timeoutMs = foregroundModelCallMs({
          requestedMs: callOptions.timeoutMs ?? (longAnswer ? LONG_MODEL_CALL_TIMEOUT_MS : MODEL_CALL_TIMEOUT_MS),
          remainingMs: scope.ctx?.toolRemainingMs?.(),
          reserveMs: scheduled ? 0 : reserveMs,
        })
      }
      attempt += 1
      lastAttemptCandidate = candidate
      return callModelOnce(candidate, attemptOptions).then(result => {
        // Keep the successful fallback for the rest of this turn rather than
        // repeating the same failing preferred provider on every tool round.
        preferredModel = candidate
        return result
      }).catch(error => {
        lastAttemptError = error
        if ([401,403,404].includes(error?.code)) blockedForTurn.add(candidate)
        if (error?.code===429) limitedUntil.set(candidate,Date.now()+(error.retryAfterMs??Math.min(20_000,5_000*2**rateRetries)))
        throw error
      })
    }
    const fallbackOptions = {
      isAborted: () => state.closed || controller.signal.aborted,
      onFallback: (fromConfig, toConfig, error) => {
        if (state.closed || controller.signal.aborted) return
        // 预算不够、不会真的换模型时不要谎报「已切换到下一个模型」。
        if (budgetBlocksNextAttempt()) return
        sse(res, 'model.fallback', {
          from: modelIds[modelConfigs.indexOf(fromConfig)] ?? 'unknown',
          to: modelIds[modelConfigs.indexOf(toConfig)] ?? 'unknown',
          reason: fallbackReason(error),
        })
      },
    }
    try { return await withModelFallback(ordered, runCandidate, fallbackOptions) }
    catch (firstError) {
      let error=firstError
      // Reports/scheduled runs retain their separate policies. A one-model
      // foreground chat used to terminate at precisely the first call deadline.
      // Retry just this buffered call once if another useful call fits; all
      // receipts and authorization context remain untouched.
      const recoveryLeft = (scope.ctx?.toolRemainingMs?.() ?? 0) - reserveMs
      if (!scheduled && !budget && !timeoutRecoveryUsed && error?.code === 'MODEL_CALL_TIMEOUT'
          && lastAttemptCandidate && !fallbackOptions.isAborted()
          && Number.isFinite(recoveryLeft) && recoveryLeft >= 10_000) {
        timeoutRecoveryUsed = true
        try { return await runCandidate(lastAttemptCandidate) } catch (next) { error = next }
      }
      // A 429 is rejected before a model result; resuming this call never repeats a tool.
      while (!scheduled && error?.code===429 && rateRetries<2 && !fallbackOptions.isAborted()) {
        const eligible=ordered.filter(c=>!blockedForTurn.has(c)&&limitedUntil.has(c))
          .sort((a,b)=>limitedUntil.get(a)-limitedUntil.get(b))
        const candidate=eligible[0]
        if (!candidate) break
        const delay=Math.max(250,limitedUntil.get(candidate)-Date.now())
        const left=budget ? budget.remainingMs()-budget.reserveMs : (scope.ctx?.toolRemainingMs?.()??0)-reserveMs
        // Respect explicit Retry-After even if it exceeds the remaining budget: do not retry early.
        if (delay>60_000 || !Number.isFinite(left) || left-delay<10_000) break
        rateRetries+=1
        try { await waitFor(delay,undefined,{signal:controller.signal}) } catch { throw error }
        if(fallbackOptions.isAborted()) throw error
        try { return await runCandidate(candidate) } catch (next) { error=next }
      }
      throw error
    }
  }

  /** 自检不通过：让模型只重写正文（不带工具），按真实执行结果把话说回来。 */
  async function rewriteAnswer(previous, verdict, conversation) {
    // One shared short correction window across candidate models. Keep time
    // for deterministic partial delivery instead of losing the whole turn.
    const left=()=>scope.ctx?.toolRemainingMs?.()??Infinity
    const maximum=scheduled?10_000:20_000
    const deadline=Date.now()+Math.min(maximum,Math.max(0,left()-8_000))
    const { text } = await callModel({
      messages: [
        ...conversation,
        { role: 'assistant', content: htmlToPlain(previous) },
        { role: 'user', content: buildRewritePrompt(verdict) },
      ],
      tools: undefined, longAnswer: true,
      budget:{remainingMs:()=>deadline-Date.now(),reserveMs:0,minAgentMs:800,modelTimeoutMs:maximum},
    })
    return stripPlanJson(text).trim()
  }

  async function checkNewsSummary(previous, log, question, conversation) {
    const sources = uniqueNewsResults(log.filter(entry => entry.name === 'web_search' && entry.ok)
      .flatMap(entry => (entry.output?.results ?? []).map(item=>({...item,...(entry.output?.category?{category:entry.output.category}:{})}))))
    const articleBodies=new Map(log.filter(entry=>entry.name==='read_url'&&entry.newsArticle===true&&entry.ok&&entry.output?.text).map(entry=>[entry.output.url,entry.output]))
    for(const source of sources){
      const body=articleBodies.get(source.url)
      if(body){source.body=body.text;source.bodyTruncated=body.truncated}
    }
    const options = {
      messages: [
        { role: 'system', content: NEWS_CHECK_SYSTEM_PROMPT },
        { role: 'user', content: JSON.stringify({ question, sources, draft: previous }) },
      ],
      tools: undefined,
      maxTokens: 2048,
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      let response
      try {
        response = await callModel(options)
      } catch (error) {
        if (error?.code === 'EMPTY_MODEL_RESPONSE' && !controller.signal.aborted) continue
        throw error
      }
      const { text, finishReason } = response
      const checked = stripPlanJson(text).trim()
      const incompleteList = /<li\b/i.test(checked) && !/<\/(?:ul|ol)>\s*$/i.test(checked)
      if (finishReason !== 'length' && !incompleteList && htmlToPlain(checked).trim().length >= 8) return checked
    }
    return ''
  }

  return { callModelOnce, callModel, rewriteAnswer, checkNewsSummary }
}
