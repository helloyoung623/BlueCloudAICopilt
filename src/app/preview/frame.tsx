import { createPptNavigation, type NativePptx } from "./ppt-navigation";
import type { emailRenderer } from "@file-viewer/renderer-email";
import { applyEmailPresentation, wrapEmailRenderer } from "./email-presentation";
import { createRoot } from "react-dom/client";
import { createRef } from "react";
import { FileViewer, type FileViewerHandle, type ViewerOptions } from "@file-viewer/react";

// PDF.js expects directory URLs for CMaps, WASM and standard fonts. The
// opaque frame has no network. Resolve only entries from the shipped package.
function localPdfAssets(assets: Record<string, string>) {
  // Select File Viewer's bundled in-process PDF.js worker in this frame.
  Object.defineProperty(window, "Worker", { value: undefined });
  window.fetch = async input => {
    const key = String(input).split("/vendor/pdf/")[1];
    if (!Object.prototype.hasOwnProperty.call(assets, key)) throw Error("Unknown PDF asset");
    return new Response(Uint8Array.from(atob(assets[key]), c => c.charCodeAt(0)), {
      headers: { "Content-Type": key.endsWith(".wasm") ? "application/wasm" : "application/octet-stream" },
    });
  };
  window.FontFace = class extends FontFace {
    constructor(family: string, source: string | BufferSource, descriptors?: FontFaceDescriptors) {
      super(family, typeof source === "string" ? source.replace(
        /https:\/\/local\.invalid\/vendor\/pdf\/(standard_fonts\/[\w.-]+\.ttf)/g,
        (_, key) => "data:font/ttf;base64," + assets[key],
      ) : source, descriptors);
    }
  };
}

