import type { DrawingGroup, ToolKind } from "../chat/types";
import { playModuleBorderSweep } from "../components/workbench-nav-fly";

const modules = "[data-workbench-chart], [data-workbench-section], [data-workbench-table], [data-workbench-list], [data-workbench-progress], [data-workbench-timeline], [data-workbench-fields]";
const chartSteps: Record<string, string> = {
  area: "绘制累计面积图", bars: "绘制分周柱状图", line: "连接每周数据点",
  trend: "叠加柱状图和趋势线", rings: "绘制目标进度环", donut: "按占比分配圆环",
  radar: "绘制评分雷达图", funnel: "按阶段绘制转化漏斗", heatmap: "按交付量填充日历色阶",
};
function drawingSummary(title: string, kind?: string) {
  const subject = `「${title}」`;
  switch (kind) {
    case "area": return `我会用面积图展示${subject}的变化。`;
    case "bars": return `接下来，用柱状图对比${subject}。`;
    case "line": return `我会用折线呈现${subject}的走势。`;
    case "trend": return `我会把${subject}和移动平均线放在一起对照。`;
    case "rings": return `我会分项展示${subject}。`;
    case "donut": return `我会用占比说明${subject}。`;
    case "radar": return `我会对比${subject}的各个维度。`;
    case "funnel": return `我会在${subject}中标出各阶段的转化率。`;
    case "heatmap": return `我会按日期展示${subject}的高低。`;
    default: return `我会整理${subject}的内容。`;
  }
}

const rows = "[data-chart-ink], [data-section-heading], li, tr";

function overlay(name: string) {
  const node = document.createElement("div");
  node.setAttribute(name, "");
  node.setAttribute("aria-hidden", "true");
  return node;
}

function selection(element: HTMLElement) {
  const frame = overlay("data-module-draw");
  for (const corner of ["top-left", "top-right", "bottom-left", "bottom-right"]) {
    const handle = document.createElement("span");
    handle.dataset.corner = corner;
    frame.appendChild(handle);
  }
  element.appendChild(frame);
  return frame;
}

// 短文本只画到最后一个字，进度条和表格则画满整行。
function inkWidth(row: HTMLElement, width: number) {
  if (row.matches("tr, [data-chart-ink]") || row.closest("[data-workbench-progress], [data-workbench-fields]")) return width;
  const range = document.createRange();
  const left = row.getBoundingClientRect().left;
  let end = left;
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    range.selectNodeContents(walker.currentNode);
    end = Math.max(end, range.getBoundingClientRect().right);
  }
  return Math.min(width, Math.max(24, end - left + 8));
}

