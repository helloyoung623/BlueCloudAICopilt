import type { emailRenderer } from "@file-viewer/renderer-email";
import { getAttachmentIcon } from "../components/attachment-file-icon";
import { previewThemeDeclarations } from "./preview-theme";
import { htmlHeadingStyle } from "../components/html-heading-style";

// Estimate natural height from the renderer's already-sanitized HTML. The
// measurement tree contains only safe text/structural tags, never source CSS,
// URLs, images, event handlers or active markup. The real HTML iframe remains
// sandbox="" with its original no-script/no-network CSP and can scroll if a
// complex authored layout is taller than this conservative estimate.
function measureMailHtml(source: string, width: number) {
  const parsed = new DOMParser().parseFromString(source,"text/html");
  const measure = document.createElement("div");
  Object.assign(measure.style,{ position:"fixed", left:"-10000px", top:"0", visibility:"hidden", width:width+"px", padding:"18px 0", fontFamily:"var(--app-font-sans)", fontSize:"var(--bc-font-size-default-s3)", lineHeight:"26px", overflowWrap:"anywhere", boxSizing:"border-box" });
  const shadow = measure.attachShadow({mode:"closed"});
  const body = document.createElement("div");
  const allowed = new Set("p div span br h1 h2 h3 h4 h5 h6 ul ol li table thead tbody tr td th blockquote pre code strong em b i u s a hr".split(" "));
  let nodes=0,chars=0,complex=parsed.head.querySelectorAll("style").length>1;
  function copy(node: Node, target: Node) {
    if (++nodes>2000 || chars>200000) { complex=true; return; }
    if (node.nodeType===Node.TEXT_NODE) { const value=node.textContent??""; chars+=value.length; target.appendChild(document.createTextNode(value.slice(0,200000-chars+value.length))); return; }
    if (!(node instanceof Element)) return;
    const tag=node.localName;
    if (["script","style","iframe","object","embed","link","meta"].includes(tag)) return;
    if (tag==="img") { if (node.hasAttribute("src")) complex=true; return; }
    if (node.hasAttribute("class") || /(?:height|width|position|display|float|padding|margin)\s*:/i.test(node.getAttribute("style")??"") || tag==="table") complex=true;
    const next=allowed.has(tag)?document.createElement(tag):target;
    if(next!==target)target.appendChild(next);
    for(const child of node.childNodes)copy(child,next);
  }
  for(const child of parsed.body.childNodes)copy(child,body);
  const headingStyle = document.createElement("style");
  headingStyle.textContent = htmlHeadingStyle(".mail-reading-body");
  body.className = "mail-reading-body";
  shadow.append(headingStyle, body); document.body.append(measure);
  const result=Math.ceil(measure.getBoundingClientRect().height);
  measure.remove();
  return Math.min(2400,Math.max(54,result+4,complex?280:0));
}

