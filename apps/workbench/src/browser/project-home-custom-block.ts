import type { ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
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

export interface CustomPageBlockHost {
  readData(query: unknown, signal: AbortSignal): Promise<unknown>;
  invokeAction(reference: ActionReference, input: unknown, signal: AbortSignal): Promise<unknown>;
  onCrash?(reason: string): void;
}

// The opaque document runs this function in its own realm via Function.prototype.toString(). Only the configuration is passed in.
export function installBlockBridge(cfg: { challenge: string; assetId: string; origin: string }) {
  let port: MessagePort | null = null;
  let seq = 0;
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  const readyQueue: object[] = [];
  const refreshListeners = new Set<(detail: CustomPageBlockRefreshDetail) => void>();
  function rpc(type: string, payload: object) {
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
    const channel = (port = event.ports[0]);
    channel.onmessage = (msgEvent) => {
      const msg = msgEvent.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "reply" && pending.has(msg.id)) {
        const waiter = pending.get(msg.id)!;
        pending.delete(msg.id);
        if (msg.ok) waiter.resolve(msg.result);
        else {
          const err = new Error(msg.message || "Action failed");
          Object.assign(err, {
            code: msg.code || "actions.execution_failed",
            ...(typeof msg.status === "number" ? { status: msg.status } : {}),
            ...(typeof msg.callId === "string" ? { callId: msg.callId } : {}),
            ...(msg.recovery !== undefined ? { recovery: msg.recovery } : {}),
            ...(typeof msg.text_key === "string" ? { text_key: msg.text_key } : {}),
            ...(msg.text_args && typeof msg.text_args === "object" ? { text_args: msg.text_args } : {}),
            ...(typeof msg.text_owner === "string" ? { text_owner: msg.text_owner } : {}),
          });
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
    channel.start();
    while (readyQueue.length) channel.postMessage(readyQueue.shift());
    const reportSize = () => {
      const h = Math.max(120, document.documentElement.scrollHeight || document.body.scrollHeight || 160);
      channel.postMessage({ type: "resize", height: h });
    };
    if (typeof ResizeObserver === "function") new ResizeObserver(reportSize).observe(document.documentElement);
    reportSize();
    channel.postMessage({ type: "ready" });
  };
  hello.port1.start();
  window.parent.postMessage({ type: "molis-custom-block-hello", challenge: cfg.challenge }, cfg.origin, [hello.port2]);
  Object.defineProperty(window, "molisCustomBlock", {
    configurable: false,
    writable: false,
    value: Object.freeze({
      assetId: cfg.assetId,
      readData: (query: unknown) => rpc("readData", { query: query ?? {} }),
      invokeAction: (reference: ActionReference, input: unknown) => rpc("invokeAction", { reference, input }),
      onRefresh: (listener: (detail: CustomPageBlockRefreshDetail) => void) => {
        if (typeof listener !== "function") return () => {};
        refreshListeners.add(listener);
        return () => { refreshListeners.delete(listener); };
      },
    }),
  });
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

const escapeInlineScript = (code: string) => code.replace(/<\/script/giu, "<\\/script");
const escapeInlineStyle = (css: string) => css.replace(/<\/style/giu, "<\\/style");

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
  return `(${installBlockBridge})(${cfg});`;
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
    "default-src 'none'", `script-src ${scriptHashes.join(" ")}`, `style-src ${styleHashes.join(" ")}`,
    "img-src data:", "font-src 'none'", "connect-src 'none'", "frame-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'",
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

export async function mountCustomPageBlock(options: {
  readonly container: HTMLElement;
  readonly asset: CustomPageBlockAsset;
  readonly host: CustomPageBlockHost;
  readonly signal?: AbortSignal;
}): Promise<MountedCustomPageBlock> {
  const challenge = crypto.randomUUID();
  const built = await buildCustomPageBlockSrcdoc({
    asset: options.asset, origin: location.origin, challenge, lang: document.documentElement.lang || navigator.language,
    themeDataset: { theme: document.documentElement.dataset.theme, resolvedTheme: document.documentElement.dataset.resolvedTheme, uiSkin: document.documentElement.dataset.uiSkin },
  });
  options.signal?.throwIfAborted();
  const iframe = document.createElement("iframe");
  iframe.className = "home-custom-block__frame";
  iframe.setAttribute("sandbox", "allow-scripts allow-forms");
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.setAttribute("title", options.asset.title || options.asset.asset_id);
  iframe.dataset.homeCustomFrame = options.asset.asset_id;

  const channel = new MessageChannel(), abort = new AbortController();
  let disposed = false, connected = false;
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
          const failure = (error ?? {}) as { code?: string; message?: string; status?: number; callId?: string; recovery?: unknown; text_key?: string; text_args?: Record<string, unknown>; text_owner?: string };
          channel.port1.postMessage({
            type: "reply", id: msg.id, ok: false, code: failure.code ?? "actions.execution_failed",
            message: error instanceof Error ? error.message : String(error),
            ...(typeof failure.status === "number" ? { status: failure.status } : {}),
            ...(typeof failure.callId === "string" ? { callId: failure.callId } : {}),
            ...(failure.recovery !== undefined ? { recovery: failure.recovery } : {}),
            ...(typeof failure.text_key === "string" ? { text_key: failure.text_key } : {}),
            ...(failure.text_args && typeof failure.text_args === "object" ? { text_args: failure.text_args } : {}),
            ...(typeof failure.text_owner === "string" ? { text_owner: failure.text_owner } : {}),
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
      channel.port1.postMessage({ type: "theme", dataset: { theme: document.documentElement.dataset.theme, resolvedTheme: document.documentElement.dataset.resolvedTheme, uiSkin: document.documentElement.dataset.uiSkin } });
    } catch { /* ignore */ }
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-resolved-theme", "data-ui-skin"] });

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    window.removeEventListener("message", onHello);
    options.signal?.removeEventListener("abort", dispose);
    abort.abort(); themeObserver.disconnect();
    try { channel.port1.close(); } catch { /* ignore */ }
    iframe.remove();
  };
  window.addEventListener("message", onHello);
  options.signal?.addEventListener("abort", dispose, { once: true });
  iframe.srcdoc = built.html;
  options.container.replaceChildren(iframe);
  return {
    iframe, csp: built.csp,
    dispatchRefresh(detail = { trigger: "manual" }) {
      if (disposed || !connected) return;
      try { channel.port1.postMessage({ type: "refresh", detail }); } catch { /* ignore */ }
    },
    dispose,
  };
}

/** Lazy viewport-mounted controller for `custom_page` home blocks (ui-04, C-05/C-10). */
export function createCustomBlockController(
  groups: HTMLElement,
  readDisplay: (signal: AbortSignal) => Promise<SurfaceHomeDisplay>,
  readCustomPage: ((assetId: string, signal: AbortSignal) => Promise<CustomPageBlockAsset | null>) | undefined,
  invokeCustomAction: ((reference: ActionReference, input: unknown, signal: AbortSignal) => Promise<unknown>) | undefined,
  getDisplay: () => SurfaceHomeDisplay | null,
  releaseText: (old: SurfaceHomeDisplay | null) => void,
) {
  type MountedSlot = [string, HTMLElement, AbortController, MountedCustomPageBlock?];
  type PendingSlot = [string, string, string, HTMLElement, CustomPageBlockAsset?];
  const mounted = new Map<string, MountedSlot>(), pending = new Map<Element, PendingSlot>();
  let observer: IntersectionObserver | null = null;
  const sig = (asset: CustomPageBlockAsset | undefined, assetId: string) =>
    asset ? JSON.stringify([asset.asset_id, asset.title, asset.html, asset.css, asset.js]) : `remote:${assetId}`;
  const blockHost = (): CustomPageBlockHost => ({
    async readData(query, signal) {
      if (query && typeof query === "object" && (query as { refresh?: unknown }).refresh === true) {
        const fresh = await readDisplay(signal);
        try { return { groups: fresh.groups, rows: fresh.display.rows, owners: fresh.display.owners }; }
        finally { releaseText(fresh); }
      }
      const cur = getDisplay();
      return { groups: cur?.groups ?? [], rows: cur?.display.rows ?? [], owners: cur?.display.owners ?? {} };
    },
    invokeAction(reference, input, signal) {
      if (invokeCustomAction) return invokeCustomAction(reference, input, signal);
      const err = new Error("Custom block action invocation is not enabled on this host") as Error & { code?: string; text_key?: string };
      err.code = "actions.forbidden"; err.text_key = "common.error.forbidden";
      return Promise.reject(err);
    },
  });
  const disposeOne = (blockId: string) => {
    const existing = mounted.get(blockId);
    if (!existing) return;
    mounted.delete(blockId); existing[2].abort(); existing[3]?.dispose();
  };
  const activate = ([blockId, assetId, signature, slot, inlineAsset]: PendingSlot) => {
    const current = mounted.get(blockId);
    if (current && current[1] === slot && current[0] === signature) return;
    disposeOne(blockId);
    const abort = new AbortController(), record: MountedSlot = [signature, slot, abort];
    mounted.set(blockId, record);
    void (async () => {
      try {
        const asset = inlineAsset ?? (readCustomPage ? await readCustomPage(assetId, abort.signal) : null);
        if (!asset || abort.signal.aborted || mounted.get(blockId) !== record || !slot.isConnected) return;
        const block = await mountCustomPageBlock({ container: slot, asset, host: blockHost(), signal: abort.signal });
        if (abort.signal.aborted || mounted.get(blockId) !== record) { block.dispose(); return; }
        record[3] = block;
      } catch { if (mounted.get(blockId) === record) mounted.delete(blockId); }
    })();
  };
  const ensureObserver = () => {
    if (observer || typeof IntersectionObserver !== "function") return observer;
    observer = new IntersectionObserver(entries => {
      for (const item of entries) {
        if (!item.isIntersecting) continue;
        const slot = pending.get(item.target);
        if (!slot) continue;
        pending.delete(item.target); observer?.unobserve(item.target); activate(slot);
      }
    });
    return observer;
  };
  const syncBlocks = (result: SurfaceHomeDisplay) => {
    const liveIds = new Set<string>(), assets = result.custom_pages ?? {};
    for (const section of groups.querySelectorAll<HTMLElement>("[data-home-custom-block]")) {
      const blockId = section.dataset.homeCustomBlock, assetId = section.dataset.homeCustomAsset;
      const slot = section.querySelector<HTMLElement>("[data-home-custom-slot]");
      if (!blockId || !assetId || !slot) continue;
      const asset = Object.hasOwn(assets, assetId) ? assets[assetId] : undefined;
      if (!asset && !readCustomPage) continue;
      liveIds.add(blockId);
      const signature = sig(asset, assetId), existing = mounted.get(blockId);
      if (existing && existing[1] === slot && existing[0] === signature) continue;
      if (existing) disposeOne(blockId);
      const item: PendingSlot = [blockId, assetId, signature, slot, asset];
      const obs = ensureObserver();
      if (obs) { pending.set(slot, item); obs.observe(slot); } else activate(item);
    }
    for (const [slot, item] of [...pending.entries()]) {
      if (!liveIds.has(item[0]) || !slot.isConnected) { observer?.unobserve(slot); pending.delete(slot); }
    }
    for (const blockId of [...mounted.keys()]) if (!liveIds.has(blockId)) disposeOne(blockId);
  };
  const refreshBlocks = (detail: CustomPageBlockRefreshDetail) => { for (const entry of mounted.values()) entry[3]?.dispatchRefresh(detail); };
  const disposeBlocks = () => { observer?.disconnect(); observer = null; pending.clear(); for (const blockId of [...mounted.keys()]) disposeOne(blockId); };
  return [syncBlocks, refreshBlocks, disposeBlocks] as const;
}
