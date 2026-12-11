import type { ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { escapeHtml as escape } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * Custom page block `srcdoc` iframe renderer & bridge (batch 113 home cut 2, `a-ai-home-shape-proposal-1206.md` §2):
 * - Runs inside an opaque `srcdoc` iframe (`sandbox="allow-scripts allow-forms"`, hash-only `script-src`, zero `unsafe-eval` / `unsafe-inline`).
 * - Content is treated purely as data and never concatenated into the host DOM (C-05, C-10).
 * - Exposes only the 3-capability bridge on `window.molisCustomBlock`: `readData`, `invokeAction`, `onRefresh`.
 * - Natural content height via `ResizeObserver` with zero 4800px cap (Decision 70).
 * - Lazy-mounted via `IntersectionObserver` so unlimited custom blocks only mount when visible.
 */
export interface CustomPageBlockAsset {
  asset_id: string;
  title: string;
  html: string;
  css: string;
  js: string;
}

export interface CustomPageBlockRefreshDetail {
  trigger: "manual" | "invalidate" | "layout";
  plugin_uuid?: string;
}

export interface MountedCustomPageBlock {
  readonly iframe: HTMLIFrameElement;
  readonly csp: string;
  dispatchRefresh(detail?: CustomPageBlockRefreshDetail): void;
  dispose(): void;
}

let cachedEncoder: TextEncoder | undefined;
function encodeUtf8(text: string): Uint8Array<ArrayBuffer> {
  return (cachedEncoder ??= new TextEncoder()).encode(text) as Uint8Array<ArrayBuffer>;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary);
}

async function sha256CspHash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encodeUtf8(text));
  return `'sha256-${bytesToBase64(new Uint8Array(digest))}'`;
}

function escapeInlineScript(code: string): string {
  return code.replace(/<\/script/giu, "<\\/script");
}

function escapeInlineStyle(css: string): string {
  return css.replace(/<\/style/giu, "<\\/style");
}

/** Strips tags that could escape or redefine document/base/script boundaries inside the data body (C-05/C-10). */
function sanitizeBodyHtml(html: string): string {
  if (typeof DOMParser !== "function") {
    return html
      .replace(/<\s*(script|iframe|object|embed|base|meta|noscript|link)\b[^>]*>[\s\S]*?<\/\s*\1\s*>/giu, "")
      .replace(/<\s*(iframe|object|embed|base|meta|noscript|link)\b[^>]*\/?>/giu, "");
  }
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const strip = (root: ParentNode) => {
    for (const el of [...root.querySelectorAll("script, iframe, object, embed, base, meta, noscript, link")]) el.remove();
    for (const tpl of [...root.querySelectorAll("template")]) strip((tpl as HTMLTemplateElement).content);
  };
  strip(parsed.body);
  return parsed.body.innerHTML;
}

