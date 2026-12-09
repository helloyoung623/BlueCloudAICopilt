/*
 * ripple-engine.ts — 移植自 Fabric Kit 的 Ripple（https://fabrickit.org/docs/ripple）。
 * 一颗 1-bit 点阵球，表面像布料一样起伏：褶皱从球面上扫过，点被挤进褶里、
 * 褶的一侧迎光另一侧落进阴影。每个点大小相同，亮暗由「开/关的点有多少」决定，
 * 用 8×8 有序抖动图案铺在球面上。2D canvas（不用 WebGL），一页可以放很多个。
 *
 *   const r = new RippleEngine(rootEl, { state: "thinking", size: 64 });
 *   r.set({ state: "done" });
 *
 *   idle       一道缓慢柔软的褶子漂过
 *   listening  细密波纹随声音起伏（level 0–1，不给就自己编）
 *   thinking   褶皱一道追着一道扫过球面
 *   searching  一道锐利的褶子来回扫
 *   speaking   随语句微微涨缩，一道软褶滚过
 *   done       平滑静止
 *   error      整颗球变红
 * 状态之间是混合过渡，不会硬切；prefers-reduced-motion 时降到极慢速（不硬停：
 * 加载指示器一停就成了「静态图」，用户只会以为卡死）；离开视口或标签页隐藏时停帧。
 * 原实现靠 mount.js 全局劫持 EventTarget 做清理，
 * 这里改成类自己记录监听与观察者，destroy() 精确回收，不污染全局。
 */

export type RippleState = "idle" | "listening" | "thinking" | "searching" | "speaking" | "done" | "error";

type ModeParams = {
  fold: number;
  chase: number;
  sweep: number;
  fine: number;
  swell: number;
  red: number;
  spin: number;
  pace: number;
};

type Dot = { x: number; y: number; z: number; th: number; ph: number };

export type RippleOptions = {
  state?: RippleState;
  size?: number;
  speed?: number;
  paused?: boolean;
  level?: number;
};

// 这个尺寸的球该有多少点（小球按比例更密），以及半径占盒子的比例
// 原组件按 20 / 64 两档调参、点数上限 6400；大尺寸（工作台 240px）沿用它会让
// 点间距被拉到 6px 以上，球面变成稀疏的网格、露出大片空洞，所以上限放到 16000。
const dotsFor = (size: number): number =>
  Math.round(size <= 32 ? size * size * 1.6 : Math.min(16000, size * size * (size <= 64 ? 0.6 : 0.42)));
const RADIUS = 0.43;
// 褶皱扫过球面的角度（弧度，从水平算起）：略微斜一点，像布料
const ANGLE = 0.55;

// 每个状态对球的要求（逐步混合过去，不会跳）
//   fold 褶皱深浅；chase thinking 的第二道褶；sweep searching 的来回扫；
//   fine 声音波纹；swell 语句涨缩；red 变红；spin 自转；pace 褶皱移动快慢
const MODES: Record<RippleState, ModeParams> = {
  idle: { fold: 0.55, chase: 0, sweep: 0, fine: 0, swell: 0, red: 0, spin: 0.16, pace: 0.35 },
  listening: { fold: 0.15, chase: 0, sweep: 0, fine: 1, swell: 0, red: 0, spin: 0.1, pace: 0.3 },
  thinking: { fold: 1, chase: 1, sweep: 0, fine: 0, swell: 0, red: 0, spin: 0.26, pace: 0.85 },
  searching: { fold: 0.9, chase: 0, sweep: 1, fine: 0, swell: 0, red: 0, spin: 0.14, pace: 0.6 },
  speaking: { fold: 0.5, chase: 0, sweep: 0, fine: 0, swell: 1, red: 0, spin: 0.14, pace: 0.6 },
  done: { fold: 0, chase: 0, sweep: 0, fine: 0, swell: 0, red: 0, spin: 0.05, pace: 0.3 },
  error: { fold: 0, chase: 0, sweep: 0, fine: 0, swell: 0, red: 1, spin: 0.03, pace: 0.3 },
};

// 8×8 有序抖动矩阵（64 个阈值，细密的组合权重最大：分布更均匀）
const BAYER = (() => {
  const b = [0, 2, 3, 1];
  const out = new Float32Array(64);
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      let v = 0;
      for (let s = 1; s <= 4; s <<= 1) v = v * 4 + b[(((y / s) & 1) << 1) | ((x / s) & 1)];
      out[y * 8 + x] = (v + 0.5) / 64;
    }
  }
  return out;
})();

