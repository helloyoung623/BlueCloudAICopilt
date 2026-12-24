/**
 * 「添加到导航」交互动效（Figma 11273:70006 / 11273:70013），分两段：
 *
 * 主路径（侧栏可见）：
 * 1. 若侧栏已滚动导致「更多」不可见，先把侧栏滚回顶部再取目标位置；
 * 2. 克隆工作台卡片上的纯 icon（不带 32px 白色容器），沿抛物线飞到侧栏「更多」的
 *    more-horizontal icon 位置，与它等大（16px）；抵达后才隐藏原「更多」icon 顶替显示并回弹；
 * 3. 回弹开始的同时，「更多」文字换成工作台名称，一条 72px 绿→蓝渐变描边沿「更多」导航项
 *    8px 圆角路径弯曲流动一周（550ms cubic-bezier(0.42, 0, 0.58, 1)）；扫光结束当帧恢复原 icon，
 *    再停 400ms 才把文字从工作台名称变回「更多」。
 *
 * 侧栏收起 / 窄屏汉堡菜单（顶栏展开按钮可见）：
 * 第一段：icon 飞向顶栏的「展开侧边栏 / 展开导航」icon 并回弹，显示 500ms 后淡出 100%→0%，
 * 同时目标 icon 0%→100% 淡入，不播放边框扫光。
 * 第二段：第一段结束后挂起待办；用户点开侧边栏（桌面展开 / 窄屏抽屉）且侧栏「更多」稳定可见时，
 * 不再飞行：工作台 icon 直接出现在「更多」icon 位置并换名称，立即开始描边扫光，
 * 扫光结束同帧恢复原 icon 与选中态，文字再停 400ms 变回「更多」。
 *
 * 动效浮层挂在 document.body，不改动 React 管理的节点，也不受导航列表重渲染影响。
 */

import { setMoreNavSelected, setNavFlyActive } from "../workbench/navigation-store";

const FLY_DURATION = 450;
const BOUNCE_DURATION = 180;
const SWEEP_DURATION = 550;
const MODULE_SWEEP_DURATION = 2200;
const SWEEP_EASING: [number, number, number, number] = [0.42, 0, 0.58, 1];
const BEAM_LENGTH = 72;
const SWEEP_END_GAP = 12;
const SWEEP_FADE_IN = 90;
const NAV_GLYPH_HOLD = 500;
const NAV_GLYPH_FADE = 200;
/** 扫光结束后该行文字保持工作台名称的时间，之后变回「更多」。 */
const LABEL_REVERT_DELAY = 400;
const SVG_NS = "http://www.w3.org/2000/svg";
const MORE_TRIGGER_SELECTOR = "[data-sidebar-more-trigger]";
const EXPAND_TRIGGER_SELECTOR = "[data-sidebar-expand-trigger]";
let sweepGradientSeq = 0;
let labelRevertTimer = 0;

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** easeInOutCubic：起步轻、落点稳，接近「更多」icon 时自然收住。 */
function easeInOutCubic(progress: number): number {
  return progress < 0.5
    ? 4 * progress * progress * progress
    : 1 - Math.pow(-2 * progress + 2, 3) / 2;
}

/** cubic-bezier(x1, y1, x2, y2) 求值：与 CSS / WAAPI 的同名缓动一致，用于 rAF 驱动。 */
function cubicBezierEasing(x1: number, y1: number, x2: number, y2: number): (x: number) => number {
  const sample = (a: number, b: number, t: number) =>
    3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t;
  return x => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let lo = 0;
    let hi = 1;
    let t = x;
    for (let i = 0; i < 16; i++) {
      const cur = sample(x1, x2, t);
      if (Math.abs(cur - x) < 1e-4) break;
      if (cur < x) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
    return sample(y1, y2, t);
  };
}

type Point = { x: number; y: number };
type FlyRect = { left: number; top: number; width: number; height: number };
type BorderSection = {
  start: number;
  length: number;
  kind: "line" | "arc";
  from?: Point;
  to?: Point;
  center?: Point;
  startAngle?: number;
};
type RoundedBorder = { radius: number; length: number; sections: BorderSection[] };

