// 仅接受完整的原文检索请求。文件名、多个关键词、解释和其他操作留给原有资料问答。
const action = /^(?:查找|搜索|检索|定位|找出|搜)(?:一下)?\s*/
const scope = /^(?:在|从)?(?:这些|本轮|所有|全部)?(项目(?:资料|文件|文档|来源)|附件|资料|文件|文档|材料)(?:中|里|内)?的?\s*[，,]?\s*/
const quoted = /^(?:关键词|关键字|包含)?\s*(?:“([^“”]+)”|「([^「」]+)」|"([^"]+)"|'([^']+)')\s*(?:的?(?:原文|所在行|行号|位置|行)|出现的位置)?[。？！?!]*$/

function lookupRequest(question) {
  if (typeof question !== 'string' || question.length > 300 || /[\r\n\u2028\u2029]/.test(question)) return null
  let text = question.trim().replace(/^(?:请帮我|请你?|帮我|麻烦你?)\s*/, '')
  const verb = action.exec(text)
  if (verb) text = text.slice(verb[0].length)
  const source = scope.exec(text)
  if (source) text = text.slice(source[0].length)
  if (!verb) {
    if (!action.test(text)) return null
    text = text.replace(action, '')
  }
  const keyword = quoted.exec(text)?.slice(1).find(Boolean)
  if (!keyword?.trim() || keyword.length > 120 || /\.[a-z0-9]{1,10}$/i.test(keyword.trim())) return null
  return { keyword, source: source?.[1].startsWith('项目') ? 'project' : source?.[1] === '附件' ? 'attachment' : null }
}

function excerpt(line, keyword) {
  if (line.length <= 320) return line
  // 长行围绕第一次命中截取，按字符而非 UTF-16 码元裁剪。
  const chars = Array.from(line)
  if (chars.length <= 320) return line
  const offset = Array.from(line.slice(0, line.indexOf(keyword))).length
  const start = Math.max(0, Math.min(offset - 100, chars.length - 320))
  return (start ? '…' : '') + chars.slice(start, start + 320).join('') + (start + 320 < chars.length ? '…' : '')
}

export function materialLookup(question, documents) {
  const request = lookupRequest(question)
  if (!request) return null
  const { keyword, source } = request
  if (!Array.isArray(documents) || documents.length > 10) return null
  const files = source ? documents.filter(item => item?.source === source) : documents
  if (!files.length || files.some(item => !item || typeof item.name !== 'string' || !/\.(txt|md)$/i.test(item.name)
      || typeof item.text !== 'string' || item.text.length > 12000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(item.text))) return null

  let total = 0
  const results = files.map(({ name, text }) => {
    const hits = []
    const lines = text.split(/\r\n?|\n/)
    for (const [i, line] of lines.entries()) {
      if (line.includes(keyword)) hits.push({ number: i + 1, line })
    }
    total += hits.length
    return { name, hits }
  })
  const range = '本轮收到的 ' + files.length + ' 份' + (source === 'project' ? '项目资料' : source === 'attachment' ? '附件文本' : '文本') + '中'
  const summary = total ? '，“' + keyword + '”共匹配 ' + total + ' 行' : '未找到“' + keyword + '”'
  const output = [range + summary + '（区分大小写）。']
  if (total) output.push('行号按收到的文本计算。')

  // 为每份有命中的文件留出空间，后续文件不会被前一份长文挤掉。
  const count = results.filter(item => item.hits.length).length || 1
  let partial = false
  for (const [i, { name, hits }] of results.entries()) {
    output.push((i + 1) + '. 「' + name + '」匹配 ' + hits.length + ' 行')
    let remaining = Math.floor(7200 / count)
    for (const [j, { number, line }] of hits.entries()) {
      const snippet = excerpt(line, keyword)
      const row = '第 ' + number + ' 行：' + snippet
      if (j >= Math.floor(40 / count) || row.length > remaining) {
        partial = true
        break
      }
      if (snippet !== line) partial = true
      output.push(row)
      remaining -= row.length
    }
  }
  if (partial) output.push('匹配行数已统计完整。受篇幅限制，仅展示部分原文，可缩小查找范围。')
  return { text: output.join('\n'), partial }
}

// Only called by the already-scoped material turn. A missing selected source
// prevents claiming that a keyword is absent from all requested documents.
export function materialLookupAnswer(question, {documents, skipped = []}) {
  const request = lookupRequest(question)
  if (!request) return null
  if (!Array.isArray(documents) || !documents.every(doc=>doc && ['attachment','project'].includes(doc.source))) {
    return { incomplete: true, text: '本轮材料范围无法确认，请重新选择已授权的附件或项目资料。' }
  }
  const result = materialLookup(question, documents)
  if (!result) return { incomplete: true, text: '本轮指定范围内缺少可读 TXT/Markdown 原文，无法确认检索结果。请重新选择资料。' }
  if (skipped.some(item => !request.source || !item?.source || item.source === request.source)) {
    return { ...result, partial: true, incomplete: true, text: result.text + '\n另有未读取材料，以上仅为实际已读文本的匹配，不能确认整个指定范围。' }
  }
  return result
}
