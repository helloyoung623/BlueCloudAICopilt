import { createElement, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Copy, Download } from "lucide-react";
import { useLocale } from "../i18n";
import { markdownToHtml, markdownInlineToHtml, hasInlineMarkdown, hasMarkdownBlockStructure, hasMarkdownStructure, mapFencedCode, mapInlineCode } from "./markdown-to-html.ts";
import { SmallTip } from "./task-artifacts";
import { copyMessage } from "../chat/token-clipboard";
import { toast } from "../toast";
import { htmlHeadingStyle } from "./html-heading-style";

/** 表格/代码块头部的复制按钮：点击写剪贴板并切勾（与回复区复制同一张 success 图），1.5s 后复位；失败立即收回。 */
function RichCopyButton({ text, label }: { text: string; label: string }) {
  const { t } = useLocale();
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const onClick = () => {
    void copyMessage(text).then(() => {
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1500);
    }).catch(() => {setCopied(false);toast.error(t("复制失败"));});
  };
  return (
    <SmallTip label={copied ? t("已复制") : label} side="top">
      <button type="button" className="acrt-icon-btn" aria-label={copied ? t("已复制") : label} onClick={onClick}>
        {copied
          ? <img src="/assets/msg-copy-success.svg" alt="" className="acrt-copy-check size-[16px]" />
          : <Copy size={16} />}
      </button>
    </SmallTip>
  );
}

/**
 * AI 回答富文本（Figma 2759:15863「HTML」标签样式字典）。
 *
 * 安全边界：HTML 来自不可信文本，一律经 DOMParser + 白名单递归映射为 React 元素，
 * 绝不使用 dangerouslySetInnerHTML；文本节点由 React 自行转义。
 */

type TokenType = "comment" | "keyword" | "fn" | "var" | "string" | "number";

const ALLOWED_INLINE = new Set(["strong", "b", "em", "i", "del", "s", "code", "a", "br"]);

// 非内容标签：连同文本子节点一并丢弃。既不执行，也不把源码暴露成可见文本
// （否则示例里的 <script>探针会变成图片下方一行 "window.__ACRT_XSS__ = 1"）。
const DROP_ENTIRELY = new Set([
  "script", "style", "iframe", "object", "embed", "noscript", "template",
  "svg", "canvas", "form", "input", "textarea", "select", "button", "video", "audio",
]);

const KEYWORDS = new Set([
  "const", "let", "var", "function", "return", "if", "else", "for", "while",
  "class", "new", "import", "from", "export", "def", "async", "await",
  "null", "true", "false", "this",
]);

const LANG_LABEL: Record<string, string> = {
  js: "JavaScript", javascript: "JavaScript", ts: "TypeScript", typescript: "TypeScript",
  py: "Python", python: "Python", java: "Java", go: "Go", css: "CSS", html: "HTML",
  json: "JSON", bash: "Bash", shell: "Bash", sql: "SQL",
};

function safeHref(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const value = raw.trim();
  if (value.startsWith("#")) return value;
  try {
    const url = new URL(value, typeof window === "undefined" ? "http://localhost/" : window.location.href);
    if (["http:", "https:", "mailto:"].includes(url.protocol)) return url.href;
  } catch {
    /* invalid URL */
  }
  return undefined;
}