// Runs only in the sandbox. The host transfers one File and a private port.
export function mount(renderer: ViewerOptions["renderers"], worker: string, assets?: Record<string, string>, emailIcons?: Record<string, string>, pptxNative?: NativePptx, pptxNumberFont?: string) {
  if (assets) localPdfAssets(assets);
  if (pptxNumberFont) {
    const bytes = Uint8Array.from(atob(pptxNumberFont), c => c.charCodeAt(0));
    const font = new FontFace("TCloudNumber:Regular", bytes, { style: "normal", weight: "400" });
    document.fonts.add(font);
    void font.load().catch(() => {});
  }
  const ref = createRef<FileViewerHandle>();
  const workerUrl = worker ? "data:text/javascript;charset=utf-8," + encodeURIComponent(worker) : undefined;
  const options: ViewerOptions = {
    renderers: renderer, autoRenderers: false, styleIsolation: "none", theme: "light",
    fit: { mode: "scale-down", resize: "until-interaction" },
    ui: { surfaceBackground: "transparent" }, toolbar: false, search: false, ai: false,
    docx: { visualPagination: true, worker: false, renderAltChunks: false, externalLinkPolicy: "block", externalResourcePolicy: "block" },
    presentation: { workerUrl, pptxMedia: false, pptxPlayback: { animations: false, transitions: false, autoAdvance: false } },
    spreadsheet: { worker: true, workerUrl },
    pdf: { assetBaseUrl: "https://local.invalid/", cjkFontFallback: false, toolbar: false, zoomToolbar: false, navigation: false },
  };
  let emailPort: MessagePort | undefined;
  let selectedAttachment: { name: string; until: number } | undefined;
  for (const type of ["click", "auxclick", "dragstart", "contextmenu"]) {
    window.addEventListener(type, event => {
      if (emailPort && type === "click" && event.isTrusted && event.target instanceof Element) {
        const card = event.target.closest(".attachment-item");
        const name = card?.querySelector("strong")?.textContent;
        if (name) selectedAttachment = { name, until: Date.now() + 10000 };
      }
      if (event.composedPath().some(node => node instanceof Element && node.matches("a,area"))) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
  }
  window.addEventListener("message", event => {
    if (event.source !== parent || !(event.data instanceof File) || !event.ports[0]) return;
    const port = event.ports[0];
    if (/\.(eml|msg)$/i.test(event.data.name)) {
      emailPort = port;
      options.renderers = wrapEmailRenderer(renderer as typeof emailRenderer, file => {
        const selected = selectedAttachment;
        selectedAttachment = undefined;
        if (emailPort !== port || !selected || selected.name !== file.name || Date.now() > selected.until) return false;
        port.postMessage({ attachmentOpen: file });
        return true;
      });
    }
    const rootElement = document.getElementById("root")!;
    const initialPpt = /\.pptx$/i.test(event.data.name);
    const root = createRoot(rootElement);
    const nav = initialPpt && pptxNative && workerUrl ? createPptNavigation(event.data,pptxNative,workerUrl,rootElement,page=>goToPage(page)) : undefined;
    const initialPdf = /\.pdf$/i.test(event.data.name);
    const initialDocx = /\.docx$/i.test(event.data.name);
    let initialPdfReady = false, userInteracted = false, disposed = false;
    const markInteraction = () => { userInteracted = true; };
    if (initialPdf) for (const type of ["pointerdown","wheel","keydown"]) window.addEventListener(type,markInteraction,{once:true,capture:true});

    const pages = () => Array.from(document.querySelectorAll<HTMLElement>(".pdfViewer .page, .flyfish-pptx-slide-slot, section.docx"));
    let stopEmailPresentation: (() => void) | undefined;
    let ready = false;
    let selectedPage = 1;
    // The renderer has a 24% minimum zoom. Very wide paper may still exceed a
    // narrow pane at that minimum. Correct only the native automatic fit, scaling
    // the containing page frame (including its layout height), not the document.
    // Explicit zoom remains entirely with the native zoom provider.
    function fitWideDocx() {
      if (!initialDocx) return;
      const viewer = document.querySelector<HTMLElement>(".docx-fit-viewer");
      const wrapper = viewer?.querySelector<HTMLElement>(".docx-wrapper");
      if (!viewer || !wrapper) return;
      const padding = getComputedStyle(wrapper);
      const available = viewer.clientWidth - parseFloat(padding.paddingLeft) - parseFloat(padding.paddingRight);
      const zoom = ref.current?.getZoomState();
      if (available <= 0 || !zoom) return;
      const frames = wrapper.querySelectorAll<HTMLElement>(".docx-page-frame, .docx-flow-frame");
      const firstPage = frames[0]?.firstElementChild as HTMLElement | undefined;
      // Native zoom in then out can land at the fit scale but retain canReset
      // due to floating-point rounding in its multiplier.
      const nativeFit = firstPage?.offsetWidth ? Math.min(1,Math.max(zoom.minScale ?? 0.24,available / firstPage.offsetWidth)) : zoom.scale;
      const atFit = !zoom.canReset || Math.abs(zoom.scale - nativeFit) < 0.0001;
      for (const frame of frames) {
        const nativeWidth = parseFloat(frame.style.width);
        const ratio = atFit && nativeWidth > available + 0.5 ? String(Math.floor(available / nativeWidth * 1e6) / 1e6) : "";
        if (frame.style.zoom !== ratio) frame.style.zoom = ratio;
      }
    }
    const docxObserver = initialDocx ? new MutationObserver(scheduleUpdate) : undefined;
    if (docxObserver) docxObserver.observe(rootElement,{subtree:true,attributes:true,attributeFilter:["style"],childList:true});
    function update(zoomReply = false) {
      if (!ready) return;
      fitWideDocx();
      const nodes = pages();
      // Wide slides can leave part of the preceding page visible at the end.
      // Prefer the most visible page and keep the chosen page on a tie.
      const preferred = selectedPage;
      let best = 0;
      for (let i = 0; i < nodes.length; i++) {
        const { top, bottom, height } = nodes[i].getBoundingClientRect();
        if (top >= innerHeight) break;
        if (bottom <= 0 || height === 0) continue;
        const visible = (Math.min(innerHeight, bottom) - Math.max(0, top)) / height;
        if (visible > best || (visible === best && i + 1 === preferred)) {
          best = visible;
          selectedPage = i + 1;
        }
      }
      const navigationWidth = nav?.update(nodes.length,selectedPage) ?? 0;
      const zoom = ref.current?.getZoomState();
      const firstPage = initialDocx ? nodes[0] : undefined;
      const correctedZoom = firstPage?.parentElement?.style.zoom && firstPage.offsetWidth
        ? `${Math.round(firstPage.getBoundingClientRect().width / firstPage.offsetWidth * 100)}%` : zoom?.label;
      port.postMessage({ ready, navigationWidth, total: nodes.length, page: selectedPage, zoom: correctedZoom, zoomReply });
    }
    let pending = false;
    function scheduleUpdate() {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => { pending = false; update(); });
    }
    document.addEventListener("scroll", scheduleUpdate, true);
    window.addEventListener("keydown", e => { if (e.key === "Escape") port.postMessage({ close: true }); });
    function goToPage(page: number) {
      if (!Number.isInteger(page)||page<1||page>pages().length)return;
      selectedPage = page;
      if (initialPdf && page===1) { const container=document.querySelector<HTMLElement>(".pdf-wrapper"); if(container)container.scrollTop=0; }
      else if(initialPpt) {
        // The native page provider materializes windowed slides. Fall back only
        // if the provider is not ready yet.
        void ref.current?.applyViewState({page}).then(result=>{
          if(!result)pages()[page-1]?.scrollIntoView({block:"start"});
          scheduleUpdate();
        }).catch(()=>{pages()[page-1]?.scrollIntoView({block:"start"});scheduleUpdate();});
      } else pages()[page-1]?.scrollIntoView({block:"start"});
      scheduleUpdate();
    }
    port.onmessage = async ({ data }: MessageEvent<unknown>) => {
      if (data === "destroy") {
        disposed = true;
        emailPort = undefined; selectedAttachment = undefined;
        stopEmailPresentation?.();
        docxObserver?.disconnect();
        nav?.dispose();
        root.unmount();
        port.close();
        return;
      }
      if (data === "zoomIn" || data === "zoomOut" || data === "resetZoom") { await ref.current?.[data](); update(true); }
      if (typeof data === "number") {
        goToPage(data);
      }
      scheduleUpdate();
    };
    // DOCX and PPTX already fit their pages to the pane with their own zoom provider.
    // A second generic fit ignores the native document gutters and can overflow.
    if (/\.(?:docx|pptx)$/i.test(event.data.name)) delete options.fit;
    root.render(<FileViewer ref={ref} file={event.data} options={options} onStateChange={state => {
      if (state.error) port.postMessage({ error: true });
      if (state.ready) {
        if (initialPdf && !ready) {
          if (initialPdfReady) return;
          initialPdfReady = true;
          // PDF.js anchors its first fit by scrolling into the page. Restore
          // the intended initial inset once, after that fit has painted. Never
          // reset a later user scroll/zoom or a user action already begun.
          requestAnimationFrame(() => requestAnimationFrame(() => {
            if (disposed) return;
            const container=document.querySelector<HTMLElement>(".pdf-wrapper");
            if(container&&!userInteracted)container.scrollTop=0;
            ready=true; scheduleUpdate();
          }));
          return;
        }
        ready = true;
        if (emailIcons && !stopEmailPresentation) stopEmailPresentation = applyEmailPresentation(emailIcons);
        scheduleUpdate();
      }
    }} />);
    new ResizeObserver(scheduleUpdate).observe(document.body);
  }, { once: true });
}