function buildCustomBlockBridge(challenge: string, assetId: string, origin: string): string {
  const cfg = JSON.stringify({ challenge, assetId, origin }).replaceAll("<", "\\u003c");
  return `void function () {
  const cfg = ${cfg};
  let port = null;
  let seq = 0;
  const pending = new Map();
  const readyQueue = [];
  const refreshListeners = new Set();
  function rpc(type, payload) {
    const id = ++seq;
    const msg = { id, type, ...payload };
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      if (port) port.postMessage(msg);
      else readyQueue.push(msg);
    });
  }
  const hello = new MessageChannel();
  hello.port1.onmessage = (event) => {
    const data = event.data;
    if (!data || data.type !== "molis-custom-block-connect" || !event.ports || !event.ports[0]) return;
    hello.port1.onmessage = null;
    hello.port1.close();
    port = event.ports[0];
    port.onmessage = (msgEvent) => {
      const msg = msgEvent.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "reply" && pending.has(msg.id)) {
        const waiter = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.ok) waiter.resolve(msg.result);
        else {
          const err = new Error(msg.message || "Action failed");
          err.code = msg.code || "actions.execution_failed";
          waiter.reject(err);
        }
      } else if (msg.type === "refresh") {
        for (const fn of [...refreshListeners]) {
          try { fn(msg.detail || { trigger: "manual" }); } catch { /* isolate block error */ }
        }
      } else if (msg.type === "theme" && msg.dataset) {
        Object.assign(document.documentElement.dataset, msg.dataset);
      }
    };
    port.start();
    while (readyQueue.length) port.postMessage(readyQueue.shift());
    const reportSize = () => {
      const h = Math.max(120, document.documentElement.scrollHeight || document.body.scrollHeight || 160);
      port.postMessage({ type: "resize", height: h });
    };
    if (typeof ResizeObserver === "function") new ResizeObserver(reportSize).observe(document.documentElement);
    reportSize();
    port.postMessage({ type: "ready" });
  };
  hello.port1.start();
  window.parent.postMessage({ type: "molis-custom-block-hello", challenge: cfg.challenge }, cfg.origin, [hello.port2]);
  Object.defineProperty(window, "molisCustomBlock", {
    configurable: false,
    writable: false,
    value: Object.freeze({
      assetId: cfg.assetId,
      readData: (query) => rpc("readData", { query: query ?? {} }),
      invokeAction: (reference, input) => rpc("invokeAction", { reference, input }),
      onRefresh: (listener) => {
        if (typeof listener !== "function") return () => {};
        refreshListeners.add(listener);
        return () => { refreshListeners.delete(listener); };
      },
    }),
  });
}.call(window);`;
}

const BASE_BLOCK_STYLE =
  "html,body{margin:0;padding:0;background:transparent;color:var(--ink)}body{font:inherit}[hidden]{display:none!important}";

/**
 * Builds an isolated opaque `srcdoc` document for a custom page block (C-05/C-10):
 * hash-only `script-src` without `'unsafe-inline'` or `'unsafe-eval'`, `default-src 'none'`, `connect-src 'none'`.
 */
