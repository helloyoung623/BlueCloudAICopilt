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
export function mount(renderer: ViewerOptions["renderers"], worker: string, assets?: Record<string, string>) {
  if (assets) localPdfAssets(assets);
  const ref = createRef<FileViewerHandle>();
  const workerUrl = worker ? "data:text/javascript;charset=utf-8," + encodeURIComponent(worker) : undefined;
  const options: ViewerOptions = {
    renderers: renderer, autoRenderers: false, styleIsolation: "none", theme: "light",
    fit: { mode: "scale-down", resize: "until-interaction" },
    ui: { surfaceBackground: "#f7f7f7" }, toolbar: false, search: false, ai: false,
    docx: { worker: false, renderAltChunks: false, externalLinkPolicy: "block", externalResourcePolicy: "block" },
    presentation: { workerUrl, pptxMedia: false, pptxPlayback: { animations: false, transitions: false, autoAdvance: false } },
    spreadsheet: { worker: true, workerUrl },
    pdf: { assetBaseUrl: "https://local.invalid/", cjkFontFallback: false, toolbar: false, zoomToolbar: false, navigation: false },
  };
  for (const type of ["click", "auxclick", "dragstart", "contextmenu"]) {
    window.addEventListener(type, event => {
      if (event.composedPath().some(node => node instanceof Element && node.matches("a,area"))) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
  }
  window.addEventListener("message", event => {
    if (event.source !== parent || !(event.data instanceof File) || !event.ports[0]) return;
    const port = event.ports[0];
    const root = createRoot(document.getElementById("root")!);
    const pages = () => Array.from(document.querySelectorAll<HTMLElement>(".pdfViewer .page, .flyfish-pptx-slide-slot, section.docx"));
    let ready = false;
    let selectedPage = 1;
    function update() {
      if (!ready) return;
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
      port.postMessage({ ready, total: nodes.length, page: selectedPage, zoom: ref.current?.getZoomState()?.label });
    }
    let pending = false;
    function scheduleUpdate() {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => { pending = false; update(); });
    }
    document.addEventListener("scroll", scheduleUpdate, true);
    window.addEventListener("keydown", e => { if (e.key === "Escape") port.postMessage({ close: true }); });
    port.onmessage = async ({ data }: MessageEvent<unknown>) => {
      if (data === "destroy") {
        root.unmount();
        port.close();
        return;
      }
      if (data === "zoomIn" || data === "zoomOut" || data === "resetZoom") await ref.current?.[data]();
      if (typeof data === "number") {
        selectedPage = data;
        pages()[data - 1]?.scrollIntoView({ block: "start" });
      }
      scheduleUpdate();
    };
    // The PPTX renderer already fits its slides to the pane. Avoid scaling twice.
    if (/\.pptx$/i.test(event.data.name)) delete options.fit;
    root.render(<FileViewer ref={ref} file={event.data} options={options} onStateChange={state => {
      if (state.error) port.postMessage({ error: true });
      if (state.ready) {
        ready = true;
        scheduleUpdate();
      }
    }} />);
    new ResizeObserver(scheduleUpdate).observe(document.body);
  }, { once: true });
}
