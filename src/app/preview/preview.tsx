import { PanelIcon, panelIconData } from "../components/ui/panel-icon";
import shadowTokens from "../../styles/shadows.css?raw";
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArtifactIconButton, ArtifactFileActionMenu, SmallTip } from "../components/task-artifacts";
import { triggerDownload } from "../chat/report-file";
import { imageName, type PreviewRequest } from "./provider";
import { PreviewTool, PreviewToolbar, PreviewDivider, PreviewHint, usePreviewHint } from "./preview-toolbar";

import { loadRendererCode } from "./renderer-loader";
import { previewThemeDeclarations } from "./preview-theme";

import { getAttachmentValidationError } from "../components/attachment-tray";
import { Dialog, DialogContent } from "../components/ui/dialog";
import { FileDeleteConfirmation, fileDeleteDialogClass } from "../components/file-delete-confirmation";

const ImageViewer = lazy(() => import("./image-viewer"));


class UnsupportedPreviewError extends Error {}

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
  if (ext === "msg") {
    if (![0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1].every((byte,i) => head[i] === byte)) throw Error();
    return "email";
  }
  if (ext === "eml") {
    // Syntactically recognizable RFC 5322 headers, not arbitrary bytes.
    const text = await file.slice(0, 128 * 1024).text();
    const headers = text.split(/\r?\n\r?\n/, 1)[0];
    if (!/^(?:from|to|subject|date|message-id|mime-version|content-type):/im.test(headers) ||
        !/^[A-Z0-9!#$%&'*+\-.^_`|~]+:\s*[^\r\n]*/im.test(headers)) throw Error();
    return "email";
  }
  if (!signature.startsWith("PK\x03\x04") || !(ext === "docx" || ext === "xlsx" || ext === "pptx")) throw Error();
  const zip = await (await import("jszip")).default.loadAsync(file);
  const main = { docx: "word/document.xml", xlsx: "xl/workbook.xml", pptx: "ppt/presentation.xml" };
  const entries = Object.keys(zip.files);
  if (!zip.file(main[ext]) || !zip.file("[Content_Types].xml")) throw Error();
  if (entries.length > 5000 || entries.some(path => /vbaProject|activeX\/|macrosheets\//i.test(path))) throw new UnsupportedPreviewError();
  // JSZip retains central-directory sizes without inflating entries.
  let expanded = 0;
  for (const entry of Object.values(zip.files)) {
    const size = (entry as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
    expanded += size;
    if (expanded > 160 * 1024 * 1024) throw new UnsupportedPreviewError();
  }
  return ext;
}

type Info = { ready?: boolean; page?: number; total?: number; navigationWidth?: number; zoom?: string; error?: boolean };
function Button({ label, action, children, disabled }: { label: string; action: () => void; children: ReactNode; disabled?: boolean }) {
  return <button type="button" title={label} aria-label={label} onClick={action} disabled={disabled}
    className="preview-toolbar-tool">{children}</button>;
}

export default function Preview({ request, close, compact, fullscreen, fullscreenPhase, splitRatio, onToggleFullscreen, onExitFullscreen, navCollapsed, onSidebarToggle, onQuoteFile, onDeleteFile, mayDeleteFile }:  { request: PreviewRequest; close: () => void; compact: boolean; fullscreen: boolean; fullscreenPhase: "off" | "on" | "closing"; splitRatio: number; onToggleFullscreen: () => void; onExitFullscreen: () => void; navCollapsed: boolean; onSidebarToggle: () => void; onQuoteFile?: (request:PreviewRequest,index:number,file:File)=>void; onDeleteFile?: (request:PreviewRequest,index:number)=>void; mayDeleteFile?: (request:PreviewRequest,index:number)=>boolean }) {
  const fullscreenRef = useRef(fullscreen);
  fullscreenRef.current = fullscreen;
  const dismiss = () => request.embedded ? close() : fullscreenRef.current ? onExitFullscreen() : close();
  const [child, setChild] = useState<PreviewRequest | null>(null);
  const childRef = useRef<PreviewRequest | null>(null);
  const childSequence = useRef(0);
  const closeChild = useCallback(() => { childRef.current = null; setChild(null); }, []);
  const pane = useRef<HTMLElement>(null);
  const port = useRef<MessagePort | null>(null);
  const timer = useRef<number>();
  const [files, setFiles] = useState<File[]>([]);
  const [index, select] = useState(request.index);
  const [imageFile, setImageFile] = useState<{ index: number; file: File } | null>(null);
  const [src, setSrc] = useState("");
  const [info, setInfo] = useState<Info>({});
  const { hint, visible: hintVisible, show: showHint } = usePreviewHint();
  const [error, fail] = useState("");
  const [unsupported, setUnsupported] = useState(false);
  const file = request.kind === "image" ? (imageFile?.index === index ? imageFile.file : undefined) : files[index];
  const isPdf = /\.pdf$/i.test(file?.name ?? request.names[index] ?? "");
  const isPpt = /\.pptx$/i.test(file?.name ?? request.names[index] ?? "");
  const isExcel = /\.xlsx$/i.test(file?.name ?? request.names[index] ?? "");
  const isMarkdown = /\.md$/i.test(file?.name ?? request.names[index] ?? "");
  const isEmail = /\.(eml|msg)$/i.test(file?.name ?? request.names[index] ?? "");
  const isText = !!request.embedded && /\.txt$/i.test(file?.name ?? request.names[index] ?? "");
  const isUnknownEmbedded = !!request.embedded && !/\.(png|jpe?g|webp|pdf|docx|pptx|xlsx|md|txt)$/i.test(file?.name ?? request.names[index] ?? "");
  const openEmailAttachment = (attachment: File) => {
    if (request.embedded || childRef.current || !request.current() || attachment.size < 1 || attachment.size > 2_500_000 ||
        !attachment.name || /[\\/\u0000-\u001f]/.test(attachment.name)) return;
    const key = ++childSequence.current;
    const current = () => request.current() && childRef.current?.key === key;
    const loadOne = async (_index: number, signal: AbortSignal) => {
      if (!current() || signal.aborted) throw Error();
      return attachment;
    };
    const next: PreviewRequest = { key, embedded: true, names:[attachment.name], index:0,
      kind:imageName.test(attachment.name) ? "image" : "document", trigger:null, current,
      loadOne, load:async signal => [await loadOne(0,signal)] };
    childRef.current = next;
    setChild(next);
  };
  const send = (command: string | number) => port.current?.postMessage(command);
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (childRef.current || event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], [role="menu"], dialog[open]')) return;
      dismiss();
    }
    window.addEventListener("keydown", escape);
    if (request.kind === "image") return () => window.removeEventListener("keydown", escape);
    const controller = new AbortController();
    const { signal } = controller;
    timer.current = window.setTimeout(() => {
      controller.abort();
      fail("预览超时，请稍后重试");
    }, 30000);
    void request.load(signal).then(async items => {
      if (signal.aborted) return;
      setFiles(items);
      try {
        if (isUnknownEmbedded) throw new UnsupportedPreviewError();
        if (isMarkdown || isText) {
          let text: string;
          try { text = new TextDecoder("utf-8", { fatal: true }).decode(await items[0].arrayBuffer()); }
          catch { if (isText) throw new UnsupportedPreviewError(); throw Error(); }
          if (text.includes("\0")) throw Error();
          const { markdownToHtml } = await import("../components/markdown-to-html");
          if (signal.aborted || !request.current()) return;
          // A file is untrusted reading material. The shared formatter escapes
          // markup; remove link destinations and use a non-script opaque frame.
          const body = isText ? "<pre style=\"white-space:pre-wrap\">" + text.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;") + "</pre>" : markdownToHtml(text.replace(/[ \t]+$/gm, "")).replace(/<a href="[^"]*">/g, "<a>");
          setSrc(`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
            <style>html{background:transparent}body{box-sizing:border-box;max-width:850px;margin:0 auto;padding:24px;background:white;min-height:100vh;font:14px/1.7 'PingFang SC',sans-serif;color:rgba(0,0,0,.88);overflow-wrap:anywhere}
            h3,h4,h5,h6{margin:1em 0 .5em}p{margin:0 0 1em}table{border-collapse:collapse;width:100%}td,th{border:1px solid #e6e6e6;padding:8px;text-align:left}th,pre,code{background:#f7f7f7}pre{padding:12px;overflow:auto}blockquote{border-left:3px solid #e6e6e6;padding-left:12px;margin-left:0}a{text-decoration:underline}</style>${body}`);
          return;
        }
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
        const code = await loadRendererCode(format);
        if (signal.aborted || !request.current()) return;
        // Some renderers measure only once. Let the existing split animation
        // finish before they compute the initial fit from the iframe width.
        const wrap = pane.current?.parentElement;
        if (wrap) await Promise.allSettled(wrap.getAnimations().map(animation => animation.finished));
        if (signal.aborted || !request.current()) return;
        const nonce = crypto.randomUUID();
        setSrc(`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"
          content="default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'nonce-${nonce}' 'wasm-unsafe-eval'; worker-src data:; style-src 'unsafe-inline'; img-src blob: data:; font-src blob: data:; connect-src blob: data:">
          <style>${":root{"+previewThemeDeclarations(pane.current ?? document.documentElement)+"}"}html,body,#root{height:100%;margin:var(--bc-space-none);font:14px 'PingFang SC',sans-serif}.pptx-slideshow-button{display:none!important}${format === "pdf" ? ".pdfViewer{padding-top:23px!important;padding-bottom:72px!important}.pdfViewer .page{box-shadow:none!important;border-image:none!important}" : format === "docx" ? ".docx-wrapper{padding-bottom:72px!important}.docx-fit-viewer section.docx{box-shadow:none!important}" : format === "pptx" ? ".pptx-viewer-shell{padding-bottom:72px!important}.flyfish-pptx-content .slide{box-shadow:var(--shadow-l)!important}" : ""}${format === "pptx" ? shadowTokens : ""}</style>
          <div id="root"></div><script type="module" nonce="${nonce}">${code.replace(/<\/script/gi, "<\\/script")}</script>`);
      } catch (reason) {
        if (!signal.aborted) {
          if (reason instanceof UnsupportedPreviewError) { setUnsupported(true); fail("暂不支持预览此文件"); }
          else fail("文件损坏、格式不符或暂不支持预览");
        }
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
  const [actionsOpen,setActionsOpen]=useState(false);
  const [deleteOpen,setDeleteOpen]=useState(false);
  const actionsRef=useRef<HTMLButtonElement>(null);
  const actionsMenuRef=useRef<HTMLDivElement>(null);
  const downloadable=Boolean(file && (request.kind==="image" || unsupported || (info.ready && !error && !info.error)));
  const reference=request.references?.[index];
  const showArtifactActions=Boolean(downloadable && !unsupported && !error && !info.error && reference && file && request.current() && onQuoteFile && onDeleteFile);
  const canDeleteFile=Boolean(mayDeleteFile?.(request,index));
  const quoteDisabledReason=file&&getAttachmentValidationError(file) ? "文件格式或大小不支持引用" : reference?.kind==="project"&&reference.file.status!=="enabled" ? "此项目文件已停用，无法引用" : undefined;
  const deleteDisabledReason=canDeleteFile ? undefined : reference?.kind==="artifact" ? "此临时产物暂无独立删除记录" : "此项目文件无法删除";
  useEffect(()=>{
    if(!actionsOpen)return;
    const outside=(event:MouseEvent)=>{if(!actionsRef.current?.contains(event.target as Node)&&!actionsMenuRef.current?.contains(event.target as Node))setActionsOpen(false);};
    const key=(event:KeyboardEvent)=>{if(event.key==="Escape"){event.preventDefault();setActionsOpen(false);actionsRef.current?.focus();}};
    document.addEventListener("mousedown",outside);document.addEventListener("keydown",key);
    return()=>{document.removeEventListener("mousedown",outside);document.removeEventListener("keydown",key);};
  },[actionsOpen]);
  const { page = 1, total = 0 } = info;
  return <><aside ref={pane} onKeyDownCapture={event => { if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector('[role="dialog"], [role="menu"], dialog[open]')) { event.preventDefault(); event.stopPropagation(); dismiss(); } }} aria-label="文件预览" aria-hidden={child ? true : undefined} data-file-preview={child ? undefined : ""} data-compact={compact || undefined}
    className={`relative ${child ? "hidden" : "flex"} h-full min-h-0 w-full flex-col bg-[var(--bc-bg-gray-container)] text-sm text-[color:var(--bc-content-primary)] ${compact ? "" : fullscreenPhase === "off" ? "border-l border-[var(--bc-line-gray-light)]" : "border-l border-transparent"}`}>
      <header className="flex h-12 shrink-0 items-center gap-[var(--bc-space-8)] border-b border-[var(--bc-line-gray-light)] px-[var(--bc-space-16)] [&>button]:relative [&>button]:top-[0.5px]">
        {compact && <Button label="返回" action={close}><PanelIcon src="/assets/automation-back-left.svg" alt="" width={16} height={16} /></Button>}
        {!compact && fullscreen && navCollapsed && <button type="button" data-sidebar-expand-trigger onClick={onSidebarToggle} aria-label="展开侧边栏" className="relative ml-[var(--bc-space-4)] flex size-[24px] shrink-0 cursor-pointer items-start rounded-[var(--bc-radius-4)] p-[var(--bc-space-4)] hover:bg-[var(--bc-bg-gray-hover)]"><PanelIcon src="/assets/0c886.svg" alt="" className="size-[16px]" /></button>}
        <span className="min-w-0 flex-1 truncate font-medium" title={file?.name ?? request.names[index]}>{file?.name ?? request.names[index] ?? "文件预览"}</span>
        {files.length > 1 && <span>{index + 1} / {files.length}</span>}
        {showArtifactActions && <ArtifactIconButton neutral transientAnchor label="更多" icon="/assets/connector-more.svg" buttonRef={actionsRef} menuOpen={actionsOpen} onClick={()=>setActionsOpen(value=>!value)} />}
        {file && downloadable && <ArtifactIconButton neutral label="下载原文件" icon="/assets/download-line-header.svg" iconData={panelIconData("/assets/download-line-header.svg")} onClick={() => { if (request.current()) triggerDownload(file, file.name); }} />}
        {!compact && <SmallTip label={fullscreen ? "退出全屏" : "全屏"}><button type="button" aria-label={fullscreen ? "退出全屏" : "全屏"} aria-pressed={fullscreen} onClick={onToggleFullscreen} className="flex size-[24px] cursor-pointer items-center justify-center rounded-[var(--bc-radius-4)] hover:bg-[var(--bc-bg-gray-hover)] focus-visible:bg-[var(--bc-bg-gray-hover)]"><PanelIcon src={fullscreen ? "/assets/taskpanel-expand.svg" : "/assets/taskpanel-collapse.svg"} alt="" className="size-[16px]" /></button></SmallTip>}
        {!compact && (!fullscreen || request.embedded) && <ArtifactIconButton neutral label="关闭预览" icon="/assets/automation-close.svg" onClick={close} />}
      </header>
      <div data-preview-surface className="relative min-h-0 flex-1 bg-[var(--bc-bg-gray-default)]">
        {request.kind === "image" ? <Suspense fallback={null}><ImageViewer request={request} onIndexChange={select} onDownloadFileChange={setImageFile} fullscreenPhase={fullscreenPhase} splitRatio={splitRatio} /></Suspense> : error || info.error ? <div role="alert" className="grid h-full place-items-center text-[color:var(--bc-content-secondary)]">{error || "文件解析失败，暂无法预览"}</div>
          : <>
            {!info.ready && <div role="status" aria-label="正在加载预览" data-testid="preview-loading" className="pointer-events-none absolute inset-0 z-[1] grid place-items-center bg-[var(--bc-bg-gray-default-opaque)]"><span aria-hidden className="preview-loading-spinner size-[16px] animate-spin motion-reduce:animate-none" /></div>}
            {src && <iframe title="文件内容" sandbox={isMarkdown || isText ? "" : "allow-scripts"} srcDoc={src} className="relative size-full border-0"
              onLoad={e => {
                if (isMarkdown || isText) { if (request.current()) setInfo({ ready: true }); else close(); return; }
                // Never transfer bytes again if a frame navigates after initialization.
                if (port.current || !request.current()) { close(); return; }
                const channel = new MessageChannel();
                port.current = channel.port1;
                channel.port1.onmessage = ({ data }) => {
                  if (!request.current()) close();
                  else if (data.close) dismiss();
                  else if (isEmail && data.attachmentOpen instanceof File) openEmailAttachment(data.attachmentOpen);
                  else { setInfo(data); if (data.zoomReply && typeof data.zoom === "string" && /^\d+(?:\.\d+)?%$/.test(data.zoom)) showHint(data.zoom); }
                };
                e.currentTarget.contentWindow?.postMessage(file, "*", [channel.port2]);
              }} />}
            <PreviewHint hint={hint} visible={hintVisible} leftInset={isPpt ? info.navigationWidth ?? 0 : 0} />
          </>}
      </div>
      {request.kind === "document" && !isExcel && !isMarkdown && !isEmail && !isText && !isUnknownEmbedded && file && info.ready && !error && !info.error && <footer className={`preview-document-footer ${isPdf ? "preview-document-footer-pdf" : ""}`} style={isPpt ? { left: info.navigationWidth ?? 0 } : undefined}><PreviewToolbar>
        {info.ready && !error && total > 1 && <>
          <Button label="上一页" disabled={page <= 1} action={() => send(page - 1)}><img className="preview-page-direction" src="/assets/preview-direction-up.svg" alt="" /></Button>
          <span className="min-w-[40px] text-center tabular-nums" style={isPpt ? { fontFamily: '"TCloudNumber:Regular",sans-serif' } : undefined}>{page} / {total}</span>
          <Button label="下一页" disabled={page >= total} action={() => send(page + 1)}><img className="preview-page-direction" src="/assets/preview-direction-down.svg" alt="" /></Button>
          <PreviewDivider />
        </>}
        {info.ready && !error && <>
          <PreviewTool name="zoom-out" label="缩小" action={() => send("zoomOut")} />
          <PreviewTool name="zoom-in" label="放大" action={() => send("zoomIn")} />
        </>}
      </PreviewToolbar></footer>}
  </aside>
  {showArtifactActions && file && actionsOpen && <ArtifactFileActionMenu menuRef={actionsMenuRef} anchor={actionsRef.current}
    quoteDisabledReason={quoteDisabledReason} deleteDisabledReason={deleteDisabledReason}
    onQuote={()=>{setActionsOpen(false);if(request.current())onQuoteFile?.(request,index,file);}} onDelete={()=>{setActionsOpen(false);if(canDeleteFile)setDeleteOpen(true);}} />}
  {showArtifactActions && file && canDeleteFile && <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}><DialogContent aria-describedby={undefined} className={fileDeleteDialogClass} onCloseAutoFocus={event=>{if(actionsRef.current){event.preventDefault();actionsRef.current.focus();}}}><FileDeleteConfirmation name={file.name} source={reference?.kind==="project"&&reference.group==="sources"} onConfirm={()=>{setDeleteOpen(false);if(request.current())onDeleteFile?.(request,index);}} /></DialogContent></Dialog>}
  {child && <Preview key={child.key} request={child} close={closeChild} compact={compact} fullscreen={fullscreen} fullscreenPhase={fullscreenPhase} splitRatio={splitRatio} onToggleFullscreen={onToggleFullscreen} onExitFullscreen={onExitFullscreen} navCollapsed={navCollapsed} onSidebarToggle={onSidebarToggle} onQuoteFile={onQuoteFile} onDeleteFile={onDeleteFile} mayDeleteFile={mayDeleteFile} />}</>;
}