export async function buildCustomPageBlockSrcdoc(options: {
  readonly asset: CustomPageBlockAsset;
  readonly origin: string;
  readonly challenge: string;
  readonly lang?: string;
  readonly themeDataset?: Readonly<Record<string, string | undefined>>;
}): Promise<{ html: string; csp: string; scriptHashes: string[] }> {
  const bridge = escapeInlineScript(buildCustomBlockBridge(options.challenge, options.asset.asset_id, options.origin));
  const userJs = options.asset.js.trim() ? escapeInlineScript(options.asset.js) : "";
  const scripts = userJs ? [bridge, userJs] : [bridge];
  const scriptHashes = await Promise.all(scripts.map(sha256CspHash));
  const baseStyle = escapeInlineStyle(BASE_BLOCK_STYLE);
  const userCss = options.asset.css.trim() ? escapeInlineStyle(options.asset.css) : "";
  const styles = userCss ? [baseStyle, userCss] : [baseStyle];
  const styleHashes = await Promise.all(styles.map(sha256CspHash));
  const csp = [
    "default-src 'none'",
    `script-src ${scriptHashes.join(" ")}`,
    `style-src ${styleHashes.join(" ")}`,
    "img-src data:",
    "font-src 'none'",
    "connect-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  const dataAttrs = Object.entries(options.themeDataset ?? {})
    .filter(([, value]) => typeof value === "string" && value.length > 0)
    .map(([key, value]) => ` data-${escape(key.replace(/[A-Z]/gu, c => "-" + c.toLowerCase()))}="${escape(value!)}"`)
    .join("");
  const bodyHtml = sanitizeBodyHtml(options.asset.html);
  const html = `<!doctype html><html lang="${escape(options.lang || Intl.DateTimeFormat().resolvedOptions().locale)}"${dataAttrs}><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escape(csp)}">${
    styles.map(css => `<style>${css}</style>`).join("")
  }</head><body>${bodyHtml}${scripts.map(code => `<script>${code}</script>`).join("")}</body></html>`;
  return { html, csp, scriptHashes };
}

export interface CustomPageBlockHost {
  readData(query: unknown, signal: AbortSignal): Promise<unknown>;
  invokeAction(reference: ActionReference, input: unknown, signal: AbortSignal): Promise<unknown>;
  onCrash?(reason: string): void;
}

export async function mountCustomPageBlock(options: {
  readonly container: HTMLElement;
  readonly asset: CustomPageBlockAsset;
  readonly host: CustomPageBlockHost;
  readonly signal?: AbortSignal;
}): Promise<MountedCustomPageBlock> {
  const challenge = crypto.randomUUID();
  const built = await buildCustomPageBlockSrcdoc({
    asset: options.asset,
    origin: location.origin,
    challenge,
    lang: document.documentElement.lang || navigator.language,
    themeDataset: {
      theme: document.documentElement.dataset.theme,
      resolvedTheme: document.documentElement.dataset.resolvedTheme,
      uiSkin: document.documentElement.dataset.uiSkin,
    },
  });
  options.signal?.throwIfAborted();
  const iframe = document.createElement("iframe");
  iframe.className = "home-custom-block__frame";
  iframe.setAttribute("sandbox", "allow-scripts allow-forms");
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.setAttribute("title", options.asset.title || options.asset.asset_id);
  iframe.dataset.homeCustomFrame = options.asset.asset_id;

  const channel = new MessageChannel();
  const abort = new AbortController();
  let disposed = false;
  let connected = false;

  channel.port1.onmessage = async (event: MessageEvent<Record<string, unknown>>) => {
    if (disposed) return;
    const msg = event.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "resize" && typeof msg.height === "number" && Number.isFinite(msg.height)) {
      iframe.style.height = `${Math.max(120, Math.ceil(msg.height))}px`;
      return;
    }
    if ((msg.type === "readData" || msg.type === "invokeAction") && typeof msg.id === "number") {
      try {
        const result = msg.type === "readData"
          ? await options.host.readData(msg.query, abort.signal)
          : await options.host.invokeAction(msg.reference as ActionReference, msg.input, abort.signal);
        if (!disposed) channel.port1.postMessage({ type: "reply", id: msg.id, ok: true, result });
      } catch (error) {
        if (!disposed) {
          channel.port1.postMessage({
            type: "reply",
            id: msg.id,
            ok: false,
            code: (error as { code?: string })?.code ?? "actions.execution_failed",
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  };
  channel.port1.start();

  const onHello = (event: MessageEvent<{ type?: string; challenge?: string }>) => {
    if (disposed || connected || !event.isTrusted || event.source !== iframe.contentWindow || event.origin !== "null"
      || event.data?.type !== "molis-custom-block-hello" || event.data.challenge !== challenge || event.ports.length !== 1) return;
    connected = true;
    window.removeEventListener("message", onHello);
    const reply = event.ports[0]!;
    try { reply.postMessage({ type: "molis-custom-block-connect" }, [channel.port2]); }
    finally { reply.close(); }
  };
  const themeObserver = new MutationObserver(() => {
    if (disposed || !connected) return;
    try {
      channel.port1.postMessage({
        type: "theme",
        dataset: {
          theme: document.documentElement.dataset.theme,
          resolvedTheme: document.documentElement.dataset.resolvedTheme,
          uiSkin: document.documentElement.dataset.uiSkin,
        },
      });
    } catch { /* ignore */ }
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-resolved-theme", "data-ui-skin"] });

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    window.removeEventListener("message", onHello);
    options.signal?.removeEventListener("abort", dispose);
    abort.abort();
    themeObserver.disconnect();
    try { channel.port1.close(); } catch { /* ignore */ }
    iframe.remove();
  };

  window.addEventListener("message", onHello);
  options.signal?.addEventListener("abort", dispose, { once: true });
  iframe.srcdoc = built.html;
  options.container.replaceChildren(iframe);

  return {
    iframe,
    csp: built.csp,
    dispatchRefresh(detail = { trigger: "manual" }) {
      if (disposed || !connected) return;
      try { channel.port1.postMessage({ type: "refresh", detail }); } catch { /* ignore */ }
    },
    dispose,
  };
}
