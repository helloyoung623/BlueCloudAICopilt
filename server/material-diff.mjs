// 只匹配完整的对比问句。文件名按字面匹配，正文不参与意图识别。
const subject = /^(?:这|那)?(?:[两2](?:份|个|版))?(?:项目(?:文档|文件|资料|材料|来源)|文档|文件|附件|材料|资料|版本)/
const difference = /^(?:之间)?(?:的|有|有哪些|有什么)?(?:差异|变化|变动|改动|区别|不同)(?:点|之处|内容)?(?:有哪些|是什么)?$/
const changes = /^(?:新增[、，,]删除[、，,和与及]修改|增删改)(?:的?(?:内容|行))?$/

function afterName(text, name) {
  for (const token of [name, '《' + name + '》', '「' + name + '」', '“' + name + '”', '"' + name + '"']) {
    if (text.startsWith(token)) return text.slice(token.length).trimStart()
  }
  return null
}

function requestFor(question, documents) {
  if (typeof question !== "string" || question.length > 500 || /[\r\n]/.test(question)) return null
  const text = question.trim().replace(/^(?:请帮我|请你?|帮我|麻烦你?)\s*/, '').replace(/[。？！?!]+$/, '').trim()
  const verb = /^(?:逐行|按行)?(对比|比较|对照|列出|找出|指出)(?:一下)?\s*/.exec(text)
  const body = text.slice(verb?.[0].length ?? 0)
  function matches(rest) {
    if (!rest) return /^(对比|比较|对照)$/.test(verb?.[1])
    if (!verb && !/有哪些|有什么|是什么/.test(rest)) return false
    const tail = rest.replace(/^[，,]?\s*(?:并)?(?:逐行|按行)?(?:列出|找出|指出)\s*/, '')
    return difference.test(tail) || changes.test(tail.replace(/^的/, ''))
  }
  const source = subject.exec(body)
  if (source && matches(body.slice(source[0].length).trimStart())) {
    const sourceKind = source[0].includes('项目') ? 'project' : source[0].includes('附件') ? 'attachment' : null
    return sourceKind && documents.some(doc => doc.source !== undefined) ? documents.filter(doc => doc.source === sourceKind) : documents
  }
  for (const pair of [documents, [documents[1], documents[0]]]) {
    const next = afterName(body, pair[0].name)
    if (!next || !/^(和|与|跟|、|，|,)/.test(next)) continue
    const rest = afterName(next.slice(1).trimStart(), pair[1].name)
    if (rest !== null && matches(rest)) return pair
  }
  return null
}

function lines(text) {
  const result = text.split(/\r\n?|\n/)
  if (result.at(-1) === '') result.pop()
  return result
}

// 剥离公共首尾后，用最长公共子序列对齐重复行。矩阵最多占用 4 MB。
function compare(before, after) {
  let start = 0, endA = before.length, endB = after.length
  while (start < endA && start < endB && before[start] === after[start]) start++
  while (endA > start && endB > start && before[endA - 1] === after[endB - 1]) { endA--; endB-- }
  const rows = endA - start, cols = endB - start, stride = cols + 1
  const cells = (rows + 1) * stride
  if (cells > 2_000_000) return null
  const lcs = new Uint16Array(cells)
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = cols - 1; j >= 0; j--) {
      const k = i * stride + j
      lcs[k] = before[start + i] === after[start + j]
        ? lcs[k + stride + 1] + 1 : Math.max(lcs[k + stride], lcs[k + 1])
    }
  }

  // 两条相同行之间的旧、新行依次配对为修改，多出的才是删除或新增。
  const edits = []
  let a = 0, b = 0
  function flush(i, j) {
    while (a < i || b < j) edits.push([a < i ? start + a++ : null, b < j ? start + b++ : null])
  }
  let i = 0, j = 0
  while (i < rows && j < cols) {
    const k = i * stride + j
    if (before[start + i] === after[start + j]) {
      flush(i, j)
      a = ++i
      b = ++j
    } else if (lcs[k + stride] >= lcs[k + 1]) i++
    else j++
  }
  flush(rows, cols)
  return edits
}

function describe(before, after, edits) {
  let added = 0, removed = 0, clipped = false, length = 0
  const details = []
  for (const [a, b] of edits) {
    if (a === null) added++
    if (b === null) removed++
    if (length >= 6000 || details.length >= 80) continue
    const oldLine = Array.from(before[a] ?? ''), newLine = Array.from(after[b] ?? '')
    // 超长行展示首个变化附近的原文，避免两个截断片段看起来完全相同。
    let offset = 0
    while (offset < oldLine.length && oldLine[offset] === newLine[offset]) offset++
    const longest = Math.max(oldLine.length, newLine.length)
    const start = Math.max(0, Math.min(offset - 100, longest - 400))
    function quote(line) {
      const excerpt = JSON.stringify(line.slice(start, start + 400).join(''))
      if (start || line.length > 400) clipped = true
      return (start ? '…' : '') + excerpt + (line.length > start + 400 ? '…' : '')
    }
    const base = a === null ? '' : `基准第 ${a + 1} 行 ${quote(oldLine)}`
    const target = b === null ? '' : `对照第 ${b + 1} 行 ${quote(newLine)}`
    const change = a === null ? '新增 ' + target : b === null ? '删除 ' + base : '修改 ' + base + ' → ' + target
    length += change.length + 1
    if (length <= 6000) details.push(change)
  }
  const summary = `新增 ${added} 行，删除 ${removed} 行，修改 ${edits.length - added - removed} 行。`
  const partial = clipped || details.length < edits.length
  if (partial) details.push(`差异详情已截断，共 ${edits.length} 处，展示 ${details.length} 处，长行仅展示片段。`)
  return { partial, text: [summary, ...details].join('\n') }
}