/** 把 CSS 颜色（hex 或 rgb）解析成 [r, g, b] */
const rgbOf = (value: string): number[] => {
  const s = (value || "").trim();
  if (s.startsWith("#")) {
    const h = s.length === 4 ? s.slice(1).split("").map(c => c + c).join("") : s.slice(1, 7);
    return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
  }
  const m = s.match(/[\d.]+/g);
  return m ? m.slice(0, 3).map(Number) : [224, 224, 224];
};

/** 在单位球面上均匀铺 n 个点，每个点带上抖动阈值（8×8 矩阵按经纬度贴上去） */
const sphere = (n: number): Dot[] => {
  const out: Dot[] = [];
  const cols = Math.round(Math.sqrt(n) * 2);
  const rows = Math.round(Math.sqrt(n));
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(1 - y * y);
    const a = i * 2.399963;
    const x = r * Math.cos(a);
    const z = r * Math.sin(a);
    const u = Math.floor((Math.atan2(z, x) / (2 * Math.PI) + 0.5) * cols);
    const v = Math.floor((Math.asin(y) / Math.PI + 0.5) * rows);
    out.push({ x, y, z, th: 0.03 + 0.94 * BAYER[(v & 7) * 8 + (u & 7)], ph: (i * 1.7) % 6.283 });
  }
  return out;
};

// 光：偏左上、大部分朝前（脸是亮的，褶皱造出阴影）
const LIGHT = (() => {
  const v = [-0.4, -0.45, 0.8];
  const l = Math.hypot(v[0], v[1], v[2]);
  return v.map(x => x / l);
})();

export class RippleEngine {
  private root: HTMLElement;
  private canvas: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  private reduce: MediaQueryList;
  private t = 0;
  private spin = 0.4;
  private run = 0.6;
  private p: ModeParams;
  private raf = 0;
  private last = 0;
  private visible = true;
  private state: RippleState = "thinking";
  private size = 64;
  private dpr = 1;
  private dots: Dot[] = [];
  private dotRadius = 1;
  private speed = 1;
  private paused = false;
  private level?: number;
  private colours: { th: string; ink: number[]; danger: number[] } | null = null;
  private io: IntersectionObserver;
  private themes: MutationObserver;
  private onVisibility: () => void;
  private watchdog = 0;
  /** 已画出的动画帧数；只用于诊断「球看起来不动」 */
  private frames = 0;

  constructor(root: HTMLElement, { state = "thinking", size = 64, speed = 1, paused = false, level }: RippleOptions = {}) {
    this.root = root;
    const existing = root.querySelector("canvas");
    const canvas = existing ?? document.createElement("canvas");
    if (!existing) root.appendChild(canvas);
    this.canvas = canvas as HTMLCanvasElement;
    const ctx = this.canvas.getContext("2d");
    if (!ctx) throw new Error("Ripple: 2d canvas context unavailable");
    this.g = ctx;
    this.reduce = matchMedia("(prefers-reduced-motion: reduce)");
    this.p = { ...MODES[state] };
    this.set({ state, size, speed, paused, level });
    this.io = new IntersectionObserver(([entry]) => {
      // 面板刚展开（宽度过渡）时 IO 可能先报一次 isIntersecting=false 且之后不再回调，
      // 信了它动画就停在第一帧、只能等 watchdog 1.5s 自纠（用户看到「球卡一两秒」）。
      // 报 false 的当下就用真实几何位置复核：元素其实有尺寸且在视口内就当可见。
      if (!entry.isIntersecting) {
        const r = this.root.getBoundingClientRect();
        const onScreen = r.width > 0 && r.height > 0
          && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
        this.visible = onScreen;
      } else {
        this.visible = true;
      }
      this.wake();
    });
    // 主题切换（页面级或上层容器）时用新墨色重画，静止状态也要重画
    this.themes = new MutationObserver(records => {
      if (records.some(r => r.target.contains(this.root))) this.draw();
    });
    this.themes.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"], subtree: true });
    this.io.observe(root);
    this.onVisibility = () => this.wake();
    document.addEventListener("visibilitychange", this.onVisibility);
    this.reduce.addEventListener?.("change", this.onVisibility);
    // IntersectionObserver 偶尔会在元素已经在屏幕里时报一次 not intersecting（面板刚展开、
    // 父级还在过渡时最容易），之后不再回调，动画就永远停在第一帧。这里兜一层：
    // 只要判定「不该跑」但其实在视口里，就自己纠正回来。
    this.watchdog = window.setInterval(() => {
      if (this.raf || this.paused) return;
      const r = this.root.getBoundingClientRect();
      const onScreen = r.width > 0 && r.height > 0
        && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
      if (onScreen) { this.visible = true; this.wake(); }
    }, 1500);
  }

