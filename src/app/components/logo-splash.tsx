import { useEffect, useRef, useState } from "react";

// 启动页 logo 3D 翻转动画：三个构件（上蓝臂、下蓝臂、青色菱形）原地翻转归位成品牌 logo。
// 移植自独立预览页 logo-3d-flip-v3.html；Three.js 作为本地静态资源按需加载，不依赖外网。

const S = 420;
const HOLD = 0.7;          // 先静止展示完整 logo 的时长（秒）
const FLIP_DURATION = 3.0; // 完整 logo 出现后，翻转动画的时长（秒）
export const SPLASH_END = HOLD + FLIP_DURATION;
const SPLASH_KEY = "wb:logo-splash-done";
const THREE_SRC = "/vendor/three.min.js";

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

// Three.js r128 全局对象的最小类型声明（只覆盖本动画用到的 API）。
type TVec2 = { x: number; y: number; toArray(): [number, number] };
type TVec3 = { x: number; y: number; z: number; set(x: number, y: number, z: number): void; sub(v: TVec3): TVec3; copy(v: TVec3): TVec3 };
type TShape = {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  bezierCurveTo(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number): void;
};
type TGeometry = { translate(x: number, y: number, z: number): void; dispose(): void };
type TMaterial = { color: { copy(c: TColor): TColor; lerp(c: TColor, a: number): TColor }; dispose(): void };
type TColor = { copy(c: TColor): TColor; lerp(c: TColor, a: number): TColor };
type TObject3D = {
  position: TVec3;
  rotation: { set(x: number, y: number, z: number): void };
  add(o: TObject3D): void;
  material?: TMaterial | TMaterial[];
  geometry?: TGeometry;
};
type TGroup = TObject3D;
type TMesh = TObject3D;
type TCamera = TObject3D & { lookAt(x: number, y: number, z: number): void };
type TBox3 = { setFromObject(o: TObject3D): { getCenter(v: TVec3): TVec3 } };
type TRenderer = {
  setPixelRatio(r: number): void;
  setSize(w: number, h: number, updateStyle: boolean): void;
  render(scene: TObject3D, camera: TObject3D): void;
  dispose(): void;
};
type TThree = {
  Vector2: new (x: number, y: number) => TVec2;
  Vector3: new (x?: number, y?: number, z?: number) => TVec3;
  Shape: new () => TShape;
  ExtrudeGeometry: new (shape: TShape, opts: Record<string, unknown>) => TGeometry;
  MeshBasicMaterial: new (opts: { color: number }) => TMaterial;
  Mesh: new (geometry: TGeometry, material: TMaterial[]) => TMesh;
  Group: new () => TGroup;
  Box3: new () => TBox3;
  Color: new (color: number) => TColor;
  Scene: new () => TObject3D & { add(o: TObject3D): void; traverse(fn: (o: TObject3D) => void): void };
  PerspectiveCamera: new (fov: number, aspect: number, near: number, far: number) => TCamera;
  WebGLRenderer: new (opts: { canvas: HTMLCanvasElement; antialias: boolean; alpha: boolean; preserveDrawingBuffer: boolean }) => TRenderer;
};

declare global {
  interface Window { THREE?: TThree }
}

const CX = 49.73;
const CY = 51.9;

let threeLoading: Promise<TThree> | null = null;
function loadThree(): Promise<TThree> {
  if (window.THREE) return Promise.resolve(window.THREE);
  if (threeLoading) return threeLoading;
  threeLoading = new Promise<TThree>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = THREE_SRC;
    script.async = true;
    script.dataset.logoThree = "1";
    script.onload = () => {
      if (window.THREE) resolve(window.THREE);
      else { script.remove(); reject(new Error("Three.js 加载失败")); }
    };
    script.onerror = () => { script.remove(); reject(new Error("Three.js 加载失败")); };
    document.head.appendChild(script);
  }).catch(error => { threeLoading = null; throw error; });
  return threeLoading;
}

type Cmd = [string, ...number[]];
type Item = { w: TGroup; c: TVec3; o: TObject3D; d: number; ang: number; z: number };

