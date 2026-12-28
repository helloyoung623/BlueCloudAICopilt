import type { DrawingGroup, ToolKind } from "../chat/types";
import { playModuleBorderSweep } from "../components/workbench-nav-fly";
import { paintParts, seriesKey, strokeFor, type PaintNode } from "./draw-strokes";

const containers = "[data-workbench-section], [data-workbench-chart]";
const blocks = "[data-workbench-table], [data-workbench-list], [data-workbench-progress], [data-workbench-timeline], [data-workbench-fields]";
const modules = `${containers}, ${blocks}`;
const chartSteps: Record<string, string> = {
  area: "绘制累计面积图", bars: "绘制分周柱状图", line: "连接每周数据点",
  trend: "叠加柱状图和趋势线", rings: "绘制目标进度环", donut: "按占比分配圆环",
  radar: "绘制雷达图", funnel: "绘制漏斗图", heatmap: "按数值填充日历色阶",
};
const rows = "[data-chart-ink], [data-section-heading], li, tr";
// 每个真实可独立绘制的容器/内容各自领一只画笔；32 是防止极端大表格卡死的上限，
// 普通页面不预先创建光标，颜色按现有八色头像色板循环。
const MAX_LANES = 32;
const PALETTE_SIZE = 8;
// 只控制可见的画笔节奏，不延迟任何模型结果/定稿事件。
const PAINT_TIMING = 1.8;
const STAGGER_MS = 55;
const STAGGER_GROUP = 5;
// A loaded browser must display the real stroke progression instead of
// spending its whole duration while no frame is painted. Normal refresh
// rates keep the original timing; a delayed frame advances at most 50ms.
const MAX_VISUAL_STEP_MS = 50;

function overlay(name: string) {
  const node = document.createElement("div");
  node.setAttribute(name, "");
  node.setAttribute("aria-hidden", "true");
  return node;
}

function selection(element: HTMLElement, lane: number) {
  const frame = overlay("data-module-draw");
  frame.dataset.drawingLane = String(lane);
  frame.dataset.drawingPalette = String(lane % PALETTE_SIZE);
  for (const corner of ["top-left", "top-right", "bottom-left", "bottom-right"]) {
    const handle = document.createElement("span");
    handle.dataset.corner = corner;
    frame.appendChild(handle);
  }
  element.appendChild(frame);
  return frame;
}


type Job = {
  node: HTMLElement;
  title: string;
  framed: boolean;
  started: boolean;
  frameBusy: boolean;
  activeRows: number;
  activeLabels: number;
  labelWritten: boolean;
  pending: PaintNode[];
  group?: DrawingGroup;
};

// Titles and indicators give a chart context before its real geometry is drawn.
function isGraphicInk(node: PaintNode) {
  return node instanceof SVGElement || node.parentElement?.matches(".wb-days") || node.matches(".wb-track");
}

function isLabelInk(node: PaintNode) {
  return !isGraphicInk(node) && Boolean(node.textContent?.trim());
}

type DrawTask = { job: Job; row?: PaintNode };

type Lane = { id: number; cursor: HTMLElement; busy: boolean; previous?: string };

/**
 * 只画已经到达的真实节点。容器使用当前排版、内容使用逐笔遮罩；
 * 多条独立的画笔任务队列，框完成后内部的真实元素可并行填充。
 * 不复制 DOM、不预测流中尚未到达的数据，也不让动画控制服务端完成状态。
 */
