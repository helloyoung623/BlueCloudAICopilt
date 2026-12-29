import rendererUrls from "virtual:preview/manifest";
// Public inert renderer source only; never cache user bytes or iframe state.
const chunks = {
  image: () => import("virtual:preview/image"),
  pdf: () => import("virtual:preview/pdf"),
  docx: () => import("virtual:preview/docx"),
  pptx: () => import("virtual:preview/pptx"),
  xlsx: () => import("virtual:preview/xlsx"),
  email: () => import("virtual:preview/email"),
};
export type RendererFormat = keyof typeof chunks;
type Entry = { controller: AbortController; speculative: boolean; done: boolean; promise: Promise<string> };
const cached = new Map<RendererFormat, Entry>();

/** Filename is only a hint for public code; validation still selects and mounts the renderer. */
export function rendererHint(name: string): RendererFormat | undefined {
  const ext = name.split(".").pop()?.toLowerCase();
  if (ext === "eml" || ext === "msg") return "email";
  if (ext === "pdf" || ext === "docx" || ext === "pptx" || ext === "xlsx") return ext;
  return undefined;
}
function start(format: RendererFormat, speculative: boolean): Entry {
  const controller = new AbortController();
  const entry: Entry = { controller, speculative, done: false, promise: Promise.resolve("") };
  entry.promise = (async () => {
    const assetUrl = rendererUrls[format];
    if (!assetUrl) return (await chunks[format]()).default;
    const url = new URL(assetUrl, document.baseURI);
    if (url.origin !== location.origin) throw Error("Invalid renderer origin");
    const response = await fetch(url, { signal: controller.signal, redirect: "error",
      priority: entry.speculative ? "low" : "high" });
    if (!response.ok || !/(?:javascript|ecmascript|octet-stream)/i.test(response.headers.get("content-type") ?? "")) throw Error("Cannot read renderer");
    const source = await response.text();
    if (!source) throw Error("Empty renderer");
    return source;
  })().then(source => { entry.done = true; return source; }).catch(error => {
    if (cached.get(format) === entry) cached.delete(format);
    throw error;
  });
  cached.set(format, entry);
  return entry;
}
export function cancelPreheatedRenderer(except?: RendererFormat) {
  for (const [format, entry] of cached) {
    if (format !== except && entry.speculative && !entry.done) {
      cached.delete(format);
      entry.controller.abort();
    }
  }
}
export function loadRendererCode(format: RendererFormat): Promise<string> {
  cancelPreheatedRenderer(format);
  const existing = cached.get(format);
  if (existing) {
    existing.speculative = false;
    return existing.promise;
  }
  return start(format, false).promise;
}
type NetworkHint = { saveData?: boolean; effectiveType?: string };
export function preheatRenderer(format: RendererFormat) {
  if (import.meta.env.DEV) return;
  const connection = (navigator as Navigator & { connection?: NetworkHint }).connection;
  if (connection?.saveData || (connection?.effectiveType && connection.effectiveType !== "4g")) return;
  if (cached.has(format) || [...cached.values()].some(entry => !entry.done)) return;
  void start(format, true).promise.catch(() => {});
}