function safeImageSrc(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const value = raw.trim();
  if (value.startsWith("/") && !value.startsWith("//")) return value;
  if (/^https?:\/\//i.test(value)) return value;
  if (/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(value)) return value;
  return undefined;
}

function positiveInt(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

function childrenOf(node: Element, prefix: string, t: (text: string) => string): ReactNode[] {
  return parseNodes(Array.from(node.childNodes), prefix, t);
}

function parseNodes(nodes: Node[], prefix: string, t: (text: string) => string): ReactNode[] {
  const out: ReactNode[] = [];
  nodes.forEach((node, i) => {
    const key = `${prefix}-${i}`;
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent ?? "";
      if (text) out.push(text);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (DROP_ENTIRELY.has(tag)) return;
    const kids = childrenOf(el, key, t);
    switch (tag) {
      case "h1": case "h2": case "h3": case "h4": case "h5": case "h6":
        out.push(createElement(tag, { key }, kids));
        break;
      case "p":
        out.push(<p key={key}>{kids}</p>);
        break;
      case "strong": case "b":
        out.push(<strong key={key}>{kids}</strong>);
        break;
      case "em": case "i":
        out.push(<em key={key}>{kids}</em>);
        break;
      case "del": case "s":
        out.push(<del key={key}>{kids}</del>);
        break;
      case "br":
        out.push(<br key={key} />);
        break;
      case "ol": case "ul":
        out.push(createElement(tag, { key, className: tag === "ol" ? "acrt-ol" : "acrt-ul", ...(tag === "ol" ? { start: positiveInt(el.getAttribute("start")), style: { "--acrt-list-start": (positiveInt(el.getAttribute("start")) ?? 1) - 1 } } : {}) }, kids));
        break;
      case "li": {
        const task = el.getAttribute("data-task");
        out.push(<li key={key} data-task={task === "done" || task === "pending" ? task : undefined}>{kids}</li>);
        break;
      }
      case "hr":
        out.push(<hr key={key} />);
        break;
      case "blockquote":
        out.push(<blockquote key={key}>{kids}</blockquote>);
        break;
      case "table": {
        const sections = Array.from(el.children).filter(c => ["thead", "tbody", "tfoot"].includes(c.tagName.toLowerCase()));
        const rowsOf = (section: Element): HTMLTableCellElement[][] =>
          Array.from(section.children)
            .filter(row => row.tagName.toLowerCase() === "tr")
            .map(row => Array.from(row.children).filter(c => ["th", "td"].includes(c.tagName.toLowerCase())) as HTMLTableCellElement[]);
        const bodyRows = sections.filter(s => s.tagName.toLowerCase() !== "thead").flatMap(rowsOf);
        const maxCols = Math.max(0, ...sections.flatMap(rowsOf).map(r => r.reduce((sum,cell)=>sum+cell.colSpan,0)));
        // 数字列自动右对齐；也支持在 th/td 上用 data-align="right" 显式指定
        const numericCols = new Set<number>();
        for (let c = 0; c < maxCols; c++) {
          const values = bodyRows.map(r => r[c]?.textContent?.trim() ?? "").filter(Boolean);
          if (values.length && values.every(v => /^[-+]?[\d,]+(\.\d+)?%?$/.test(v))) numericCols.add(c);
        }
        const decorate = (cell: HTMLTableCellElement, cellKey: string, ci: number) => (
          <CellTag key={cellKey} tag={cell.tagName.toLowerCase() === "th" ? "th" : "td"}
            align={cell.getAttribute("data-align") === "right" || numericCols.has(ci) ? "right" : undefined}
            colSpan={positiveInt(cell.getAttribute("colspan"))}
            rowSpan={positiveInt(cell.getAttribute("rowspan"))}>
            {childrenOf(cell, cellKey, t)}
          </CellTag>
        );
        const built = sections.map((section, si) => {
          const sTag = section.tagName.toLowerCase() === "thead" ? "thead" : "tbody";
          const rows = Array.from(section.children).filter(c => c.tagName.toLowerCase() === "tr");
          return createElement(sTag, { key: `${key}-s${si}` },
            rows.map((row, ri) => (
              <tr key={`${key}-s${si}-r${ri}`}>
                {Array.from(row.children)
                  .filter(c => ["th", "td"].includes(c.tagName.toLowerCase()))
                  .map((cell, ci) => decorate(cell as HTMLTableCellElement, `${key}-s${si}-r${ri}-c${ci}`, ci))}
              </tr>
            ))
          );
        });
        // 表格复制用「行 \t 列」纯文本，表头也带上；与视觉表格内容一致、无 HTML 标签
        const tablePlain = sections.flatMap(section =>
          Array.from(section.children).filter(row => row.tagName.toLowerCase() === "tr").map(row =>
            Array.from(row.children).filter(c => ["th", "td"].includes(c.tagName.toLowerCase()))
              .map(c => c.textContent?.trim() ?? "").join("\t")
          )
        ).join("\n");
        out.push(
          <div className="acrt-table-block" key={key}>
            <div className="acrt-table-head">
              <span>{t("表格")}</span>
              <div className="acrt-table-tools">
                <RichCopyButton text={tablePlain} label={t("复制表格")} />
                <button type="button" className="acrt-icon-btn" aria-label={t("下载表格（示例样式）")} title={t("下载表格（示例样式）")}><Download size={16} /></button>
              </div>
            </div>
            <div className="acrt-table-wrap"><table className="acrt-table" style={{ minWidth: maxCols * 160 }}>{built}</table></div>
          </div>
        );
        break;
      }
      case "pre": {
        const codeEl = el.querySelector("code");
        const raw = codeEl?.textContent ?? el.textContent ?? "";
        const langRaw = codeEl?.getAttribute("class")?.match(/language-([\w+#-]+)/)?.[1] ?? "";
        out.push(<CodeBlock key={key} code={raw} lang={langRaw} t={t} />);
        break;
      }
      case "code": {
        // pre 里的 code 已由上面的分支处理
        out.push(<code key={key} className="acrt-inline-code">{kids}</code>);
        break;
      }
      case "a": {
        const href = safeHref(el.getAttribute("href"));
        out.push(href
          ? <a key={key} href={href} target="_blank" rel="noopener noreferrer">{kids}</a>
          : <span key={key}>{kids}</span>);
        break;
      }
      case "img": {
        const src = safeImageSrc(el.getAttribute("src"));
        if (!src) break;
        out.push(<img key={key} src={src} alt={el.getAttribute("alt") ?? ""}
          width={positiveInt(el.getAttribute("width"))} height={positiveInt(el.getAttribute("height"))} />);
        break;
      }
      default:
        // 不在白名单内的标签（含 script/style/iframe）一律不渲染标签本身，仅保留文本子节点
        out.push(...kids);
    }
  });
  return out;
}

function CellTag({ tag, align, colSpan, rowSpan, children }: {
  tag: "th" | "td"; align?: "right"; colSpan?: number; rowSpan?: number; children?: ReactNode;
}) {
  const cls = [align === "right" ? "acrt-td--num" : "", tag === "th" ? "" : "acrt-td"].filter(Boolean).join(" ");
  const style = colSpan && colSpan > 1 ? { minWidth: Math.min(1000,colSpan) * 160 } : undefined;
  if (tag === "th") return <th className={cls} style={style} colSpan={colSpan} rowSpan={rowSpan}>{children}</th>;
  return <td className={cls} style={style} colSpan={colSpan} rowSpan={rowSpan}>{children}</td>;
}

function highlight(code: string): ReactNode[] {
  const patterns: { type: TokenType; re: RegExp }[] = [
    { type: "comment", re: /\/\/[^\n]*|\/\*[\s\S]*?\*\//g },
    { type: "string", re: /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g },
    { type: "number", re: /\b\d+(?:\.\d+)?\b/g },
    { type: "keyword", re: /\b[A-Za-z_$][\w$]*\b/g },
    { type: "fn", re: /\b[A-Za-z_$][\w$]*(?=\s*\()/g },
    { type: "var", re: /\.[A-Za-z_$][\w$]*/g },
  ];
  const hits: { start: number; end: number; type: TokenType; text: string }[] = [];
  for (const { type, re } of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(code))) {
      const text = m[0];
      if (type === "keyword" && !KEYWORDS.has(text)) continue;
      const start = m.index;
      const end = start + text.length;
      if (hits.some(h => start < h.end && end > h.start)) continue;
      hits.push({ start, end, type, text });
    }
  }
  hits.sort((a, b) => a.start - b.start);
  const nodes: ReactNode[] = [];
  let cursor = 0;
  hits.forEach((hit, i) => {
    if (hit.start > cursor) nodes.push(code.slice(cursor, hit.start));
    nodes.push(<span className={`acrt-tok acrt-tok--${hit.type}`} key={i}>{hit.text}</span>);
    cursor = hit.end;
  });
  if (cursor < code.length) nodes.push(code.slice(cursor));
  return nodes;
}

function CodeBlock({ code, lang, t }: { code: string; lang: string; t: (text: string) => string }) {
  return (
    <div className="acrt-code">
      <div className="acrt-code-head">
        <span>{lang ? (LANG_LABEL[lang.toLowerCase()] ?? lang) : t("代码")}</span>
        <RichCopyButton text={code} label={t("复制代码")} />
      </div>
      <pre className="acrt-code-body"><code>{highlight(code)}</code></pre>
    </div>
  );
}

export function RichText({ html, animate }: { html: string; animate?: boolean }) {
  const { t } = useLocale();
  const nodes = useMemo(() => {
    const doc = new DOMParser().parseFromString(html, "text/html");
    return parseNodes(Array.from(doc.body.childNodes), "acrt", t);
  }, [html, t]);
  return <div className={`acrt${animate ? " acrt--animate" : ""}`}>{nodes}</div>;
}

/**
 * 把纯文本 AI 回复转成富文本 HTML，使所有回复正文都走同一套 Figma 2759:15863 标签样式。
 * 单换行 → <br>（保持行距一致），空行 → 段落分隔；内容全部转义，避免把正文里的 & < > " 当标签解析。
 */
export function plainTextToHtml(text: string): string {
  const escape = (s: string) => s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
  return text
    .split(/\n{2,}/)
    .map(para => para.split("\n").map(escape).join("<br>"))
    .filter(para => para.length > 0)
    .map(para => `<p>${para}</p>`)
    .join("");
}


/**
 * 模型有时已经把正文写成 HTML，但「要点」仍用纯文本的「- 」「1. 」开头
 * （形如 <p>- 备餐说明：…</p>）。这种不走 markdownToHtml，会原样显示成一段带「-」的文字，
 * 看起来像列表却没有列表样式。这里在 DOM 层把这些段落还原成 <ul>/<ol>：
 *  - 连续的同类段落合并成一个列表
 *  - 一个段落里用 <br> 分隔的多条要点，按 <br> 拆成多条
 *  - 段落里若含真正的块级元素（表格/代码/标题/嵌套列表）就不动，避免破坏原结构
 */
function dashedParagraphsToLists(html: string): string {
  if (!/[-*+]\s|\d+[.)]\s/.test(html)) return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const body = doc.body;
  const markerOf = (node: Element): "ul" | "ol" | null => {
    if (node.tagName !== "P" || node.querySelector("[data-acrt-literal]")) return null;
    if (node.querySelector("ul,ol,table,pre,blockquote,h1,h2,h3,h4,h5,h6")) return null;
    const text = (node.textContent ?? "").trimStart();
    if (/^[-*+]\s+/.test(text)) return "ul";
    if (/^\d+[.)]\s+/.test(text)) return "ol";
    return null;
  };
  // 一个 <p> 可能用 <br> 塞了多条要点：拆成若干份节点数组
  const splitItems = (node: Element, kind: "ul" | "ol"): Node[][] => {
    const items: Node[][] = [];
    let current: Node[] = [];
    Array.from(node.childNodes).forEach(child => {
      if (child.nodeName === "BR") { items.push(current); current = []; return; }
      current.push(child);
    });
    items.push(current);
    const re = kind === "ul" ? /^\s*[-*+]\s+/ : /^\s*\d+[.)]\s+/;
    return items
      .map(nodes => {
        const [first, ...rest] = nodes;
        if (first && first.nodeType === Node.TEXT_NODE) {
          const stripped = (first.textContent ?? "").replace(re, "");
          first.textContent = stripped;
        }
        return [first, ...rest].filter(Boolean) as Node[];
      })
      .filter(nodes => (nodes[0]?.textContent ?? "").trim() || nodes.length > 1);
  };

  let changed = false;
  Array.from(body.children).forEach(child => {
    if (!child.isConnected) return;
    const kind = markerOf(child);
    if (!kind) return;
    // 收集连续的同类要点段落
    const run: Element[] = [child];
    let next = child.nextElementSibling;
    while (next && markerOf(next) === kind) { run.push(next); next = next.nextElementSibling; }
    const list = doc.createElement(kind);
    run.forEach(node => {
      splitItems(node, kind).forEach(nodes => {
        const li = doc.createElement("li");
        nodes.forEach(n => li.appendChild(n));
        list.appendChild(li);
      });
    });
    run[0].replaceWith(list);
    run.slice(1).forEach(node => node.remove());
    changed = true;
  });
  return changed ? body.innerHTML : html;
}

function markdownInlineInHtml(html: string): string {
  if (!hasInlineMarkdown(html)) return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (!node.parentElement?.closest("a,code,pre,script,style,textarea,[data-acrt-literal]")
        && hasInlineMarkdown(node.data)) nodes.push(node);
  }
  if (!nodes.length) return html;
  for (const node of nodes) {
    const fragment = doc.createElement("template");
    fragment.innerHTML = markdownInlineToHtml(node.data);
    node.replaceWith(fragment.content);
  }
  return doc.body.innerHTML;
}

const HTML_TAG_RE = /<\/?(?:p|h[1-6]|ol|ul|li|strong|b|em|i|del|s|code|pre|blockquote|hr|table|thead|tbody|tfoot|tr|th|td|a|br|div|span)\b/i;
const ANSWER_FENCE_LANGS = new Set(["", "html", "htm", "markdown", "md"]);
const INLINE_HTML_TAGS = new Set(["A", "STRONG", "B", "EM", "I", "DEL", "S", "CODE", "BR"]);

/**
 * 剥掉模型误包在回答外面的 Markdown 代码围栏（```html / ``` 等）。
 *
 * 模型偶尔先写一句引导语再换行开 ```html 包住 <table>…… 旧逻辑只认「整串就是围栏」，
 * 这种「引导语 + 围栏」剥不掉：```html / ``` 被当正文显示，引导语变成裸文本节点，
 * 还会让表格容器成为 :first-child 丢掉上边距，文字与表格贴在一起。
 * 仅剥 html / htm / markdown / md / 空语言的围栏；js、json 等代码块保持原样。
 */
function stripAnswerFences(src: string): string {
  if (!src.includes("```")) return src;
  const lines = src.replace(/\r/g, "").split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    // 行内写法「格式：```html」也按开围栏处理（只认 html/htm，避免误伤正文里提到围栏的行）
    const inline = line.match(/^(.*?)```(html|htm)\s*$/i);
    const solo = line.match(/^\s*```([A-Za-z0-9#+-]*)\s*$/);
    const lang = (inline?.[2] ?? solo?.[1])?.toLowerCase();
    if (lang === undefined) { out.push(line); i += 1; continue; }
    if (!ANSWER_FENCE_LANGS.has(lang)) {
      out.push(line); i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) out.push(lines[i++]);
      if (i < lines.length) out.push(lines[i++]);
      continue;
    }
    const body: string[] = [];
    i += 1;
    while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { body.push(lines[i]); i += 1; }
    const closeLine = i < lines.length ? lines[i] : null;
    if (closeLine !== null) i += 1;
    // 空语言围栏只有内容确实像 HTML 回答才剥，普通 ``` 代码块留给 markdownToHtml 渲染成代码块
    if (lang === "" && !HTML_TAG_RE.test(body.join("\n"))) {
      out.push(line, ...body);
      if (closeLine !== null) out.push(closeLine);
      continue;
    }
    if (inline?.[1].trim()) out.push(inline[1].trimEnd());
    out.push(...body);
  }
  return out.join("\n").trim();
}

/**
 * 把 HTML 顶层的裸文本 / 行内片段收进 <p>。
 * 模型常把引导语写在标签外（「……：」换行直接跟 <table>），裸文本节点在 .acrt 里：
 *  - 不套 .acrt p 的段落样式与段距；
 *  - 文本节点不算元素，紧跟的表格容器成了 :first-child，被 .acrt>:first-child 清掉 margin-top，
 *    于是文字和表格紧贴。收进 <p> 后段落与表格各自按 16px 间距排布。
 */
function wrapLooseTextInParagraphs(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const body = doc.body;
  const nodes = Array.from(body.childNodes);
  const hasLooseText = (list: Node[]) => list.some(n => n.nodeType === 3 && (n.textContent ?? "").trim().length > 0);
  if (!hasLooseText(nodes)) return html;
  const frag = doc.createDocumentFragment();
  let run: Node[] = [];
  const flush = () => {
    if (!run.length) return;
    if (hasLooseText(run)) {
      const p = doc.createElement("p");
      run.forEach(n => { if (n.nodeType !== 3 || (n.textContent ?? "").trim()) p.appendChild(n); });
      frag.appendChild(p);
    } else {
      run.filter(n => n.nodeType !== 3 || (n.textContent ?? "").trim()).forEach(n => frag.appendChild(n));
    }
    run = [];
  };
  nodes.forEach(n => {
    if (n.nodeType === 1 && !INLINE_HTML_TAGS.has((n as Element).tagName)) {
      flush();
      frag.appendChild(n);
    } else {
      run.push(n);
    }
  });
  flush();
  body.replaceChildren(frag);
  return body.innerHTML;
}

/**
 * AI 正文归一化为白名单 HTML：
 *  - 模型按提示词输出了 HTML → 交给 RichText（它内部有 DOMParser 白名单过滤，script/style 会被丢掉）
 *  - 模型输出 markdown（小模型常见）→ 转成 <ol>/<ul>/<h3>/<pre> 等标签，保证 Figma 标签样式生效
 *  - 纯文本 → 走 plainTextToHtml
 * 回答外层误加的 ```html / ``` 围栏先剥掉；HTML 分支里顶层裸文本收进 <p>。
 */

// Legacy server replies may have wrapped each Markdown table row/fence in <p>.
// Recover only clearly structured runs of ordinary paragraphs, preserving safe
// inline markup and keeping existing HTML tables/code blocks untouched.
function normalizeWrappedMarkdown(html: string): string {
  if (!/\||```|~~~|&gt;|={2,}|-{3,}|(?:^|>)\s*(?:#|[-*+•]|\d+[.)、])|<br\b/im.test(html)) return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const serial = (node: Node): string | null => {
    if (node.nodeType === 3) return node.textContent ?? "";
    if (node.nodeType !== 1) return null;
    const el = node as Element;
    if (el.tagName === "BR") return "\n";
    const parts = Array.from(el.childNodes).map(serial);
    if (parts.some(p => p === null)) return null;
    const text = parts.join("");
    if (["STRONG","B"].includes(el.tagName)) return `**${text}**`;
    if (["EM","I"].includes(el.tagName)) return `*${text}*`;
    if (["DEL","S"].includes(el.tagName)) return `~~${text}~~`;
    if (el.tagName === "CODE" && !text.includes("\n")) {
      const ticks = "`".repeat(1 + Math.max(0,...Array.from(text.matchAll(/`+/g),m=>m[0].length)));
      return `${ticks}${text}${ticks}`;
    }
    if (el.tagName === "A") {
      const href = safeHref(el.getAttribute("href"));
      return href && /^https?:\/\//.test(href) ? `[${text}](${href})` : null;
    }
    return null;
  };
  const paragraph = (el: Element): string | null => {
    if (el.tagName !== "P" || el.hasAttributes()) return null;
    const pieces = Array.from(el.childNodes).map(serial);
    return pieces.some(p=>p===null) ? null : pieces.join("");
  };
  let changed = false;
  // A model may wrap the entire reply in div/section as well as plain p
  // elements. Never search inside tables, code or real HTML lists.
  const containers = [doc.body,...Array.from(doc.body.querySelectorAll("div,section,article"))
    .filter(el=>!el.closest("table,pre,code,ul,ol,blockquote,[data-acrt-literal]"))];
  for (const parent of containers) {
    const children = Array.from(parent.children);
    for (let i=0;i<children.length;) {
      const first=children[i];
      const start=paragraph(first);
      if(start===null){i++;continue;}
      const run: Element[]=[first]; const lines=[start];
      let j=i+1;
      while(j<children.length && run[run.length-1].nextSibling===children[j]){
        const text=paragraph(children[j]);
        if(text===null)break;
        lines.push(text);run.push(children[j++]);
      }
      // Ignore whitespace-only DOM text nodes between sibling paragraphs.
      while(j<children.length){
        const previous=run[run.length-1];let sibling=previous.nextSibling;
        while(sibling?.nodeType===3&&!sibling.textContent?.trim())sibling=sibling.nextSibling;
        if(sibling!==children[j])break;
        const text=paragraph(children[j]);if(text===null)break;
        lines.push(text);run.push(children[j++]);
      }
      // In a fenced code block paragraph separators represent line breaks,
      // not additional blank lines. Outside fences preserve paragraph gaps.
      let raw=lines[0],fence: {char:string;length:number}|null=null;
      const updateFence=(value:string)=>{
        for(const line of value.split("\n")){
          const mark=line.match(/^\s*(`{3,}|~{3,})([^\n]*)$/);
          if(!mark)continue;
          if(!fence)fence={char:mark[1][0],length:mark[1].length};
          else if(mark[1][0]===fence.char&&mark[1].length>=fence.length&&!mark[2].trim())fence=null;
        }
      };
      updateFence(raw);
      for(const text of lines.slice(1)){raw+=(fence||/^\s*={2,}\s*$/.test(text)?"\n":"\n\n")+text;updateFence(text);}
      if(hasMarkdownBlockStructure(raw)){
        const fragment=doc.createElement("template");
        fragment.innerHTML=markdownToHtml(raw); // escaped; rendered through whitelist
        first.replaceWith(fragment.content);
        run.slice(1).forEach(el=>el.remove());changed=true;
      }
      i=j;
    }
  }
  return changed?doc.body.innerHTML:html;
}

export function normalizeAiHtml(raw: string): string {
  const s = stripAnswerFences((raw ?? "").trim());
  if (!s) return "";
  // 出现白名单块级/行内标签就当作 HTML（不合法的属性会被 RichText 忽略）
  // Literal HTML inside explicit code fences is not a real reply tag.
  const outsideFences = mapFencedCode(s, () => "");
  if (HTML_TAG_RE.test(mapInlineCode(outsideFences, () => ""))) {
    const protectedCode = mapInlineCode(mapFencedCode(s, block => markdownToHtml(block)), markdownInlineToHtml);
    return markdownInlineInHtml(dashedParagraphsToLists(normalizeWrappedMarkdown(wrapLooseTextInParagraphs(protectedCode))));
  }
  if (hasMarkdownStructure(s)) return markdownToHtml(s);
  return markdownInlineInHtml(plainTextToHtml(s));
}

/**
 * HTML 里的可见文字长度（打字机目标）。
 * 只数文本节点的字符，不数标签；<br> 这类无文本标签不计入。
 */
export function visibleTextLength(html: string): number {
  if (!html) return 0;
  const doc = new DOMParser().parseFromString(html, "text/html");
  return (doc.body.textContent ?? "").length;
}

/**
 * 按「可见文字数」截断 HTML：保留已揭示部分的完整标签结构，让逐字打字期间仍是富文本样式
 * （列表圆点、加粗、标题等都正确），而不是把标签源码打到屏幕上。
 * maxChars<=0 返回空；达到上限后丢弃后续节点。
 */
export function truncateHtmlByVisibleText(html: string, maxChars: number): string {
  if (maxChars <= 0 || !html) return "";
  const doc = new DOMParser().parseFromString(html, "text/html");
  let remaining = maxChars;
  const walk = (node: Node): boolean => {
    if (node.nodeType === 3) { // TEXT_NODE
      const text = node.nodeValue ?? "";
      if (text.length <= remaining) { remaining -= text.length; return false; }
      node.nodeValue = text.slice(0, remaining);
      remaining = 0;
      return true;
    }
    if (node.nodeType === 1) { // ELEMENT_NODE
      for (const child of Array.from(node.childNodes)) {
        if (walk(child)) {
          while (child.nextSibling) node.removeChild(child.nextSibling);
          return true;
        }
      }
    }
    return false;
  };
  walk(doc.body);
  return doc.body.innerHTML;
}

export const RICH_TEXT_CSS = `
@keyframes acrtIn{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
.acrt{
  --acrt-body-size:14px;--acrt-body-lh:24px;--acrt-code-size:12px;--acrt-code-lh:20px;
  color:var(--bc-content-primary);
  font-family:var(--app-font-sans);
  font-size:var(--acrt-body-size);line-height:var(--acrt-body-lh);
  overflow-wrap:anywhere;
}
.acrt--animate{animation:acrtIn 180ms ease-out both}
${htmlHeadingStyle(".acrt")}
.acrt p{margin:16px 0 0}
.acrt strong,.acrt b{font-weight:600}
.acrt del,.acrt s{text-decoration:line-through;text-decoration-thickness:1px;color:inherit}
.acrt a{color:#1C61F1;text-decoration:underline;text-underline-offset:3px;cursor:pointer}
.acrt a:hover{color:#0E52D6}
.acrt hr{height:1px;border:0;background:#E6E6E6;margin:24px 0 0}
.acrt blockquote{border-left:3px solid #E6E6E6;padding:4px 24px;margin:16px 0 0}
.acrt ul,.acrt ol{list-style:none;margin:16px 0 0;padding-inline-start:16px;letter-spacing:.01em}
.acrt ul ul,.acrt ol ol,.acrt ul ol,.acrt ol ul{margin-top:8px}
.acrt li{position:relative;margin-top:8px}
.acrt li:first-child{margin-top:0}
.acrt li::before{position:absolute;left:-16px;width:16px;text-align:left;color:inherit}
.acrt .acrt-ul>li::before{content:"•"}
.acrt .acrt-ul>li[data-task="done"]::before{content:"☑"}
.acrt .acrt-ul>li[data-task="pending"]::before{content:"☐"}
.acrt .acrt-ol{counter-reset:acrt1 var(--acrt-list-start,0);padding-inline-start:2em}
.acrt .acrt-ol>li{counter-increment:acrt1}
.acrt .acrt-ol>li::before{content:counter(acrt1) ".";white-space:nowrap;left:auto;right:calc(100% + .2em);width:max-content}
.acrt .acrt-ol:has(>li:nth-child(100)){padding-inline-start:2.6em}
.acrt .acrt-ol .acrt-ol{counter-reset:acrt2 var(--acrt-list-start,0)}
.acrt .acrt-ol .acrt-ol>li{counter-increment:acrt2}
.acrt .acrt-ol .acrt-ol>li::before{content:counter(acrt2,lower-alpha) "."}
.acrt .acrt-ol .acrt-ol .acrt-ol{counter-reset:acrt3 var(--acrt-list-start,0)}
.acrt .acrt-ol .acrt-ol .acrt-ol>li{counter-increment:acrt3}
.acrt .acrt-ol .acrt-ol .acrt-ol>li::before{content:counter(acrt3,lower-roman) "."}
.acrt .acrt-ol .acrt-ol .acrt-ol .acrt-ol{counter-reset:acrt4 var(--acrt-list-start,0)}
.acrt .acrt-ol .acrt-ol .acrt-ol .acrt-ol>li{counter-increment:acrt4}
.acrt .acrt-ol .acrt-ol .acrt-ol .acrt-ol>li::before{content:counter(acrt4) "."}
.acrt .acrt-inline-code{
  font-family:var(--app-font-mono);
  font-size:var(--acrt-code-size);line-height:var(--acrt-code-lh);
  color:var(--bc-content-secondary);background:var(--bc-bg-gray-default);border-radius:4px;margin-inline:4px;padding-inline:4px;
}
.acrt img{display:block;max-width:100%;height:auto;border-radius:8px;border:1px solid #E6E6E6;margin-top:16px}
/* 复制按钮里的勾图标：覆盖正文图片样式，保证在 24px 按钮内垂直居中、无边框圆角 */
.acrt .acrt-icon-btn img.acrt-copy-check{margin:0;border:0;border-radius:0;width:16px;height:16px;max-width:none}
.acrt-code{border-radius:8px;margin:16px 0 0;overflow:hidden;border:1px solid #F2F2F2}
.acrt-code-head{display:flex;align-items:center;justify-content:space-between;background:var(--bc-bg-gray-default);padding:8px 12px;color:var(--bc-content-primary);font-size:14px;line-height:22px;font-weight:var(--font-weight-medium);letter-spacing:.001em}
.acrt-code-body{display:block;margin:0;padding:12px 16px;background:#fff;overflow-x:auto;white-space:pre;word-break:normal;tab-size:2;font-family:var(--app-font-mono);font-size:var(--acrt-code-size);line-height:var(--acrt-code-lh)}
.acrt-tok--comment{color:var(--bc-content-tertiary)}
.acrt-tok--keyword{color:#8B5CF6}
.acrt-tok--fn{color:#13C2C2}
.acrt-tok--var{color:#F5222D}
.acrt-tok--string{color:#22C55E}
.acrt-tok--number{color:#F97316}
.acrt-table-block{margin:16px 0 0;border-radius:8px;overflow:hidden;border:1px solid #F2F2F2}
.acrt-table-head{display:flex;align-items:center;justify-content:space-between;background:var(--bc-bg-gray-default);border-bottom:1px solid #F2F2F2;padding:8px 12px;font-size:14px;line-height:22px;font-weight:var(--font-weight-medium)}
.acrt-table-tools{display:flex;align-items:center;gap:8px}
.acrt-icon-btn{width:24px;height:24px;display:inline-flex;align-items:center;justify-content:center;border-radius:4px;opacity:.6;cursor:pointer;transition:background .15s,opacity .15s}
.acrt-icon-btn:hover{background:var(--bc-bg-gray-hover);opacity:1}
.acrt-table-wrap{overflow-x:auto;max-width:100%}
.acrt-table{border-collapse:collapse;width:100%}
.acrt-table th{background:#fff;padding:8px 12px;font-size:14px;line-height:22px;font-weight:var(--font-weight-medium);text-align:left}
.acrt-table td{padding:8px 12px;border-top:1px solid #F2F2F2;text-align:left}
/* 列间竖线：Figma 2898:10282 每个单元格左右各 1px #F2F2F2；最后一列去掉，避免与外框双重描边 */
.acrt-table th,.acrt-table td{min-width:160px;box-sizing:border-box;border-right:1px solid #F2F2F2}
.acrt-table th:last-child,.acrt-table td:last-child{border-right:0}
.acrt-table .acrt-td--num{text-align:right}
@container chat-layout (width >= 560px){
  .acrt{--acrt-body-size:16px;--acrt-body-lh:26px;--acrt-code-size:14px}
  /* 标题字号全断点统一按 Figma 2759:15863，宽屏不再额外放大 h1 */
  .acrt-table-head,.acrt-table th{font-size:16px;line-height:24px}
}
@media (prefers-reduced-motion:reduce){.acrt--animate{animation:none}}
`;
