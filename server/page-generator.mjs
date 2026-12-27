import { startModelAttempt } from './agent-metrics.mjs'
// 工作台页面结构的生成通道：一次流式结构化生成，不依赖 tool_calls。
//
// 为什么不用工具（create_workbench 的 page）：实测 glm-4-flash 在带 page 的工具 schema 下
// 会「生成了 token 但上游把这次 completion 丢掉」——finish_reason=stop、content 为空、
// completion_tokens 却有 100~600；同一个 schema 换个形状，成功率就在 0%~100% 之间乱跳，
// 连 tool_choice=required 都不保证。但同一个模型被要求「只输出 JSON」时，5/5 都能给出
// 可解析、可校验的组件树。
//
// 所以这条链路自己负责：拼提示词 → 调一次模型 → 取出 JSON → normalizeSpec 校验。
// 失败不在这里重试：调用方按「首次 + 最多一次修复」决定要不要带着错误再要一次。

import { EventSourceParserStream } from 'eventsource-parser/stream'
import { parse, ARR, OBJ } from 'partial-json'
import { normalizeSpec, specCatalogText } from './spec.mjs'
import {
  PROJECT_BOARD_CHARTS, PROJECT_BOARD_PURPOSE, PROJECT_BOARD_TITLE,
  buildProjectBoardSpec, buildProjectBoardTree, isProjectBoardRequest,
} from './project-board-spec.mjs'

/** 测试和日志用它认出「这次请求是页面编排」，而不是推荐追问或正文生成。 */
export const SPEC_PROMPT_MARK = '【页面编排器】'

const RULES = [
  '【怎么挑容器】要「列表里选一条、右边出详情」用 Split（left 放队列/列表，right 放详情）；绝对不要把 GridRow 或多个 ChartBlock 塞进 Split 的某一侧，否则会被挤变形；'
    + '几块要并列、或其中一块该比别的更宽用 GridRow（props.cols 写总列数，props.spans 与 children 顺序一一对应，写每块跨几列）；'
    + '只是「从上到下一件事」就直接在 Page 下排 Section。不要把所有东西都纵向堆成 Section。',
  '【怎么挑内容】按信息形态挑，不要一律用 FieldsBlock：多行同类数据用 TableBlock（示例数据也要给 columns 和 rows）；'
    + '按时间排的事件用 TimelineBlock；有完成度/占比用 ProgressBlock；有一批带状态的条目、队列用 ListBlock；'
    + '只有在「完全不知道要展示什么内容、只知道要盯哪些字段」时才用 FieldsBlock。',
  '【先写 intent】intent 是你在动手画之前的设计思考：谁在看、第一眼要看到什么、打算分成哪几个核心模块以及为什么这样排（50~100 字，口语自然，直接说结论，不要用「本页面旨在」等套话）。它会实时展示给用户看，所以先想清楚再排 tree。',
  '【数据纪律】没有真实数据时按信息形态给结构（表格给表头和示例行、队列给带状态的条目、占比给进度条、时间线给事件），'
    + '并把对应 Section 的 props.sample 设为 true（标题旁会显示「示例数据」）；绝对不要编造看起来像真的业务数字。',
  '【内容必须写全】选了内容组件就把它的数据一起写出来，缺字段这一块就画不出来：'
    + 'TableBlock 要 columns + rows，且单元格内容必须严格对应表头语义（日期列写日期如 12/28，不要写 ok/warn 等状态枚举）；'
    + 'ListBlock 要 entries（每条 {title, meta?, status?}）；'
    + 'ProgressBlock 要 bars（{label, value}）；TimelineBlock 要 events（{time, title, detail?}）；FieldsBlock 要 items（字符串数组）。'
    + 'status 只写 ok / warn / risk / todo 四个值。',
  '【多图看板与模块节奏】一个完整可用的工作台应有清晰的视觉层次：顶部用顶层 GridRow(cols=3) 并排迷你指标卡（area / bars / line）；'
    + 'rings / donut / radar / funnel 最多 2 列并排（cols=2），trend / heatmap 独占一行；'
    + '下方放明细表格（TableBlock）、带状态待办/风险清单（ListBlock）、进度条（ProgressBlock）或时间线（TimelineBlock），'
    + '合适时用 Split 做「左列表、右详情」。不要为了凑数编造无关指标，但不要只给一两个空荡荡的模块。',
  '【规模】节点总数控制在 14~24 个（普通工作台至少 3~5 个业务分区/模块，多图监控看板 4~6 个模块、含 3~6 个图表或数据块），'
    + '嵌套不超过 4 层；表格 4~6 行、清单 4~5 条、时间线 3~5 条、进度 3~5 条、字段 4~6 个。'
    + '文字精炼：区块标题 4~10 字，单元格与条目尽量不超过 12 字。每个模块都要有完整闭合括号，不要留半截字段。',
]

