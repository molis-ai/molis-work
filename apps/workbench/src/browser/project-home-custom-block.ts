import { jsonForScriptText } from "@molis-ai/molis-work-contracts/platform/json";
import type { ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HomePageData, SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import { CATEGORY_COLOR_IDS, escapeHtml as escape } from "@molis-ai/molis-work-plugin-sdk/ui";
import blockBridgeSource from "./project-home-block-bridge.js";

/**
 * The frame of a block the assistant drew for the home, and its bridge (decision 132):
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
  /** `pressed`: the person pressed something inside the block just before it asked. */
  invokeAction(reference: ActionReference, input: unknown, signal: AbortSignal, pressed: boolean): Promise<unknown>;
  onCrash?(reason: string): void;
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

function buildCustomBlockBridge(challenge: string, assetId: string, origin: string, tokens: Readonly<Record<string, string>>): string {
  const cfg = jsonForScriptText({ challenge, assetId, origin, tokens });
  return `(${blockBridgeSource})(${cfg});`;
}

const BASE_BLOCK_STYLE =
  "html,body{margin:0;padding:0;background:transparent;color:var(--ink)}html{color-scheme:var(--scheme,light)}body{font:14px/1.6 var(--font)}*,::before,::after{box-sizing:border-box}[hidden]{display:none!important}";
// The sandbox has no stylesheet connection to the workbench. Only public display colours cross
// the existing channel, never arbitrary custom properties or a link back to the parent.
const blockRoles = [
  "page", "paper", "panel", "popover", "surface", "surface-soft", "rail", "wash", "canvas", "desk",
  "ink", "ink-soft", "text", "muted", "faint", "line", "line-strong", "focus", "nav-bg", "nav-hover", "nav-active", "nav-press",
  "accent", "accent-soft", "accent-strong", "action", "action-ink", "action-hover", "danger", "blue", "blue-soft", "blue-dark",
  "green", "green-soft", "red", "red-soft", "amber", "amber-soft", "control-fill", "control-border", "control-ring",
  "tone-idle", "tone-progress", "tone-hold", "tone-attention", "tone-done", "tone-blocked", "tone-quiet",
  "content-tty", "content-tty-ink",
  ...CATEGORY_COLOR_IDS.map(id => "garden-" + id),
  ...["slate", "blue", "ochre", "plum", "clay"].flatMap(name => ["mark-" + name, "mark-" + name + "-fill"]),
  ...["gray", "brown", "orange", "yellow", "green", "mint", "cyan", "blue", "indigo", "purple", "pink", "red", "steel", "slate"]
    .flatMap(name => ["hue-" + name, "hue-" + name + "-fill", "hue-" + name + "-soft"]),
];

/** The page's colors as they are now: the frame has none of its own, and light and dark must agree with what is around it. */
function pageTokens(): Record<string, string> {
  const style = getComputedStyle(document.body), root = getComputedStyle(document.documentElement);
  const colors: Record<string, string> = {};
  for (const role of blockRoles) {
    const name = "--" + role;
    const value = style.getPropertyValue(name).trim();
    if (value && CSS.supports("color", value)) colors[name] = value;
  }
  const ink = colors["--ink"], paper = colors["--paper"];
  return { ...colors, "--mist": `color-mix(in srgb, ${ink || "currentColor"} 4%, ${paper || "transparent"})`, "--font": style.fontFamily,
    "--scheme": document.documentElement.dataset.resolvedTheme === "dark" ? "dark" : root.colorScheme === "dark" ? "dark" : "light" };
}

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
  /** The page's own colors and type, by the names a block may use. */
  readonly tokens?: Readonly<Record<string, string>>;
}): Promise<{ html: string; csp: string; scriptHashes: string[] }> {
  const bridge = escapeInlineScript(buildCustomBlockBridge(options.challenge, options.asset.asset_id, options.origin, options.tokens ?? {}));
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
    tokens: pageTokens(),
  });
  options.signal?.throwIfAborted();
  const iframe = document.createElement("iframe");
  iframe.className = "home-custom-block__frame";
  iframe.setAttribute("sandbox", "allow-scripts allow-forms");
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.setAttribute("title", options.asset.title || options.asset.asset_id);
  iframe.dataset.homeCustomFrame = options.asset.asset_id;

  const abort = new AbortController();
  let disposed = false, channel: MessageChannel | null = null;
  const answer = async (port: MessagePort, event: MessageEvent<Record<string, unknown>>) => {
    if (disposed) return;
    const msg = event.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "resize" && typeof msg.height === "number" && Number.isFinite(msg.height)) {
      iframe.style.height = `${Math.max(120, Math.ceil(msg.height))}px`;
      return;
    }
    if (msg.type === "failed") { options.host.onCrash?.(String(msg.message)); return; }
    if ((msg.type === "readData" || msg.type === "invokeAction") && typeof msg.id === "number") {
      try {
        const result = msg.type === "readData"
          ? await options.host.readData(msg.query, abort.signal)
          : await options.host.invokeAction(msg.reference as ActionReference, msg.input, abort.signal, msg.pressed === true);
        if (!disposed) port.postMessage({ type: "reply", id: msg.id, ok: true, result });
      } catch (error) {
        if (!disposed) {
          const failure = (error ?? {}) as { code?: string; message?: string; status?: number; callId?: string; recovery?: unknown; text_key?: string; text_args?: Record<string, unknown>; text_owner?: string };
          port.postMessage({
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

  // Every load of the frame says hello, and a frame that was moved in the page loads again: the last one to say it is the one that is spoken to.
  const onHello = (event: MessageEvent<{ type?: string; challenge?: string }>) => {
    if (disposed || !event.isTrusted || event.source !== iframe.contentWindow || event.origin !== "null"
      || event.data?.type !== "molis-custom-block-hello" || event.data.challenge !== challenge || event.ports.length !== 1) return;
    channel?.port1.close();
    const line = channel = new MessageChannel(), reply = event.ports[0]!;
    line.port1.onmessage = said => void answer(line.port1, said);
    line.port1.start();
    try { reply.postMessage({ type: "molis-custom-block-connect" }, [line.port2]); }
    finally { reply.close(); }
    publishTheme(); // The appearance may have changed while this frame was loading.
  };
  const publishTheme = () => {
    if (disposed || !channel) return;
    try {
      channel.port1.postMessage({ type: "theme", tokens: pageTokens(), dataset: { theme: document.documentElement.dataset.theme, resolvedTheme: document.documentElement.dataset.resolvedTheme, uiSkin: document.documentElement.dataset.uiSkin } });
    } catch { /* ignore */ }
  };
  const themeObserver = new MutationObserver(publishTheme);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-resolved-theme", "data-ui-skin"] });

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    window.removeEventListener("message", onHello);
    options.signal?.removeEventListener("abort", dispose);
    abort.abort(); themeObserver.disconnect();
    try { channel?.port1.close(); } catch { /* ignore */ }
    iframe.remove();
  };
  window.addEventListener("message", onHello);
  options.signal?.addEventListener("abort", dispose, { once: true });
  iframe.srcdoc = built.html;
  options.container.replaceChildren(iframe);
  return {
    iframe, csp: built.csp,
    dispatchRefresh(detail = { trigger: "manual" }) {
      if (disposed || !channel) return;
      try { channel.port1.postMessage({ type: "refresh", detail }); } catch { /* ignore */ }
    },
    dispose,
  };
}

/** What a block, and the assistant drawing one, reads of the page: each object once, by the names its plugin gives the values. */
export function homePageData(display: SurfaceHomeDisplay | null): HomePageData {
  return { items: display?.display.rows.flatMap(row => {
    if (!("values" in row.read) || row.read.state !== "ok" && row.read.state !== "stale") return [];
    const values = { ...row.read.values }, title = row.declaration.fields.find(field => field.role === "title")?.key;
    return [{ plugin: display.display.owners[row.owner]?.name ?? row.owner, plugin_id: row.owner, kind: row.subject.kind, id: row.subject.id, title: title && typeof values[title] === "string" ? values[title] as string : "", values }];
  }) ?? [] };
}

/** Lazy viewport-mounted controller for the blocks the assistant drew (C-05/C-10). */
export function createCustomBlockController(
  groups: HTMLElement,
  ports: {
    display(): SurfaceHomeDisplay | null;
    /** What a block asks to have done. The page shows the person what would run and runs it only on their press. */
    invoke(blockId: string, reference: ActionReference, input: unknown, signal: AbortSignal, pressed: boolean): Promise<unknown>;
    crashed(blockId: string, assetId: string, reason: string): void;
  },
) {
  type MountedSlot = [string, HTMLElement, AbortController, MountedCustomPageBlock?];
  type PendingSlot = [string, string, HTMLElement, CustomPageBlockAsset];
  const mounted = new Map<string, MountedSlot>(), pending = new Map<Element, PendingSlot>();
  let observer: IntersectionObserver | null = null;
  // The page keeps what it has read current by itself, so a block reads that and never sends the plugins a question of its own.
  const blockHost = (blockId: string, assetId: string): CustomPageBlockHost => ({
    readData: async () => homePageData(ports.display()),
    invokeAction: (reference, input, signal, pressed) => ports.invoke(blockId, reference, input, signal, pressed),
    onCrash: reason => ports.crashed(blockId, assetId, reason),
  });
  const disposeOne = (blockId: string) => {
    const existing = mounted.get(blockId);
    if (!existing) return;
    mounted.delete(blockId); existing[2].abort(); existing[3]?.dispose();
  };
  const activate = ([blockId, signature, slot, asset]: PendingSlot) => {
    const current = mounted.get(blockId);
    if (current && current[1] === slot && current[0] === signature) return;
    disposeOne(blockId);
    const abort = new AbortController(), record: MountedSlot = [signature, slot, abort];
    mounted.set(blockId, record);
    void (async () => {
      try {
        if (abort.signal.aborted || mounted.get(blockId) !== record || !slot.isConnected) return;
        const block = await mountCustomPageBlock({ container: slot, asset, host: blockHost(blockId, asset.asset_id), signal: abort.signal });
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
    const liveIds = new Set<string>(), pieces = result.pieces ?? {};
    for (const section of groups.querySelectorAll<HTMLElement>("[data-home-custom-block]")) {
      const blockId = section.dataset.homeCustomBlock, assetId = section.dataset.homeCustomAsset;
      const slot = section.querySelector<HTMLElement>("[data-home-custom-slot]");
      if (!blockId || !assetId || !slot) continue;
      const piece = Object.hasOwn(pieces, assetId) ? pieces[assetId]!.content : undefined;
      if (piece?.kind !== "page") continue;
      liveIds.add(blockId);
      // A piece never changes once written, so its id says whether the frame on the page is still the right one.
      const signature = assetId, existing = mounted.get(blockId), asset = { asset_id: assetId, title: slot.dataset.homeCustomTitle ?? "", html: piece.html, css: piece.css, js: piece.js };
      if (existing && existing[1] === slot && existing[0] === signature) continue;
      if (existing) disposeOne(blockId);
      const item: PendingSlot = [blockId, signature, slot, asset];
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