/** 只覆盖真实排版，不给模块增加间距。流式追加的行接在同一个指针后面。 */
export function drawPreview(root: HTMLElement, report?: (groups: DrawingGroup[]) => void) {
  let groups: DrawingGroup[] = [];
  function step(title: string, label: string, icon: ToolKind, done = false) {
    if (!report || stopped) return;
    const last = groups.at(-1);
    const append = last?.title === title && !last.done;
    if (append && last.actions.at(-1)?.label === label) return;
    const actions = [...(append ? last.actions : []), { label, icon }];
    const summary = append ? last.summary : done ? "我会调整这个模块的展示方式。" : drawingSummary(title, active?.dataset.workbenchChart);
    groups = [...(append ? groups.slice(0, -1) : groups), { title, summary, actions, done }];
    report(groups);
  }
  function complete() {
    const last = groups.at(-1);
    if (!report || stopped || !last || last.done) return;
    groups = [...groups.slice(0, -1), { ...last, done: true }];
    report(groups);
  }
  const titles = new Map<HTMLElement, string>();
  let active: HTMLElement | null = null;
  let finishFrame = 0;
  let returnTimer = 0;

  // 定稿可能比最后一笔先到。等选框、内容和最后一圈扫光都完成再回顶。
  function finishIfReady() {
    if (stopped || running || root.hasAttribute("data-workbench-loading") || root.querySelector("[data-module-sweep]")) return;
    cursor.removeAttribute("data-paused");
    cursor.style.opacity = "0";
    cancelAnimationFrame(finishFrame);
    finishFrame = requestAnimationFrame(() => {
      if (stopped || running || root.hasAttribute("data-workbench-loading") || root.querySelector("[data-module-sweep]")) return;
      observer.disconnect();
      returnTimer = window.setTimeout(() => {
        if (follow) root.scrollTo({ top: 0, behavior: "smooth" });
      }, 480);
    });
  }

  const cursor = overlay("data-workbench-cursor");
  root.appendChild(cursor);
  const seen = new WeakSet<HTMLElement>();
  let follow = true;
  const stopFollowing = () => { follow = false; };
  const controls = new AbortController();
  for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) {
    root.addEventListener(event, stopFollowing, { passive: true, signal: controls.signal });
  }
  const queue: HTMLElement[] = [];
  let running = false;
  let stopped = false;
  let previous = "";
  const animations = new Set<Animation>();

  function animate(node: HTMLElement, frames: Keyframe[], duration: number) {
    const animation = node.animate(frames, { duration, easing: "cubic-bezier(.35,0,.22,1)", fill: "both" });
    animations.add(animation);
    return animation.finished.catch(() => undefined).then(() => {
      animations.delete(animation);
      animation.cancel();
    });
  }

  // 指针停在上一笔末端。短暂停顿和等待下一批快照沿用同一节奏。
  function rest() {
    cursor.style.opacity = "1";
    cursor.setAttribute("data-paused", "");
  }

  // 第三张先在下一行按最终宽度画好，再从标题处提起。真实节点只移动一次。
  function stageCard(node: HTMLElement) {
    const grid = node.parentElement?.parentElement;
    if (!node.matches(".wb-chart") || !node.parentElement?.matches("[data-workbench-grid-col]:nth-child(3)")
        || !grid?.matches('[data-workbench-grid][data-cols="3"]') || grid.clientWidth < 600
        || grid.children.length !== 3 || grid.querySelector(':scope > :not([data-span="1"])')) return;
    grid.style.setProperty("--card-gap", getComputedStyle(grid).columnGap);
    node.setAttribute("data-staged-card", "");
  }

  async function placeCard(card: HTMLElement, title: string) {
    const grid = card.parentElement?.parentElement;
    if (!grid || !root.contains(card)) return;
    step(title, "拖到右上角，调整为三列布局", "react-execute");
    const box = card.getBoundingClientRect();
    const panel = root.getBoundingClientRect();
    const grip = `translate(${box.left - panel.left + root.scrollLeft + 54}px, ${box.top - panel.top + root.scrollTop + 28}px)`;
    cursor.style.transform = grip;
    await animate(cursor, [{ transform: previous }, { transform: grip }], 320);
    if (stopped || !root.contains(card)) return;
    cursor.style.opacity = "0";
    card.setAttribute("data-dragging", "");
    const gap = parseFloat(getComputedStyle(grid).columnGap);
    const columns = (width: number) => `${width}px ${width}px`;
    await Promise.all([
      animate(grid, [
        { gridTemplateColumns: columns((grid.clientWidth - gap) / 2) },
        { gridTemplateColumns: columns((grid.clientWidth - 2 * gap) / 3) },
      ], 1050),
      animate(card, [
        { transform: getComputedStyle(card).transform },
        { transform: "translate(-29%, 98%) rotate(-1.5deg)", offset: .22 },
        { transform: "translate(0, 0)" },
      ], 1050),
    ]);
    card.removeAttribute("data-dragging");
    card.removeAttribute("data-staged-card");
    grid.style.removeProperty("--card-gap");
    if (stopped || !root.contains(card)) return;
    const final = card.getBoundingClientRect();
    previous = `translate(${final.left - panel.left + root.scrollLeft + 54}px, ${final.top - panel.top + root.scrollTop + 28}px)`;
    cursor.style.transform = previous;
    cursor.style.opacity = "1";
    playModuleBorderSweep(card);
  }

  async function draw() {
    if (running) return;
    running = true;
    while (queue.length && !stopped) {
      const node = queue.shift()!;
      if (!root.contains(node)) continue;
      const module = node.closest<HTMLElement>("[data-building-module]");
      if (!module) continue;
      const title = titles.get(module) || "工作台内容";
      const kind = module.dataset.workbenchChart;
      if (module !== active) {
        complete();
        active = module;
      }
      if (node === module) step(title, "设置模块位置和尺寸", "react-execute");
      else if (node.matches(".wb-stat")) step(title, kind === "trend" ? "计算四期移动平均值" : kind === "heatmap" ? "汇总每日交付量" : "计算本周数值与环比", "react-analyze");
      else if (node.matches("footer, button")) step(title, "配置图例与标注", "react-check");
      else if (!node.matches("header, [data-section-heading]")) {
        step(title, chartSteps[kind ?? ""] ?? "填入模块内容", "react-generate");
      }
      if (node.matches(".wb-plot, .wb-wheel") && previous && root.hasAttribute("data-workbench-loading")) {
        rest();
        await new Promise(resolve => window.setTimeout(resolve, 1800));
        if (stopped || !root.contains(node)) continue;
      }
      cursor.removeAttribute("data-paused");
      if (follow && node.hasAttribute("data-building-module")) {
        const bottom = node.getBoundingClientRect().bottom - root.getBoundingClientRect().bottom;
        if (bottom > 0) root.scrollBy({ top: bottom + 24, behavior: "smooth" });
      }
      node.removeAttribute("data-chart-arriving");
      const box = node.getBoundingClientRect();
      const panel = root.getBoundingClientRect();
      const isModule = node.hasAttribute("data-building-module");
      const x = box.left - panel.left + root.scrollLeft;
      const y = box.top - panel.top + root.scrollTop;
      const width = isModule ? box.width : inkWidth(node, box.width);
      const height = isModule ? box.height : box.height * (node.closest("[data-workbench-progress]") ? 0.9 : 0.6);
      const start = `translate(${x}px, ${isModule ? y : y + height}px)`;
      const end = `translate(${x + width}px, ${y + height}px)`;
      cursor.style.transform = start;
      cursor.style.opacity = "1";
      if (previous) await animate(cursor, [{ transform: previous }, { transform: start }], 140);
      if (stopped) break;
      const frame = isModule ? selection(node) : null;
      const duration = isModule ? 600 : Math.min(480, 260 + width * 0.3);
      const paint = frame
        ? animate(frame, [{ width: "0%", height: "0%" }, { width: "100%", height: "100%" }], duration)
        : animate(node, [
          { clipPath: "inset(-8px 100% -8px -16px)" },
          { clipPath: `inset(-8px ${Math.max(0, box.width - width)}px -8px -16px)` },
        ], duration);
      node.removeAttribute("data-ink-pending");
      cursor.style.transform = end;
      if (frame) {
        // 光标直接贴住选框角点，避免宽高动画与合成层变换相差一帧。
        cursor.style.opacity = "0";
        await paint;
      } else {
        await Promise.all([paint, animate(cursor, [{ transform: start }, { transform: end }], duration)]);
      }
      previous = end;
      frame?.remove();
      if (module.hasAttribute("data-staged-card")) {
        if (!stopped && !module.contains(queue[0] ?? null)) await placeCard(module, title);
      } else if (isModule && !stopped && root.contains(node)) playModuleBorderSweep(node);
    }
    if (previous && root.hasAttribute("data-workbench-loading")) rest();
    else cursor.style.opacity = "0";
    running = false;
    complete();
    active = null;
    finishIfReady();
  }

  function reveal() {
    for (const [module, title] of titles) {
      if (!root.contains(module)) {
        titles.delete(module);
        if (title && root.hasAttribute("data-workbench-loading")) step(title, `撤回「${title}」`, "react-execute", true);
      }
    }
    for (const module of root.querySelectorAll<HTMLElement>(modules)) {
      if (module.parentElement?.closest("[data-workbench-section]")) continue;
      if (!seen.has(module)) {
        seen.add(module);
        titles.set(module, module.querySelector("header span, [data-section-heading] h3")?.textContent?.trim() ?? "");
        module.setAttribute("data-building-module", "");
        if (module.matches(".wb-chart")) module.setAttribute("data-chart-arriving", "");
        stageCard(module);
        queue.push(module);
      }
      for (const row of module.querySelectorAll<HTMLElement>(rows)) {
        if (seen.has(row)) continue;
        seen.add(row);
        row.setAttribute("data-ink-pending", "");
        queue.push(row);
      }
    }
    if (queue.length) void draw();
  }
  const observer = new MutationObserver(() => {
    reveal();
    finishIfReady();
  });
  observer.observe(root, { childList: true, subtree: true, attributeFilter: ["data-workbench-loading"] });
  reveal();
  return () => {
    stopped = true;
    cancelAnimationFrame(finishFrame);
    clearTimeout(returnTimer);
    controls.abort();
    root.querySelectorAll<HTMLElement>("[data-staged-card]").forEach(card => {
      card.parentElement?.parentElement?.style.removeProperty("--card-gap");
      card.removeAttribute("data-dragging");
      card.removeAttribute("data-staged-card");
    });
    root.querySelectorAll("[data-chart-arriving]").forEach(node => node.removeAttribute("data-chart-arriving"));
    observer.disconnect();
    for (const animation of animations) animation.cancel();
    cursor.remove();
    root.querySelectorAll("[data-ink-pending]").forEach(node => node.removeAttribute("data-ink-pending"));
    root.querySelectorAll("[data-module-draw]").forEach(node => node.remove());
  };
}