  /** 诊断快照：给「球看起来不动」这类问题定位用，不参与绘制 */
  snapshot(): { running: boolean; paused: boolean; visible: boolean; hidden: boolean; reduce: boolean; frames: number } {
    return {
      running: this.running,
      paused: this.paused,
      visible: this.visible,
      hidden: document.hidden,
      reduce: this.reduce.matches,
      frames: this.frames,
    };
  }

  /** 任意修改 state / size / speed / paused / level */
  set({ state, size, speed, paused, level }: RippleOptions = {}): void {
    if (state && MODES[state]) this.state = state;
    if (speed != null) this.speed = Math.max(0, speed);
    if (paused != null) this.paused = paused;
    if (level !== undefined) this.level = level;
    if (size != null && size !== this.size) this.resize(size);
    this.root.dataset.state = this.state;
    this.colours = null;
    this.wake();
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    window.clearInterval(this.watchdog);
    this.watchdog = 0;
    this.io.disconnect();
    this.themes.disconnect();
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.reduce.removeEventListener?.("change", this.onVisibility);
  }

  private resize(size: number): void {
    this.size = size;
    this.dots = sphere(dotsFor(size));
    const dpr = Math.max(1, Math.min(3, devicePixelRatio || 1));
    this.dpr = dpr;
    this.canvas.width = this.canvas.height = Math.round(size * dpr);
    this.canvas.style.width = this.canvas.style.height = `${size}px`;
    const spacing = size * RADIUS * Math.sqrt((4 * Math.PI) / this.dots.length);
    this.dotRadius = Math.max(0.45 / dpr, spacing * (size > 128 ? 0.32 : 0.27));
  }

  private wake(): void {
    if (this.raf) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame(now => this.frame(now));
  }

  private get running(): boolean {
    // prefers-reduced-motion 不在这里硬停（会变成静态图，看着像卡死）：交给 frame() 降速
    return !this.paused && this.visible && !document.hidden;
  }

  private frame(now: number): void {
    this.raf = 0;
    // 减弱动态效果时降到 18% 速度：仍在呼吸，但不晃眼
    const damping = this.reduce.matches ? 0.18 : 1;
    const dt = Math.min(1 / 20, Math.max(0, (now - this.last) / 1000)) * this.speed * damping;
    this.last = now;
    if (!this.running) {
      Object.assign(this.p, MODES[this.state]);
      try {
        this.draw();
      } catch {
        /* 静止帧画失败也不该抛到 rAF 外面 */
      }
      return;
    }
    this.t += dt;
    const k = 1 - Math.exp(-dt * 3);
    const goal = MODES[this.state];
    for (const key of Object.keys(goal) as Array<keyof ModeParams>) {
      this.p[key] += (goal[key] - this.p[key]) * k;
    }
    this.spin += dt * this.p.spin;
    this.run += dt * this.p.pace;
    this.frames += 1;
    // 先排下一帧再画：draw() 里任何一次异常（主题色读不到、路径过大等）都不该把整条
    // 动画链带走——否则上一帧画完就永远停在那儿，看起来像「球卡死了」，控制台还只有一条错。
    this.raf = requestAnimationFrame(t => this.frame(t));
    try {
      this.draw();
    } catch {
      /* 这一帧画不出来就丢帧，下一帧继续 */
    }
  }

  /** 这一帧的褶皱：[横穿脸面的位置, 深度, 宽度]。每道褶从一侧跑出去、再从另一侧回来 */
  private creases(): Array<[number, number, number]> {
    const { p, t, run } = this;
    const out: Array<[number, number, number]> = [];
    const across = (s: number) => (((s % 3.2) + 3.2) % 3.2) - 1.6; // -1.6 … 1.6：两端都在脸外
    const travel = 1 - p.sweep;
    // 主褶：一路移动，或者（searching）在中间来回扫
    out.push([across(run) * travel + Math.sin(t * 1.3) * 0.85 * p.sweep, p.fold, 0.2 - 0.06 * p.sweep]);
    // thinking：第二道褶追着第一道，落后半圈
    if (p.chase > 0.01) out.push([across(run + 1.6), p.fold * p.chase * 0.85, 0.17]);
    return out;
  }

