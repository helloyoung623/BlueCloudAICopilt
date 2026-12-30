import { markdownToHtml, hasMarkdownStructure, mapFencedCode, mapInlineCode } from "../src/app/components/markdown-to-html.mjs"
// run.end 的 text 给正文渲染（HTML），plainText 给复制按钮，避免把标签复制出去。
export function htmlToPlain(html) {
  return String(html ?? '')
    .replace(/<\/(p|h[1-6]|li|tr|blockquote|pre|div)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'").replace(/&amp;/gi, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * 模型偶尔不按【输出格式】走，直接吐 markdown / 纯文本。
 * 前端按 HTML 渲染，换行会全丢、列表挤成一坨，所以这里兜底转换。
 * 正文本来就是 HTML 时原样返回（不破坏流式回放）。
 */
export function plainToHtml(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return ''
  // A fenced code example can contain literal HTML. Only HTML outside a fence
  // selects the preformatted HTML path. Mixed HTML is normalized in the renderer.
  const outsideFences = mapFencedCode(raw, (block,lang) => /^(?:html|htm|markdown|md|)$/.test(lang) && /<(?:table|p|h[1-6]|ul|ol|blockquote)\b/i.test(block) ? block : '')
  if (/<(p|h[1-6]|ul|ol|li|div|br|table|strong|em|span|a)\b/i.test(mapInlineCode(outsideFences,()=> ""))) return raw
  if (hasMarkdownStructure(raw)) return markdownToHtml(raw)
  const escape = (value) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const blocks = []
  let list = null
  for (const line of raw.split(/\r?\n/).map(item => item.trim()).filter(Boolean)) {
    const bullet = /^(?:[-*•]|\d+[.、)])\s+(.*)$/.exec(line)
    if (bullet) {
      if (!list) { list = []; blocks.push(list) }
      list.push(`<li>${escape(bullet[1]).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')}</li>`)
      continue
    }
    list = null
    const heading = /^#{1,6}\s+(.*)$/.exec(line)
    const body = escape(heading ? heading[1] : line).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    blocks.push(heading ? `<p><strong>${body}</strong></p>` : `<p>${body}</p>`)
  }
  return blocks.map(block => (Array.isArray(block) ? `<ul>${block.join('')}</ul>` : block)).join('')
}

/**
 * 整段正文就是执行意图 JSON 时（模型输出了计划却没真的发起 tool_calls），把它剥成空串，
 * 交给上层兜底，绝不能把 JSON 当回答渲染给用户。
 * 只在「整段就是一个 JSON 对象」时动手：正文里夹着用户要的 JSON 示例（代码块）不会被误删。
 */
export function stripPlanJson(rawText) {
  const raw = String(rawText ?? '').trim()
  const body = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  // 计划 JSON 的特征：同时出现 title 与 summary / intent_collection。
  // 模型偶尔会把它包在 ``` 或 <p> 里，甚至带中文引号导致 JSON.parse 失败，
  // 所以不能只靠「能不能 parse」，还要看特征。
  const looksLikePlan = (text) => /"title"\s*:/.test(text) && /"summary"\s*:/.test(text)
  if (body.startsWith('{') && looksLikePlan(body)) return ''
  const plain = htmlToPlain(raw)
  if (looksLikePlan(plain)) {
    const leftover = plain
      .replace(/```[a-z]*/gi, '')
      .replace(/\{[\s\S]*\}/g, '')
      .replace(/[\s，。；、:：]/g, '')
    // 去掉这段 JSON 后几乎没剩下正文 → 整段都不是给人看的
    if (leftover.length < 8) return ''
  }
  return raw
}
