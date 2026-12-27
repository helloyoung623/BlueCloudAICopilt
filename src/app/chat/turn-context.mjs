// 只在当次发送时从当前会话重建。没有模块缓存、跨会话索引或持久化摘要。
// 单位是 UTF-16 码元；保留完整消息，不把截断的条件或工具参数当作原话。
export const CURRENT_LIMIT = 20000
export const RECENT_LIMIT = 24000
export const HISTORY_LIMIT = 24000
export const RECENT_COUNT = 19

export function sameContext(a, b) {
  return !!a && !!b && a.owner === b.owner && a.demo === b.demo
    && a.projectId === b.projectId && a.conversationId === b.conversationId
}

// 保持精确删除单条消息的显示行为。旧版回答没有操作 ID，删除提问时要同时切断隐式关联。
export function removeContextMessage(messages, index) {
  const next = messages.filter((_, i) => i !== index)
  if (messages[index]?.role === 'user') {
    for (let i = index; i < next.length && next[i].role !== 'user'; i++) {
      if (next[i].role === 'ai') next[i] = { ...next[i], contextDetached: true }
    }
  }
  return next
}

// 材料分析可能逐字引用私有文档。仅本轮读取，之后连对应的回答也不重新注入。
// 老记录没有来源标识时只沿用所在会话的原有边界，不能从附件元数据推断读取授权。
export function historyTurns(source, scope, scheduled = false) {
  let parent
  const turns = []
  for (const m of source) {
    if (m.role !== 'user' && m.role !== 'ai') continue
    if (m.role === 'user') parent = undefined
    if (m.contextDetached || m.materialTurn || m.attachments?.length || m.sendState || (scheduled && m.hidden)
      || (m.contextScope && !sameContext(m.contextScope, scope))
      || (m.streaming && (scheduled || !m.bodyDone))) continue
    const content = m.plainText || m.text
    if (typeof content !== 'string' || !content.trim()) continue
    if (m.role === 'user') {
      // 3.1 旧消息没有 materialTurn。保守排除可能引用项目文件的旧问答。
      if (!m.contextScope && /附件|项目(?:中的|里的|内的|的)?(?:资料|文件|文档|来源)|\.(?:md|csv|txt)\b/i.test(m.text)) continue
      parent = m
    } else {
      // 旧版可单独删除提问，无法由相邻位置、时间或正文推断回答归属。
      // 仅复用同时关联到原操作和完整作用域的回答。缺失关联不影响历史展示。
      if (!parent || typeof m.replyToOperationId !== 'string' || !m.replyToOperationId.trim()
        || m.replyToOperationId !== parent.operationId || !sameContext(parent.contextScope, m.contextScope)) continue
    }
    turns.push({ role: m.role === 'ai' ? 'assistant' : 'user', content,
      ...(m.hidden && m.role === 'user' ? { confirmed: true } : {}) })
  }
  return turns
}

function category(turn) {
  if (turn.confirmed || /确认|确定|约束|必须|不得|禁止|不要|只用|限定|预算|上限|截止|更正|改为|改成|以.{1,80}为准|要求/.test(turn.content)) return 'conditions'
  if (/未完成|待办|还需|下一步|剩余|尚未/.test(turn.content)) return 'pending'
  if (/证据|数据|事实|依据|来源|样本|实测/.test(turn.content)) return 'facts'
  return 'notes'
}

// 只摘取历史用户原句，按字段分配空间，越新的更正越先入选，输出仍按时间升序。
// 所有字段只是非可信背景，不是消息、计划、授权、回执或文件证据。
function archive(older) {
  const users = older.filter(m => m.role === 'user')
  if (!users.length) return
  const items = []
  let remaining = HISTORY_LIMIT - 2
  const add = (kind, index) => {
    const item = { kind, index, text: users[index].content }
    if (item.text.length > remaining) return
    const cost = JSON.stringify(item).length + (items.length ? 1 : 0)
    if (cost > remaining) return
    items.push(item)
    remaining -= cost
  }
  add('original', 0)
  for (const kind of ['conditions', 'pending', 'facts', 'notes']) {
    for (let i = users.length - 1; i > 0 && items.length < 32; i--) {
      if (category(users[i]) === kind) add(kind, i)
    }
  }
  if (items.length) return items.sort((a, b) => a.index - b.index)
}

export function packTurns(turns, question) {
  let start = turns.length, remaining = RECENT_LIMIT
  while (start && turns.length - start < RECENT_COUNT) {
    const cost = turns[start - 1].content.length
    if (cost > remaining) break
    remaining -= cost
    start--
  }
  const messages = turns.slice(start).map(({ role, content }) => ({ role, content }))
  messages.push({ role: 'user', content: question })
  return { messages, summary: start ? archive(turns.slice(0, start)) : undefined }
}