// Scope only the isolated email renderer. Keep its MIME/MAPI parser, safe
// HTML sandbox, attachment events and actual bytes unchanged.
export function applyEmailPresentation(icons: Record<string, string>) {
  const style = document.createElement("style");
  style.textContent = `
    .file-viewer-web-content:has(.email-viewer) { background:var(--bc-bg-gray-container)!important; }
    .email-viewer { --mail-content-padding:22px; width:100%!important; max-width:800px!important; margin-inline:auto!important; padding-inline:var(--mail-content-padding)!important; font-family:var(--app-font-sans)!important; color:var(--bc-content-primary)!important; font-size:var(--bc-font-size-default-s3); line-height:26px; background:var(--bc-bg-gray-container)!important; overflow-y:auto!important; }
    .email-viewer .email-header { padding-inline:var(--bc-space-none)!important; background:var(--bc-bg-gray-container)!important; border-color:var(--bc-line-gray-light)!important; }
    .email-viewer .email-header h2 { color:var(--bc-content-primary)!important; font-size:var(--bc-font-size-default-s4)!important; line-height:var(--bc-line-height-default-h4)!important; font-weight:500!important; }
    .email-viewer .email-meta { grid-template-columns:1fr!important; }
    .email-viewer .email-meta p { color:var(--bc-content-primary)!important; font-size:var(--bc-font-size-default-s2)!important; line-height:var(--bc-line-height-default-h2)!important; }
    .email-viewer .email-meta strong { color:var(--bc-content-secondary)!important; font-weight:400!important; }
    .email-viewer .email-body { display:flex!important; flex:none!important; flex-direction:column!important; background:var(--bc-bg-gray-container)!important; min-height:0!important; }
    .email-viewer .email-sidebar { display:none!important; }
    .email-viewer .message-panel,.email-viewer .email-message-content { display:block!important; min-height:0!important; }
    .email-viewer .email-html { display:block!important; height:var(--mail-html-height,280px)!important; }
    .email-viewer .email-text { height:auto!important; padding-inline:var(--bc-space-none)!important; overflow:visible!important; background:var(--bc-bg-gray-container)!important; color:var(--bc-content-primary)!important; font-family:var(--app-font-sans)!important; font-size:var(--bc-font-size-default-s3)!important; line-height:26px!important; }
    .email-viewer .attachment-panel { display:grid!important; --mail-columns:3; grid-template-columns:repeat(var(--mail-columns),minmax(0,1fr)); gap:var(--bc-space-s2); border-top:1px solid var(--bc-line-gray-light); padding-block:var(--bc-space-s4); overflow:visible!important; background:var(--bc-bg-gray-container)!important; }
    .email-viewer .attachment-panel[hidden] { display:none!important; }
    .email-viewer .attachment-title { grid-column:1/-1; margin-bottom:var(--bc-space-none)!important; color:var(--bc-content-primary)!important; font-size:var(--bc-font-size-default-s2)!important; line-height:var(--bc-line-height-default-h2)!important; }
    .email-viewer .email-notices { background:var(--bc-functional-warning-low)!important; color:var(--bc-content-primary)!important; font-size:var(--bc-font-size-default-s2)!important; line-height:var(--bc-line-height-default-h2)!important; }
    .email-viewer .attachment-title>span,.email-viewer .attachment-empty { display:none!important; }
    .email-viewer .attachment-panel[data-attachment-count="1"] { --mail-columns:1; }
    .email-viewer .attachment-panel[data-attachment-count="2"] { --mail-columns:2; }
    @media(max-width:593px) { .email-viewer .attachment-panel:not([data-attachment-count="1"]) { --mail-columns:2; } }
    @media(max-width:407px) { .email-viewer .attachment-panel[data-attachment-count] { --mail-columns:1; } }
    .email-viewer .body-tabs,.email-viewer .email-header>span,.email-viewer .attachment-preview { display:none!important; }
    .email-viewer .message-panel.has-attachment-preview { grid-template-rows:minmax(0,1fr)!important; }
    .email-viewer[data-no-readable-body] .email-message-content>.email-text { display:none!important; }
    .email-viewer .attachment-item { display:grid!important; width:100%; height:56px!important; min-height:56px!important; grid-template-columns:32px minmax(0,1fr)!important; grid-template-rows:22px 20px!important; column-gap:var(--bc-space-s2)!important; row-gap:var(--bc-space-none)!important; align-content:center; margin-bottom:var(--bc-space-none)!important; padding:var(--bc-space-none) var(--bc-space-s2)!important; border:0!important; border-radius:var(--bc-radius-r3)!important; background:var(--bc-bg-gray-default)!important; box-shadow:none!important; font-weight:400!important; }
    .email-viewer .attachment-item:hover,.email-viewer .attachment-item.active { background:var(--bc-bg-gray-hover)!important; box-shadow:none!important; }
    .email-viewer .attachment-item>span { grid-column:1; grid-row:1 / span 2!important; width:32px!important; height:32px!important; background:none!important; border-radius:var(--bc-radius-none)!important; }
    .email-viewer .attachment-item>span svg { display:block; max-width:32px; max-height:32px; }
    .email-viewer .attachment-item>strong { grid-column:2;grid-row:1;font-size:var(--bc-font-size-default-s2)!important;line-height:var(--bc-line-height-default-h2)!important;letter-spacing:.014px;font-weight:400!important;color:var(--bc-content-primary)!important; }
    .email-viewer .attachment-item>em { grid-column:2;grid-row:2;font-size:var(--bc-font-size-default-s1)!important;line-height:var(--bc-line-height-default-h1)!important;letter-spacing:.012px;font-weight:400!important;font-style:normal;color:var(--bc-content-tertiary)!important; }
  `;
  document.head.append(style);
  let activeHtml: HTMLIFrameElement | undefined;
  let htmlResize: ResizeObserver | undefined;
  const fitHtml = (frame:HTMLIFrameElement) => {
    if(activeHtml===frame)return;
    htmlResize?.disconnect();
    activeHtml=frame;
    const original=frame.srcdoc;
    // Only app-owned static layout CSS is added; the nested sandbox and CSP
    // remain untouched (no allow-same-origin and no allow-scripts).
    const tokens=previewThemeDeclarations();
    // Apply the app's reading typography while retaining structure and author emphasis.
    const readingStyle=`<style>:root{${tokens}}
      html,body{background:var(--bc-bg-gray-container)!important}
      body{padding-inline:var(--bc-space-none)!important;font-family:var(--app-font-sans)!important;font-size:var(--bc-font-size-default-s3)!important;line-height:26px!important;color:var(--bc-content-primary)!important}
      body :where(*){color:var(--bc-content-primary)!important}
      body a,body a *{color:var(--bc-functional-link-default)!important}
      ${htmlHeadingStyle("body")}
      body hr,body table,body td,body th{border-color:var(--bc-line-gray-light)!important}
      body blockquote{border-color:var(--bc-line-gray-default)!important}
      </style>`;
    frame.srcdoc=original.replace("</head>",readingStyle+"</head>");
    let lastWidth=0;
    const size=()=>{const width=frame.clientWidth;if(!width||width===lastWidth)return;lastWidth=width;frame.style.setProperty("--mail-html-height",measureMailHtml(original,width)+"px");};
    size(); htmlResize=new ResizeObserver(size);htmlResize.observe(frame);
  };
  const decorate = () => {
    const mail = document.querySelector<HTMLElement>(".email-viewer");
    if (!mail) return;
    // The final built-in tab is the raw technical headers. If the file has
    // no readable body and the renderer selects it, do not expose that view.
    const body=mail.querySelector<HTMLElement>(".email-body");
    const attachments=mail.querySelector<HTMLElement>(".attachment-panel");
    if(body&&attachments&&attachments.parentElement!==body)body.append(attachments);
    if(attachments){
      const count=attachments.querySelectorAll(".attachment-item").length;
      attachments.hidden=count===0;
      attachments.dataset.attachmentCount=String(count);
      const title=attachments.querySelector(".attachment-title>strong");
      const label=count+" 个附件";
      if(title&&title.textContent!==label)title.textContent=label;
    }
    const html=mail.querySelector<HTMLIFrameElement>("iframe.email-html");
    if(html)fitHtml(html);
    const tabs = Array.from(mail.querySelectorAll(".body-tabs button"));
    const active = tabs.find(button => button.classList.contains("active"));
    if (active?.textContent === "RTF") { const text = tabs.at(-2) as HTMLButtonElement | undefined; if (text && !text.disabled) text.click(); }
    mail.toggleAttribute("data-no-readable-body", !!tabs.at(-1)?.classList.contains("active"));
    for (const card of mail.querySelectorAll<HTMLButtonElement>(".attachment-item")) {
      const tile = card.querySelector(":scope > span"), name = card.querySelector(":scope > strong"), size = card.querySelector(":scope > em");
      if (!tile || !name || !size) continue;
      const label = name.textContent ?? "";
      const ext = label.includes(".") ? label.split(".").pop()!.toLowerCase() : "file";
      if (!card.hasAttribute("data-bluecloud-attachment")) {
        const source = icons[getAttachmentIcon(ext)] ?? icons["/assets/select-file-other.svg"];
        const svg = new DOMParser().parseFromString(source, "image/svg+xml").documentElement;
        if (svg.localName !== "svg") continue;
        const icon = document.importNode(svg, true);
        icon.setAttribute("aria-hidden", "true"); icon.setAttribute("focusable", "false");
        tile.replaceChildren(icon);
        card.dataset.bluecloudAttachment = "";
      }
      const prefix = ext.toUpperCase() + " · ";
      if (!(size.textContent ?? "").startsWith(prefix)) size.textContent = prefix + (size.textContent ?? "");
    }
  };
  decorate();
  const observer = new MutationObserver(decorate);
  observer.observe(document.body, { childList:true, subtree:true });
  return () => { observer.disconnect(); htmlResize?.disconnect(); style.remove(); };
}

