import { tokenParts, type InputToken } from "./input-tokens";

// 纯文本供其它应用使用。HTML 只标记完整选中的标签，截断的名称仍是普通文本。
export function tokenClipboardHtml(text: string, tokens: InputToken[], start = 0, end = text.length) {
  const selected = tokens.filter(token => token.start >= start && token.end <= end);
  if (!selected.length) return null;
  const root = document.createElement("span");
  root.style.whiteSpace = "pre-wrap";
  const value = text.slice(start, end);
  for (const part of tokenParts(value, selected.map(t => ({ ...t, start: t.start - start, end: t.end - start })))) {
    if (part.type === "text") {
      root.append(part.text);
      continue;
    }
    const { token } = part;
    const label = document.createElement("span");
    label.dataset.bluecloudToken = token.kind;
    label.dataset.start = String(token.start);
    label.dataset.icon = token.icon;
    label.dataset.color = token.color;
    label.style.color = token.color;
    label.textContent = token.name;
    root.append(label);
  }
  return root.outerHTML;
}

export async function copyMessage(text: string, tokens?: InputToken[]) {
  const safeTokens = tokens ?? [];
  const native = (window as Window & { desktopMessageClipboard?: {write(value:{text:string;tokens:InputToken[]}):Promise<boolean>} }).desktopMessageClipboard;
  if(location.protocol==='bluecloud:'&&location.host==='app'&&native){
    if(!await native.write({text,tokens:safeTokens}))throw new Error('Clipboard failed');
    return;
  }
  const html = safeTokens.length && tokenClipboardHtml(text, safeTokens);
  if (html && navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
    try {
      await navigator.clipboard.write([new ClipboardItem({
        "text/plain": new Blob([text], { type: "text/plain" }),
        "text/html": new Blob([html], { type: "text/html" }),
      })]);
      return;
    } catch {
      // 部分浏览器只允许写纯文本。
    }
  }
  await navigator.clipboard.writeText(text);
}

export function readClipboardTokens(html: string, text: string, nextId: () => string): InputToken[] {
  if (!html.includes("data-bluecloud-token")) return [];
  // 只从惰性模板读取元数据。外部 HTML 和任意 URL 均不渲染。
  const template = document.createElement("template");
  template.innerHTML = html;
  const tokens: InputToken[] = [];
  let cursor = 0;
  for (const label of template.content.querySelectorAll<HTMLElement>("[data-bluecloud-token]")) {
    const { bluecloudToken: kind, icon, color } = label.dataset;
    const start = Number(label.dataset.start);
    const name = label.textContent ?? "";
    if (kind !== "skill" && kind !== "expert" && kind !== "connector") continue;
    if (!icon || !/^\/assets\/(?:palette-(?:doc|cap)-0[1-8]|connector-logo-[a-z0-9-]+)\.svg$/.test(icon)) continue;
    if (!color || !/^#[a-f0-9]{6}$/i.test(color)) continue;
    if (!Number.isSafeInteger(start) || start < cursor || !name || !text.startsWith(name, start)) continue;
    cursor = start + name.length;
    tokens.push({ id: nextId(), kind, icon, color, name, start, end: cursor });
  }
  return tokens;
}
