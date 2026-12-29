/** Shared Figma 10439:69320 insertion line used by navigation ordering. */
export function NavDropIndicator({ top, rowHeight, attribute = "nav" }: {
  top: number; rowHeight: number; attribute?: "nav" | "pinned";
}) {
  return (
    <div aria-hidden data-nav-drop-indicator={attribute === "nav" ? "" : undefined}
      data-sidebar-pinned-drop-indicator={attribute === "pinned" ? "" : undefined}
      className={`pointer-events-none absolute inset-x-0 top-0 ${attribute === "pinned" ? "z-30" : ""}`}
      style={{ height: rowHeight, transform: `translateY(${top}px)`, transition: "transform 150ms cubic-bezier(0.2, 0, 0, 1)" }}>
      <div className="nav-drop-in relative flex h-[12px] w-full items-center">
        <span className="h-[2px] flex-1 bg-[var(--bc-line-color-default)]" />
        <img src="/assets/nav-drag-arrow-left.svg" alt="" className="absolute left-0 top-1/2 z-10 size-[11px] -translate-y-1/2" />
        <img src="/assets/nav-drag-arrow-right.svg" alt="" className="absolute right-0 top-1/2 z-10 size-[11px] -translate-y-1/2" />
      </div>
    </div>
  );
}
