import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { AnswerQuote } from "./answer-quotes.mjs";
import { useLocale } from "../i18n";
import { requestInputFocus } from "./input-focus";
import { toast } from "../toast";
import { copyMessage } from "./token-clipboard";

type SelectionSnapshot = Omit<AnswerQuote, "id"> & { x: number; top: number; bottom: number };

export function AnswerSelectionMenu({ scope, onQuote }: { scope: string; onQuote?: (quote: Omit<AnswerQuote, "id">) => void }) {
  const { t } = useLocale();
  const ref = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<SelectionSnapshot | null>(null);
  const [position, setPosition] = useState({ left: 0, top: 0, ready: false });
  useEffect(() => {
    let pending = 0;
    let dragging = false;
    const clear = () => { cancelAnimationFrame(pending); setSelected(null); };
    const inspect = () => {
      if (dragging) return;
      const sel = document.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) { clear(); return; }
      const range = sel.getRangeAt(0);
      const element = (node: Node) => node.nodeType === 1 ? node as Element : node.parentElement;
      const a = element(range.startContainer)?.closest<HTMLElement>("[data-answer-quote-source] .acrt");
      const b = element(range.endContainer)?.closest<HTMLElement>("[data-answer-quote-source] .acrt");
      const source = a?.closest<HTMLElement>("[data-answer-quote-source]");
      if (!a || a !== b || !source || source.dataset.answerQuoteScope !== scope || !source.dataset.answerQuoteSource) { clear(); return; }
      const text = sel.toString();
      if (!text.trim() || range.cloneContents().querySelector("button")) { clear(); return; }
      const box = range.getBoundingClientRect();
      if (!box.width && !box.height || box.bottom < 0 || box.top > innerHeight) { clear(); return; }
      setSelected({ text, sourceMessageId: source.dataset.answerQuoteSource, x: box.left + box.width / 2, top: box.top, bottom: box.bottom });
    };
    const schedule = () => { cancelAnimationFrame(pending); pending = requestAnimationFrame(inspect); };
    const down = (event: PointerEvent) => {
      if (ref.current?.contains(event.target as Node)) return;
      dragging = true; clear();
    };
    const up = () => { dragging = false; schedule(); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") clear(); };
    const scroll = () => { if (!dragging) clear(); };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", up, true);
    document.addEventListener("selectionchange", schedule);
    document.addEventListener("keydown", key);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", clear);
    return () => {
      cancelAnimationFrame(pending);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", up, true);
      document.removeEventListener("selectionchange", schedule);
      document.removeEventListener("keydown", key);
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", clear);
    };
  }, [scope]);
  useLayoutEffect(() => {
    if (!selected || !ref.current) return;
    const width = ref.current.offsetWidth, height = ref.current.offsetHeight;
    setPosition({
      left: Math.max(8, Math.min(innerWidth - width - 8, selected.x - width / 2)),
      top: selected.top >= height + 16 ? selected.top - height - 8 : Math.min(innerHeight - height - 8, selected.bottom + 8),
      ready: true,
    });
  }, [selected]);
  if (!selected) return null;
  const dismiss = () => { document.getSelection()?.removeAllRanges(); setSelected(null); };
  const copy = async () => {
    try { await copyMessage(selected.text); toast.success(t("已复制")); dismiss(); }
    catch { toast.error(t("复制失败")); }
  };
  const buttonClass = "flex h-[28px] cursor-pointer items-center gap-[var(--bc-space-8)] whitespace-nowrap rounded-[var(--bc-radius-4)] px-[var(--bc-space-4)] text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)]";
  return createPortal(<div ref={ref} data-answer-selection-menu role="toolbar" className="fixed z-[400] flex items-center gap-[var(--bc-space-16)] rounded-[var(--bc-radius-8)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] px-[var(--bc-space-12)] py-[var(--bc-space-8)] shadow-[0_0_12px_rgba(24,24,24,0.08)]"
    style={{ left: position.left, top: position.top, visibility: position.ready ? "visible" : "hidden" }} onPointerDown={event => event.preventDefault()} onMouseDown={event => event.preventDefault()}>
    {onQuote && <button className={buttonClass} type="button" onClick={() => { onQuote({ text: selected.text, sourceMessageId: selected.sourceMessageId }); dismiss(); requestInputFocus(); }}>
      <img src="/assets/answer-quote-add.svg" alt="" className="size-[16px]" />{t("添加到对话")}
    </button>}
    <button className={buttonClass} type="button" onClick={() => void copy()}>
      <img src="/assets/answer-quote-copy.svg" alt="" className="size-[16px]" />{t("复制")}
    </button>
  </div>, document.body);
}