function buildScene(THREE: TThree) {
  let seed = 11;
  const rnd = () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const V = (x: number, y: number) => new THREE.Vector2(x - CX, -(y - CY));
  const path = (...cmds: Cmd[]) => {
    const s = new THREE.Shape();
    for (const c of cmds) {
      if (c[0] === "M") s.moveTo(...V(c[1], c[2]).toArray());
      else if (c[0] === "L") s.lineTo(...V(c[1], c[2]).toArray());
      else if (c[0] === "C") {
        const p = [V(c[1], c[2]), V(c[3], c[4]), V(c[5], c[6])];
        s.bezierCurveTo(p[0].x, p[0].y, p[1].x, p[1].y, p[2].x, p[2].y);
      }
    }
    return s;
  };

  const mesh = (shape: TShape, face: number, side: number, noBevel = false) => {
    const g = new THREE.ExtrudeGeometry(shape, {
      depth: 8,
      bevelEnabled: !noBevel,
      bevelThickness: 0.8,
      bevelSize: 0.6,
      bevelOffset: -0.6,
      bevelSegments: 1,
      curveSegments: 14,
    });
    g.translate(0, 0, -4);
    return new THREE.Mesh(g, [
      new THREE.MeshBasicMaterial({ color: face }),
      new THREE.MeshBasicMaterial({ color: side }),
    ]);
  };

  const topArm = mesh(
    path(["M", 34.7304, 39.977], ["L", 56.7297, 17.9769],
      ["C", 61.148, 13.5585, 68.3114, 13.5585, 72.7297, 17.9768],
      ["L", 94.7299, 39.977], ["L", 84.7301, 49.9767],
      ["L", 64.7297, 29.9772], ["L", 44.7301, 49.9767]),
    0x1e63f5, 0x1649b8,
  );
  const botArm = mesh(
    path(["M", 34.7304, 59.9765], ["L", 56.7297, 81.9766],
      ["C", 61.148, 86.3949, 68.3114, 86.395, 72.7297, 81.9767],
      ["L", 94.7299, 59.9765], ["L", 84.7301, 49.9767],
      ["L", 64.7297, 69.9763], ["L", 44.7301, 49.9767]),
    0x1e63f5, 0x1649b8,
  );
  const teal = mesh(
    path(["M", 24.7306, 29.9772], ["L", 44.7301, 49.9767],
      ["L", 24.7296, 69.9763], ["L", 4.7301, 49.9767]),
    0x00d6b9, 0x00a892, true,
  );
  const dg = new THREE.ExtrudeGeometry(
    path(["M", 34.7301, 39.9768], ["L", 44.7301, 49.9768],
      ["L", 34.7301, 59.9767], ["L", 24.7302, 49.9768]),
    { depth: 8.4, bevelEnabled: false },
  );
  dg.translate(0, 0, -4.2);
  const deep = new THREE.Mesh(dg, [
    new THREE.MeshBasicMaterial({ color: 0x0e45cf }),
    new THREE.MeshBasicMaterial({ color: 0x0e45cf }),
  ]);
  const tealGroup = new THREE.Group();
  tealGroup.add(teal);
  tealGroup.add(deep);

  // 以各自包围盒中心为轴心，让构件原地翻转
  const wrap = (o: TObject3D) => {
    const c = new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3());
    o.position.sub(c);
    const w = new THREE.Group();
    w.add(o);
    w.position.copy(c);
    return { w, c, o };
  };

  const logo = new THREE.Group();
  const specs: [TObject3D, number, number, number][] = [
    [topArm, 0.25, Math.PI * 2, 30],
    [botArm, 0.45, -Math.PI * 2, -30],
    [tealGroup, 0.65, Math.PI * 2, 45],
  ];
  const items: Item[] = specs.map(([o, d, ang, z]) => {
    const it = wrap(o);
    logo.add(it.w);
    return { ...it, d, ang, z };
  });

  return { THREE, logo, items, tealGroup, deep };
}

const cl = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const sm = (a: number, b: number, x: number) => {
  const v = cl((x - a) / (b - a));
  return v * v * (3 - 2 * v);
};
const eio = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

type Parts = ReturnType<typeof buildScene>;

