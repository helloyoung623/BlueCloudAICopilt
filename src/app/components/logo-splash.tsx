import { useEffect, useRef } from "react";

// 启动页 logo 粒子动画：粒子从四周带弧度汇聚成品牌 logo，随后淡淡外溢消散。
// 移植自独立预览页 logo-particles_1.html，逻辑保持一致；去掉预览用的「重播」按钮，
// 改由外层在动画结束时卸载本组件并进入产品。

const S = 420;
const OX = 160;
const OY = 160;
const CX = 210;
const CY = 210;

const TEAL = "M34.7303 39.977L24.7306 49.9767L34.7303 59.9765L24.7296 69.9763L4.7301 49.9767L24.7306 29.9772L34.7303 39.977Z";
const BLUE = "M94.7299 39.977L84.7301 49.9767L94.7299 59.9765L72.7297 81.9767C68.3114 86.395 61.148 86.3949 56.7297 81.9766L34.7304 59.9765L44.7301 49.9767L34.7304 39.977L24.7306 49.9767L56.7297 17.9769C61.148 13.5585 68.3114 13.5585 72.7297 17.9768L94.7299 39.977ZM44.7301 49.9767L64.7297 69.9763L84.7301 49.9767L64.7297 29.9772L44.7301 49.9767Z";
const DEEP = "M34.7301 39.9768L44.7301 49.9768L34.7301 59.9767L24.7302 49.9768L34.7301 39.9768Z";

const DUR = 1.05;
export const SPLASH_END = 2.7;
const SPLASH_KEY = "wb:logo-splash-done";

/** 本次浏览器会话是否已经播过启动动画（同会话内不重复播放）。 */
export function hasSplashPlayed(): boolean {
  try {
    return window.sessionStorage.getItem(SPLASH_KEY) === "1";
  } catch {
    return false;
  }
}

export function markSplashPlayed(): void {
  try {
    window.sessionStorage.setItem(SPLASH_KEY, "1");
  } catch {
    // 隐私模式忽略
  }
}

function solid(g: CanvasRenderingContext2D, alpha: number, dpr: number) {
  g.save();
  g.globalAlpha = alpha;
  g.setTransform(dpr, 0, 0, dpr, OX * dpr, OY * dpr);
  g.fillStyle = "#00D6B9";
  g.fill(new Path2D(TEAL));
  g.fillStyle = "#1E63F5";
  g.fill(new Path2D(BLUE), "evenodd");
  g.fillStyle = "#0E45CF";
  g.fill(new Path2D(DEEP));
  g.restore();
}

type Particle = { tx: number; ty: number; sx: number; sy: number; c: string; r: number; dl: number; sw: number; ph: number };
type Burst = { x: number; y: number; ang: number; dist: number; c: string; r: number; dl: number };

// 采样和随机数只做一次，组件卸载/重播不重复计算。
let cache: { particles: Particle[]; bursts: Burst[] } | null = null;

function buildParticles(): { particles: Particle[]; bursts: Burst[] } {
  if (cache) return cache;

  const off = document.createElement("canvas");
  off.width = off.height = S;
  const og = off.getContext("2d", { willReadFrequently: true })!;
  og.save();
  og.setTransform(1, 0, 0, 1, OX, OY);
  og.fillStyle = "#00D6B9";
  og.fill(new Path2D(TEAL));
  og.fillStyle = "#1E63F5";
  og.fill(new Path2D(BLUE), "evenodd");
  og.fillStyle = "#0E45CF";
  og.fill(new Path2D(DEEP));
  og.restore();

  const img = og.getImageData(0, 0, S, S).data;
  let seed = 7;
  const rnd = () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const particles: Particle[] = [];
  const step = 1.4;
  for (let y = 0; y < S; y += step) {
    for (let x = 0; x < S; x += step) {
      const jx = x + (rnd() - 0.5) * step;
      const jy = y + (rnd() - 0.5) * step;
      const i = ((jy | 0) * S + (jx | 0)) * 4;
      if (img[i + 3] > 200) {
        const a = rnd() * 6.283;
        const r = 70 + rnd() * 60;
        const tx = jx;
        const ty = jy;
        const d = Math.hypot(tx - CX, ty - CY);
        particles.push({
          tx,
          ty,
          sx: CX + Math.cos(a) * r,
          sy: CY + Math.sin(a) * r,
          c: `rgb(${img[i]},${img[i + 1]},${img[i + 2]})`,
          r: 0.65 + rnd() * 0.55,
          dl: 0.1 + rnd() * 0.3 + (d / 110) * 0.12,
          sw: (rnd() - 0.5) * 2 * 22,
          ph: rnd(),
        });
      }
    }
  }

  const bursts: Burst[] = [];
  for (let k = 0; k < 170; k++) {
    const q = particles[(rnd() * particles.length) | 0];
    const ang = Math.atan2(q.ty - CY, q.tx - CX);
    bursts.push({
      x: q.tx,
      y: q.ty,
      ang: ang + (rnd() - 0.5) * 0.6,
      dist: 15 + rnd() * 30,
      c: q.c,
      r: 0.6 + rnd() * 0.7,
      dl: rnd() * 0.25,
    });
  }

  cache = { particles, bursts };
  return cache;
}

