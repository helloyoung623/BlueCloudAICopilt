import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { visibleQuoteCount, type AnswerQuote } from "./answer-quotes.mjs";
import { OperationMenu } from "../components/operation-menu";
import { useLocale } from "../i18n";

function QuoteCard({ quote, onRemove }: { quote: AnswerQuote; onRemove?: (id: string) => void }) {
  const { t } = useLocale();
  return <div data-answer-quote-card={quote.id} className="group/quote flex h-[30px] min-w-0 shrink-0 flex-1 items-center gap-[var(--bc-space-s1)] rounded-[var(--bc-radius-r3)] bg-[var(--bc-bg-gray-default)] px-[var(--bc-space-s2)] py-[var(--bc-space-s1)] hover:bg-[var(--bc-bg-gray-hover)] focus-within:bg-[var(--bc-bg-gray-hover)]">
    <img src="/assets/answer-quote.svg" className="size-[16px] shrink-0" alt="" />
    <span title={quote.text} className="min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-secondary)]">{quote.text}</span>
    {onRemove && <button type="button" aria-label={t("删除引用")} onClick={() => onRemove(quote.id)} className="size-[16px] w-0 -ml-[var(--bc-space-s1)] group-hover/quote:ml-[var(--bc-space-none)] group-focus-within/quote:ml-[var(--bc-space-none)] overflow-hidden opacity-0 shrink-0 cursor-pointer group-hover/quote:w-[16px] group-hover/quote:opacity-100 group-focus-within/quote:w-[16px] group-focus-within/quote:opacity-100 focus-visible:w-[16px] focus-visible:opacity-100">
      <img src="/assets/answer-quote-close.svg" className="size-[16px]" alt="" />
    </button>}
  </div>;
}

export function AnswerQuoteTray({ quotes, onRemove }: { quotes: AnswerQuote[]; onRemove?: (id: string) => void }) {
  const { t } = useLocale();
  const tray = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [width, setWidth] = useState(0);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (!tray.current) return;
    const measure = () => setWidth(tray.current?.clientWidth ?? 0);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(tray.current);
    return () => ro.disconnect();
  }, [quotes.length > 0]);
  const count = visibleQuoteCount(quotes.length, width);
  const hidden = quotes.slice(count);
  const clear = () => { clearTimeout(timer.current); };
  const show = () => { clear(); setOpen(true); };
  const hideSoon = () => { clear(); timer.current = setTimeout(() => setOpen(false), 150); };
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!hidden.length) setOpen(false);
  }, [hidden.length]);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      const node = event.target as Node;
      if (!trigger.current?.contains(node) && !panel.current?.contains(node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", dismiss, true); document.removeEventListener("keydown", escape); };
  }, [open]);
  if (!quotes.length) return null;
  return <div data-answer-quote-tray ref={tray} className="relative mb-[var(--bc-space-s2)] flex w-full min-w-0 items-center gap-[var(--bc-space-s2)]">
    {quotes.slice(0, count).map(q => <QuoteCard key={q.id} quote={q} onRemove={onRemove} />)}
    {!!hidden.length && <>
      <button type="button" ref={trigger} data-answer-quote-overflow aria-label={t("更多引用") + " " + hidden.length} aria-expanded={open}
        onMouseEnter={show} onMouseLeave={hideSoon} onFocus={show} onBlur={hideSoon} onClick={show}
        className="flex h-[30px] w-[32px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-r3)] bg-[var(--bc-bg-gray-default)] text-[length:var(--bc-font-size-default-s1)] leading-[var(--bc-line-height-default-h1)] text-[color:var(--bc-content-secondary)] hover:bg-[var(--bc-bg-gray-hover)]">+{hidden.length}</button>
      {open && <OperationMenu ref={panel} anchor={trigger.current} align="end" gap={8} forceAbove maxHeight={420}
        data-answer-quote-panel onMouseEnter={show} onMouseLeave={hideSoon} onFocus={show} onBlur={hideSoon}
        className="flex w-[240px] flex-col gap-[var(--bc-space-s3)] rounded-[var(--bc-radius-r3)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] p-[var(--bc-space-s3)] shadow-[0_0_12px_rgba(24,24,24,0.08)]">
        {hidden.map(q => <QuoteCard key={q.id} quote={q} onRemove={onRemove} />)}
      </OperationMenu>}
    </>}
  </div>;
}