/** 页面编排的 system 提示词（组件清单从 spec.mjs 的同一张表派生）。 */
export function pageSpecPrompt() {
  return [
    `${SPEC_PROMPT_MARK}你只负责一件事：按用户的任务设计一页工作台的结构，并且只输出一个 JSON 对象。`,
    '不要输出 Markdown、不要代码围栏、不要任何解释文字，第一个字符必须是 { ，最后一个字符必须是 }。',
    '',
    'JSON 结构：',
    '{"title":"页面名 8~14 字","purpose":"一句话说明这页盯什么、谁在看","intent":"设计理由 40~80 字","tree":组件树根节点}',
    '',
    '组件树：每个节点是 {"component":"组件名","props":{…}}；要往下放节点就加 "children":[子节点…]；'
      + 'Split 的两栏分别写在 "left" 和 "right"，不要用 children。',
    '【怎么写】子节点直接用 children，不要用 slots 再包一层（少一层就少几十个 token）。'
      + '不要为了省 token 把 JSON 挤成一行 —— 括号容易错、整页就废了，正常缩进写。',
    '组件只能使用下面清单里的，props 也只能写该组件声明的字段——多写一个清单外的字段，整页都会渲染失败。',
    '',
    '【积木清单】',
    specCatalogText(),
    '',
    ...RULES,
  ].join('\n')
}

/**
 * 从模型输出里取 JSON：去代码围栏、去掉 JSON 前后的客套话。
 * 只做「取出来」，不判断结构对不对（那是 normalizeSpec 的事）。
 */
export function parseSpecJson(input) {
  const raw = String(input ?? '').trim()
  if (!raw) return null
  const unfenced = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim()
  const start = unfenced.indexOf('{')
  const end = unfenced.lastIndexOf('}')
  if (start === -1 || end <= start) return null
  let parsed = null
  try { parsed = JSON.parse(unfenced.slice(start, end + 1)) } catch { return null }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  // 模型偶尔多包一层 {"page":{…}}：按参数名拆掉，别为这个格式差异浪费一次重试
  if (!parsed.tree && parsed.page && typeof parsed.page === 'object' && !Array.isArray(parsed.page)) {
    return { ...parsed.page, ...(parsed.data && !parsed.page.data ? { data: parsed.data } : {}) }
  }
  return parsed
}

/** 修复提示：把校验错误逐条回给模型，要求它只改这些地方、仍只输出 JSON。 */
export function specRepairNote(errors) {
  const list = (Array.isArray(errors) ? errors : []).filter(Boolean).slice(0, 6)
  return [
    `（系统提示：上一份结构没通过校验，逐条改掉下面的问题，重新输出完整 JSON；仍然只输出 JSON，不要解释。）`,
    `问题：\n- ${list.join('\n- ') || '结构不合法'}`,
  ].join('\n')
}

// 等当前分区或独立内容块闭合再交给前端，避免按半张表格的高度画框。
// 只跟踪未闭合对象的起点，跳过字符串里的括号和转义引号。
function completeModulePrefix(source) {
  const open = []
  const tokens = /("component"\s*:\s*"(?:Section|\w+Block)")|"(?:\\.|[^"\\])*(?:"|$)|[{}]/g
  for (const match of source.matchAll(tokens)) {
    if (match[0] === '{') open.push({ start: match.index, module: false })
    else if (match[0] === '}') open.pop()
    else if (match[1] && open.length) open.at(-1).module = true
  }
  const pending = open.find(entry => entry.module)
  return pending ? source.slice(0, pending.start) : source
}