export function drawPreview(root: HTMLElement, report?: (groups: DrawingGroup[]) => void) {
  const jobs = new Map<HTMLElement, Job>();
  const seenRows = new WeakSet<PaintNode>();
  const seriesGroups = new WeakMap<Element, object[]>();
  const seriesAssignments = new WeakMap<PaintNode, object>();
  function strokeSeries(node: PaintNode) {
    let series = seriesAssignments.get(node);
    if (!series) {
      series = seriesKey(node, seriesGroups);
      if (series) seriesAssignments.set(node, series);
    }
    return series;
  }
  const activeSeries = new Set<object>();
  const preferredLane = new Map<object, number>();
  const lanes: Lane[] = [];
  function addLane(id: number): Lane {
    const cursor = overlay("data-workbench-cursor");
    cursor.dataset.drawingLane = String(id);
    cursor.dataset.drawingPalette = String(id % PALETTE_SIZE);
    root.appendChild(cursor);
    const lane = { id, cursor, busy: false };
    lanes.push(lane);
    return lane;
  }
  const history: Job[] = [];
  const animations = new Map<Animation, {
    node: PaintNode;
    time: number;
    end: number;
    update?: (progress: number) => void;
  }>();
  let visualFrame = 0;
  let lastVisualFrame: number | undefined;
  let stopped = false;
  let follow = true;
  let finishFrame = 0;
  let returnTimer = 0;
  let settled = false;
  let pumping = false;
  const controls = new AbortController();
  for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) {
    root.addEventListener(event, () => { follow = false; }, { passive: true, signal: controls.signal });
  }

  function publish() {
    if (!stopped) report?.(history.flatMap(job => job.group ? [job.group] : []));
  }
  function step(job: Job, label: string, icon: ToolKind, done = false) {
    const last = job.group;
    if (last?.done === done && last.actions.some(action => action.label === label)) return;
    if (!last) history.push(job);
    const actions = last?.actions.some(action => action.label === label) ? last.actions : [...(last?.actions ?? []), { label, icon }];
    job.group = { title: job.title || "工作台内容", actions, done };
    publish();
  }
  function complete(job: Job) {
    if (job.group && !job.group.done) {
      job.group = { ...job.group, done: true };
      publish();
    }
  }

  function clearVisualClock() {
    cancelAnimationFrame(visualFrame);
    visualFrame = 0;
    lastVisualFrame = undefined;
  }

  function visualTick(now: number) {
    visualFrame = 0;
    if (stopped || !animations.size || document.hidden) {
      lastVisualFrame = undefined;
      return;
    }
    const delta = lastVisualFrame === undefined ? 0 : Math.min(MAX_VISUAL_STEP_MS, Math.max(0, now - lastVisualFrame));
    lastVisualFrame = now;
    const completed: Animation[] = [];
    // Update the real drawing keyframes as one batch before measuring any
    // cursor endpoints. This avoids 32 interleaved forced layout passes and
    // makes each worker advance on the same frames the user can actually see.
    for (const [animation, clock] of animations) {
      clock.time = Math.min(clock.end, clock.time + delta);
      animation.currentTime = clock.time;
      if (clock.time >= clock.end) completed.push(animation);
    }
    for (const [animation, clock] of animations) {
      if (clock.update && root.contains(clock.node)) clock.update(animation.effect?.getComputedTiming().progress ?? 0);
    }
    for (const animation of completed) animation.finish();
    if (animations.size) visualFrame = requestAnimationFrame(visualTick);
    else lastVisualFrame = undefined;
  }

  function flushHiddenAnimation() {
    if (!document.hidden) return;
    // A hidden tab cannot show visible ink, and must never strand a generated
    // workbench waiting for RAF. Settle its current real nodes immediately.
    clearVisualClock();
    for (const animation of animations.keys()) animation.finish();
  }
  document.addEventListener("visibilitychange", flushHiddenAnimation, { signal: controls.signal });

  function animate(node: PaintNode, keyframes: Keyframe[], duration: number, update?: (progress: number) => void, delay = 0, easing = "cubic-bezier(.35,0,.22,1)") {
    const animation = node.animate(keyframes, { duration, delay, easing, fill: "both" });
    animation.pause();
    animation.currentTime = 0;
    animations.set(animation, { node, time: 0, end: duration + delay, update });
    if (document.hidden) animation.finish();
    else if (!visualFrame) visualFrame = requestAnimationFrame(visualTick);
    return animation.finished.catch(() => undefined).then(() => {
      animations.delete(animation);
      animation.cancel();
      if (!animations.size) clearVisualClock();
    });
  }

  function position(node: PaintNode, ratio: number, heightRatio: number, fraction = 1) {
    const box = node.getBoundingClientRect();
    const panel = root.getBoundingClientRect();
    const x = box.left - panel.left + root.scrollLeft + box.width * fraction * ratio;
    // 图表绘制时让指针处于真实图形揭示前沿，而不是在卡片边外空晃。
    const y = box.top - panel.top + root.scrollTop + box.height * heightRatio;
    return `translate(${x}px, ${y}px)`;
  }

  async function drawFrame(job: Job, lane: Lane, offset: number) {
    const node = job.node;
    job.started = true;
    step(job, "设置模块位置和尺寸", "react-execute");
    const start = position(node, 0, 0);
    lane.cursor.removeAttribute("data-paused");
    lane.cursor.style.transform = start;
    lane.cursor.style.opacity = "1";
    if (lane.previous) await animate(lane.cursor, [{ transform: lane.previous }, { transform: start }], 200);
    if (stopped || !root.contains(node)) return;
    const frame = selection(node, lane.id);
    // 指针由选框右下角的伪元素承载：真实尺寸变化也不会与框脱节。
    lane.cursor.style.opacity = "0";
    await animate(frame, [{ width: "0%", height: "0%" }, { width: "100%", height: "100%" }], Math.round(690 * PAINT_TIMING), undefined, offset);
    frame.remove();
    if (stopped || !root.contains(node)) return;
    node.removeAttribute("data-shell-pending");
    job.framed = true;
    lane.previous = position(node, 1, 1);
    // 只有现在真实容器才绘制完成。原组件的边框扫光仍保留。
    playModuleBorderSweep(node);
  }

  async function drawRow(job: Job, row: PaintNode, lane: Lane, offset: number) {
    const kind = job.node.dataset.workbenchChart;
    if (row.closest(".wb-stat")) step(job, "显示图表指标", "react-generate");
    else if (row.matches("footer, button")) step(job, "配置图例与标注", "react-check");
    else if (!row.matches("header, [data-section-heading]")) {
      step(job, chartSteps[kind ?? ""] ?? "填入模块内容", "react-generate");
    }
    const stroke = strokeFor(row);
    const drawPosition = (progress: number) => {
      const point = stroke.point(progress);
      const panel = root.getBoundingClientRect();
      return `translate(${point.x - panel.left + root.scrollLeft}px, ${point.y - panel.top + root.scrollTop}px)`;
    };
    const start = drawPosition(0);
    lane.cursor.removeAttribute("data-paused");
    lane.cursor.style.transform = start;
    lane.cursor.style.opacity = "1";
    const serial = strokeSeries(row);
    // A worker moves directly between adjacent real marks in its series.
    if (lane.previous) await animate(lane.cursor, [{ transform: lane.previous }, { transform: start }], serial ? 75 : 200);
    if (stopped || !root.contains(row)) return;
    row.setAttribute("data-ink-drawing", String(lane.id));
    // Actual SVG shapes or glyphs, with the real cursor tracking the current point of ink.
    const paint = animate(row, stroke.frames, stroke.duration, progress => {
      lane.cursor.style.transform = drawPosition(progress);
    }, row instanceof SVGRectElement ? Math.min(100, offset / 2) : serial ? 0 : offset, stroke.easing);
    row.removeAttribute("data-ink-pending");
    await paint;
    row.removeAttribute("data-ink-drawing");
    if (stopped || !root.contains(row)) return;
    lane.previous = drawPosition(1);
    lane.cursor.style.transform = lane.previous;
  }

  const busy = () => lanes.some(lane => lane.busy);
  const pending = (job: Job) => root.contains(job.node) && (!job.framed || job.pending.length > 0);
  function finishIfReady() {
    if (stopped || settled || busy() || [...jobs.values()].some(pending) ||
        root.hasAttribute("data-workbench-loading") || root.querySelector("[data-module-sweep]")) return;
    cancelAnimationFrame(finishFrame);
    finishFrame = requestAnimationFrame(() => {
      if (stopped || busy() || [...jobs.values()].some(pending) ||
          root.hasAttribute("data-workbench-loading") || root.querySelector("[data-module-sweep]")) return;
      settled = true;
      lanes.forEach(lane => lane.cursor.remove());
      root.querySelectorAll("[data-building-module]").forEach(node => node.removeAttribute("data-building-module"));
      observer.disconnect();
      returnTimer = window.setTimeout(() => {
        if (!stopped && follow) root.scrollTo({ top: 0, behavior: "smooth" });
      }, 480);
    });
  }

  function parentReady(job: Job) {
    let parent = job.node.parentElement?.closest<HTMLElement>(containers);
    while (parent) {
      const ancestor = jobs.get(parent);
      if (ancestor && !ancestor.framed) return false;
      parent = parent.parentElement?.closest<HTMLElement>(containers);
    }
    return true;
  }

  const taskNode = (task: DrawTask) => task.row ?? task.job.node;

  function inBand(task: DrawTask, top: number, bottom: number) {
    const rect = taskNode(task).getBoundingClientRect();
    return (rect.width > 0 || rect.height > 0) && rect.top < bottom - 6 && rect.bottom > top + 6;
  }

  function rest() {
    // 有真实待画内容时，完成工作的指针立即消失；所有任务暂时画完且流未结束时，
    // 仅保留最后一只已有画笔呼吸等待下一批，避免一堆闲置的装饰性指针。
    const waiting = !busy() && ![...jobs.values()].some(pending) && root.hasAttribute("data-workbench-loading");
    const keeper = waiting ? lanes.find(lane => lane.previous) : undefined;
    for (const lane of lanes) {
      if (lane.busy) continue;
      lane.cursor.style.opacity = lane === keeper ? "1" : "0";
      if (lane === keeper) lane.cursor.setAttribute("data-paused", "");
      else lane.cursor.removeAttribute("data-paused");
    }
  }

  async function drawTask(task: DrawTask, lane: Lane, offset: number) {
    const { job, row } = task;
    lane.busy = true;
    const series = row && strokeSeries(row);
    const label = row && isLabelInk(row);
    if (series) { activeSeries.add(series); preferredLane.set(series, lane.id); }
    if (row) {
      job.pending = job.pending.filter(item => item !== row);
      job.activeRows++;
      if (label) job.activeLabels++;
    } else {
      job.frameBusy = true;
    }
    lane.cursor.removeAttribute("data-paused");
    try {
      if (row) await drawRow(job, row, lane, offset);
      else await drawFrame(job, lane, offset);
    } finally {
      if (series) activeSeries.delete(series);
      if (row) {
        job.activeRows--;
        if (label) {
          job.activeLabels--;
          if (!stopped && root.contains(row)) job.labelWritten = true;
        }
      } else job.frameBusy = false;
      lane.busy = false;
      if (!stopped) {
        if (root.contains(job.node) && job.framed && !job.pending.length && !job.activeRows) complete(job);
        lane.cursor.style.opacity = "0";
        pump();
        rest();
        finishIfReady();
      }
    }
  }

  function pump() {
    if (stopped || pumping) return;
    const ready: DrawTask[] = [];
    const queuedSeries = new Set<object>();
    for (const job of jobs.values()) {
      if (!root.contains(job.node) || !parentReady(job)) continue;
      job.pending = job.pending.filter(row => root.contains(row));
      if (!job.framed) {
        if (!job.frameBusy) ready.push({ job });
      } else {
        // Ink is a natural pipeline inside each chart as well: place its real
        // title/indicator first, then draw the actual geometry while later
        // labels and independent containers continue. No timer or fake hold.
        const waitingForLabel = job.node.hasAttribute("data-workbench-chart") && !job.labelWritten &&
          (job.activeLabels > 0 || job.pending.some(isLabelInk));
        for (const row of job.pending) {
          if (waitingForLabel && isGraphicInk(row)) continue;
          const series = strokeSeries(row);
          if (series && (activeSeries.has(series) || queuedSeries.has(series))) continue;
          if (series) queuedSeries.add(series);
          ready.push({ job, row });
        }
      }
    }
    if (!ready.length) return;
    // Wait until the active region finishes before scrolling to another screen.
    const panel = root.getBoundingClientRect();
    let bandTop = panel.top;
    let bandBottom = panel.bottom;
    if (follow && !busy() && !ready.some(task => inBand(task, bandTop, bandBottom))) {
      const first = taskNode(ready[0]).getBoundingClientRect();
      root.scrollBy({ top: first.top - panel.top - 16, behavior: "smooth" });
      bandTop = first.top - 16;
      bandBottom = bandTop + root.clientHeight;
    }
    const batch = follow ? ready.filter(task => inBand(task, bandTop, bandBottom)) : ready;
    const candidates = batch.length ? batch : busy() ? [] : [ready[0]];
    // Pipeline frames and content instead of reserving every cursor for a giant
    // layout-only wave. Each finished frame frees capacity for another real
    // container while its own content is being drawn by other workers.
    const activeFrames = [...jobs.values()].filter(job => job.frameBusy).length;
    const waitingFrames = candidates.filter(task => !task.row).length;
    const frameConcurrency = Math.min(4, Math.max(2, Math.ceil((activeFrames + waitingFrames) / 2)));
    let freeFrames = Math.max(0, frameConcurrency - activeFrames);
    const eligible = candidates.filter(task => task.row || freeFrames-- > 0);
    const continuing = (task: DrawTask) => {
      const series = task.row && strokeSeries(task.row);
      const previous = series ? preferredLane.get(series) : undefined;
      return previous !== undefined && !lanes[previous]?.busy;
    };
    // Give the next real container its permitted frame slot before a very
    // detailed chart can occupy every worker. Other fresh content is served
    // round-robin across actual modules rather than draining a single module.
    const order = new Map<DrawTask, number>();
    const perJob = new Map<Job, number>();
    for (const task of eligible) {
      const rank = perJob.get(task.job) ?? 0;
      order.set(task, rank);
      perJob.set(task.job, rank + 1);
    }
    const priority = (task: DrawTask) => task.row ? continuing(task) ? 1 : 2 : 0;
    eligible.sort((a, b) => priority(a) - priority(b) || order.get(a)! - order.get(b)!);
    // 元素是真实布局中的独立绘制任务，按视口与可用工作分配，不强制固定数量。
    const desired = Math.min(MAX_LANES, eligible.length + lanes.filter(lane => lane.busy).length);
    while (lanes.length < desired) addLane(lanes.length);
    const reserved = new Set(eligible.flatMap(task => {
      const series = task.row && strokeSeries(task.row);
      const id = series ? preferredLane.get(series) : undefined;
      return id !== undefined && !lanes[id]?.busy ? [id] : [];
    }));
    let index = 0;
    pumping = true;
    // A continuing series keeps its own cursor when available, so successive bars
    // are visibly drawn by the same worker, rather than a different color every time.
    for (const task of eligible) {
      const series = task.row && strokeSeries(task.row);
      const preferred = series ? preferredLane.get(series) : undefined;
      const lane = preferred !== undefined && !lanes[preferred]?.busy
        ? lanes[preferred] : lanes.find(candidate => !candidate.busy && !reserved.has(candidate.id))
          ?? lanes.find(candidate => !candidate.busy);
      if (!lane) break;
      void drawTask(task, lane, (index++ % STAGGER_GROUP) * STAGGER_MS);
    }
    pumping = false;
  }

  function reveal() {
    for (const [node, job] of jobs) {
      if (!root.contains(node)) {
        jobs.delete(node);
        if (job.started && job.title && root.hasAttribute("data-workbench-loading")) step(job, `撤回「${job.title}」`, "react-execute", true);
      }
    }
    for (const module of root.querySelectorAll<HTMLElement>(modules)) {
      // Section 中的表格、列表等共同构成该区的内容；嵌套图表/分区才是独立工作区域。
      if (module.matches(blocks) && module.parentElement?.closest(containers)) continue;
      if (jobs.has(module)) continue;
      const title = module.querySelector("header span, [data-section-heading] h3")?.textContent?.trim() ?? "";
      jobs.set(module, { node: module, title, started: false, framed: false, frameBusy: false, activeRows: 0, activeLabels: 0, labelWritten: false, pending: [] });
      module.setAttribute("data-building-module", "");
      module.setAttribute("data-shell-pending", "");
    }
    for (const [module, job] of jobs) {
      for (const row of module.querySelectorAll<HTMLElement>(rows)) {
        // 不将嵌套模块的内容交给父级光标重复画。
        let owner = row.closest<HTMLElement>(modules);
        while (owner && !jobs.has(owner)) owner = owner.parentElement?.closest<HTMLElement>(modules) ?? null;
        if (owner !== module) continue;
        for (const part of paintParts(row)) {
          if (seenRows.has(part)) continue;
          seenRows.add(part);
          part.setAttribute("data-ink-pending", "");
          job.pending.push(part);
        }
      }
    }
    // 同一轮 DOM 更新的全部节点先隐藏，再并行派发，避免逐个结点出现前闪现终态。
    pump();
  }
  const observer = new MutationObserver(() => { reveal(); finishIfReady(); });
  observer.observe(root, { childList: true, subtree: true, attributeFilter: ["data-workbench-loading"] });
  reveal();
  return () => {
    stopped = true;
    cancelAnimationFrame(finishFrame);
    clearTimeout(returnTimer);
    controls.abort();
    observer.disconnect();
    clearVisualClock();
    for (const animation of animations.keys()) animation.cancel();
    lanes.forEach(lane => lane.cursor.remove());
    root.querySelectorAll("[data-shell-pending], [data-ink-pending], [data-ink-drawing], [data-building-module]").forEach(node => {
      node.removeAttribute("data-shell-pending");
      node.removeAttribute("data-ink-pending");
      node.removeAttribute("data-ink-drawing");
      node.removeAttribute("data-building-module");
    });
    root.querySelectorAll("[data-module-draw], [data-module-sweep]").forEach(node => node.remove());
  };
}
