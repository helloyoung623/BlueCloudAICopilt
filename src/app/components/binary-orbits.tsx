import { useEffect, useRef } from "react";

/**
 * 工作台预览区「生成中」动效，对齐 React Bits Pro「Binary Orbits」的 Mono 预设（浅色版）：
 * 白底上一枚倾斜的旋涡星系，三条旋臂由密集细点组成，核心团成一小块深灰，外缘自然变稀。
 *
 * 几何按参考图反推：盘面短轴/长轴 ≈ 0.57（tilt 55°），三臂从 r=0.14 起向外缠绕约 150°
 * （必须小于 120° 的臂间距才不会互相覆盖糊成一片），臂宽随半径展开，臂间只铺少量淡星，
 * 外缘用密度与透明度双重衰减收边，避免出现硬切直边。
 * 配色按浅色底反相：底 #FFFFFF、星点灰紫 #3A3548→#8A85A0、核心近黑。
 * 星点数量按容器面积缩放（预设 70000 是按大画布给的，800px 面板照搬会过密且掉帧）。
 */

const TAU = Math.PI * 2;

const BACKGROUND = "#FFFFFF";

/** 三臂 */
const ARMS = 3;
/** 盘面倾角：短轴 compressive 系数 ≈ 0.574 */
const TILT = (55 * Math.PI) / 180;
/** 屏幕滚转，让盘面略向右下倾斜 */
const ROLL = (6 * Math.PI) / 180;
/** 从臂起点到外缘的总缠绕（rad），约 150° */
const WIND = 2.6;
/** 臂起点半径 */
const ARM_R0 = 0.1;
/** 落在臂上的星点比例，其余铺在臂间（很淡） */
const ARM_SHARE = 0.74;
/** 核球星点占比 */
const CORE_SHARE = 0.1;
/** 盘面外的高厚（相对盘面半径） */
const THICKNESS = 0.012;

const SIN_LUT_SIZE = 512;
const SIN_LUT = new Float32Array(SIN_LUT_SIZE);
for (let i = 0; i < SIN_LUT_SIZE; i += 1) SIN_LUT[i] = Math.sin((i / SIN_LUT_SIZE) * TAU);

/** 按半径分档的颜色（避免出现硬边圆环） */
const BUCKET_COLORS = ["#3A3448", "#443E53", "#4E485D", "#585267", "#625C71", "#6C667B", "#766F85", "#807990"];

type Star = {
  /** 盘面坐标（未旋转、未倾斜），半径量纲 0..1 */
  px: number;
  py: number;
  /** 盘面外的高度 */
  pz: number;
  size: number;
  alpha: number;
  bucket: number;
  /** 闪烁相位（LUT 下标） */
  phase: number;
};

function gaussian() {
  let u = 0;
  let v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
}

function buildStars(count: number): Star[] {
  const stars: Star[] = [];
  const coreCount = Math.round(count * CORE_SHARE);

  // ---- 核球：三维高斯，投影后自然成椭圆团块 ----
  for (let i = 0; i < coreCount; i += 1) {
    const r = Math.abs(gaussian()) * 0.1;
    const theta = Math.random() * TAU;
    const z = gaussian() * 0.035;
    stars.push({
      px: Math.cos(theta) * r,
      py: Math.sin(theta) * r,
      pz: z,
      size: 1.0 + Math.random() * 1.0,
      alpha: 0.42 + Math.random() * 0.34,
      bucket: 0,
      phase: Math.floor(Math.random() * SIN_LUT_SIZE),
    });
  }

  // ---- 盘面 ----
  for (let i = 0; i < count - coreCount; i += 1) {
    const inArm = Math.random() < ARM_SHARE;
    // 半径：向外略稀（幂次 < 1 让中内圈更密），外缘再乘一个收边
    const r = ARM_R0 + (1 - ARM_R0) * Math.pow(Math.random(), 0.82);
    let theta: number;
    if (inArm) {
      const armPhase = Math.floor(Math.random() * ARMS) * (TAU / ARMS);
      // 对数螺线：缠得紧一点，臂与臂之间留出清晰的空隙
      const wind = Math.log(Math.max(r, ARM_R0) / ARM_R0) * WIND;
      // 臂宽随半径展开（内窄外宽），r=1 处约 ±9°
      const spread = 0.115 + 0.26 * r;
      theta = armPhase + wind + gaussian() * spread;
    } else {
      theta = Math.random() * TAU;
    }
    const z = gaussian() * THICKNESS * (1 + 0.6 * Math.exp(-r * 5));
    // 外缘密度衰减：alpha 与半径挂钩，收出柔和边
    const edge = Math.pow(1 - r, 0.42);
    const base = inArm ? 0.4 + Math.random() * 0.48 : 0.06 + Math.random() * 0.16;
    const sparkle = Math.random() < 0.16;
    stars.push({
      px: Math.cos(theta) * r,
      py: Math.sin(theta) * r,
      pz: z,
      size: (sparkle ? 1.75 : 0.85) + Math.random() * 0.5,
      alpha: Math.min(0.92, base * (0.25 + 0.75 * edge) * (sparkle ? 1.35 : 1)),
      bucket: Math.min(BUCKET_COLORS.length - 1, Math.floor(r * (BUCKET_COLORS.length - 1))),
      phase: Math.floor(Math.random() * SIN_LUT_SIZE),
    });
  }

  // 颜色桶排序，绘制时只切换有限次 fillStyle
  stars.sort((a, b) => a.bucket - b.bucket);
  return stars;
}

