import { Children, isValidElement, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ATTACHMENT_GAP, getFileWidth } from "./attachment-tray";

// Deliverables share the composer's width calculation and horizontal gap,
// but use their own minimum card width and always remain visible. Calculate
// a single column width for the whole group, including the final short row.
const MIN_ARTIFACT_WIDTH = 280;
const MAX_ARTIFACT_WIDTH = 380;
export function getArtifactCardWidths(width: number, count: number) {
  if (count <= 0) return [];
  if (width <= 0) return Array<number>(count).fill(MIN_ARTIFACT_WIDTH);
  const perRow = Math.max(1, Math.floor((width + ATTACHMENT_GAP) / (MIN_ARTIFACT_WIDTH + ATTACHMENT_GAP)));
  const columns = Math.min(perRow, count);
  const cardWidth = Math.min(MAX_ARTIFACT_WIDTH, getFileWidth(width - (columns - 1) * ATTACHMENT_GAP, columns));
  return Array<number>(count).fill(cardWidth);
}

export function ArtifactCardLayout({ children }: { children: ReactNode }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    setWidth(element.getBoundingClientRect().width);
    const observer = new ResizeObserver(entries => setWidth(entries[0]?.contentRect.width ?? 0));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const cards = Children.toArray(children);
  const widths = getArtifactCardWidths(width, cards.length);
  return (
    <div ref={containerRef} className="artifact-grid flex w-full min-w-0 flex-wrap gap-[var(--bc-space-8)]">
      {cards.map((card, index) => (
        <div key={isValidElement(card) ? card.key ?? index : index} className="min-w-0 max-w-full shrink-0" style={{ width: widths[index] }}>
          {card}
        </div>
      ))}
    </div>
  );
}
