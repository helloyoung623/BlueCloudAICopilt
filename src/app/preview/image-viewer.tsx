import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { PreviewTool, PreviewToolbar, PreviewHint, usePreviewHint } from "./preview-toolbar";
import type { PreviewRequest } from "./provider";
import "./image-viewer.css";

type Loaded = { file: File; url: string; thumb: string; width: number; height: number };
type ImageItem = Loaded | { error: true; fallback?: Loaded };
type Point = { x: number; y: number };
const icon = (name: string) => `/assets/image-viewer-${name}.svg`;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const zero = { x: 0, y: 0 };
async function decode(file: File) {
  const signature = String.fromCharCode(...new Uint8Array(await file.slice(0, 12).arrayBuffer()));
  const ext = file.name.split(".").pop()?.toLowerCase();
  if (!(ext === "png" ? signature.startsWith("\x89PNG\r\n\x1a\n") : ext === "webp" ? /^RIFF....WEBP/s.test(signature) : signature.startsWith("\xff\xd8\xff"))) throw Error("invalid image");
  const bitmap = await createImageBitmap(file);
  try {
    if (!bitmap.width || !bitmap.height) throw Error("empty image");
    const scale = Math.min(1, 160 / bitmap.width, 90 / bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw Error("thumbnail unavailable");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const thumbnail = await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(Error("thumbnail unavailable")), "image/png"));
    return { width: bitmap.width, height: bitmap.height, thumbnail };
  } finally { bitmap.close(); }
}
export default function ImageViewer({ request, onIndexChange, onDownloadFileChange, fullscreenPhase, splitRatio }: { request: PreviewRequest; onIndexChange: (index: number) => void; onDownloadFileChange: (value: { index: number; file: File } | null) => void; fullscreenPhase: "off" | "on" | "closing"; splitRatio: number }) {
  const [index, setIndex] = useState(request.index);
  const [items, setItems] = useState<Record<number, ImageItem>>({});
  const loaded = useRef(new Map<number, ImageItem>());
  const pending = useRef(new Set<number>());
  const controller = useRef<AbortController>();
  const urls = useRef(new Set<string>());
  const [zoom, setZoom] = useState(100);
  const [angle, setAngle] = useState(0);
  const [pan, setPan] = useState<Point>(zero);
  const [dragging, setDragging] = useState(false);
  const { hint, visible: hintVisible, show: notify, hide: hideHint } = usePreviewHint();
  const [shown, setShown] = useState(false);
  const [thumbHidden, setThumbHidden] = useState(false);
  const fadeTimer = useRef<number>();
  const stage = useRef<HTMLDivElement>(null);
  const thumbList = useRef<HTMLDivElement>(null);
  const viewer = useRef<HTMLDivElement>(null);
  const points = useRef(new Map<number, Point>());
  const pinch = useRef(0);
  const lastWheel = useRef(0);
  const [area, setArea] = useState({ width: 0, height: 0, wide: false, progress: 0 });
  const total = request.names.length;
  const item = items[index];
  const current = item && "file" in item ? item : item?.fallback ?? null;
  useLayoutEffect(() => { onDownloadFileChange(item && !("error" in item) && shown ? { index, file: item.file } : null); }, [index, item, shown, onDownloadFileChange]);
  const ensure = useCallback(async (i: number, retry = false) => {
    const signal = controller.current?.signal;
    if (i < 0 || i >= request.names.length || !signal || signal.aborted || pending.current.has(i) || (!retry && loaded.current.has(i))) return;
    pending.current.add(i);
    if (retry) { loaded.current.delete(i); setItems(old => { const next = { ...old }; delete next[i]; return next; }); }
    try {
      const file = await request.loadOne(i, signal);
      const dimensions = await decode(file);
      if (signal.aborted || !request.current()) return;
      const thumb = URL.createObjectURL(dimensions.thumbnail), url = URL.createObjectURL(file);
      urls.current.add(thumb); urls.current.add(url);
      const result = { file, thumb, url, width: dimensions.width, height: dimensions.height };
      loaded.current.set(i, result); setItems(old => ({ ...old, [i]: result }));
    } catch {
      if (signal.aborted || !request.current()) return;
      const result = { error: true } as const;
      loaded.current.set(i, result); setItems(old => ({ ...old, [i]: result }));
    } finally { pending.current.delete(i); }
  }, [request]);
  useEffect(() => {
    const owned = new AbortController(); controller.current = owned;
    return () => {
      owned.abort(); controller.current = undefined;
      urls.current.forEach(URL.revokeObjectURL); urls.current.clear();
      loaded.current.clear(); pending.current.clear();
      clearTimeout(fadeTimer.current);
    };
  }, [request]);
  useEffect(() => {
    void ensure(index); void ensure(index + 1); void ensure(index - 1);
    // The list uses reduced-size local thumbnails. Load current/neighbors first,
    // and then fill the remaining thumbnail slots without making another request.
    let disposed = false;
    void (async () => { for (let i = 0; i < total && !disposed; i++) await ensure(i); })();
    return () => { disposed = true; };
  }, [index, total, ensure]);
  useLayoutEffect(() => {
    const target = viewer.current;
    target?.focus();
    return () => { if (target?.contains(document.activeElement) && request.current() && request.trigger?.isConnected) request.trigger.focus(); };
  }, [request]);
  useLayoutEffect(() => {
    const node = stage.current, root = viewer.current; if (!node || !root) return;
    const wrap = root.closest<HTMLElement>("[data-file-preview-wrap]");
    const measure = () => {
      const totalWidth = wrap?.parentElement?.clientWidth ?? root.clientWidth;
      const target = fullscreenPhase === "on" ? totalWidth : fullscreenPhase === "closing"
        ? Math.min(Math.max(320, (1 - splitRatio) * totalWidth), totalWidth - 320) : root.clientWidth;
      const progress = Number(getComputedStyle(root).getPropertyValue("--preview-wide"));
      setArea({ width: node.clientWidth, height: node.clientHeight, wide: target >= 800, progress: Number.isFinite(progress) ? progress : 0 });
    };
    // The shared progress starts at the shell's target change, not halfway
    // through its width animation on the 800px crossing.
    measure(); const observer = new ResizeObserver(measure); observer.observe(node); observer.observe(root);
    root.addEventListener("transitionend", measure); window.addEventListener("resize", measure);
    return () => { observer.disconnect(); root.removeEventListener("transitionend", measure); window.removeEventListener("resize", measure); };
  }, [fullscreenPhase, splitRatio]);
  useEffect(() => { thumbList.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" }); }, [index]);
  const select = (next: number, keyboard = false) => {
    if (next < 0 || next >= total) { if (keyboard && total > 1) notify(next < 0 ? "这是第一张" : "这是最后一张"); return; }
    if (next === index) return;
    // A boundary arrow can become disabled after selection. Keep gallery
    // keyboard navigation on the stage instead of losing focus to the page.
    viewer.current?.focus({ preventScroll: true });
    setIndex(next); onIndexChange(next); setZoom(100); setAngle(0); setPan(zero); setShown(false); setThumbHidden(false); hideHint(); clearTimeout(fadeTimer.current);
  };
  const zoomBy = (direction: number) => {
    if (!current) return;
    const next = clamp(zoom + direction * 25, 25, 300);
    if (next === zoom) return;
    setZoom(next); setPan(zero); notify(`${next}%`);
  };
  const rotate = (direction: number) => { setAngle(value => value + direction * 90); setPan(zero); };
  const turned = Math.abs(angle / 90) % 2 === 1;
  const maxWidth = area.progress * area.width * 0.7 + (1 - area.progress) * Math.max(1, area.width - 32);
  const maxHeight = area.height * 0.8;
  const fitted = current ? Math.min(1, maxWidth / (turned ? current.height : current.width), maxHeight / (turned ? current.width : current.height)) : 1;
  const width = current ? current.width * fitted : 0, height = current ? current.height * fitted : 0;
  const limitX = Math.max(0, ((turned ? height : width) * zoom / 100 - area.width) / 2);
  const limitY = Math.max(0, ((turned ? width : height) * zoom / 100 - area.height) / 2);
  const movePan = (point: Point) => setPan({ x: clamp(point.x, -limitX, limitX), y: clamp(point.y, -limitY, limitY) });
  const canPan = zoom > 100 && (limitX > 0 || limitY > 0);
  useEffect(() => { setPan(old => ({ x: clamp(old.x, -limitX, limitX), y: clamp(old.y, -limitY, limitY) })); }, [limitX, limitY]);
  const onKey = (event: React.KeyboardEvent) => {
    if (event.key === "+" || event.key === "=") { event.preventDefault(); zoomBy(1); }
    else if (event.key === "-") { event.preventDefault(); zoomBy(-1); }
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") { event.preventDefault(); select(index - 1, true); }
    else if (event.key === "ArrowRight" || event.key === "ArrowDown") { event.preventDefault(); select(index + 1, true); }
  };
  // Passive wheel listeners cannot prevent browser-level page zoom. Restrict the
  // non-passive listener to the open display stage and only platform modifiers.
  useEffect(() => {
    const node = stage.current; if (!node) return;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault(); const at = performance.now();
      if (at - lastWheel.current < 150) return;
      lastWheel.current = at; zoomBy(event.deltaY < 0 ? 1 : -1);
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => node.removeEventListener("wheel", wheel);
  }, [zoom]);
  return <div ref={viewer} data-image-viewer className={`image-viewer ${area.wide ? "" : "is-narrow"}`} onKeyDown={onKey} tabIndex={0} aria-label="图片预览">
      <div className="image-viewer-stage" ref={stage} onPointerDown={event => {
        if ((event.target as HTMLElement).closest("button")) return;
        if (event.pointerType !== "touch" && (!canPan || event.button !== 0)) return;
        points.current.set(event.pointerId, { x: event.clientX, y: event.clientY }); event.currentTarget.setPointerCapture(event.pointerId);
        if (points.current.size === 2) { const [a,b] = [...points.current.values()]; pinch.current = Math.hypot(a.x-b.x,a.y-b.y); }
        else if (canPan) setDragging(true);
      }} onPointerMove={event => {
        const previous = points.current.get(event.pointerId); if (!previous) return;
        const point = { x: event.clientX, y: event.clientY }; points.current.set(event.pointerId, point);
        if (points.current.size === 2) { const [a,b] = [...points.current.values()]; const distance = Math.hypot(a.x-b.x,a.y-b.y); if (pinch.current && Math.abs(distance-pinch.current) > 24) { zoomBy(distance>pinch.current ? 1 : -1); pinch.current=distance; } }
        else if (canPan) movePan({ x: pan.x + point.x-previous.x, y: pan.y + point.y-previous.y });
      }} onPointerUp={event => { points.current.delete(event.pointerId); pinch.current=0; setDragging(false); }} onPointerCancel={event => { points.current.delete(event.pointerId); pinch.current=0; setDragging(false); }} onLostPointerCapture={event => { points.current.delete(event.pointerId); pinch.current=0; setDragging(false); }}>
        {total > 1 && <span className="sr-only" aria-live="polite">{index+1}/{total}</span>}
        {current && <div key={index} className={`image-viewer-picture ${dragging ? "is-dragging" : ""} ${canPan ? "can-pan" : ""}`} style={{ width: `min(${current.width}px, calc(((1 - var(--preview-wide)) * max(1px, 100cqw - 32px) + var(--preview-wide) * 70cqw) * ${current.width / (turned ? current.height : current.width)}), calc(80cqh * ${current.width / (turned ? current.width : current.height)}))`, aspectRatio: `${current.width} / ${current.height}`, transform: `translate(-50%,-50%) translate(${pan.x}px,${pan.y}px) rotate(${angle}deg) scale(${zoom/100})` }}>
          {!thumbHidden && <img className="image-viewer-blurred" src={current.thumb} alt="" />}
          {item && !('error' in item) && <img className={`image-viewer-original ${shown ? "is-shown" : ""}`} src={current.url} alt={request.names[index]} draggable={false} onLoad={() => { setShown(true); clearTimeout(fadeTimer.current); fadeTimer.current=window.setTimeout(() => setThumbHidden(true),300); }} onError={() => { setShown(false); setThumbHidden(false); const error={error:true,fallback:current} as const; loaded.current.set(index,error); setItems(old => ({...old,[index]:error})); }} />}
        </div>}
        {!item && <div className="image-viewer-skeleton" role="status" aria-label="正在加载图片" />}
        {item && 'error' in item && <button className="image-viewer-retry" onClick={() => { setShown(false); setThumbHidden(false); void ensure(index, true); }}><img src="/assets/connector-menu-refresh.svg" alt="" />加载失败，点击重试</button>}
        {total > 1 && <div className="image-viewer-arrows"><button type="button" aria-label="上一张" disabled={index === 0} onClick={() => select(index-1)}><img src={icon('previous')} alt="" /></button><button type="button" aria-label="下一张" disabled={index === total-1} onClick={() => select(index+1)}><img src={icon('next')} alt="" /></button></div>}
        <PreviewHint hint={hint} visible={hintVisible} />
        <PreviewToolbar className="image-viewer-toolbar">
          <PreviewTool name="rotate-first" label="向右旋转" action={() => rotate(1)} disabled={!current} />
          <PreviewTool name="rotate-second" label="向左旋转" action={() => rotate(-1)} disabled={!current} />
          <PreviewTool name="zoom-out" label="缩小" action={() => zoomBy(-1)} disabled={!current || zoom <= 25} />
          <PreviewTool name="zoom-in" label="放大" action={() => zoomBy(1)} disabled={!current || zoom >= 300} />

        </PreviewToolbar>
      </div>
      {total > 1 && <aside className="image-viewer-thumbnails" ref={thumbList} aria-label="图片缩略图">{request.names.map((name,i) => {
        const entry = items[i]; return <button key={i} type="button" aria-label={`查看 ${name}`} aria-current={i === index ? 'true' : undefined} onClick={() => select(i)}>{entry && 'thumb' in entry && <img src={entry.thumb} alt="" draggable={false} />}</button>;
      })}</aside>}
    </div>;
}
