/**
 * AI 划重点渐变胶囊。图形为 Figma 7291:71614 的原始矢量（13.8323 × 10），
 * 不使用斜体字体模拟，避免渐变文字裁切。
 * 文件搜索遵循 7291:71599：摘要可换行、只有首行缩进；邮件 6138:18879 使用单行摘要。
 */
export function AiHighlight({ text, file = false }: { text: string; file?: boolean }) {
  return (
    <span className={`ac-hl${file ? " ac-hl--file" : ""}`}>
      <img className="ac-hl-icon" src="/assets/card-ai-highlight.svg" alt="" aria-hidden />
      <span className="ac-hl-text">{text}</span>
    </span>
  );
}

export const AI_HIGHLIGHT_CSS = `
.ac-hl{display:inline-flex;align-items:center;gap:var(--bc-space-s1);align-self:flex-start;max-width:100%;height:24px;padding:var(--bc-space-none) var(--bc-space-s1);border-radius:var(--bc-radius-r2);background:linear-gradient(90deg,#F2F6FF 0%,#EDFFFF 17.482%,#FFF 100%)}
.ac-hl-icon{display:block;flex-shrink:0;margin:var(--bc-space-none);border:0;border-radius:var(--bc-radius-none);max-width:none}
.ac-hl-text{font-size:var(--bc-font-size-default-s1);line-height:var(--bc-line-height-default-h1);font-weight:400;color:var(--bc-content-primary);letter-spacing:.001em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ac-hl--file{display:block;position:relative;width:max-content;height:auto;min-height:24px;padding:2px var(--bc-space-s1)}
.ac-hl--file .ac-hl-icon{position:absolute;left:4px;top:7px}
.ac-hl--file .ac-hl-text{display:block;font-size:var(--bc-font-size-default-s1);line-height:var(--bc-line-height-default-h1);color:var(--bc-content-primary);letter-spacing:.001em;white-space:normal;overflow-wrap:anywhere;text-indent:16px;overflow:visible;text-overflow:clip}
`;