// The supported renderer exposes local nested bytes through this public hook.
// Preserve its own RTF body handling, but send explicitly selected attachment
// bytes to BlueCloud's already-gated preview host (no nested viewer controls).
export function wrapEmailRenderer(renderer: typeof emailRenderer, open: (file: File) => boolean): typeof emailRenderer {
  return { ...renderer, handlers: renderer.handlers?.map(entry => ({ ...entry,
    handler: (buffer, target, type, context) => entry.handler(buffer, target, type, {
      ...context,
      renderNestedBuffer: async (bytes, nestedType, nestedTarget, nestedContext) => {
        if (!nestedTarget.classList.contains("email-attachment-render")) {
          if (nestedTarget.classList.contains("email-rtf")) { nestedTarget.textContent = "该邮件正文暂不支持预览"; return { $el: nestedTarget, unmount() {} }; }
          return context?.renderNestedBuffer?.(bytes, nestedType, nestedTarget, nestedContext);
        }
        const name = nestedContext?.filename;
        if (!nestedContext?.signal?.aborted && name && bytes.byteLength > 0 && bytes.byteLength <= 2_500_000) {
          open(new File([bytes], name));
        }
        // Clear the now-hidden third-party child panel using its own close
        // lifecycle; the parent mail stays mounted for returning to it.
        queueMicrotask(() => document.querySelector<HTMLButtonElement>(".attachment-preview-actions button:last-child")?.click());
        return { $el: nestedTarget, unmount() {} };
      },
    }),
  })) };
}