  private draw(): void {
    const { g, size, dpr, p, t } = this;
    // 主题的墨色（light：白底深点），主题变了就重新读
    const theme = this.root.closest("[data-theme]")?.getAttribute("data-theme") || "";
    if (!this.colours || this.colours.th !== theme) {
      const cs = getComputedStyle(this.root);
      this.colours = {
        th: theme,
        ink: rgbOf(cs.color),
        danger: rgbOf(cs.getPropertyValue("--fabric-danger") || "#ff7a7a"),
      };
    }
    const { ink, danger } = this.colours;
    const kr = Math.min(1, Math.max(0, p.red));
    const col = ink.map((v, i) => Math.round(v + (danger[i] - v) * kr)).join(",");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, size, size);

    const phrase = Math.max(0, Math.sin(t * 5.2) * 0.6 + Math.sin(t * 2.3 + 1) * 0.4);
    const level = this.level ?? 0.5 + 0.5 * Math.sin(t * 7.1) * Math.sin(t * 2.9 + 0.7);
    const c = size / 2;
    const R = size * RADIUS * (1 + 0.05 * p.swell * phrase);
    const cs = Math.cos(this.spin);
    const sn = Math.sin(this.spin);
    const tc = Math.cos(0.4);
    const ts = Math.sin(0.4);
    // 横穿褶皱的方向（在脸面上），以及顺着褶皱的方向
    const ax = Math.cos(ANGLE);
    const ay = Math.sin(ANGLE);
    const creases = this.creases();
    const on = new Path2D();
    const off = new Path2D();
    const r = this.dotRadius;

    for (const d of this.dots) {
      const x1 = d.x * cs + d.z * sn;
      const z1 = -d.x * sn + d.z * cs;
      const y2 = d.y * tc - z1 * ts;
      let x2 = x1;
      const z2 = d.y * ts + z1 * tc;
      if (z2 < 0.02) continue; // 背面看不见：实心球
      // ---- 布料：每道褶顶起一条脊，把附近的点拉进去，并让两侧的表面倾斜
      let lift = 0;
      let slope = 0;
      let pull = 0;
      const across = x2 * ax + y2 * ay;
      for (const [c0, depth, width] of creases) {
        if (depth < 0.01) continue;
        // 顺着褶的方向加一点起伏，免得像用尺子画的
        const along = -x2 * ay + y2 * ax;
        const dd = (across - c0 - 0.08 * Math.sin(along * 3.2 + t * 0.9)) / width;
        const bump = Math.exp(-dd * dd);
        lift += depth * 0.07 * bump;
        slope += depth * -2 * dd * bump * 0.9; // 脊的两侧：一面朝光、一面背光
        pull += depth * -dd * bump * width * 0.35; // 点被吸向脊（聚拢）
      }
      // listening：整张脸上跑细波纹
      if (p.fine > 0.01) {
        const w = Math.sin(across * 26 - t * 6 + Math.sin(t * 1.7) * 2) * p.fine * (0.3 + 0.7 * level);
        lift += 0.012 * w;
        slope += 0.55 * w * Math.cos(across * 26 - t * 6);
      }
      x2 += ax * pull;
      const y3 = y2 + ay * pull;
      const k = 1 + lift;
      // ---- 光照：球面自身的明暗，叠上褶皱坡度带来的朝向变化
      let nx = x2 - ax * slope * 1.3;
      let ny = y3 - ay * slope * 1.3;
      let nz = z2;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl;
      ny /= nl;
      nz /= nl;
      let lit = Math.max(0, nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]);
      lit *= 0.45 + 0.55 * Math.pow(z2, 0.7);
      lit = Math.min(0.98, lit * 1.02 + lift * 1.2);
      const px = c + x2 * R * k;
      const py = c + y3 * R * k;
      const threshold = p.fine > 0.01 ? d.th + p.fine * level * 0.12 * Math.sin(t * 9 + d.ph) : d.th;
      const target = lit > threshold ? on : off;
      target.moveTo(px + r, py);
      target.arc(px, py, r, 0, 6.2832);
    }
    g.fillStyle = `rgba(${col},${size <= 32 ? 0.08 : size > 128 ? 0.17 : 0.13})`;
    g.fill(off);
    g.fillStyle = `rgba(${col},0.82)`; // 略低于全不透明，亮着的点压在暗底上更柔
    g.fill(on);
  }
}
