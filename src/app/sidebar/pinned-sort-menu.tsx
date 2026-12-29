import { useEffect, useRef } from "react";
import { OperationMenu } from "../components/operation-menu";
import { useLocale } from "../i18n";
import type { PinnedSortMode } from "./pinned-group";

export function PinnedSortMenu({ anchor, mode, onSelect, onClose }: {
  anchor: HTMLElement; mode: PinnedSortMode; onSelect: (mode: PinnedSortMode) => void; onClose: () => void;
}) {
  const { t } = useLocale();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!anchor.contains(target) && !ref.current?.contains(target)) onClose();
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.stopPropagation(); onClose(); anchor.focus(); }
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", keyboard, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", keyboard, true);
    };
  }, [anchor, onClose]);
  return (
    <OperationMenu ref={ref} anchor={anchor} gap={4} maxHeight={480}
      role="menu" aria-label={t("置顶排序")} data-sidebar-pinned-sort-menu
      className="w-[192px] rounded-[var(--bc-radius-r4)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] px-[var(--bc-space-s2)] py-[var(--bc-space-s1)] shadow-[0_0_12px_rgba(0,0,0,0.08)]">
      <div className="flex flex-col py-[var(--bc-space-s1)]">
        <div className="px-[var(--bc-space-s2)] text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] tracking-[0.012px] text-[color:var(--bc-content-tertiary)]">{t("置顶排序")}</div>
        {(["recent", "manual"] as const).map(value => (
          <button key={value} type="button" role="menuitemradio" aria-checked={mode === value}
            onClick={() => { onSelect(value); onClose(); }}
            className={`flex w-full items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] py-[calc((44px_-_var(--bc-line-height-default-h2))_/_2)] text-left text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)] ${mode === value ? "font-medium" : "font-normal"}`}>
            <span className="min-w-0 flex-1 truncate">{t(value === "recent" ? "最近更新" : "手动排序")}</span>
            {mode === value && <img src="/assets/automation-check.svg" alt="" className="size-[16px] shrink-0" />}
          </button>
        ))}
      </div>
    </OperationMenu>
  );
}