// 只为预览补齐未闭合的容器。最终结果必须用原文重新解析、校验。
function previewFromPrefix(content) {
  const start = content.indexOf('{')
  if (start < 0) return null
  try {
    const parsed = parse(completeModulePrefix(content.slice(start)), ARR | OBJ)
    const page = parsed.page ?? parsed
    const title = typeof page.title === 'string' ? page.title.slice(0, 24) : ''
    const purpose = typeof page.purpose === 'string' ? page.purpose.slice(0, 120) : ''
    const intent = typeof page.intent === 'string' ? page.intent.slice(0, 160) : ''
    const spec = page.tree ? normalizeSpec(page).spec : null
    if (!title && !purpose && !intent && !spec) return null
    if (spec) {
      delete spec.intent
      delete spec.data
    }
    return { title, purpose, ...(intent ? { intent } : {}), spec }
  } catch {
    return null
  }
}

async function readPageStream(response, onPreview, meter, signal) {
  const events = response.body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream())
  let content = ''
  let finishReason = ''
  let lastPreview = ''
  let hasLayout = false
  for await (const { data } of events) {
    if (data.trim() === '[DONE]') {
      meter.streamDone()
      if (!signal.aborted) meter.endStream()
      return { content, finishReason }
    }
    const frame = JSON.parse(data)
    meter.usage(frame.usage)
    meter.streamFrame(frame)
    if (frame.error) throw new Error('页面编排流异常')
    const choice = frame.choices?.[0]
    if (choice?.finish_reason) finishReason = choice.finish_reason
    const delta = choice?.delta?.content
    if (typeof delta !== 'string' || !delta) continue
    content += delta
    // 只在字段或容器结束时尝试更新，跳过不完整节点和重复快照。
    if (!/[},\]]/.test(delta)) continue
    const preview = previewFromPrefix(content)
    if (!preview) continue
    const key = JSON.stringify(preview)
    if (key === lastPreview || (!preview.spec && hasLayout)) continue
    if (preview.spec) hasLayout = true
    lastPreview = key
    onPreview(preview)
  }
  if (!finishReason) throw new Error('页面编排流提前结束')
  return { content, finishReason }
}

/**
 * 生成一次页面结构。
 * 返回 { ok, spec, raw, errors, elapsedMs, reason }：
 * reason 说明这次为什么没成 —— 'invalid_spec' / 'invalid_json' 是「有东西可改」，值得再要一次；
 * 'timeout' / 'empty' / 'http' 再要一次基本还是同样的结果，调用方据此决定不浪费第二次。
 */
