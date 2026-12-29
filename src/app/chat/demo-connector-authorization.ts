import { previewThemeDeclarations } from "../preview/preview-theme";
import { CONNECTOR_RETURN_TIMEOUT_MS } from "./connector-request";

// No real login or credentials in this same-origin demonstration. Closing or
// returning from the window alone is not proof of authorization.
export function openDemoConnectorAuthorization(options: {
  title: string;
  description: string;
  successLabel: string;
  failureLabel: string;
  current: () => boolean;
  finish: (status: "connected" | "failed") => void;
}): (() => void) | null {
  const popup = window.open("about:blank", "_blank", "popup,width=460,height=280");
  if (!popup) return null;
  let disposed = false;
  let returnedAt: number | undefined;
  let timeout: number | undefined;
  let confirmed = false;
  let left = false;
  let interval: number | undefined;

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    window.removeEventListener("focus", onFocus);
    window.removeEventListener("blur", onBlur);
    document.removeEventListener("visibilitychange", onVisibility);
    if (interval !== undefined) window.clearInterval(interval);
    if (timeout !== undefined) window.clearTimeout(timeout);
    try { if (!popup.closed) popup.close(); } catch { /* already closed */ }
  };
  const finish = (status: "connected" | "failed") => {
    if (disposed) return;
    const current = options.current();
    cleanup();
    if (current) options.finish(status);
  };
  const returned = () => {
    if (disposed || returnedAt !== undefined) return;
    if (!options.current()) { cleanup(); return; }
    returnedAt = Date.now();
    timeout = window.setTimeout(() => finish("failed"), CONNECTOR_RETURN_TIMEOUT_MS);
  };
  const onBlur = () => { left = true; };
  const onFocus = () => { if (left || popup.closed) returned(); };
  const onVisibility = () => {
    if (document.visibilityState === "hidden") left = true;
    else if (left && document.hasFocus()) returned();
  };
  window.addEventListener("focus", onFocus);
  window.addEventListener("blur", onBlur);
  document.addEventListener("visibilitychange", onVisibility);

  try {
    const d = popup.document;
    const tokenStyle = d.createElement("style");
    tokenStyle.textContent = ":root{" + previewThemeDeclarations() + "}";
    d.head.append(tokenStyle);
    d.title = options.title;
    d.documentElement.lang = document.documentElement.lang;
    const main = d.createElement("main");
    main.style.cssText = "font:var(--bc-font-size-default-s2) system-ui,sans-serif;display:flex;flex-direction:column;gap:var(--bc-space-s4);width:min(360px,calc(100% - 48px));margin:var(--bc-space-s7) auto;color:#181818";
    const title = d.createElement("h1");
    title.textContent = options.title;
    title.style.cssText = "font-size:var(--bc-font-size-default-s4);margin:var(--bc-space-none);font-weight:500";
    const description = d.createElement("p");
    description.textContent = options.description;
    description.style.cssText = "margin:var(--bc-space-none);color:#666;line-height:1.6";
    const buttons = d.createElement("div");
    buttons.style.cssText = "display:flex;gap:var(--bc-space-s3);flex-wrap:wrap";
    for (const outcome of ["success", "timeout"] as const) {
      const button = d.createElement("button");
      button.type = "button"; button.textContent = outcome === "success" ? options.successLabel : options.failureLabel;
      button.dataset.outcome = outcome;
      button.style.cssText = "border:0;border-radius:var(--bc-radius-r3);padding:9px var(--bc-space-s4);cursor:pointer;font:inherit;color:white;background:" + (outcome === "success" ? "#1e63f5" : "#e53e3e");
      button.addEventListener("click", () => {
        if (disposed || !options.current()) { cleanup(); return; }
        confirmed = outcome === "success";
        popup.close();
        if (confirmed) finish("connected");
        else returned();
      }, { once: true });
      buttons.append(button);
    }
    main.append(title, description, buttons);
    d.body.replaceChildren(main);
  } catch {
    cleanup();
    return null;
  }
  interval = window.setInterval(() => {
    if (!options.current()) { cleanup(); return; }
    if (popup.closed && !confirmed && document.visibilityState === "visible") returned();
    // Timer throttling while backgrounded must not extend a started deadline.
    if (returnedAt !== undefined && Date.now() - returnedAt >= CONNECTOR_RETURN_TIMEOUT_MS) finish("failed");
  }, 200);
  return cleanup;
}