function BinaryOrbits({ className = "" }: { className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let width = 0;
    let height = 0;
    let raf = 0;
    let stars: Star[] = [];
    let angle = 0.35;
    let last = 0;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      width = w;
      height = h;
      if (!stars.length) {
        const count = Math.max(26000, Math.min(110000, Math.round((w * h) / 6)));
        stars = buildStars(count);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = (now: number) => {
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
      last = now;
      if (!reduced) angle += dt * 0.16;

      const cosT = Math.cos(TILT);
      const sinT = Math.sin(TILT);
      const cosR = Math.cos(ROLL);
      const sinR = Math.sin(ROLL);
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      // 盘面半径：保证整枚星系落在画布内（留出外缘呼吸空间）
      const radius = Math.min(width * 0.38, height * 0.46);
      const cx = width * 0.5;
      const cy = height * 0.5;
      const frame = Math.round(now * 0.006);

      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
      ctx.fillStyle = BACKGROUND;
      ctx.fillRect(0, 0, width, height);

      // 核球实心芯：半径很小，配合密星点让核心读成一团深灰而不是一根针
      const coreR = radius * 0.095;
      const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreR);
      core.addColorStop(0, "rgba(40,36,53,0.52)");
      core.addColorStop(0.5, "rgba(54,49,69,0.24)");
      core.addColorStop(1, "rgba(64,58,80,0)");
      ctx.fillStyle = core;
      ctx.fillRect(0, 0, width, height);

      let currentBucket = -1;
      for (let i = 0; i < stars.length; i += 1) {
        const s = stars[i];
        if (s.bucket !== currentBucket) {
          currentBucket = s.bucket;
          ctx.fillStyle = BUCKET_COLORS[currentBucket];
        }
        // 盘面绕自身法线旋转
        const x1 = s.px * cosA - s.py * sinA;
        const y1 = s.px * sinA + s.py * cosA;
        // 绕屏幕 x 轴倾斜：短轴压扁，z 参与投影
        const y2 = y1 * cosT - s.pz * sinT;
        // 屏幕平面滚转
        const px = cx + (x1 * cosR - y2 * sinR) * radius;
        const py = cy + (x1 * sinR + y2 * cosR) * radius;
        if (px < -6 || py < -6 || px > width + 6 || py > height + 6) continue;
        // 闪烁：缓慢呼吸，幅度不大
        const tw = 0.86 + 0.14 * SIN_LUT[(frame + s.phase) % SIN_LUT_SIZE];
        ctx.globalAlpha = s.alpha * tw;
        const size = s.size;
        ctx.fillRect(px - size * 0.5, py - size * 0.5, size, size);
      }

      ctx.globalAlpha = 1;

      if (reduced) return;
      raf = 0;
      if (!document.hidden) raf = requestAnimationFrame(draw);
    };

    const loop = (now: number) => {
      draw(now);
      canvas.style.opacity = "1";
    };

    resize();
    const observer = new ResizeObserver(() => {
      resize();
      if (reduced) draw(performance.now());
    });
    observer.observe(canvas);

    const onVisibility = () => {
      if (document.hidden) {
        cancelAnimationFrame(raf);
        raf = 0;
      } else if (!reduced && !raf) {
        last = 0;
        raf = requestAnimationFrame(loop);
      }
    };

    if (reduced) {
      draw(performance.now());
      canvas.style.opacity = "1";
    } else {
      raf = requestAnimationFrame(loop);
      document.addEventListener("visibilitychange", onVisibility);
    }

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      data-binary-orbits
      aria-hidden
      className={`block size-full opacity-0 transition-opacity duration-500 ${className}`}
    />
  );
}

export { BinaryOrbits };
