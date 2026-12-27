import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Download, Minus, Plus, X } from "lucide-react";
import { triggerDownload } from "../chat/report-file";
import { imageName, type PreviewRequest } from "./provider";

const Gallery = lazy(() => import("./gallery"));
const frames = {
  image: () => import("virtual:preview/image"),
  pdf: () => import("virtual:preview/pdf"),
  docx: () => import("virtual:preview/docx"),
  pptx: () => import("virtual:preview/pptx"),
  xlsx: () => import("virtual:preview/xlsx"),
};

async function validate(file: File) {
  const ext = file.name.split(".").pop()!.toLowerCase();
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const signature = String.fromCharCode(...head);
  if (imageName.test(file.name)) {
    const valid = ext === "png" ? signature.startsWith("\x89PNG\r\n\x1a\n")
      : ext === "webp" ? /^RIFF....WEBP/s.test(signature) : signature.startsWith("\xff\xd8\xff");
    if (!valid) throw Error();
    const bitmap = await createImageBitmap(file, { resizeWidth: 1, resizeHeight: 1 });
    bitmap.close();
    return "image";
  }
  if (ext === "pdf" && signature.startsWith("%PDF-")) return ext;
  if (!signature.startsWith("PK\x03\x04") || !(ext === "docx" || ext === "xlsx" || ext === "pptx")) throw Error();
  const zip = await (await import("jszip")).default.loadAsync(file);
  const main = { docx: "word/document.xml", xlsx: "xl/workbook.xml", pptx: "ppt/presentation.xml" };
  const entries = Object.keys(zip.files);
  if (!zip.file(main[ext]) || !zip.file("[Content_Types].xml") || entries.length > 5000 ||
      entries.some(path => /vbaProject|activeX\/|macrosheets\//i.test(path))) throw Error();
  // JSZip retains central-directory sizes without inflating entries.
  let expanded = 0;
  for (const entry of Object.values(zip.files)) {
    const size = (entry as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
    expanded += size;
    if (expanded > 160 * 1024 * 1024) throw Error();
  }
  return ext;
}

type Info = { ready?: boolean; page?: number; total?: number; zoom?: string; error?: boolean };
function Button({ label, action, children, disabled }: { label: string; action: () => void; children: ReactNode; disabled?: boolean }) {
  return <button type="button" title={label} aria-label={label} onClick={action} disabled={disabled}
    className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-[#f7f7f7] disabled:opacity-30">{children}</button>;
}

export default function Preview({ request, close, compact }: { request: PreviewRequest; close: () => void; compact: boolean }) {
  const pane = useRef<HTMLElement>(null);
  const port = useRef<MessagePort | null>(null);
  const timer = useRef<number>();
  const [files, setFiles] = useState<File[]>([]);
  const [index, select] = useState(request.index);
  const [src, setSrc] = useState("");
  const [info, setInfo] = useState<Info>({});
  const [error, fail] = useState("");
  const file = files[index];
  const send = (command: string | number) => port.current?.postMessage(command);
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], [role="menu"], dialog[open]')) return;
      close();
    }
    window.addEventListener("keydown", escape);
    const controller = new AbortController();
    const { signal } = controller;
    timer.current = window.setTimeout(() => {
      controller.abort();
      fail("预览超时，请下载原文件查看");
    }, 30000);
    void request.load(signal).then(async items => {
      if (signal.aborted) return;
      setFiles(items);
      try {
        const format = await validate(items[0]);
        // Avoid concurrently decoding up to ten full-resolution bitmaps.
        for (const item of items.slice(1)) {
          if (signal.aborted) return;
          await validate(item);
        }
        if (signal.aborted || !request.current()) return;
        if (items.length > 1) {
          setInfo({ ready: true });
          return;
        }
        const code = (await frames[format]()).default;
        if (signal.aborted || !request.current()) return;
        // Some renderers measure only once. Let the existing split animation
        // finish before they compute the initial fit from the iframe width.
        const wrap = pane.current?.parentElement;
        if (wrap) await Promise.allSettled(wrap.getAnimations().map(animation => animation.finished));
        if (signal.aborted || !request.current()) return;
        const nonce = crypto.randomUUID();
        setSrc(`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"
          content="default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'nonce-${nonce}' 'wasm-unsafe-eval'; worker-src data:; style-src 'unsafe-inline'; img-src blob: data:; font-src blob: data:; connect-src blob: data:">
          <style>html,body,#root{height:100%;margin:0;font:14px 'PingFang SC',sans-serif}.pptx-slideshow-button{display:none!important}</style>
          <div id="root"></div><script type="module" nonce="${nonce}">${code.replace(/<\/script/gi, "<\\/script")}</script>`);
      } catch {
        if (!signal.aborted) fail("文件损坏、格式不符或暂不支持预览");
      }
    }, () => { if (!signal.aborted) fail("文件已删除、无权访问或暂时无法读取"); });
    return () => {
      controller.abort();
      clearTimeout(timer.current);
      send("destroy");
      port.current?.close();
      port.current = null;
      window.removeEventListener("keydown", escape);
    };
  }, [request, close]);

  useEffect(() => { if (info.ready || info.error || error) clearTimeout(timer.current); }, [info, error]);
  const { page = 1, total = 0 } = info;
  return <aside ref={pane} aria-label="文件预览" data-file-preview="" data-compact={compact || undefined}
    className={`flex h-full min-h-0 w-full flex-col bg-white text-sm text-black/85 ${compact ? "" : "border-l border-[#f2f2f2]"}`}>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[#f2f2f2] px-4">
        {compact && <Button label="返回" action={close}><img src="/assets/automation-back-left.svg" alt="" width={16} height={16} /></Button>}
        <span className="min-w-0 flex-1 truncate font-medium" title={file?.name}>{file?.name ?? "文件预览"}</span>
        {files.length > 1 && <span>{index + 1} / {files.length}</span>}
        {file && <Button label="下载原文件" action={() => { if (request.current()) triggerDownload(file, file.name); }}><Download size={17} /></Button>}
        {!compact && <Button label="关闭预览" action={close}><X size={16} /></Button>}
      </header>
      <div className="relative min-h-0 flex-1 bg-[#f7f7f7]">
        {error || info.error ? <div role="alert" className="grid h-full place-items-center text-black/60">{error || "文件解析失败，请下载原文件查看"}</div>
          : files.length > 1 && info.ready ? <Suspense fallback={null}><Gallery files={files} index={index} select={select} /></Suspense>
          : <>
            {!info.ready && <div role="status" className="absolute inset-0 grid place-items-center text-black/60">正在加载预览…</div>}
            {src && <iframe title="文件内容" sandbox="allow-scripts" srcDoc={src} className="relative size-full border-0"
              onLoad={e => {
                // Never transfer bytes again if a frame navigates after initialization.
                if (port.current || !request.current()) { close(); return; }
                const channel = new MessageChannel();
                port.current = channel.port1;
                channel.port1.onmessage = ({ data }) => {
                  if (data.close || !request.current()) close();
                  else setInfo(data);
                };
                e.currentTarget.contentWindow?.postMessage(file, "*", [channel.port2]);
              }} />}
          </>}
      </div>
      {info.ready && files.length === 1 && !error && <footer className="flex h-12 shrink-0 items-center justify-center gap-2 border-t border-[#f2f2f2]">
        {total > 1 && <>
          <Button label="上一页" disabled={page <= 1} action={() => send(page - 1)}><ChevronLeft size={17} /></Button>
          <span className="min-w-14 text-center tabular-nums">{page} / {total}</span>
          <Button label="下一页" disabled={page >= total} action={() => send(page + 1)}><ChevronRight size={17} /></Button>
          <span className="mx-2 h-4 w-px bg-black/10" />
        </>}
        <Button label="缩小" action={() => send("zoomOut")}><Minus size={16} /></Button>
        <button type="button" className="min-w-14 cursor-pointer text-center tabular-nums" title="重置缩放" onClick={() => send("resetZoom")}>{info.zoom || "重置"}</button>
        <Button label="放大" action={() => send("zoomIn")}><Plus size={16} /></Button>
      </footer>}
  </aside>;
}
