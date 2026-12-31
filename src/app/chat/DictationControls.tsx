import { SystemIcon } from "../components/ui/system-icon";
import { SmallTip } from "../components/task-artifacts";
import { useLocale } from "../i18n";
import { useEffect, useRef, useState } from "react";

export function DictationButton({ kind, onClick, finishing = false, loading = false }: { kind: "mic" | "cancel" | "done"; onClick(): void; finishing?: boolean; loading?: boolean }) {
  const { t } = useLocale();
  const label = t(kind === "mic" ? "听写" : kind === "cancel" ? "取消" : "完成");
  return <SmallTip label={label} side="top">
    <button type="button" aria-label={label} data-dictation={kind} aria-busy={finishing || undefined} disabled={finishing}
      onMouseDown={e => e.preventDefault()} onClick={onClick}
      className="flex size-[30px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-full)] border-0 bg-transparent p-0 outline-none hover:bg-[var(--bc-bg-gray-hover)] focus-visible:ring-2 focus-visible:ring-current">
      <SystemIcon src={loading ? "/assets/send-loading.svg" : `/assets/dictation-${kind}.svg`} alt="" width={16} height={16} className={loading ? "animate-spin" : "dark:invert"} />
    </button>
  </SmallTip>;
}

export function DictationWave({ levels }: { levels: number[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [count, setCount] = useState(1);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => setCount(Math.max(1, Math.floor((node.clientWidth + 4) / 6)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const visible = levels.slice(-count);
  return <div ref={ref} data-dictation-wave aria-hidden className="flex h-[24px] min-w-0 flex-1 items-center justify-end gap-[var(--bc-space-4)] overflow-hidden">
    {Array.from({ length: count }, (_, i) => {
      const level = visible[i - (count - visible.length)] ?? 0;
      return <span key={i} className="w-[2px] shrink-0 rounded-full motion-safe:transition-[height,background-color] motion-safe:duration-75"
        style={{ height: 6 + Math.round(level * 12), backgroundColor: level > .07 ? "var(--bc-content-primary)" : "var(--bc-content-quaternary)" }} />;
    })}
  </div>;
}