/** 把「更多」导航项的 8px 圆角边框参数化：从顶边左端（左上圆角之后）顺时针一圈。 */
function buildBorder(width: number, height: number, radius = 8): RoundedBorder {
  const inset = 0.5;
  const r = radius - inset;
  const w = width - inset * 2;
  const h = height - inset * 2;
  const x = inset;
  const y = inset;
  const arcLen = (Math.PI * r) / 2;
  const hLen = Math.max(0, w - 2 * r);
  const vLen = Math.max(0, h - 2 * r);
  const sections: BorderSection[] = [];
  let cursor = 0;
  const addLine = (from: Point, to: Point, length: number) => {
    sections.push({ start: cursor, length, kind: "line", from, to });
    cursor += length;
  };
  const addArc = (center: Point, startAngle: number) => {
    sections.push({ start: cursor, length: arcLen, kind: "arc", center, startAngle });
    cursor += arcLen;
  };
  addLine({ x: x + r, y }, { x: x + w - r, y }, hLen);
  addArc({ x: x + w - r, y: y + r }, -Math.PI / 2);
  addLine({ x: x + w, y: y + r }, { x: x + w, y: y + h - r }, vLen);
  addArc({ x: x + w - r, y: y + h - r }, 0);
  addLine({ x: x + w - r, y: y + h }, { x: x + r, y: y + h }, hLen);
  addArc({ x: x + r, y: y + h - r }, Math.PI / 2);
  addLine({ x, y: y + h - r }, { x, y: y + r }, vLen);
  addArc({ x: x + r, y: y + r }, Math.PI);
  return { radius: r, length: cursor, sections };
}

