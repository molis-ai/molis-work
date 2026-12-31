import { escapeHtml, safeJsonScriptLiteral } from "@molis-ai/molis-work-plugin-sdk/ui";

export interface SandboxPreviewSrcdocOptions {
  readonly origin: string;
  readonly clientUrl: string;
  /** The draft's own stylesheet; it comes last, over the platform's, as on an installed page. */
  readonly styleUrl?: string;
  /** The platform's groups of styles the draft's Manifest asks for (`ui.style_features`), as an installed page gets them. */
  readonly styleFeatures?: readonly string[];
  readonly challenge: string;
  readonly buildUuid: string;
  readonly pluginUuid: string;
  readonly nonce: string;
  readonly lang: string;
  /** The platform's icon shapes, as an installed page's document carries them. */
  readonly iconSprite?: string;
}

/**
 * What the preview's two documents may load besides the draft's own client: the platform's frame programs, each at its exact address, and
 * its style assets. It is the installed page's list (`framePolicy`, apps/workbench); neither frame can make a request of its own.
 */
export function studioSandboxPreviewSources(origin: string): { readonly scripts: readonly string[]; readonly styles: string } {
  const assets = origin + "/assets/";
  return { scripts: ["plugin-frame", "rich-text", "composer"].map(name => `${assets}molis-work-${name}.js`), styles: assets };
}

/**
 * Pure HTML builder for the Isolated Test Sandbox live preview iframe (C-01 / C-10):
 * mounted ONLY inside `<iframe sandbox="allow-scripts allow-forms" srcdoc="...">` (never `allow-same-origin`).
 * It loads the frame program every installed page runs on and hands it the port the preview page sends; the draft's page is mounted by
 * that program (`startChild`), so a page meets the same host here as after installing.
 */
export function renderStudioSandboxPreviewSrcdoc(options: SandboxPreviewSrcdocOptions): string {
  const origin = new URL(options.origin).origin;
  const fullClient = new URL(options.clientUrl, origin);
  const style = options.styleUrl === undefined ? null : new URL(options.styleUrl, origin);
  const { scripts, styles } = studioSandboxPreviewSources(origin);
  const csp = [
    "default-src 'none'",
    `script-src 'nonce-${options.nonce}' ${fullClient.origin + fullClient.pathname} ${scripts.join(" ")}`,
    `style-src 'unsafe-inline' ${styles}${style ? ` ${style.origin + style.pathname}` : ""}`,
    `img-src data: blob: ${styles}`,
    `font-src data: ${styles}`,
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
  return `<!doctype html><html lang="${escapeHtml(options.lang)}"><head><meta charset="utf-8">`
    + `<meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}">`
    + `<link rel="stylesheet" href="${escapeHtml(styles)}molis-work-plugin-base.css">`
    + `<style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:var(--surface);color:var(--ink)}body{container:plugin-stage / inline-size}body>[data-work-surface]{position:relative;width:100%;height:100%;min-width:0}</style>`
    + (options.styleFeatures ?? []).map(feature => `<link rel="stylesheet" href="${escapeHtml(styles)}molis-work-plugins/feature-${encodeURIComponent(feature)}.css">`).join("")
    + (style ? `<link rel="stylesheet" crossorigin="anonymous" href="${escapeHtml(style.href)}">` : "")
    + `</head><body class="immersive-workbench">${options.iconSprite ?? ""}`
    + `<section class="desktop-work-surface plugin-stage-shell" data-ui-client-root data-work-surface="${escapeHtml(options.pluginUuid)}" data-studio-sandbox-root="${escapeHtml(options.buildUuid)}"></section>`
    + ["rich-text", "plugin-frame"].map(name => `<script src="${escapeHtml(styles)}molis-work-${name}.js"></script>`).join("")
    + `<script type="module" nonce="${escapeHtml(options.nonce)}">`
    + `const BOOT=${safeJsonScriptLiteral({ origin, challenge: options.challenge })};let port=null;`
    + `window.addEventListener("message",async(event)=>{if(!event.isTrusted||port||event.source!==window.parent||event.origin!==BOOT.origin)return;const data=event.data;if(!data||data.type!=="studio-sandbox-init"||data.challenge!==BOOT.challenge||!event.ports?.[0])return;port=event.ports[0];port.start();`
    // A page module that fails while it loads is reported by the frame as not fetched; its author needs the module's own words.
    + `try{await window.molisPluginFrames.child(port,data.config);}catch(error){port.postMessage({type:"failed",message:[error,error?.cause].filter(Boolean).map(item=>String(item.message??item)).join("\\n")});}});`
    // Said until it is answered: the page around it may not be listening yet, and a frame that is not heard would stay empty.
    + `const boot=()=>{if(port)return;window.parent.postMessage({type:"studio-sandbox-boot",challenge:BOOT.challenge},BOOT.origin);setTimeout(boot,100);};boot();`
    + `</script></body></html>`;
}
