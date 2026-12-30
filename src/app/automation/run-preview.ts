// 运行记录正文的取值口径：存的是这次执行「AI 产出的结果」，不是任务指令本身。
//
// 结果正文可能是 HTML、Markdown 或纯文本。记录只保留五行纯文本摘要：
// 去掉标题井号与加粗星号、列表符号统一成「·」、断行压成空格。
// 正文本身仍完整留在会话消息里（点图钉跳过去看的就是原文）。
//
// 纯函数模块，不依赖 React / 别的自动化模块，Node 单测可直接导入。

export function runResultPreview(text: string | undefined): string {
  if (!text) return "";
  // Never insert model HTML into the DOM. Strip markup before decoding
  // entities, and preserve a word boundary between paragraph/list/cell runs.
  const plain = text
    .replace(/<(script|style|iframe|object|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<!--[^]*?-->/g, "")
    .replace(/<li(?:\s[^>]*)?>/gi, " · ")
    .replace(/<\/?(?:p|div|h[1-6]|blockquote|pre|br|hr|ul|ol|li|table|tr|td|th|thead|tbody|tfoot)\b[^>]*>/gi, " ")
    .replace(/<\/?[A-Za-z][\w:-]*(?:[^>"']|"[^"]*"|'[^']*')*>/g, "")
    .replace(/&(?:nbsp|lt|gt|quot|apos|amp|#39|#x[0-9a-f]+|#\d+);/gi, entity => {
      const named:Record<string,string> = {nbsp:" ",lt:"<",gt:">",quot:'"',apos:"'",amp:"&","#39":"'"};
      const key=entity.slice(1,-1).toLowerCase();
      if(Object.prototype.hasOwnProperty.call(named,key))return named[key];
      const n=key.startsWith("#x")?Number.parseInt(key.slice(2),16):Number.parseInt(key.slice(1),10);
      return Number.isInteger(n)&&n>0&&n<=0x10ffff&&!(n>=0xd800&&n<=0xdfff)?String.fromCodePoint(n):entity;
    });
  return plain
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/^\s*[-*]\s+/gm, "· ")
    .replace(/`{1,3}/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Match the actual elapsed time of a manually executed automation. */
export function runDurationText(ms: number): string {
  const seconds=Math.max(1,Math.round(ms/1000));
  const minutes=Math.floor(seconds/60);
  return minutes ? `${minutes}m${String(seconds%60).padStart(2,"0")}s` : `${seconds}s`;
}