/** 边框周长上距离 distance 处的坐标。 */
function borderPoint(border: RoundedBorder, distance: number): Point {
  const s = Math.min(Math.max(distance, 0), border.length);
  let hit = border.sections[border.sections.length - 1];
  for (const section of border.sections) {
    if (s <= section.start + section.length) { hit = section; break; }
  }
  const local = Math.min(Math.max(s - hit.start, 0), hit.length);
  const t = hit.length ? local / hit.length : 0;
  if (hit.kind === "line") {
    const from = hit.from as Point;
    const to = hit.to as Point;
    return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
  }
  const angle = (hit.startAngle as number) + (Math.PI / 2) * t;
  const center = hit.center as Point;
  return { x: center.x + border.radius * Math.cos(angle), y: center.y + border.radius * Math.sin(angle) };
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/** 截取边框周长 [start, end] 这一段，生成一条连续的 SVG 子路径（直线 + 圆角弧）。 */
function borderSegmentPath(border: RoundedBorder, start: number, end: number): string {
  const sStart = Math.min(Math.max(start, 0), border.length);
  const sEnd = Math.min(Math.max(end, sStart), border.length);
  const head = borderPoint(border, sStart);
  const parts = [`M ${round2(head.x)} ${round2(head.y)}`];
  let s = sStart;
  for (const section of border.sections) {
    if (s >= sEnd) break;
    const sectionEnd = section.start + section.length;
    if (sEnd <= section.start || s >= sectionEnd) continue;
    const localStart = Math.max(0, s - section.start);
    const localEnd = Math.min(section.length, sEnd - section.start);
    if (localEnd <= localStart) continue;
    const t = section.length ? localEnd / section.length : 0;
    if (section.kind === "line") {
      const from = section.from as Point;
      const to = section.to as Point;
      parts.push(`L ${round2(from.x + (to.x - from.x) * t)} ${round2(from.y + (to.y - from.y) * t)}`);
    } else {
      const angle = (section.startAngle as number) + (Math.PI / 2) * t;
      const center = section.center as Point;
      const p = { x: center.x + border.radius * Math.cos(angle), y: center.y + border.radius * Math.sin(angle) };
      parts.push(`A ${round2(border.radius)} ${round2(border.radius)} 0 0 1 ${round2(p.x)} ${round2(p.y)}`);
    }
    s = section.start + localEnd;
  }
  return parts.join(" ");
}

/** 触发指定「更多」导航项（默认取可见的那个）550ms 单次渐变描边扫光，返回扫光结束的 Promise。 */
export function playMoreNavBorderSweep(triggerEl?: HTMLElement | null): Promise<void> {
  if (prefersReducedMotion()) return Promise.resolve();
  const trigger = triggerEl ?? firstUsableMoreTrigger() ?? document.querySelector<HTMLElement>(MORE_TRIGGER_SELECTOR);
  if (!trigger) return Promise.resolve();
  const rect = trigger.getBoundingClientRect();
  if (!rect.width || !rect.height) return Promise.resolve();

  // 连续添加时只保留最后一次扫光，避免叠加
  document.querySelectorAll("[data-workbench-nav-sweep]").forEach(node => node.remove());

  return playBorderSweep(rect);
}

/** 生成时每个模块各自扫一圈，跟随内容滚动，不干扰导航动画。 */
export function playModuleBorderSweep(element: HTMLElement) {
  if (prefersReducedMotion()) return;
  const rect = element.getBoundingClientRect();
  if (rect.width && rect.height) void playBorderSweep(rect, element);
}

function playBorderSweep(rect: DOMRect, module?: HTMLElement): Promise<void> {
  const duration = module ? MODULE_SWEEP_DURATION : SWEEP_DURATION;
  const border = buildBorder(rect.width, rect.height, module?.hasAttribute("data-workbench-chart") ? 16 : 8);
  const visibleLength = Math.min(module ? 210 : BEAM_LENGTH, border.length * 0.4);
  // 从顶边起点绕圆角一圈，停在左边（不越过起点），此后才显示选中灰底
  const travel = Math.max(0, border.length - visibleLength - SWEEP_END_GAP);
  const gradientId = `workbench-nav-sweep-grad-${++sweepGradientSeq}`;

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute(module ? "data-module-sweep" : "data-workbench-nav-sweep", "");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("viewBox", `0 0 ${rect.width} ${rect.height}`);
  Object.assign(svg.style, {
    position: "fixed",
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    overflow: "visible",
    pointerEvents: "none",
    zIndex: "9998",
    opacity: "0",
  });

  if (module) {
    svg.setAttribute("preserveAspectRatio", "none");
    Object.assign(svg.style, { position: "absolute", inset: "0", width: "100%", height: "100%", zIndex: "1" });
  }

  // 一条连续路径 + 沿尾端到头端方向的线性渐变：没有分段接缝，颜色平滑过渡（Figma 11273:70013）
  const defs = document.createElementNS(SVG_NS, "defs");
  const gradient = document.createElementNS(SVG_NS, "linearGradient");
  gradient.setAttribute("id", gradientId);
  gradient.setAttribute("gradientUnits", "userSpaceOnUse");
  gradient.setAttribute("spreadMethod", "pad");
  const stops: Array<[string, string, string]> = [
    ["0", "rgb(56, 227, 138)", "0"],
    ["0.2", "rgb(56, 227, 138)", "1"],
    ["0.8", "rgb(30, 99, 245)", "1"],
    ["1", "rgb(30, 99, 245)", "0"],
  ];
  for (const [offset, color, opacity] of stops) {
    const stop = document.createElementNS(SVG_NS, "stop");
    stop.setAttribute("offset", offset);
    stop.setAttribute("stop-color", color);
    stop.setAttribute("stop-opacity", opacity);
    gradient.appendChild(stop);
  }
  defs.appendChild(gradient);
  svg.appendChild(defs);

  const beam = document.createElementNS(SVG_NS, "path");
  if (!module) beam.setAttribute("data-workbench-nav-sweep-beam", "");
  else beam.setAttribute("vector-effect", "non-scaling-stroke");
  beam.setAttribute("fill", "none");
  beam.setAttribute("stroke", `url(#${gradientId})`);
  beam.setAttribute("stroke-width", "1");
  beam.setAttribute("stroke-linecap", "butt");
  beam.setAttribute("stroke-linejoin", "round");
  svg.appendChild(beam);
  (module ?? document.body).appendChild(svg);

  const ease = cubicBezierEasing(...SWEEP_EASING);
  const render = (progress: number) => {
    const tail = progress * travel;
    const head = tail + visibleLength;
    const tailPoint = borderPoint(border, tail);
    const headPoint = borderPoint(border, head);
    beam.setAttribute("d", borderSegmentPath(border, tail, head));
    gradient.setAttribute("x1", String(round2(tailPoint.x)));
    gradient.setAttribute("y1", String(round2(tailPoint.y)));
    gradient.setAttribute("x2", String(round2(headPoint.x)));
    gradient.setAttribute("y2", String(round2(headPoint.y)));
  };
  render(0);

  return new Promise(resolve => {
    let done = false;
    let raf = 0;
    let startedAt = 0;
    const cleanup = () => {
      if (done) return;
      done = true;
      cancelAnimationFrame(raf);
      svg.remove();
      resolve();
    };
    const tick = (now: number) => {
      if (done) return;
      if (!svg.isConnected) {
        cleanup();
        return;
      }
      if (!startedAt) startedAt = now;
      const elapsed = now - startedAt;
      const linear = Math.min(1, elapsed / duration);
      // 大模块沿长边匀速移动，避免贝塞尔曲线中段加速过快。
      render(module ? linear : ease(linear));
      // 柔和淡入，避免描边凭空出现显得生硬
      const fadeIn = Math.min(1, elapsed / SWEEP_FADE_IN);
      svg.style.opacity = String(fadeIn * fadeIn * (3 - 2 * fadeIn));
      if (linear < 1) {
        raf = requestAnimationFrame(tick);
        return;
      }
      // 抵达终点即结束：不再停留或淡出，避免描边走完后出现空顿
      render(1);
      cleanup();
    };
    raf = requestAnimationFrame(tick);
    // 动画被浏览器节流 / 元素被移除时的兜底清理
    window.setTimeout(cleanup, duration + SWEEP_FADE_IN + 500);
  });
}

/** 侧栏滚下去导致「更多」不可见时，先平滑滚回顶部并等它真正停稳，再算目标位置。 */
async function ensureMoreNavVisible(trigger?: HTMLElement | null): Promise<void> {
  const scroller = trigger?.closest<HTMLElement>(".sidebar-scroll") ?? document.querySelector<HTMLElement>(".sidebar-scroll");
  if (!scroller || scroller.scrollTop <= 1) return;
  scroller.scrollTo({ top: 0, behavior: "smooth" });
  const started = performance.now();
  // 必须等到 scrollTop 真正归零才放行：按固定时长等待会在 smooth scroll 未完成时
  // 取到滚动中途的 target rect，随后侧栏继续上滚，图标就落在「更多」上方几行。
  await new Promise<void>(resolve => {
    const tick = () => {
      if (scroller.scrollTop <= 1 || performance.now() - started > 300) {
        if (scroller.scrollTop > 1) scroller.scrollTop = 0;
        resolve();
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  // 再等两帧，让侧栏布局与后续 getBoundingClientRect 完全稳定
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

/** 找到第一个在视口内可见的匹配元素（收起侧栏 / 汉堡按钮只在对应场景渲染）。 */
function firstVisibleElement(selector: string): HTMLElement | null {
  for (const node of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
    const rect = node.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0
      && rect.left < window.innerWidth && rect.top < window.innerHeight) return node;
  }
  return null;
}

/** 「更多」导航项此刻是否真的可见：桌面端还需侧栏壳已展开（宽度过渡结束）。 */
function moreTriggerRenderable(trigger: HTMLElement): boolean {
  const rect = trigger.getBoundingClientRect();
  if (!(rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0
    && rect.left < window.innerWidth && rect.top < window.innerHeight)) return false;
  const shell = trigger.closest<HTMLElement>(".sidebar-shell");
  if (shell) {
    const rendered = shell.getBoundingClientRect().width;
    if (rendered <= 1) return false;
    // 展开过渡（200ms 宽度动画）结束前不算就绪，等壳真正到位再飞
    const targetWidth = parseFloat(shell.style.width || "");
    if (Number.isFinite(targetWidth) && targetWidth > 0 && rendered < targetWidth - 1) return false;
  }
  return true;
}

function firstUsableMoreTrigger(): HTMLElement | null {
  for (const node of Array.from(document.querySelectorAll<HTMLElement>(MORE_TRIGGER_SELECTOR))) {
    if (moreTriggerRenderable(node)) return node;
  }
  return null;
}

/**
 * 「更多」导航项的文字节点（React 渲染的文本子节点）。
 * 直接改 nodeValue 而非 textContent，保留同一个 Text 节点，React 之后更新文案不会失联。
 */
function moreNavLabelNode(trigger: HTMLElement): Text | null {
  for (const span of Array.from(trigger.querySelectorAll("span"))) {
    if (span.querySelector("img, svg")) continue;
    for (const child of Array.from(span.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE && (child.nodeValue ?? "").trim()) return child as Text;
    }
  }
  return null;
}

type FlyInput = {
  flyer: HTMLElement;
  from: FlyRect;
  to: FlyRect;
  /** 被工作台 icon 顶替的目标 icon；落地时隐藏，结束时恢复 */
  target: HTMLElement;
  /** true：飞向顶栏展开按钮（第一段）；false：飞向侧栏「更多」（回弹 + 换名 + 扫光） */
  collapsed: boolean;
  /** 侧栏「更多」导航项（非收起场景用于换文字与描边扫光） */
  trigger?: HTMLElement | null;
  /** 侧栏「更多」行临时显示的工作台名称 */
  label?: string;
  /** true：不飞行不回弹，直接让工作台 icon 顶替「更多」icon 并开始扫光 */
  instant?: boolean;
};

/** 飞行 → 落地回弹 → 分支收尾（收起：停留 + 交叉淡出；侧栏：换名 + 扫光 + 延时恢复）。 */
function runFly({ flyer, from, to, target, collapsed, trigger, label, instant }: FlyInput): Promise<void> {
  const startX = from.left + from.width / 2;
  const startY = from.top + from.height / 2;
  const endX = to.left + to.width / 2;
  const endY = to.top + to.height / 2;
  // 控制点高于两端连线，拉出类似加购的抛物弧线
  const controlX = (startX + endX) / 2;
  const controlY = Math.min(startY, endY) - Math.max(72, Math.abs(startX - endX) * 0.18);
  // 与目标 icon 等大，直接替换它
  const endScale = to.width / from.width;
  const steps = 24;

  const labelNode = collapsed || !trigger ? null : moreNavLabelNode(trigger);
  const originalLabel = labelNode?.nodeValue ?? "";
  const swapLabel = () => {
    if (!labelNode || !label) return;
    window.clearTimeout(labelRevertTimer);
    labelRevertTimer = 0;
    labelNode.nodeValue = label;
  };

  const hideTarget = () => {
    if (collapsed) target.style.opacity = "0";
    else target.style.visibility = "hidden";
  };
  const restoreTarget = () => {
    target.style.visibility = "";
    target.style.opacity = "";
  };

  const frames = Array.from({ length: steps + 1 }, (_, index) => {
    const p = easeInOutCubic(index / steps);
    const inv = 1 - p;
    const x = inv * inv * startX + 2 * inv * p * controlX + p * p * endX;
    const y = inv * inv * startY + 2 * inv * p * controlY + p * p * endY;
    const scale = 1 + (endScale - 1) * p;
    return {
      transform: `translate(${x - from.width / 2}px, ${y - from.height / 2}px) scale(${scale})`,
    };
  });

  // 落地回弹：先放大弹一下再收住到目标 icon 上；非收起场景回弹与描边扫光同时开始
  const bounceFrames = [
    { transform: `translate(${endX - from.width / 2}px, ${endY - from.height / 2}px) scale(${endScale})`, offset: 0 },
    { transform: `translate(${endX - from.width / 2}px, ${endY + 2 - from.height / 2}px) scale(${endScale * 1.3})`, offset: 0.35 },
    { transform: `translate(${endX - from.width / 2}px, ${endY - 1 - from.height / 2}px) scale(${endScale * 0.92})`, offset: 0.72 },
    { transform: `translate(${endX - from.width / 2}px, ${endY - from.height / 2}px) scale(${endScale})`, offset: 1 },
  ];

  return new Promise<void>(resolve => {
    let done = false;
    let finished = false;
    let fadeOutAnim: Animation | null = null;
    let fadeInAnim: Animation | null = null;
    const finishAll = () => {
      if (finished) return;
      finished = true;
      fadeOutAnim?.cancel();
      fadeInAnim?.cancel();
      restoreTarget();
      flyer.remove();
      resolve();
      if (labelNode && label) {
        // 扫光结束先保持工作台名称 400ms，再把该行文字变回「更多」
        const node = labelNode;
        window.clearTimeout(labelRevertTimer);
        labelRevertTimer = window.setTimeout(() => {
          labelRevertTimer = 0;
          if (node.isConnected && originalLabel) node.nodeValue = originalLabel;
        }, LABEL_REVERT_DELAY);
      }
    };
    if (instant) {
      // 第二段：不飞行不回弹，工作台 icon 直接顶替「更多」icon，同帧换名称并开始扫光
      flyer.style.transform = `translate(${endX - to.width / 2}px, ${endY - to.height / 2}px)`;
      hideTarget();
      done = true;
      swapLabel();
      void playMoreNavBorderSweep(trigger).then(finishAll);
      return;
    }
    const flight = flyer.animate(frames, {
      duration: FLY_DURATION,
      easing: "linear",
      fill: "forwards",
    });
    flight.oncancel = () => {
      done = true;
      finishAll();
    };
    void flight.finished.then(() => {
      if (done) return;
      // 工作台 icon 抵达后，才隐藏目标 icon 让它顶替显示并回弹
      hideTarget();
      const bounce = flyer.animate(bounceFrames, {
        duration: BOUNCE_DURATION,
        easing: "ease-out",
        fill: "forwards",
      });
      if (!collapsed) {
        // 回弹开始的同时：「更多」文字换成工作台名称，并开始边框描边扫光；
        // 扫光（550ms）比回弹（180ms）长，扫光结束当帧恢复 icon，文字再过 400ms 才变回「更多」
        done = true;
        swapLabel();
        void playMoreNavBorderSweep(trigger).then(finishAll);
        return;
      }
      return bounce.finished;
    }).then(() => {
      if (done) return;
      // 收起侧栏 / 汉堡：新 icon 显示 500ms 后淡出（100%→0%），目标 icon 同步淡入（0%→100%）
      window.setTimeout(() => {
        if (done) return;
        fadeOutAnim = flyer.animate(
          [{ opacity: 1 }, { opacity: 0 }],
          { duration: NAV_GLYPH_FADE, easing: "ease-out", fill: "forwards" },
        );
        fadeInAnim = target.animate(
          [{ opacity: 0 }, { opacity: 1 }],
          { duration: NAV_GLYPH_FADE, easing: "ease-out", fill: "forwards" },
        );
        Promise.all([fadeOutAnim.finished, fadeInAnim.finished]).then(() => {
          if (done) return;
          done = true;
          finishAll();
        }, () => {
          if (done) return;
          done = true;
          finishAll();
        });
      }, NAV_GLYPH_HOLD);
    }).catch(() => {
      // 动画被取消（例如元素卸载）：恢复原 icon，不触发扫光
      done = true;
      finishAll();
    });
    const fallbackDelay = collapsed
      ? FLY_DURATION + BOUNCE_DURATION + NAV_GLYPH_HOLD + NAV_GLYPH_FADE + 400
      : FLY_DURATION + BOUNCE_DURATION + 240;
    window.setTimeout(() => {
      if (done) return;
      done = true;
      hideTarget();
      if (collapsed) {
        finishAll();
        return;
      }
      swapLabel();
      void playMoreNavBorderSweep(trigger).then(finishAll);
    }, fallbackDelay);
  });
}

type FlyOptions = {
  /** 侧栏「更多」行临时显示的工作台名称（扫光结束后 400ms 变回「更多」） */
  label?: string;
  /** 第二段结束时重新选中「更多」并记住该工作台 */
  workbenchKey?: string;
};

type PendingSidebarFly = {
  label: string;
  iconSrc: string;
  workbenchKey?: string;
};

let pendingSidebarFly: PendingSidebarFly | null = null;
let pendingClickHandler: ((event: MouseEvent) => void) | null = null;

function clearPendingSidebarFly() {
  pendingSidebarFly = null;
  if (pendingClickHandler) {
    document.removeEventListener("click", pendingClickHandler, true);
    pendingClickHandler = null;
  }
}

/**
 * 第二段（侧栏分支）：等用户点开侧边栏且「更多」导航项稳定可见后，
 * 不飞行：工作台 icon 直接顶替「更多」icon 并换名称，立即开始描边扫光，
 * 扫光结束同帧恢复原 icon 与选中态，文字再停 400ms 变回「更多」。
 */
async function playPendingSidebarSegment(pending: PendingSidebarFly): Promise<void> {
  if (prefersReducedMotion() || !pending.iconSrc) return;
  const trigger = await waitForMoreTriggerReady();
  if (!trigger) return;
  await ensureMoreNavVisible(trigger);
  if (!trigger.isConnected) return;
  const target = trigger.querySelector<HTMLElement>("span img");
  if (!target) return;
  const to = target.getBoundingClientRect();
  if (!to.width || !to.height) return;

  const flyer = createSyntheticFlyer(pending.iconSrc, to.width, to.height);
  document.body.appendChild(flyer);
  setNavFlyActive(true);
  try {
    await runFly({
      flyer,
      from: { left: to.left, top: to.top, width: to.width, height: to.height },
      to,
      target,
      collapsed: false,
      trigger,
      label: pending.label,
      instant: true,
    });
  } finally {
    setNavFlyActive(false);
  }
  if (pending.workbenchKey) setMoreNavSelected(pending.workbenchKey);
}

/** 轮询等「更多」导航项出现（侧栏展开过渡 / 抽屉打开结束）且位置连续两帧稳定。 */
async function waitForMoreTriggerReady(timeout = 2600): Promise<HTMLElement | null> {
  const started = performance.now();
  let lastKey = "";
  let stableFrames = 0;
  await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  while (performance.now() - started < timeout) {
    const trigger = firstUsableMoreTrigger();
    if (!trigger) {
      lastKey = "";
      stableFrames = 0;
    } else {
      const rect = trigger.getBoundingClientRect();
      const key = `${Math.round(rect.left)},${Math.round(rect.top)},${Math.round(rect.width)},${Math.round(rect.height)}`;
      if (key === lastKey) {
        stableFrames += 1;
        if (stableFrames >= 2) return trigger;
      } else {
        lastKey = key;
        stableFrames = 0;
      }
    }
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  }
  return null;
}

function createSyntheticFlyer(src: string, width: number, height: number): HTMLImageElement {
  const img = document.createElement("img");
  img.alt = "";
  img.src = src;
  img.setAttribute("data-workbench-nav-fly", "");
  img.setAttribute("aria-hidden", "true");
  Object.assign(img.style, {
    position: "fixed",
    left: "0px",
    top: "0px",
    margin: "0",
    display: "block",
    width: `${width}px`,
    height: `${height}px`,
    maxWidth: "none",
    pointerEvents: "none",
    zIndex: "9999",
    willChange: "transform",
  });
  return img;
}

/** 收起态第一段结束后挂起待办：用户点开侧边栏（或侧栏已顺手打开）时直接补播第二段。 */
function armPendingSidebarFly(pending: PendingSidebarFly) {
  clearPendingSidebarFly();
  if (!pending.iconSrc) return;
  // 若侧栏已经打开（例如第一段播放期间用户就点了展开），不用再等点击
  if (firstUsableMoreTrigger()) {
    void playPendingSidebarSegment(pending).catch(() => {});
    return;
  }
  pendingSidebarFly = pending;
  pendingClickHandler = (event: MouseEvent) => {
    const element = event.target instanceof Element ? event.target : null;
    const expandTrigger = element?.closest<HTMLElement>(EXPAND_TRIGGER_SELECTOR);
    if (!expandTrigger) return;
    const payload = pendingSidebarFly;
    clearPendingSidebarFly();
    if (!payload) return;
    void playPendingSidebarSegment(payload).catch(() => {});
  };
  document.addEventListener("click", pendingClickHandler, true);
}

export async function playWorkbenchAddToNavFly(
  source?: HTMLElement | null,
  options?: FlyOptions,
): Promise<void> {
  if (prefersReducedMotion()) return;
  // 侧栏收起（桌面）/ 汉堡菜单（窄屏）时「更多」不可见：改飞向顶栏的展开按钮 icon
  const collapsedTrigger = firstVisibleElement(EXPAND_TRIGGER_SELECTOR);
  const collapsedIcon = collapsedTrigger?.querySelector<HTMLElement>("img") ?? null;
  const toCollapsed = Boolean(collapsedIcon);
  if (!toCollapsed) {
    // 正常侧栏路径会直接播完整流程，不需要补播第二段
    clearPendingSidebarFly();
    await ensureMoreNavVisible();
  }
  const trigger = collapsedTrigger
    ?? firstUsableMoreTrigger()
    ?? document.querySelector<HTMLElement>(MORE_TRIGGER_SELECTOR);
  if (!trigger) return;
  const target = toCollapsed ? collapsedIcon! : trigger.querySelector<HTMLElement>("span img") ?? trigger;
  const tile = source ?? document.querySelector<HTMLElement>("[data-workbench-card-icon]");
  const icon = tile?.querySelector<HTMLElement>("img") ?? tile;
  const to = target.getBoundingClientRect();
  const from = icon?.getBoundingClientRect();

  if (!icon || !from || !to || !from.width || !to.width || typeof icon.animate !== "function") {
    if (!toCollapsed) await playMoreNavBorderSweep(trigger);
    return;
  }

  // 只克隆纯工作台 icon，不带白色背景容器
  const flyer = icon.cloneNode(true) as HTMLElement;
  flyer.removeAttribute("data-workbench-card-icon");
  flyer.setAttribute("data-workbench-nav-fly", "");
  flyer.setAttribute("aria-hidden", "true");
  Object.assign(flyer.style, {
    position: "fixed",
    left: "0px",
    top: "0px",
    margin: "0",
    width: `${from.width}px`,
    height: `${from.height}px`,
    pointerEvents: "none",
    zIndex: "9999",
    willChange: "transform",
  });
  document.body.appendChild(flyer);

  const iconSrc = icon.getAttribute("src") ?? "";

  await runFly({
    flyer,
    from,
    to,
    target,
    collapsed: toCollapsed,
    trigger: toCollapsed ? null : trigger,
    label: options?.label,
  });

  // 收起侧栏 / 窄屏汉堡：第一段完成后挂起，等用户点开侧边栏再执行第二段（直接扫光，不飞行）
  if (toCollapsed && options?.label) {
    armPendingSidebarFly({ label: options.label, iconSrc, workbenchKey: options.workbenchKey });
  }
}