export function materialDiff(question, documents) {
  if (!Array.isArray(documents) || documents.length !== 2 || !documents.every(validText)) return null
  const pair = requestFor(question, documents)
  if (!pair || pair.length !== 2) return null
  const [base, target] = pair
  if (base.name === target.name) return { incomplete: true, text: '两份文档同名，无法确定对比顺序。请区分文件名后再对比。' }
  const intro = `以「${base.name}」为基准，逐行对比「${target.name}」。行号按本轮收到的文本计算，忽略换行格式和最后一个换行。`
  const before = lines(base.text), after = lines(target.text)
  const edits = compare(before, after)
  if (!edits) return { incomplete: true, text: intro + '\n待对比的行数过多，未能完成对比。请按章节拆分后再试。' }
  if (!edits.length) return { text: intro + '\n两份文档的逐行内容一致，未发现差异。' }
  const result = describe(before, after, edits)
  return { ...result, text: intro + '\n' + result.text }
}

function validText(doc) {
  return doc && typeof doc.name === 'string' && /\.(txt|md)$/i.test(doc.name)
    && typeof doc.text === 'string' && doc.text.length <= 12000 && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(doc.text)
}

const incompleteDiff = text => ({ incomplete: true, text })

// Strict caller entry: only documents already validated for this exact turn may
// be passed here. Never fetch a name, path, URL or a different project's files.
// A generic comparison needs exactly two available documents in its scope;
// a named comparison selects exactly two unambiguous names from that scope.
export function materialDiffAnswer(question, { documents, skipped = [] }) {
  if (typeof question !== 'string' || question.length > 500 || /[\r\n]/.test(question)
      || !Array.isArray(documents) || documents.length > 10) return null
  // Scope tags are mandatory at the strict production entry, unlike the legacy
  // pure diff helper used by existing fixtures.
  if (!documents.every(doc=>doc && ['attachment','project'].includes(doc.source) && typeof doc.name==='string')) return null
  const normalized = question.trim().replace(/^(?:请帮我|请你?|帮我|麻烦你?)\s*/, '')
  const generic = /^(?:(?:逐行|按行)?(?:对比|比较|对照|列出|找出|指出)(?:一下)?\s*)?(?:这|那)?(?:[两2](?:份|个|版))?(项目(?:文档|文件|资料|材料|来源)|文档|文件|附件|材料|资料|版本)/.exec(normalized)
  if (generic) {
    const kind = generic[1].startsWith('项目') ? 'project' : generic[1] === '附件' ? 'attachment' : null
    // Reuse existing anchored grammar to avoid hijacking compound/negative requests.
    const samples = [{ name:'a.txt', source:kind ?? 'attachment', text:'a' }, { name:'b.txt', source:kind ?? 'attachment', text:'b' }]
    if (requestFor(question, samples)) {
      const selected = kind ? documents.filter(doc=>doc?.source===kind) : documents
      const missing = skipped.some(item=>!kind || !item?.source || item.source===kind)
      if (missing || selected.length!==2 || !selected.every(validText)) {
        return incompleteDiff('无法完整确认两份可读的对比文本。请明确指定两份本轮已授权的 TXT/Markdown 文档，再进行逐行对比。')
      }
      return materialDiff(question, selected) ?? incompleteDiff('无法确定对比的文件或顺序，请明确两份文件。')
    }
  }
  // Name-matching is literal and never reads other documents' bodies. If multiple
  // current-turn sources share a name, ask rather than choosing by array order.
  const matches = []
  for (let i=0;i<documents.length;i++) for (let j=i+1;j<documents.length;j++) {
    const pair = [documents[i],documents[j]]
    if (!pair.every(doc=>/\.(txt|md)$/i.test(doc.name))) continue
    if (requestFor(question,pair)) matches.push(pair)
  }
  if (matches.length===1) {
    const pair=matches[0]
    if (pair.some(doc=>documents.filter(other=>other?.name===doc.name).length!==1||skipped.some(other=>other?.name===doc.name))) {
      return incompleteDiff('对比文件存在同名或未读取的版本，请明确区分两份文件。')
    }
    return materialDiff(question,pair) ?? incompleteDiff('指定文本不可读或超过本轮读取限制，请重新选择。')
  }
  if (matches.length>1) return incompleteDiff('存在多组同名文件，无法确认对比对象，请明确两份文件。')
  // Explicit, fully quoted filenames not present in the turn are not a cue to
  // open external files or infer their contents. Compound requests still fall through.
  const named = /^(?:逐行|按行)?(?:对比|比较|对照|列出|找出|指出)(?:一下)?\s*[《「“"]([^》」”"]+\.(?:txt|md))[》」”"]\s*(?:和|与|跟|、|，|,)\s*[《「“"]([^》」”"]+\.(?:txt|md))[》」”"]\s*(?:之间)?(?:的)?(?:差异|变化|区别|改动|不同)?[。？！?!]*$/i.exec(normalized)
  return named ? incompleteDiff('未能在本轮已授权可读文本中唯一找到指定的两份文件，请重新选择或上传。') : null
}
