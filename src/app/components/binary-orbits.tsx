import { useEffect, useRef } from "react";

/**
 * 工作台预览区「生成中」动效，对齐 React Bits Pro「Binary Orbits」的 Mono 预设（浅色版）。
 *
 * 参数取自对参考渲染图的像素级测量（不是目测）：
 * - 颜色是中性灰：核心点 #6B6B6B、内臂 #7C7C7C、中臂 #A0A0A0、外圈尘埃 #C9C9C9（Mono 无紫调）
 * - 核心很淡：r<0.065 区域平均色 ≈ #868686，靠密点叠出来，没有近黑团块
 * - 盘面短轴/长轴 ≈ 0.47（tilt 62°）、滚转 -8°，星系横向铺满（宽约占容器 96%）
 * - 径向暗度近似指数衰减（r=0.3 处减半、r=0.6 处约 1/7），外缘没有任何"环/边"
 * - 远侧（上半）整体更淡（Depth 0.40），星点是约 1px 的细颗粒
 */

const TAU = Math.PI * 2;

const BACKGROUND = "#FFFFFF";

/** 三臂 */
const ARMS = 3;
/** 盘面倾角 62°：短轴压缩系数 cos(62°) ≈ 0.47 */
const TILT = (62 * Math.PI) / 180;
/** 屏幕滚转 -8° */
const ROLL = (-8 * Math.PI) / 180;
/** 对数螺线系数：从臂起点到外缘总缠绕 ≈ 275°（ln(1/0.16)×2.6），能看见约 2.5 圈臂带 */
const WIND = 2.6;
/** 臂起点半径（核心与臂之间留出一圈空隙） */
const ARM_R0 = 0.11;
/** 落在臂上的星点比例，其余为盘面尘埃 */
const ARM_SHARE = 0.58;
/** 核球星点占比 */
const CORE_SHARE = 0.1;
/** 盘面外的高厚（相对盘面半径） */
const THICKNESS = 0.012;
/** 远侧（倾斜面的后半）整体压暗比例，参考图 Depth=0.40 */
const FAR_DIM = 0.42;

const SIN_LUT_SIZE = 512;
const SIN_LUT = new Float32Array(SIN_LUT_SIZE);
for (let i = 0; i < SIN_LUT_SIZE; i += 1) SIN_LUT[i] = Math.sin((i / SIN_LUT_SIZE) * TAU);

/** 按半径分档的中性灰（核心 → 外缘，实测值之间线性过渡，避免出现硬边圆环） */
const BUCKET_COLORS = ["#6E6E6E", "#7C7C7C", "#8A8A8A", "#989898", "#A6A6A6", "#B4B4B4", "#C2C2C2", "#CFCFCF"];

type Star = {
  /** 盘面坐标（未旋转、未倾斜），半径量纲 0..1.15 */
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

  // ---- 核球：小而淡的三维高斯团块（参考图核心只有 #868686，不能画成黑团）----
  for (let i = 0; i < coreCount; i += 1) {
    const r = Math.abs(gaussian()) * 0.06;
    const theta = Math.random() * TAU;
    stars.push({
      px: Math.cos(theta) * r,
      py: Math.sin(theta) * r,
      pz: gaussian() * 0.03,
      size: 0.7 + Math.random() * 0.6,
      alpha: 0.48 + Math.random() * 0.32,
      bucket: 0,
      phase: Math.floor(Math.random() * SIN_LUT_SIZE),
    });
  }

  // ---- 盘面：58% 旋臂 + 34% 平滑内盘 + 8% 外晕（参考图的暗度主体来自连续内盘，不是臂）----
  for (let i = 0; i < count - coreCount; i += 1) {
    const roll = Math.random();
    const halo = roll < 0.08;
    const inArm = !halo && roll < 0.08 + ARM_SHARE;
    // 旋臂从核心边缘起；平滑盘向内集中（撑起中内圈的连续亮度）；外晕飘到 r=1.15
    const r = halo
      ? 1 + Math.random() * 0.15
      : inArm
        ? ARM_R0 + (1 - ARM_R0) * Math.pow(Math.random(), 1.2)
        : Math.pow(Math.random(), 1.9);
    let theta: number;
    if (inArm) {
      const armPhase = Math.floor(Math.random() * ARMS) * (TAU / ARMS);
      // 对数螺线 + 臂起点半径抖动（避免三条臂同圈起步产生生硬直边）
      const wind = Math.log(Math.max(r, ARM_R0) / ARM_R0) * WIND;
      const spread = 0.1 + 0.24 * r;
      theta = armPhase + wind + gaussian() * spread;
    } else {
      theta = Math.random() * TAU;
    }
    const z = gaussian() * THICKNESS * (1 + 0.6 * Math.exp(-r * 5));
    // 径向衰减：接近参考图的指数曲线（r=0.3 减半、r=0.6 约 1/7），外缘自然消失、无环无边
    const fall = Math.exp(-0.72 * r);
    const base = halo
      ? 0.14 + Math.random() * 0.16
      : inArm
        ? 0.95 + Math.random() * 0.45
        : 0.55 + Math.random() * 0.45;
    const sparkle = Math.random() < 0.12;
    stars.push({
      px: Math.cos(theta) * r,
      py: Math.sin(theta) * r,
      pz: z,
      size: (sparkle ? 1.5 : 0.8) + Math.random() * 0.55,
      alpha: Math.min(1, base * (0.25 + 0.75 * fall) * (sparkle ? 1.25 : 1)),
      bucket: Math.min(BUCKET_COLORS.length - 1, Math.floor(Math.min(r, 0.999) * (BUCKET_COLORS.length - 1))),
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
        const count = Math.max(50000, Math.min(210000, Math.round((w * h) / 3.2)));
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
      // 盘面半径：横向铺满（参考图宽占容器约 96%），纵向受面板高度约束
      const radius = Math.min(width * 0.46, height * 0.58);
      const cx = width * 0.5;
      const cy = height * 0.5;
      const frame = Math.round(now * 0.006);

      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
      ctx.fillStyle = BACKGROUND;
      ctx.fillRect(0, 0, width, height);

      // 平滑内盘的"雾"：参考图的连续亮度主体，用椭圆渐变低成本铺底（星点负责颗粒感）
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(ROLL);
      ctx.scale(1, cosT);
      const fog = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
      fog.addColorStop(0, "rgba(148,148,148,0.2)");
      fog.addColorStop(0.25, "rgba(142,142,142,0.27)");
      fog.addColorStop(0.45, "rgba(150,150,150,0.19)");
      fog.addColorStop(0.55, "rgba(155,155,155,0.16)");
      fog.addColorStop(0.8, "rgba(170,170,170,0.06)");
      fog.addColorStop(1, "rgba(180,180,180,0)");
      ctx.fillStyle = fog;
      ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
      ctx.restore();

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
        // 远侧（y1<0 的后半盘面）整体压暗，近侧更亮
        const depth = 1 - FAR_DIM * (0.5 - 0.5 * y1);
        // 闪烁：缓慢呼吸，幅度不大
        const tw = 0.86 + 0.14 * SIN_LUT[(frame + s.phase) % SIN_LUT_SIZE];
        ctx.globalAlpha = s.alpha * tw * depth;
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
