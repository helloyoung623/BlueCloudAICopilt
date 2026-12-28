/** Actual drawing strokes for the workbench renderer: no cloned chart or fabricated data. */
export type PaintNode = HTMLElement | SVGElement;
type Point = { x: number; y: number };
export type Stroke = {
  frames: Keyframe[];
  duration: number;
  easing?: string;
  point: (progress: number) => Point;
};

function shapes(svg: SVGElement): PaintNode[] {
  return [...svg.children].filter((node): node is SVGElement =>
    node instanceof SVGGraphicsElement && !node.matches("defs, title, desc, rect[fill=transparent]"));
}

export function paintParts(row: HTMLElement): PaintNode[] {
  if (row.matches(".wb-stat")) return [...row.children].filter((node): node is HTMLElement => node instanceof HTMLElement);
  if (row.matches(".wb-calendar")) {
    return [...row.querySelectorAll<HTMLElement>(".wb-weekdays > span, .wb-days > span")];
  }
  if (row.parentElement?.matches(".wb-funnel")) {
    return [...row.children].filter((node): node is HTMLElement => node instanceof HTMLElement);
  }
  const svg = row.querySelector(":scope > svg");
  if (svg instanceof SVGElement) {
    return [...shapes(svg), ...[...row.children].filter((node): node is HTMLElement => node instanceof HTMLElement)];
  }
  return [row];
}

export function seriesKey(node: PaintNode, groups: WeakMap<Element, object[]>): object | undefined {
  // 2–4 neighboring ranges of real bars are worked on concurrently, each
  // worker moving from one bar to the next in its own range.
  if (node instanceof SVGRectElement) {
    const svg = node.ownerSVGElement;
    if (!svg) return;
    const bars = [...svg.querySelectorAll<SVGRectElement>("rect[fill]:not([fill=transparent])")];
    const index = bars.indexOf(node);
    if (index < 0) return;
    const count = Math.min(bars.length, 4, Math.max(2, Math.ceil(bars.length / 5)));
    let keys = groups.get(svg);
    if (!keys) { keys = Array.from({ length: 4 }, () => ({})); groups.set(svg, keys); }
    return keys[Math.floor(index * count / bars.length)];
  }
  if (node instanceof SVGCircleElement && node.closest('[data-workbench-chart="donut"]')) return node.ownerSVGElement ?? undefined;
  // A heat map has seven independent lines of cells; progress through each line.
  if (node.parentElement?.matches(".wb-days")) {
    const parent = node.parentElement;
    let keys = groups.get(parent);
    if (!keys) { keys = Array.from({ length: 7 }, () => ({})); groups.set(parent, keys); }
    return keys[[...parent.children].indexOf(node) % 7];
  }
  return undefined;
}

const clamp = (n: number, low = 0, high = 100) => Math.max(low, Math.min(high, n));
const rectPoint = (node: PaintNode, x: number, y: number): Point => {
  const box = node.getBoundingClientRect();
  return { x: box.left + box.width * x, y: box.top + box.height * y };
};

function verticalFill(node: PaintNode, duration: number): Stroke {
  const geometry = node instanceof SVGElement ? " fill-box" : "";
  return {
    frames: [
      { clipPath: "inset(100% -1px -1px -1px)" + geometry },
      { clipPath: "inset(-1px -1px -1px -1px)" + geometry },
    ],
    duration,
    point: progress => rectPoint(node, .5, 1 - progress),
  };
}

function horizontalFill(node: PaintNode, duration: number): Stroke {
  const geometry = node instanceof SVGElement ? " stroke-box" : "";
  return {
    frames: [
      { clipPath: "inset(-4px 100% -4px -4px)" + geometry },
      { clipPath: "inset(-4px -4px -4px -4px)" + geometry },
    ],
    duration,
    point: progress => rectPoint(node, progress, .6),
  };
}

function pointOnPath(node: SVGGeometryElement, fraction: number): Point {
  const length = node.getTotalLength();
  const p = node.getPointAtLength(Math.max(0, Math.min(length, length * fraction)));
  const matrix = node.getScreenCTM();
  if (!matrix) return rectPoint(node, fraction, .5);
  return new DOMPoint(p.x, p.y).matrixTransform(matrix);
}

