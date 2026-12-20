/**
 * Pure HTML builder for the Isolated Test Sandbox live preview iframe (spec §5.5 Pillar 3, 3b `sandbox_preview`).
 *
 * Security boundaries:
 * - C-10: Mounted ONLY inside `<iframe sandbox="allow-scripts allow-forms" srcdoc="...">` (NEVER `allow-same-origin`).
 * - C-01: Loads `client.mjs` from an opaque origin (`Origin: null`, `sec-fetch-dest: script`) using the Host-signed
 *   HMAC URL; `connect-src 'none'` prevents direct network calls from previewed plugin code.
 * - Action calls cross the `MessageChannel` (verified by per-mount UUID `challenge`) and route EXCLUSIVELY to
 *   `plugin_builder.sandbox.invoke` (never into the real `ActionService` or real partitions).
 */
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";

export interface SandboxPreviewSrcdocOptions {
  readonly origin: string;
  readonly clientUrl: string;
  readonly challenge: string;
  readonly buildUuid: string;
  readonly pluginUuid: string;
  readonly nonce: string;
  readonly lang: string;
}


/** Escapes `</script` and `<!--` inside inline script JSON literals so authored data cannot break out of `<script>`. */
const safeJson = (value: unknown): string =>
  JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");

/**
 * Returns the `srcdoc` HTML string for the sandbox preview iframe. Both the Studio page and the standalone
 * `/studio-sandbox/<build_uuid>` host page use this exact document so headless and interactive previews run identically.
 */
export function renderStudioSandboxPreviewSrcdoc(options: SandboxPreviewSrcdocOptions): string {
  const origin = new URL(options.origin).origin;
  const fullClient = new URL(options.clientUrl, origin);
  const exactClientPath = fullClient.origin + fullClient.pathname;
  const csp = [
    "default-src 'none'",
    `script-src 'nonce-${options.nonce}' ${exactClientPath}`,
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "font-src data:",
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
  const lang = escapeHtml(options.lang);
  const boot = {
    origin,
    challenge: options.challenge,
    clientUrl: fullClient.href,
    buildUuid: options.buildUuid,
    pluginUuid: options.pluginUuid,
  };
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">`
    + `<meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}">`
    + `<meta name="color-scheme" content="light dark">`
    + `<style>:root{color-scheme:light dark}html,body{margin:0;padding:0;min-height:100%;font:13px/1.6 system-ui,-apple-system,sans-serif;background:Canvas;color:CanvasText}#studio-sandbox-root{min-height:100%;box-sizing:border-box;padding:12px}</style>`
    + `</head><body><div id="studio-sandbox-root" data-studio-sandbox-root="true"></div><script type="module" nonce="${escapeHtml(options.nonce)}">`
    + `const BOOT=${safeJson(boot)};`
    + `const root=document.getElementById("studio-sandbox-root");`
    + `document.addEventListener?.("input",(event)=>{const el=event.target;if(!(el instanceof HTMLInputElement)||el.type!=="range"||el.dataset.slot!=="slider")return;const min=Number(el.min||0),max=Number(el.max||100),span=max-min;el.style.setProperty("--slider-progress",(span===0?0:((Number(el.value)-min)/span)*100)+"%");const out=el.closest(".mw-slider-field")?.querySelector("output");if(out)out.value=el.value;});`
    + `let port=null,seq=0;`
    + `const pending=new Map(),refreshHandlers=new Set();`
    + `function callSandbox(reference,input){return new Promise((resolve,reject)=>{if(!port){reject(new Error("Sandbox preview channel is not connected."));return;}const id=++seq;pending.set(id,{resolve,reject});const capability_id=typeof reference==="string"?reference:reference?.capability_id;port.postMessage({type:"invoke",id,capability_id,input:input??{}});});}`
    + `const sandboxHost={root,pluginId:BOOT.pluginUuid,buildUuid:BOOT.buildUuid,invokeAction:callSandbox,invoke:callSandbox,onRefresh(fn){if(typeof fn!=="function")return()=>{};refreshHandlers.add(fn);return()=>refreshHandlers.delete(fn);},showToast(message,tone){port?.postMessage({type:"toast",message:String(message??""),tone:tone??"info"});}};`
    + `window.addEventListener("message",async(event)=>{if(!event.isTrusted||port||event.source!==window.parent||event.origin!==BOOT.origin)return;const data=event.data;if(!data||data.type!=="studio-sandbox-init"||data.challenge!==BOOT.challenge||!event.ports?.[0])return;port=event.ports[0];port.onmessage=(msg)=>{const d=msg.data;if(!d)return;if(d.type==="invoke-result"){const entry=pending.get(d.id);if(!entry)return;pending.delete(d.id);if(d.ok){if(Array.isArray(d.invalidated)&&d.invalidated.length){for(const fn of refreshHandlers){try{fn({invalidated:d.invalidated});}catch{}}}entry.resolve(d.output);}else{const err=new Error(d.error?.text||"Sandbox action failed");err.code=d.error?.code||"action-failed";entry.reject(err);}}else if(d.type==="refresh"){for(const fn of refreshHandlers){try{fn(d.detail??{});}catch{}}}};port.start();`
    + `try{const {default:mount}=await import(BOOT.clientUrl);const mounted=typeof mount==="function";`
    + `if(mounted){await mount(sandboxHost);}port.postMessage({type:"ready",mounted});}`
    + `catch(error){const message=error instanceof Error?error.message:String(error);const stack=error instanceof Error&&error.stack?error.stack:"";port.postMessage({type:"error",message,stack});}});`
    + `window.parent.postMessage({type:"studio-sandbox-boot",challenge:BOOT.challenge},BOOT.origin);`
    + `</script></body></html>`;
}