export async function generatePageSpec({
  config,
  configs,
  userText,
  nowText = '',
  previousErrors = [],
  signal,
  timeoutMs = 60000,
  maxTokens = 4800,
  onPreview,
  previewIntervalMs = 900,
} = {}) {
  // configs（降级链）优先；兼容旧的单 config 调用（测试 / 其它入口）。
  const chain = Array.isArray(configs) && configs.length ? configs : (config ? [config] : [])
  const startedAt = Date.now()
  // 确定性「项目看板」样例：线上与本地演示代理共用同一组 9 张图表，按节奏分阶段下发预览，
  // 稳定复现流式绘制过程；其它工作台请求仍走下面的真实模型生成。
  if (isProjectBoardRequest(userText)) {
    const board = buildProjectBoardTree()
    onPreview?.({ title: PROJECT_BOARD_TITLE, purpose: PROJECT_BOARD_PURPOSE, intent: board.intent })
    for (let step = 1; step <= PROJECT_BOARD_CHARTS.length; step += 1) {
      if (signal?.aborted) break
      if (step > 1 && previewIntervalMs > 0) {
        await new Promise(resolve => setTimeout(resolve, previewIntervalMs))
        if (signal?.aborted) break
      }
      onPreview?.({
        title: PROJECT_BOARD_TITLE,
        purpose: PROJECT_BOARD_PURPOSE,
        intent: board.intent,
        spec: buildProjectBoardSpec(step),
      })
    }
    return {
      ok: true,
      spec: buildProjectBoardSpec(),
      raw: JSON.stringify({ title: board.title, purpose: board.purpose, intent: board.intent, tree: board.tree }),
      errors: [],
      elapsedMs: Date.now() - startedAt,
      reason: '',
    }
  }
  const systemPrompt = nowText
    ? `${pageSpecPrompt()}\n\n【当前时间】${nowText}。页面中的里程碑、截止日期和近期动态必须以此为基准，不要使用过期年份。`
    : pageSpecPrompt()
  const messages = [{ role: 'system', content: systemPrompt }]
  if (previousErrors.length) messages.push({ role: 'user', content: specRepairNote(previousErrors) })
  messages.push({ role: 'user', content: `任务：${String(userText ?? '').trim() || '一个数据工作台'}\n现在只输出 JSON。` })

  const tryOnce = async (cfg) => {
    // 每个模型给独立的超时窗口：前一个超时不能连累降级后的下一个模型。
    const timeout = AbortSignal.timeout(Math.max(3000, Number(timeoutMs) || 30000))
    const composed = typeof AbortSignal.any === 'function' && signal
      ? AbortSignal.any([signal, timeout])
      : timeout

    let content = ''
    let failure = ''
    let reason = ''
    const meter = startModelAttempt('workbench',cfg.baseUrl,cfg.model)
    try {
      meter.transportOptions?.onAttempt()
      const response = await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
        body: JSON.stringify({
          model: cfg.model,
          messages,
          stream: Boolean(onPreview),
          temperature: 0.4,
          max_tokens: maxTokens,
        }),
        signal: composed,
      })
      meter.transportOptions?.onResponse(response)
      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        let message = `模型服务返回 ${response.status}`
        try {
          const parsed = JSON.parse(detail)
          if (parsed?.error?.message) message = parsed.error.message
        } catch { /* 不是 JSON，保留默认提示 */ }
        failure = message
        reason = 'http'
      } else {
        let finishReason
        if (onPreview && !response.headers.get('content-type')?.includes('application/json')) {
          const result = await readPageStream(response, onPreview, meter, composed)
          content = result.content
          finishReason = result.finishReason
        } else {
          // 兼容只返回一次完整 JSON 的上游。
          const data = await response.json()
          meter.usage(data?.usage)
          if (!composed.aborted && !data?.error && Array.isArray(data?.choices)) meter.jsonUsage(data?.usage)
          content = String(data?.choices?.[0]?.message?.content ?? '')
          finishReason = data?.choices?.[0]?.finish_reason
        }
        if (!content.trim()) {
          failure = `模型这次没有输出内容（finish_reason=${finishReason || '未知'}）`
          reason = 'empty'
        }
      }
    } catch (error) {
      const timedOut = error?.name === 'TimeoutError' || /abort/i.test(error?.message ?? '')
      failure = timedOut ? '页面编排请求超时' : `页面编排请求失败：${error?.message ?? '未知错误'}`
      reason = timedOut ? 'timeout' : 'http'
    } finally {
      meter.finish()
    }
    return { content, failure, reason }
  }

  let content = ''
  let failure = ''
  let reason = ''
  for (const [index, cfg] of chain.entries()) {
    if (index > 0) onPreview?.({ retry: true })
    const attempt = await tryOnce(cfg)
    content = attempt.content
    failure = attempt.failure
    reason = attempt.reason
    if (!failure) break
    // 网络/超时/空输出都算「这个模型不可用」→ 换下一个模型；结构问题（invalid_json/invalid_spec）
    // 交给调用方按「首次 + 一次修复」原逻辑处理，避免在两个模型之间来回重试同一份坏结构。
    if (reason !== 'http' && reason !== 'timeout' && reason !== 'empty') break
    if (signal?.aborted) break
  }

  const elapsedMs = Date.now() - startedAt
  if (failure) return { ok: false, spec: null, raw: content, errors: [failure], elapsedMs, reason }

  const payload = parseSpecJson(content)
  if (!payload) {
    return { ok: false, spec: null, raw: content, errors: ['模型输出的内容里没有可解析的 JSON'], elapsedMs, reason: 'invalid_json' }
  }

  const checked = normalizeSpec(payload)
  if (!checked.ok) {
    return { ok: false, spec: null, raw: content, errors: checked.errors, elapsedMs, reason: 'invalid_spec' }
  }
  return { ok: true, spec: checked.spec, raw: content, errors: [], elapsedMs, reason: '' }
}
