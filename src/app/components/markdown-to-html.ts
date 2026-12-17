// Markdown → 白名单 HTML 的纯函数。从 rich-text.tsx 抽出，Node 单测可直接导入。
// 目的只有一个：让「要点」真正渲染成 <ol>/<ul>/<li>，而不是纯文本里的「1. 2. 3.」「- 」。

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** 行内 markdown：粗体 / 删除线 / 行内代码 / 安全链接。全部先转义，再只放开白名单标签。 */
function mdInline(raw: string): string {
  let s = esc(raw);
  s = s.replace(/`([^`]+)`/g, (_m, code: string) => `<code>${code}</code>`);
  s = s.replace(/\*\*([^*]+)\*\*/g, (_m, t: string) => `<strong>${t}</strong>`);
  s = s.replace(/~~([^~]+)~~/g, (_m, t: string) => `<del>${t}</del>`);
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_m, t: string, href: string) => `<a href="${href}">${t}</a>`);
  return s;
}

export function markdownToHtml(src: string): string {
  const lines = src.replace(/\r/g, "").split("\n");
  const out: string[] = [];
  let i = 0;
  // 分隔行可以有多列（| --- | --- | --- |）：原字符类漏了 |，多列表格分隔行匹配不上，
  // 整张表会退化成一段带 | 的纯文本。
  const isSep = (line: string) => /^\s*\|?[\s|:-]*-{3,}[\s|:-]*\|?\s*$/.test(line);
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }
    // 代码块
    if (/^\s*```/.test(line)) {
      const lang = line.trim().replace(/^```/, "").trim();
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i])) { code.push(lines[i]); i += 1; }
      if (i < lines.length) i += 1;
      const cls = lang ? ` class="language-${esc(lang.replace(/[^\w+#-]/g, ""))}"` : "";
      out.push(`<pre><code${cls}>${esc(code.join("\n"))}</code></pre>`);
      continue;
    }
    // 标题
    const heading = line.match(/^\s*(#{1,6})\s+(.+)$/);
    if (heading) {
      // 普通回答的小节标题从 h3 起；markdown 的 #/## 不映射成 h1/h2，避免大号标题突兀
      const level = Math.min(6, heading[1].length + 2);
      out.push(`<h${level}>${mdInline(heading[2].trim())}</h${level}>`);
      i += 1; continue;
    }
    // 表格（表头行 + 分隔行 + 数据行）
    if (line.includes("|") && i + 1 < lines.length && isSep(lines[i + 1])) {
      const cells = (l: string) => l.trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim());
      const head = cells(line);
      i += 2;
      const body: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) { body.push(cells(lines[i])); i += 1; }
      out.push(`<table><thead><tr>${head.map(c => `<th>${mdInline(c)}</th>`).join("")}</tr></thead><tbody>${body.map(r => `<tr>${r.map(c => `<td>${mdInline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
      continue;
    }
    // 有序 / 无序列表
    const ol = /^\s*\d+[.)]\s+/.test(line);
    const ul = /^\s*[-*+]\s+/.test(line);
    if (ol || ul) {
      const re = ol ? /^\s*\d+[.)]\s+(.+)$/ : /^\s*[-*+]\s+(.+)$/;
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i].match(re);
        if (!m) break;
        items.push(`<li>${mdInline(m[1])}</li>`);
        i += 1;
      }
      out.push(`<${ol ? "ol" : "ul"}>${items.join("")}</${ol ? "ol" : "ul"}>`);
      continue;
    }
    // 引用
    if (/^\s*>\s?/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) { quote.push(mdInline(lines[i].replace(/^\s*>\s?/, ""))); i += 1; }
      out.push(`<blockquote>${quote.map(q => `<p>${q}</p>`).join("")}</blockquote>`);
      continue;
    }
    // 分隔线
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { out.push("<hr>"); i += 1; continue; }
    // 普通段落：连续非空行合并，单换行 → <br>
    // 必须在「- 」「1. 」这类带正文的列表行处断开，让主循环把它们交给上面的列表分支。
    // 之前这里误把整条正则锚到行尾（...)$），只有整行恰好是标记才停，
    // 带内容的列表行全被吞进 <p>，正文里只剩文本「- 」「1.」，没有列表样式。
    const para: string[] = [];
    while (i < lines.length && lines[i].trim()
      && !/^\s*(?:#{1,6}\s|```|\d+[.)]\s|[-*+]\s|>\s?)/.test(lines[i])
      && !/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(lines[i])) {
      para.push(mdInline(lines[i])); i += 1;
    }
    if (para.length) out.push(`<p>${para.join("<br>")}</p>`);
  }
  return out.join("");
}