const cl = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const sm = (a: number, b: number, t: number) => {
  const v = cl((t - a) / (b - a));
  return v * v * (3 - 2 * v);
};

function render(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  dpr: number,
  particles: Particle[],
  bursts: Burst[],
  t: number,
) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const s = sm(1.15, 1.7, t);
  const fadeIn = sm(0, 0.5, t);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  for (const p of particles) {
    const q = cl((t - p.dl) / DUR);
    const e = 1 - Math.pow(1 - q, 3.2);
    const dx = p.tx - p.sx;
    const dy = p.ty - p.sy;
    const len = Math.hypot(dx, dy) || 1;
    const curve = Math.sin(q * Math.PI) * p.sw;
    let x = p.sx + dx * e + (-dy / len) * curve;
    let y = p.sy + dy * e + (dx / len) * curve;
    // 未启动的粒子在原地轻微漂浮
    if (q === 0) {
      x += Math.sin(t * 2 + p.ph * 6.283);
      y += Math.cos(t * 2.3 + p.ph * 6.283);
    }
    const alpha = fadeIn * (1 - cl((s - 0.6) / 0.4)) * (0.35 + 0.65 * cl(e * 1.4 + 0.2));
    if (alpha <= 0.01) continue;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = p.c;
    ctx.beginPath();
    ctx.arc(x, y, p.r * (0.8 + 0.5 * e), 0, 6.283);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  if (s > 0) solid(ctx, s, dpr);

  // 落定后的粒子外溢
  for (const b of bursts) {
    const u = cl((t - 1.5 - b.dl) / 0.9);
    if (u <= 0 || u >= 1) continue;
    const ee = 1 - Math.pow(1 - u, 2.5);
    ctx.globalAlpha = 0.75 * (1 - u);
    ctx.fillStyle = b.c;
    ctx.beginPath();
    ctx.arc(b.x + Math.cos(b.ang) * b.dist * ee, b.y + Math.sin(b.ang) * b.dist * ee, b.r * (1 - u * 0.7), 0, 6.283);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

export default function LogoSplash({ onDone }: { onDone: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const doneRef = useRef(false);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useEffect(() => {
    const finish = () => {
      if (doneRef.current) return;
      doneRef.current = true;
      onDoneRef.current();
    };

    const canvas = canvasRef.current;
    if (!canvas) {
      finish();
      return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = S * dpr;
    canvas.height = S * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      finish();
      return;
    }
    const { particles, bursts } = buildParticles();

    // 减弱动画偏好：直接显示终态，短暂驻留后进入产品
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      render(ctx, canvas, dpr, particles, bursts, SPLASH_END);
      const id = window.setTimeout(finish, 160);
      return () => window.clearTimeout(id);
    }

    let raf = 0;
    const t0 = performance.now();
    const frame = (now: number) => {
      const t = Math.min((now - t0) / 1000, SPLASH_END);
      render(ctx, canvas, dpr, particles, bursts, t);
      if (t < SPLASH_END) {
        raf = requestAnimationFrame(frame);
      } else {
        finish();
      }
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div
      data-logo-splash
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9999,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#ffffff",
      }}
    >
      <canvas
        ref={canvasRef}
        style={{
          width: "min(420px, 100vw)",
          height: "min(420px, 100vw)",
          display: "block",
          transform: "translateY(-100px)",
        }}
      />
    </div>
  );
}