function renderScene(parts: Parts, renderer: TRenderer, scene: TObject3D, camera: TCamera, t: number) {
  const { THREE, logo, items, tealGroup, deep } = parts;
  // HOLD 之前保持完整 logo 静止；之后才进入翻转（翻转内部时序与原动画一致）。
  const ft = Math.max(0, t - HOLD);
  const o = cl((ft - 0.25) / 2.3);
  const w = Math.sin(Math.PI * o);
  logo.rotation.set(-0.2 * w, 0.6 * w, 0);
  camera.position.set(0, 0, 666);
  camera.lookAt(0, 0, 0);

  const cTeal = new THREE.Color(0x00d6b9);
  const cDeep = new THREE.Color(0x0e45cf);
  for (const it of items) {
    const e = eio(cl((ft - it.d) / 1.6));
    it.w.position.set(it.c.x, it.c.y, it.z * Math.sin(Math.PI * e));
    it.w.rotation.set(0, it.ang * e, 0);
    if (it.o === tealGroup) {
      const m = sm(0, 0.2, e) * (1 - sm(0.7, 1, e));
      const mats = deep.material as TMaterial[];
      mats[0].color.copy(cDeep).lerp(cTeal, m);
      mats[1].color.copy(mats[0].color);
    }
  }
  renderer.render(scene, camera);
}

export default function LogoSplash({ onDone, loadingLabel }: { onDone?: () => void; loadingLabel?: string }) {
  const [drawn, setDrawn] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const doneRef = useRef(false);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useEffect(() => {
    let disposed = false;
    let cleanup: (() => void) | undefined;
    let raf = 0;

    const finish = () => {
      if (doneRef.current) return;
      doneRef.current = true;
      onDoneRef.current?.();
    };

    const start = async () => {
      const canvas = canvasRef.current;
      if (!canvas) { finish(); return; }
      try {
        const THREE = await loadThree();
        if (disposed) return;

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
        renderer.setPixelRatio(dpr);
        renderer.setSize(S, S, false);
        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(35, 1, 10, 3000);
        const parts = buildScene(THREE);
        scene.add(parts.logo);

        const draw = (t: number) => renderScene(parts, renderer, scene, camera, t);
        cleanup = () => {
          renderer.dispose();
          scene.traverse((obj) => {
            if (obj.geometry) obj.geometry.dispose();
            const material = obj.material;
            if (Array.isArray(material)) material.forEach((m) => m.dispose());
            else material?.dispose();
          });
        };

        draw(0);
        setDrawn(true);
        if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
          draw(SPLASH_END);
          const id = window.setTimeout(finish, 160);
          const dispose = cleanup;
          cleanup = () => { window.clearTimeout(id); dispose?.(); };
          return;
        }

        const t0 = performance.now();
        const frame = (now: number) => {
          if (disposed) return;
          const t = Math.min((now - t0) / 1000, SPLASH_END);
          draw(t);
          if (t < SPLASH_END) raf = requestAnimationFrame(frame);
          else finish();
        };
        raf = requestAnimationFrame(frame);
      } catch {
        // WebGL / Three.js 失败时保留静态标志；普通启动回调仍可进入产品。
        if (!disposed) { setDrawn(false); finish(); }
      }
    };

    void start();
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      cleanup?.();
    };
  }, []);

  return (
    <div
      data-logo-splash
      role={loadingLabel ? "status" : undefined}
      aria-live={loadingLabel ? "polite" : undefined}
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
      {loadingLabel && <span className="sr-only">{loadingLabel}</span>}
      {!drawn && <img
        data-logo-splash-fallback
        src="/assets/login/login-logo.svg" alt=""
        style={{ width: "min(100px, 24vw)", height: "min(100px, 24vw)", transform: "translateY(-100px)", position: "absolute" }}
      />}
      <canvas
        aria-hidden="true"
        ref={canvasRef}
        style={{
          width: "min(420px, 100vw)",
          height: "min(420px, 100vw)",
          display: "block",
          visibility: drawn ? "visible" : "hidden",
          transform: "translateY(-100px)",
        }}
      />
    </div>
  );
}