function pathStroke(node: SVGGeometryElement): Stroke | undefined {
  const style = getComputedStyle(node);
  const length = node.getTotalLength();
  if (!length || style.stroke === "none") return;
  // Rings and donut slices already define their precise percentage and start offset.
  // Grow only that existing segment, preserving pathLength, transforms, gaps and hover semantics.
  if (node instanceof SVGCircleElement && node.hasAttribute("pathLength")) {
    const scale = Number(node.getAttribute("pathLength")) || 100;
    const raw = node.getAttribute("stroke-dasharray") ?? "";
    const [arc, gap] = raw.split(/[ ,]+/).map(Number);
    if (!(arc > 0) || !Number.isFinite(gap)) return;
    const start = -Number(node.getAttribute("stroke-dashoffset") ?? 0) / scale;
    return {
      frames: [{ strokeDasharray: `0 ${scale}` }, { strokeDasharray: raw }],
      duration: Math.round(700 + 1500 * arc / scale),
      point: p => pointOnPath(node, (start + arc / scale * p) % 1),
    };
  }
  // Keep the visual dashed axes as dashed axes, not a different line type.
  if (style.strokeDasharray !== "none") return;
  const fill = style.fill;
  const frames: Keyframe[] = [
    { strokeDasharray: `${length} ${length}`, strokeDashoffset: String(length) },
    { strokeDasharray: `${length} ${length}`, strokeDashoffset: "0" },
  ];
  if (fill !== "none" && fill !== "transparent") {
    frames[0].fillOpacity = 0;
    frames[1].fillOpacity = style.fillOpacity;
  }
  return {
    frames,
    duration: Math.round(Math.min(2400, Math.max(1300, 1100 + length * .85))),
    point: progress => pointOnPath(node, progress),
  };
}

type Glyph = { x: number; top: number; bottom: number; y: number };

function textStroke(node: HTMLElement): Stroke | undefined {
  const box = node.getBoundingClientRect();
  if (!box.width || !box.height || !node.textContent?.trim()) return;
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const glyphs: Glyph[] = [];
  // Get the real browser glyph boundaries, including Chinese characters, numbers and wrapping.
  while (walker.nextNode() && glyphs.length < 160) {
    const text = walker.currentNode as Text;
    let start = 0;
    for (const char of text.data) {
      range.setStart(text, start);
      start += char.length;
      range.setEnd(text, start);
      const g = range.getBoundingClientRect();
      if (g.width <= 0 || g.height <= 0 || g.left >= box.right + 1 || g.top >= box.bottom + 1) continue;
      const top = clamp((g.top - box.top - 1) / box.height * 100);
      const bottom = clamp((g.bottom - box.top + 1) / box.height * 100);
      glyphs.push({
        x: clamp((g.right - box.left + 1) / box.width * 100), top, bottom,
        y: clamp((g.bottom - box.top - g.height * .18) / box.height * 100),
      });
      if (glyphs.length >= 160) break;
    }
  }
  if (!glyphs.length) return;
  const initial = { ...glyphs[0], x: 0 };
  const positions = [initial, ...glyphs];
  // Full previous lines stay visible; only the currently written glyph/line is revealed.
  const polygon = (g: Glyph) => `polygon(-16px -8px, 100% -8px, 100% ${g.top}%, ${g.x}% ${g.top}%, ${g.x}% ${g.bottom}%, -16px ${g.bottom}%)`;
  return {
    frames: positions.map((glyph, index) => ({
      clipPath: polygon(glyph),
      offset: index / (positions.length - 1),
      easing: "steps(1, end)",
    })),
    duration: Math.min(1800, Math.max(760, glyphs.length * 80)),
    easing: "linear",
    point: progress => {
      const index = Math.min(positions.length - 1, Math.floor(progress * (positions.length - 1)));
      const g = positions[index];
      return rectPoint(node, g.x / 100, g.y / 100);
    },
  };
}

export function strokeFor(node: PaintNode): Stroke {
  if (node instanceof SVGRectElement) {
    const h = node.getBoundingClientRect().height;
    return verticalFill(node, Math.round(400 + Math.min(160, h * .9)));
  }
  if (node instanceof SVGGeometryElement) {
    const path = pathStroke(node);
    if (path) return path;
    return horizontalFill(node, node instanceof SVGPathElement ? 1500 : 800);
  }
  if (node instanceof SVGElement) return horizontalFill(node, 680);
  if (node.parentElement?.matches(".wb-days")) return verticalFill(node, 200);
  if (node.matches(".wb-track")) return horizontalFill(node, 880);
  const text = textStroke(node);
  if (text) return text;
  return horizontalFill(node, 690);
}
