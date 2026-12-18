import { toastFailure } from "../failure-toast.js";
import { WORK_SURFACE } from "@molis-ai/molis-work-contracts/platform/object-link";
import { PLUGIN_ROUTE_OWNER_HEADER, UI_ITEM_TITLE_LIMIT } from "@molis-ai/molis-work-contracts/platform/ui";
import { pageDialogs } from "./dialogs.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pageTaskFloat, type TaskFrame, type TaskFrameContext } from "./task-parent.js";
import { collapsePage, pageRefreshTransport } from "./view.js";
import { setSurfaceState, slowSurface } from "../shell/slow-surface.js";
import { accountTransition } from "../account-transition.js";
import { pagePlacement } from "./placement.js";
import { pageReviews } from "./reviews.js";
import { embeddedView, pageEmbeds } from "./embed.js";
import { pageFramedAreas } from "./framed-area.js";
import { pageSurfaceSlots } from "./surface-slot-parent.js";
import { pageConnectionNeed } from "./connection-need.js";
import { pagePackageInstall } from "./package-install.js";
import { pageReturns } from "./returns.js";
import { downloadFrameFile, downloadPageBlob } from "./links.js";
import { printPageDocument } from "./files.js";
import { pageMessages } from "./messages.js";
import { frameRequests } from "./fetch.js";
import { frameDocument, framePage } from "./document.js";
import { frameTerminal } from "./terminal.js";
import { handoffPageFiles, nativeFileInvoke } from "./native-files.js";
import { readFrameData, readPageDocument } from "./view.js";
import { copyFromPage } from "./clipboard.js";
import { frameAssistantContext, writeFrameStorage } from "./frame-writes.js";
import { frameContext } from "./context.js";
import { pageDrafts } from "./drafts.js";
import { pageNavigation } from "./navigation.js";
import { pageIntake } from "./intake.js";
import { subjectSurfaces } from "./subjects.js";
import { pageModal } from "./modal.js";
import { pagePresentation } from "./presentation.js";
import { pageConnectionSlot } from "./connection-slot.js";
import { pageFilePicker } from "./file-picker.js";
import { pageMaterialsPicker } from "./materials-picker.js";
import { pageSkillPicks } from "./skill-picks.js";
import { pageWorkspaces } from "./workspaces.js";
import { pageFrameAssets, pageFrameAssetsConsumer } from "./frame-assets.js";
import { pageProjectReview } from "./project-review.js";
import { pageOpenRecords } from "./open-record.js";
import { createFrameInteractionGate, type FrameGestureCheck } from "./interaction-credential.js";
import type { FrameConfig, FrameDown, FrameHost, FramePack, FrameScope, FrameUp } from "./types.js";
import { frameEnvironment } from "./appearance.js";
import { displayedLanguage, frameStageWords, openingFrameLanguage, pageLanguage } from "./language.js";
import { barTakes, pageComposer } from "./composer-parent.js";
import { pageComposerSourcePicker } from "./composer-source-picker.js";
import { pageToolbarActions } from "./toolbar-actions.js";
import { pageTransfer } from "./transfer.js";

const storagePeers = new Map<string, Set<{ port: MessagePort }>>();

function hasShellSessionMeta(html: string): boolean {
  return new DOMParser().parseFromString(html, "text/html").querySelector('meta[name="molis-work-page-session"]') !== null;
}

/** Extract only this plugin's own embedded document from a shell page response, never shell credentials or sibling surfaces. */
function extractOwnPluginDocument(shellHtml: string, surfaceId: string): string | null {
  const parsed = new DOMParser().parseFromString(shellHtml, "text/html");
  const escaped = CSS.escape(surfaceId);
  const script = parsed.querySelector(`[data-work-surface="${escaped}"] > script[data-plugin-document]`)?.textContent;
  if (script) {
    try {
      const decoded: unknown = JSON.parse(script);
      if (typeof decoded === "string" && !hasShellSessionMeta(decoded)) return decoded;
    } catch { return null; }
  }
  const srcdoc = parsed.querySelector(`iframe[data-plugin-frame="${escaped}"]`)?.getAttribute("srcdoc");
  return typeof srcdoc === "string" && srcdoc.length > 0 && !hasShellSessionMeta(srcdoc) ? srcdoc : null;
}

function stored(prefix: string): FrameConfig["storage"] {
  const storage: FrameConfig["storage"] = { localStorage: {}, sessionStorage: {} };
  for (const area of ["localStorage", "sessionStorage"] as const) {
    try {
      for (let index = 0; index < window[area].length; index++) {
        const key = window[area].key(index);
        if (key?.startsWith(prefix)) storage[area][key.slice(prefix.length)] = window[area].getItem(key) ?? "";
      }
    } catch { /* Storage can be unavailable; the view itself still opens. */ }
  }
  return storage;
}

/**
 * Another project's home, and nothing else of it: the bare `/projects/<id>/`, no query, no fragment (user decision 2026-11-14, S-47).
 * Whether the person may enter it is the server's answer to that address, as for an address they typed.
 */
function otherProjectHome(url: URL, prefix: string): string | null {
  if (!/^\/projects\/[A-Za-z0-9._~%-]{1,200}\/$/u.test(url.pathname) || url.search || url.hash) return null;
  // The project this page is in, however its id is spelled, is not another project: a page cannot reload its own shell this way.
  const id = (path: string) => { try { return decodeURIComponent(path.split("/")[2] ?? ""); } catch { return null; } };
  const target = id(url.pathname);
  return target && target !== id(prefix + "/") ? url.pathname : null;
}
const PROJECT_JUMP_KEY = "molis-work:page-project-jump", PROJECT_JUMP_COOLDOWN_MS = 500;
function openProjectHome(path: string, held: () => void): void {
  // One jump per half second for the whole tab, kept across the load it causes: two pages cannot bounce the person between projects,
  // and a second jump right after the first is said, not dropped in silence.
  try {
    const last = Number(sessionStorage.getItem(PROJECT_JUMP_KEY) ?? 0);
    if (Date.now() - last < PROJECT_JUMP_COOLDOWN_MS) {
      held();
      return;
    }
    sessionStorage.setItem(PROJECT_JUMP_KEY, String(Date.now()));
  } catch { /* Without storage the jump still happens; the shell's own load is the limit. */ }
  let shell: Window = window;
  try { if (window.top && window.top.location.origin === location.origin) shell = window.top; } catch { /* A foreign embedder keeps its own document. */ }
  shell.location.assign(path);
}

/** Matches a project-local pathname against this plugin's own server-trusted `ui.page_routes` declarations. */
function matchesDeclaredRoute(localPathname: string, patterns: readonly string[] | undefined): boolean {
  if (!patterns?.length || !localPathname.startsWith("/")) return false;
  const normalized = localPathname.length > 1 && localPathname.endsWith("/") ? localPathname.slice(0, -1) : localPathname;
  const actual = normalized === "/" ? [] : normalized.slice(1).split("/");
  if (actual.some(seg => !seg || seg === "." || seg === "..")) return false;
  for (const pattern of patterns) {
    const clean = pattern.length > 1 && pattern.endsWith("/") ? pattern.slice(0, -1) : pattern;
    const expected = clean === "/" ? [] : clean.slice(1).split("/");
    if (actual.length !== expected.length) continue;
    let ok = true;
    for (let i = 0; i < expected.length; i++) {
      const part = expected[i]!, value = actual[i]!;
      if (part.startsWith(":")) {
        let decoded: string;
        try { decoded = decodeURIComponent(value); } catch { ok = false; break; }
        if (!decoded || decoded.includes("/") || decoded.length > 256) { ok = false; break; }
      } else if (part !== value) {
        ok = false; break;
      }
    }
    if (ok) return true;
  }
  return false;
}

/** Strips the current project prefix and verifies `url` points to a declared route of this plugin in the same project. */
function ownProjectRouteUrl(raw: string, prefix: string, patterns: readonly string[] | undefined): URL | null {
  if (!patterns?.length) return null;
  let url: URL;
  try { url = new URL(raw, location.origin); } catch { return null; }
  if (url.origin !== location.origin || url.username || url.password) return null;
  if (prefix) {
    if (url.pathname !== prefix && !url.pathname.startsWith(prefix + "/")) return null;
  }
  const localPathname = prefix ? (url.pathname.slice(prefix.length) || "/") : url.pathname;
  return matchesDeclaredRoute(localPathname, patterns) ? url : null;
}

function readShellPluginTitles(): Readonly<Record<string, string>> {
  try {
    const parsed = JSON.parse(document.querySelector("#workbench-plugin-titles")?.textContent ?? "null");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch { return {}; }
}

/**
 * A page navigates the owner document in two bounded cases: the bare home of another project, or a same-project route
 * explicitly declared in this plugin's own `ui.page_routes`. Otherwise an object link opens in the workbench and a settings
 * address opens its settings (returns.ts); any other address changes nothing.
 */
function navigate(root: HTMLElement, message: Extract<FrameUp, { type: "link" }>, prefix: string, openSettings: (url: URL) => void, notice: (text: string) => void, consumeGesture: FrameGestureCheck, pageRoutes?: readonly string[]): void {
  let url: URL;
  try { url = new URL(message.url); } catch { return; }
  const objectLink = url.pathname === prefix + "/" && WORK_SURFACE.test(url.searchParams.get("openPlugin") ?? "")
    && [...url.searchParams.keys()].every(key => ["openPlugin", "openItem", "openTitle", "openVersion"].includes(key));
  if (url.origin !== location.origin) {
    if (!consumeGesture(message.credential)) return;
    if (url.protocol === "https:" || url.protocol === "http:") {
      const external = globalThis.molisWorkOpenExternalUrl;
      if (typeof external === "function") void Promise.resolve(external(url.href)).catch(() => undefined);
      else window.open(url.href, "_blank", "noopener,noreferrer");
    } else if (url.protocol === "mailto:") {
      window.open(url.href, "_blank", "noopener,noreferrer");
    }
    return;
  }
  const project = objectLink ? null : otherProjectHome(url, prefix);
  if (project) { openProjectHome(project, () => notice(uiText.text("workbench.plugin-frame.project-jump-held"))); return; }
  if (!objectLink) {
    const ownPage = ownProjectRouteUrl(url.href, prefix, pageRoutes);
    if (ownPage) {
      let shell: Window = window;
      try { if (window.top && window.top.location.origin === location.origin) shell = window.top; } catch { /* A foreign embedder keeps its own document. */ }
      shell.location.assign(ownPage.pathname + ownPage.search + ownPage.hash);
      return;
    }
    openSettings(url);
    return;
  }
  const slot = embeddedView(root);
  if (slot) return slot.open({ surface: url.searchParams.get("openPlugin")!, itemId: url.searchParams.get("openItem") ?? "", title: url.searchParams.get("openTitle") ?? "" });
  const link = document.createElement("a"); link.href = url.pathname + url.search; link.hidden = true; root.append(link); link.click(); link.remove();
}

/** Per-frame once + 5 s cooldown for newly-installed surface fallback navigation in `openPlugin`. */
function claimShellRefresh(storageScope: string, alreadyRefreshed: boolean): boolean {
  if (alreadyRefreshed) return false;
  // Parent-only key survives document reload; plugin storage cannot write outside its own prefix.
  const key = "molis-shell-refresh:" + storageScope + ":" + location.pathname;
  try {
    const last = Number(sessionStorage.getItem(key) ?? 0), now = Date.now();
    if (!Number.isFinite(last) || now - last < 5000) return false;
    sessionStorage.setItem(key, String(now));
  } catch { return false; /* Storage unavailable: fail closed instead of entering a reload loop. */ }
  return true;
}

/** An installed surface may have appeared since this shell loaded. The server rebuilds the current project's catalog. */
function openPlugin(host: FrameHost, surface: unknown, prefix: string, claimReload: () => boolean, consumeGesture: FrameGestureCheck, credential?: unknown, view?: unknown, panel?: unknown): void {
  if (typeof surface !== "string" || !WORK_SURFACE.test(surface)) return;
  if (host.openPlugin && document.querySelector('[data-work-surface="' + CSS.escape(surface) + '"]')) {
    host.openPlugin(surface, typeof view === "string" && view.length <= 1000 ? view : undefined, typeof panel === "string" && panel.length <= 100 ? panel : undefined);
    return;
  }
  if (!consumeGesture(credential)) return;
  let shell: Window = window;
  if (host.side) {
    try {
      if (window.top && window.top !== window && window.top.location.origin === location.origin) shell = window.top;
      else return;
    } catch { return; }
  }
  if (!claimReload()) return;
  shell.location.assign(prefix + "/?openSurface=" + encodeURIComponent(surface));
}

type ShelfEventName = "molis:shelf-refresh" | "molis:shelf-notice";
function relayShelfEvents(pluginId: string, scope: FrameScope, port: MessagePort, isReady: () => boolean): () => void {
  if (pluginId !== "system.shelf") return () => {};
  const queue: Array<{ name: ShelfEventName; detail: unknown }> = [];
  const post = (name: ShelfEventName, detail: unknown) => {
    try { port.postMessage({ type: "shelf-event", name, detail }); } catch { /* ignore uncloneable detail */ }
  };
  const relay = (name: ShelfEventName) => (event: Event) => {
    const detail = (event as CustomEvent).detail ?? null;
    if (!isReady()) {
      if (queue.length < 64) queue.push({ name, detail });
    } else if (scope.alive) {
      post(name, detail);
    }
  };
  scope.listen(window, "molis:shelf-refresh", relay("molis:shelf-refresh"));
  scope.listen(window, "molis:shelf-notice", relay("molis:shelf-notice"));
  return () => {
    while (queue.length && scope.alive) {
      const next = queue.shift()!;
      post(next.name, next.detail);
    }
  };
}

export function sanitizeFrameToastOptions(opt: unknown): boolean | { tone?: "default" | "success" | "warning" | "error"; duration?: "short" | "normal" | "long" | number } | null {
  if (opt === undefined || typeof opt === "boolean") {
    return opt === true;
  }
  if (!opt || typeof opt !== "object" || Array.isArray(opt)) {
    return null;
  }
  const record = opt as Record<string, unknown>;
  const tone = record.tone === "error" || record.tone === "warning" || record.tone === "success" || record.tone === "default" ? record.tone : undefined;
  const duration = typeof record.duration === "number"
    ? (Number.isFinite(record.duration) && record.duration >= 0 ? Math.min(30_000, record.duration) : undefined)
    : (record.duration === "short" || record.duration === "normal" || record.duration === "long" ? record.duration : undefined);
  return { tone, duration };
}

/** D0124/D0335: one typed UI boundary, after the live/visible frame check. */
export function frameUi(host: FrameHost, pack: FramePack, message: Extract<FrameUp, { type: "ui" }>, prefix: string, tabId: string | undefined, root: HTMLElement, claimReload: () => boolean, port: MessagePort, scope: FrameScope, consumeGesture: FrameGestureCheck): void {
  const args = message.args;
  if (!Array.isArray(args) || args.length > 4) return;
  const slot = embeddedView(root);
  // An embedded object has no workspace tab, directory or document title of its own.
  if (slot && !["openItem", "recordGone", "showToast", "status"].includes(message.name)) return;
  const text = (value: unknown, limit = 1000): value is string => typeof value === "string" && value.length <= limit;
  const paneId = root.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane;
  const sideTab = root.closest<HTMLElement>("[data-side-pane-tab]")?.dataset.sidePaneTab;
  if (message.name === "showToast") {
    if (text(args[0], 4000)) {
      const normalized = sanitizeFrameToastOptions(args[1]);
      if (normalized !== null) {
        // A page's `undo` stays in the frame; the frame sends a token, and 「撤销」 hands it back while the frame is still live.
        const token = args[1] && typeof args[1] === "object" ? (args[1] as Record<string, unknown>).undo : undefined;
        const undo = typeof token === "string" && /^[0-9]{1,9}$/u.test(token)
          ? () => {
            // The token is kept only by the document that made the toast; once that page has been reloaded or closed, 「撤销」 says it can no longer undo.
            const gone = () => host.showToast?.(uiText.text("workbench.plugin-frame.undo-gone"), true);
            if (!scope.alive) return gone();
            try { port.postMessage({ type: "toast-undo", token } satisfies FrameDown); } catch { gone(); }
          }
          : undefined;
        host.showToast?.(args[0], undo ? { ...(typeof normalized === "object" ? normalized : { tone: normalized ? "error" : "default" }), undo } : normalized);
      }
    }
  } else if (message.name === "openPlugin") {
    if ((args[1] === undefined || text(args[1])) && (args[2] === undefined || text(args[2], 100))) {
      if (paneId) host.focusPane?.(paneId);
      openPlugin(host, args[0], prefix, claimReload, consumeGesture, message.credential, args[1], args[2]);
    }
  } else if (message.name === "openItem" || message.name === "openBeside") {
    if (!text(args[0], 101) || !WORK_SURFACE.test(args[0]) || !text(args[1]) || !args[1] || (args[2] !== undefined && !text(args[2], UI_ITEM_TITLE_LIMIT)) || (args[3] !== undefined && !text(args[3], 100))) return;
    const view = typeof args[3] === "string" ? args[3] : undefined;
    if (slot) {
      if (message.itemTabId === undefined) slot.open({ surface: args[0], itemId: args[1], title: args[2] }, view);
      return;
    }
    if (paneId) host.focusPane?.(paneId);
    if (message.itemTabId !== undefined) {
      if (message.name !== "openItem" || message.itemTabId !== tabId) return;
      host.openItem?.(pack.id, args[1], args[2], view, { from: pack.id });
    } else if (message.name === "openItem") host.openItem?.(args[0], args[1], args[2], view, { from: pack.id });
    else host.openBeside?.(args[0], args[1], args[2]);
  } else if (message.name === "setItemView") {
    if (args.length <= 1 && (args[0] === undefined || args[0] === null || text(args[0], 100))) {
      host.setItemView?.(pack.id, typeof args[0] === "string" ? args[0] : undefined, sideTab ?? paneId);
    }
  } else if (message.name === "recordGone") {
    if (args.length === 1 && text(args[0], 1000) && args[0]) {
      if (slot) { slot.unavailable(args[0]); return; }
      const item = ownItemTab(root, pack);
      if (item && item.itemId !== args[0]) return;
      root.dispatchEvent(new CustomEvent("molis-work:record-gone", { bubbles: true, detail: { plugin: pack.id, itemId: args[0] } }));
    }
  } else if (message.name === "recordSelected") {
    if (scope.visible && args.length === 2 && text(args[0], 1000) && args[0] && text(args[1], 1000)) {
      document.dispatchEvent(new CustomEvent("molis-work:record-selected", {
        detail: { plugin: pack.id, itemId: args[0], title: args[1], paneId, paneTab: root.dataset.paneTab },
      }));
    }
  } else if (message.name === "setTitle") {
    if (args.length === 1 && text(args[0], 300) && args[0] && !host.side && !root.closest("[data-surface-host]")) {
      const focusedPane = document.querySelector<HTMLElement>("[data-tab-pane].is-focused");
      if (!paneId || !focusedPane || focusedPane.dataset.tabPane === paneId) {
        document.title = args[0] + " · Molis Work";
      }
    }
  } else if (message.name === "hideDirectory" && !args.length) host.hideDirectory?.();
  else if (message.name === "status" && args.length === 1 && (args[0] === null || text(args[0], 4000))) host.status?.(args[0]);
}

/** The current item belongs to this surface's own pane, including a pane with its own local strip. */
function ownItemTab(root: HTMLElement, pack: FramePack): FrameConfig["itemTab"] {
  if (!root.isConnected) return null;
  const side = root.parentElement?.dataset;
  if (side?.sidePaneTab && side.sidePaneTab === root.dataset.paneTab && side.sideItem)
    return { tabId: side.sidePaneTab, itemId: side.sideItem };
  const pane = root.closest<HTMLElement>("[data-tab-pane]");
  if (!pane || root.hasAttribute("data-surface-host")) return null;
  const chrome = root.ownerDocument.querySelector<HTMLElement>("[data-titlebar-tabs]");
  const strip = chrome?.checkVisibility({ visibilityProperty: true }) && chrome.dataset.chromePane === pane.dataset.tabPane
    ? chrome : pane.querySelector<HTMLElement>("[data-tab-strip]");
  const tab = strip?.querySelector<HTMLElement>('[data-tab-id][aria-current="page"]');
  return tab?.dataset.tabKind === "item" && tab.dataset.plugin === pack.id && tab.dataset.tabId && tab.dataset.itemId
    ? { tabId: tab.dataset.tabId, itemId: tab.dataset.itemId } : null;
}

/** A WindowProxy can survive navigation. Only the document that knows this mount and holds its hello port gets the business channel. */
function bindFrameDocument(frame: HTMLIFrameElement, scope: FrameScope, documentFor: (challenge: string) => string,
  port: MessagePort, config: () => Promise<FrameConfig>, fail: (error: Error) => void, connected: () => void): void {
  let loaded = false;
  const transition = accountTransition();
  // A view whose document asks to connect while the account is being prepared (signing out or switching) has nothing to save
  // yet. It joins once the preparation is over; failing it here would close the view, and a view closing mid-preparation
  // cancels the very sign-out or switch the person asked for.
  const settledConfig = async (): Promise<FrameConfig> => {
    for (;;) {
      while (scope.alive && transition.preparing) await new Promise(resolve => setTimeout(resolve, 50));
      try {
        const prepared = await config();
        scope.assertCurrent();
        return prepared;
      } catch (error) {
        if (!scope.alive || !transition.preparing) throw error;
      }
    }
  };
  const reject = (error: Error) => { fail(error); scope.dispose(); };
  frame.onload = () => {
    if (loaded) { reject(new Error("Plugin page navigated")); return; }
    loaded = true;
  };
  const challenge = crypto.randomUUID();
  const unlisten = scope.listen(window, "message", incoming => {
    const event = incoming as MessageEvent<{ type?: string; challenge?: string }>;
    if (!event.isTrusted || event.source !== frame.contentWindow || event.origin !== "null" || event.data?.type !== "molis:plugin-mount"
      || event.data.challenge !== challenge || event.ports.length !== 1) return;
    unlisten();
    const reply = event.ports[0]!;
    void settledConfig().then(prepared => {
      if (!frame.isConnected || (!prepared.static && prepared.text.language.tag !== pageLanguage())) throw new Error("View closed or language changed");
      reply.postMessage({ type: "molis:plugin-connect", config: prepared }, [port]);
      connected();
    }).catch(error => reject(error instanceof Error ? error : new Error(String(error)))).finally(() => reply.close());
  });
  frame.srcdoc = documentFor(challenge);
}

async function openFrameGrant(root: HTMLElement, pack: Pick<FramePack, "plugin_id" | "view_id" | "projection" | "authorization">, scope: FrameScope, route: (path: string) => string,
  mount: import("@molis-ai/molis-work-contracts/platform/ui").UiClientMount | null, leaving: () => Extract<FrameUp, {type: "on-closing"}>["action"]) {
  const projected = pack.projection ? await molisWorkRequest<{ authorization: NonNullable<FramePack["authorization"]>; page: { mode: string; plugin_id: string } & Pick<FramePack, "pageRoutes" | "fragmentRoutes"> }>(
    pack.projection, { control: true, headers: { accept: "application/json" }, signal: scope.signal }) : null;
  if (pack.projection && (!projected?.authorization?.page_id || !projected.authorization.storage_scope
    || projected.page?.mode !== "code" || projected.page.plugin_id !== pack.plugin_id)) throw new Error("Invalid installed view");
  const grant = pack.authorization ?? projected?.authorization ?? await molisWorkRequest<NonNullable<FramePack["authorization"]>>(route("/api/host/plugin-pages"), { body: { plugin_id: pack.plugin_id, ...(pack.view_id ? { view_id: pack.view_id } : {}), ...(mount ? { mount, ...(root.dataset.pluginProducer ? { producer: root.dataset.pluginProducer } : {}) } : {}) }, scope });
  scope.own(() => {
    if (root.dataset.pluginPage === grant.page_id) delete root.dataset.pluginPage;
    const closing = leaving();
    void molisWorkRequest(route("/api/host/plugin-pages/" + encodeURIComponent(grant.page_id)), { method: "DELETE", body: closing ? { closing } : {}, keepalive: true }).catch(() => { /* Host shutdown already revokes the activation. */ });
  });
  return { grant, page: projected?.page };
}

function trustedMount(root: HTMLElement, plugin: string) {
  const { pluginContribution, pluginSurface, pluginSlot, pluginOwner } = root.dataset;
  if (!pluginContribution || !pluginSurface || !pluginSlot) return null;
  if (pluginOwner !== plugin) throw new Error("View owner changed");
  return { contribution_id: pluginContribution, surface: pluginSurface, target_slot_id: pluginSlot };
}

/**
 * A code package's page names its own `client.mjs`: the one module its frame imports, on this Host only. Any other page has none, and a
 * page naming another origin's address is refused rather than loaded.
 */
function codeClientModule(page: unknown): string | undefined {
  const value = page && typeof page === "object" ? page as { mode?: unknown; client?: unknown } : null;
  if (value?.mode !== "code" || typeof value.client !== "string") return undefined;
  const resolved = new URL(value.client, location.origin);
  if (resolved.origin !== location.origin || resolved.username || resolved.password) throw new Error("Invalid installed view");
  return resolved.href;
}

/**
 * The trusted shell binds a real frame, channel and server authorization; child-supplied identity never selects them.
 */
function createPluginFrame(root: HTMLElement, pack: FramePack, settingsSlot = false): HTMLIFrameElement {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts allow-forms"); frame.setAttribute("referrerpolicy", "no-referrer");
  frame.title = root.dataset.workSurfaceLabel || uiText.text("workbench.immersive-shell.plugin"); frame.dataset.pluginFrame = settingsSlot ? pack.id + ":settings" : root.dataset.workSurface || pack.id;
  const hasToolbar = Boolean(pack.toolbarActions?.length);
  frame.style.cssText = hasToolbar
    ? "position:absolute;top:var(--mw-plugin-toolbar-h,40px);right:0;bottom:0;left:0;width:100%;height:calc(100% - var(--mw-plugin-toolbar-h,40px));border:0;padding:0;background:transparent"
    : "position:absolute;inset:0;width:100%;height:100%;border:0;padding:0;background:transparent";
  return frame;
}

/** Only source frames may open a task; task frames return through their original close owner. */
function taskMessages(root: HTMLElement, frame: HTMLIFrameElement, host: FrameHost, pack: FramePack, scope: FrameScope, port: MessagePort,
  pageId: string, route: (path: string) => string, task?: TaskFrameContext) {
  const open = pageTaskFloat({ root, frame, scope, port, pageId, route, mount: (child, context) => {
    const fresh = { ...pack }; delete fresh.authorization;
    return mountFrame(child, { ...host, side: false }, fresh, { task: context });
  } });
  return (message: FrameUp) => {
    if (message.type === "task-close") { task?.close(); return true; }
    if (message.type !== "task-open") return false;
    if (!task) void open(message); else port.postMessage({ type: "task-opened", id: message.id, error: "Task projections cannot open another float" });
    return true;
  };
}

export async function mountFrame(root: HTMLElement, host: FrameHost, pack: FramePack,
  { task, scope: prepared, own: reloaded }: { task?: TaskFrameContext; scope?: FrameScope; own?: boolean } = {}): Promise<TaskFrame> {
  if (accountTransition().preparing) throw new Error("Account is switching");
  const route = host.route ?? (path => path), scope = prepared ?? host.mountPluginClient(root);
  if (!scope) throw new Error("View is already mounted");
  // The owner's deferred client already wrote the same guard before it called this; only the raw mounts own it.
  const own = reloaded ?? root.dataset.uiClientState !== "loading";
  if (own) setSurfaceState(root, "loading");
  // The person's「重新加载」on the still-loading note ends this attempt; its scope closes, so a late ready of it lands nowhere.
  const reload = new Error("View reloaded");
  try {
  scope.assertCurrent();
  const mount = trustedMount(root, pack.plugin_id);
  const slot = embeddedView(root);
  const settingsSlot = mount?.target_slot_id === "workbench.settings";
  const clientMount = root.hasAttribute("data-plugin-integrated") ? null : mount;
  // A single pane can reuse this frame across tabs. A preview shares the tab of the surface around it.
  const placeKey = () => {
    if (task) return `task:${pack.plugin_id}/${root.dataset.pluginContribution}`;
    if (pack.placeKey) return pack.placeKey;
    const tab = root.closest<HTMLElement>("[data-pane-tab]")?.dataset.paneTab;
    if (tab) return tab;
    if (mount) return `${mount.target_slot_id}:${mount.contribution_id}/${mount.surface}`;
    return `surface:${pack.id}`;
  };
  const staticFrame = Boolean(pack.static || root.dataset.pluginStatic === "true");
  const effectivePack: FramePack = staticFrame ? { ...pack, static: true } : pack;
  let closing: Extract<FrameUp, {type: "on-closing"}>["action"] = null;
  // The declared search sources are read beside the grant, not after it (BL-458); a mount that ends first leaves the read to the page.
  const surfacesRead = staticFrame ? Promise.resolve({}) : subjectSurfaces(route, scope);
  surfacesRead.catch(() => undefined);
  const { grant, page } = staticFrame
    ? { grant: { page_id: "", storage_scope: "static:" + pack.plugin_id }, page: undefined }
    : await openFrameGrant(root, effectivePack, scope, route, mount, () => closing);
  const pageRoutes = page?.pageRoutes ?? pack.pageRoutes, fragmentRoutes = page?.fragmentRoutes ?? pack.fragmentRoutes;
  const content = framePage(root);
  const clientModule = staticFrame ? undefined : content?.module
    ? new URL("/assets/molis-work-plugins/" + encodeURIComponent(pack.bundle) + ".js", location.origin).href
    : codeClientModule(page ?? host.page?.() ?? null);
  const surfaces = await surfacesRead;
  scope.assertCurrent();
  if (accountTransition().preparing) throw new Error("Account is switching");
  if (grant.page_id) root.dataset.pluginPage = grant.page_id;
  const storagePrefix = "molis-plugin-page:" + grant.storage_scope + ":", storage = staticFrame ? { localStorage: {}, sessionStorage: {} } : stored(storagePrefix);
  const frame = createPluginFrame(root, effectivePack, settingsSlot), channel = new MessageChannel();
  const transition = accountTransition();
  const businessScope = new Proxy(scope, {get(target, key) {
    if (key === "assertCurrent") return () => { target.assertCurrent(); if (transition.preparing) throw new Error("Account is switching"); };
    return Reflect.get(target, key);
  }});
  const port = channel.port1, pasteDialog = pageDialogs(businessScope, uiText.text, true);
  let pasted: string | null = null;
  businessScope.whenVisible(() => () => { pasted = null; });
  const requests = frameRequests(port, grant.page_id, businessScope,
    { root, pluginId: pack.plugin_id, actionPath: new URL(route("/api/host/plugin-page-actions"), location.origin).pathname },
    value => {
      if (!businessScope.visible || !value || value !== pasted) return false;
      pasted = null;
      return true;
    });
  let flushSequence = 0;
  let draftsPrepared = false;
  const draftWork = new Set<Promise<void>>();
  // How long the page waits for a view is decided once, by the page's preparation (account-transition.ts): a late answer is ignored.
  const flushes = new Map<number, {resolve(edited: boolean): void; reject(error: Error): void}>();
  // Until its document is connected the view holds no drafts, and it cannot answer a flush (its port is not handed over yet).
  let childConnected = false;
  const flush = () => new Promise<boolean>((resolve, reject) => {
    scope.assertCurrent();
    draftsPrepared = false;
    if (staticFrame || !childConnected) {
      resolve(false);
      return;
    }
    const id = ++flushSequence;
    flushes.set(id, {resolve, reject}); port.postMessage({type: "draft-flush", id});
  });
  scope.own(transition.page(root, flush, () => scope.dispose(), () => { draftsPrepared = false; flushes.clear(); port.postMessage({type: "draft-resume"}); }));
  scope.own(() => { for (const pending of flushes.values()) pending.reject(new Error("View closed")); flushes.clear(); });
  const documentReads = new Map<number, AbortController>();
  const cancelDocuments = () => { for (const controller of documentReads.values()) controller.abort(); documentReads.clear(); };
  scope.own(cancelDocuments);
  const fragmentReads = new Map<number, AbortController>();
  const cancelFragments = () => { for (const controller of fragmentReads.values()) controller.abort(); fragmentReads.clear(); };
  scope.own(cancelFragments);
  let navigatedOwn = false;
  const ownLocalPath = () => {
    if (slot || root.closest("[data-surface-host]")) return "";
    const prefix = route("");
    const pathname = prefix && location.pathname.startsWith(prefix) ? (location.pathname.slice(prefix.length) || "/") : location.pathname;
    return pageRoutes?.length && matchesDeclaredRoute(pathname, pageRoutes) ? pathname : "";
  };
  if (pageRoutes?.length && !slot && !host.side) {
    const notifyOwnUrl = () => {
      if (!scope.alive) return;
      const pathname = ownLocalPath();
      if (pathname) port.postMessage({ type: "own-url-changed", pathname, hash: location.hash } satisfies FrameDown);
    };
    scope.listen(window, "popstate", notifyOwnUrl);
    scope.listen(window, "hashchange", notifyOwnUrl);
  }
  const terminal = frameTerminal(port, scope, grant.page_id);
  const contextMessage = frameContext(port, scope, root, frame, pack.plugin_id, grant.page_id);
  let childReady = false;
  const toolbar = pageToolbarActions({ root, port, scope, pack: effectivePack, pageId: grant.page_id, route, ready: () => childReady });
  const drafts = pageDrafts(port, scope, storagePrefix, grant.team_drafts ? body =>
    molisWorkRequest(route('/api/host/plugin-page-drafts'), {body, scope, headers: {'x-molis-context-page': grant.page_id}}) : undefined), navigation = pageNavigation(scope, port, Boolean(host.side), frame, () => childReady);
  const receiveMessage = pageMessages(port, scope, pack.plugin_id, Boolean(host.side), root);
  const interactionGate = createFrameInteractionGate({ frame, port, scope });
  const makeIntake = pageIntake(scope, frame, root, interactionGate.consume);
  const placement = pagePlacement(port, scope, root, frame, pack.plugin_id, grant.page_id, route, interactionGate.consume);
  const presentation = pagePresentation(scope, frame, root, pack, grant.page_id, interactionGate.consume);
  const embed = pageEmbeds(port, scope, root, frame, grant.page_id, route, placeKey, host.mountObject);
  const workspaces = pageWorkspaces(port, scope, grant.page_id, route, uiText.text, frame.title, host.projectTitle?.() ?? "", interactionGate.consume);
  let childExpanded: string | null = null;
  let readyResolve!: () => void, readyReject!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  // A view not ready after 10 s only says it is still loading (decision 70); it keeps waiting and a late ready mounts as usual.
  // A running account preparation holds the view's connection back (bindFrameDocument), so it does not count against the view.
  let dismissSlow: (() => void) | undefined;
  const slow = () => {
    if (transition.preparing) {
      deadline = setTimeout(slow, 10000);
      return;
    }
    if (scope.alive && !childReady) dismissSlow = slowSurface(root, uiText.text, () => readyReject(reload));
  };
  let deadline = setTimeout(slow, 10000);
  const settleSlow = () => {
    clearTimeout(deadline);
    dismissSlow?.();
  };
  scope.own(() => {
    if (closing) collapsePage(root);
    settleSlow();
    readyReject(new Error("View closed")); port.postMessage({ type: "dispose" }); port.close(); frame.remove();
  });
  let shellRefreshed = false;
  const claimReload = () => {
    if (!claimShellRefresh(grant.storage_scope, shellRefreshed)) return false;
    shellRefreshed = true;
    return true;
  };
  const flushShelf = relayShelfEvents(pack.plugin_id, scope, port, () => childReady);
  const environment = frameEnvironment(port, scope, root, frame);
  const { visible } = environment;
  const refresh = staticFrame
    ? { subscribe: () => {}, setVisible: () => {}, invalidate: () => {} }
    : pageRefreshTransport(root, scope, pack.plugin_id, grant, route, visible,
      event => port.postMessage({ type: "refresh", ...event } satisfies FrameDown),
      () => { port.postMessage({ type: "refresh-revoke" } satisfies FrameDown); embed.revoke(); }, error => {
      if (scope.alive) toastFailure(error);
    });
  const modal = pageModal(scope, frame, visible);
  const reviews = pageReviews(port, scope, root, frame, grant.page_id, route, host, visible);
  // The page's framed areas share one trusted layer and the same visibility and press checks.
  const areas = pageFramedAreas(scope, root, frame, visible, uiText.text), owner = frame.title;
  let childSubscribed = false, slotsSubscribed = false;
  const updateSubscription = () => refresh.subscribe(childSubscribed || slotsSubscribed);
  const surfaceSlot = pageSurfaceSlots(port, scope, areas, grant.page_id, JSON.stringify([grant.storage_scope, mount ?? pack.id]), route, host, root,
    active => { slotsSubscribed = active; updateSubscription(); });
  const returns = pageReturns(port, scope, root, pack, grant.storage_scope, visible), connectionNeed = pageConnectionNeed(port, scope, areas, grant.page_id, route, uiText.text, owner, returns.connection);
  // 原处的安装单: the sheet's 「打开」 reloads the project on the installed plugin's place (it is not in this document yet), and
  // 「管理权限」 opens 设置 › 插件 as a link of this page does.
  const packageInstall = pagePackageInstall(port, scope, areas, grant.page_id, route, uiText.text, () => frame.title,
    surface => location.assign(route("") + "/?openSurface=" + encodeURIComponent(surface)), () => returns.link(new URL(route("/settings/plugins"), location.origin)));
  const state = () => {
    const shown = visible();
    reviews.sync(shown);
    modal.sync(shown);
    environment.publishState(shown);
    refresh.setVisible(shown);
  };
  const stateChanges = environment.observeState(state);
  scope.whenVisible(() => { state(); navigation.focus(); return state; });
  const fail = (error: Error) => {
    settleSlow();
    if (own) setSurfaceState(root, "failed");
    readyReject(error);
  };
  const connectionSlot = pageConnectionSlot(port, scope, frame, root, grant.page_id, route, uiText.text);
  const pickFile = pageFilePicker(port, scope, frame, grant.page_id, route, uiText.text, interactionGate.consume);
  const pickMaterials = pageMaterialsPicker(port, scope, grant.page_id, route, text => host.showToast?.(text, true), interactionGate.consume);
  const pickSkill = pageSkillPicks(port, scope, frame, grant.page_id, interactionGate.consume);
  const composerSourcePicker = pageComposerSourcePicker(port, scope, frame, pack, grant.page_id, route, visible, interactionGate.consume);
  const composer = task ? () => {} : pageComposer(port, scope, root, frame, pack, visible, () => ownItemTab(root, pack)?.tabId ?? null);
  const openRecord = pageOpenRecords(port, scope, root, pack, visible, ready);
  const assets = pageFrameAssets(port, scope, root, frame);
  const frameAssetsConsumer = pageFrameAssetsConsumer(port, scope, grant.page_id, route, visible);
  const projectReview = pageProjectReview(port, scope, root, frame, pack.plugin_id, grant.page_id, route, visible, interactionGate.consume);
  const tasks = taskMessages(root, frame, host, pack, scope, port,
    grant.page_id, route, task);
  const transfer = pageTransfer(port, scope, frame, pack.plugin_id);
  port.onmessage = (event: MessageEvent<FrameUp>) => {
    const message = event.data;
    if (!scope.alive || !message || typeof message.type !== "string") return;
    if (slot && ["view-open", "open-behind", "navigate-own", "replace-own-url"].includes(message.type)) return;
    if (message.type === "draft-flushed") {
      const pending = flushes.get(message.id); if (!pending) return;
      flushes.delete(message.id);
      draftsPrepared = true;
      if (message.error) pending.reject(new Error(uiText.text("common.parent.draft-could-not-be-saved-return-page-try")));
      else void Promise.all([...draftWork]).then(() => pending.resolve(message.edited === true), error => pending.reject(error));
      return;
    }
    // Preserve the last already-submitted unsaved declaration before the child's FIFO flush acknowledgement.
    if (transition.preparing && !draftsPrepared && message.type === "context-report") { void contextMessage(message); return; }
    if (transition.preparing && !["draft", "storage", "fetch", "abort", "pull", "ready"].includes(message.type)) return;
    if (message.type === "interaction-claim") { interactionGate.onClaim(message.secret, message.claimId); return; }
    if (message.type === "shelf-settings-invoke") {
      if (pack.plugin_id === "system.shelf" && settingsSlot && (message.name === "shelf_hotkey_status" || message.name === "shelf_setup_status")) {
        const invoke = (globalThis as typeof globalThis & { __TAURI__?: { core?: { invoke?: (name: string, payload?: unknown) => Promise<unknown> } } }).__TAURI__?.core?.invoke;
        void (typeof invoke === "function" ? invoke(message.name) : Promise.resolve(null))
          .catch(() => null)
          .then(value => { if (scope.alive) port.postMessage({ type: "shelf-settings-result", id: message.id, value } satisfies FrameDown); });
      }
      return;
    }
    if (message.type === "shelf-settings-refresh-prefs") {
      if (pack.plugin_id === "system.shelf" && settingsSlot) {
        void Promise.resolve(globalThis.molisWorkRefreshShelfPreferences?.())
          .catch(() => undefined)
          .then(() => { if (scope.alive) port.postMessage({ type: "shelf-settings-result", id: message.id, value: true } satisfies FrameDown); });
      }
      return;
    }
    if (message.type === "shelf-settings-notify") {
      if (pack.plugin_id === "system.shelf" && settingsSlot) window.dispatchEvent(new CustomEvent("molis:shelf-refresh"));
      return;
    }
    if (message.type === "document-cancel") { documentReads.get(message.id)?.abort(); documentReads.delete(message.id); return; }
    if (message.type === "page-fragment-cancel") { fragmentReads.get(message.id)?.abort(); fragmentReads.delete(message.id); return; }
    if (message.type === "frame-assets-list" || message.type === "frame-assets-resolve" || message.type === "frame-assets-drag" || message.type === "frame-assets-read-block" || message.type === "frame-assets-cancel") {
      void frameAssetsConsumer(message);
      return;
    }
    if (message.type === "project-review-request" || message.type === "project-review-decide") {
      void projectReview(message);
      return;
    }
    if (message.type === "frame-asset-layout") { assets.layout(message); return; }
    if (message.type === "connection-slot-cancel") { connectionSlot.cancel(message.id); return; }
    if (message.type === "connection-slot") { void connectionSlot(message); return; }
    if (message.type === "automation-suggestions") {
      if (visible() && root.isConnected && document.body.dataset.projectId) {
        document.dispatchEvent(new CustomEvent("molis:automation-suggestions-open", { detail: { trigger: frame } }));
      }
      return;
    }
    if (message.type === "view-open") {
      const value = message.selection;
      if (scope.visible && value && typeof value.surface === "string" && value.surface.length < 200
        && (value.id === undefined || typeof value.id === "string" && value.id.length <= 1000)
        && (value.panel === undefined || typeof value.panel === "string" && value.panel.length <= 100)
        && (value.intent === undefined || value.intent === "open" || value.intent === "select")) host.openView?.(root, value);
      return;
    }
    if (tasks(message)) return;
    if (message.type === "on-closing") {
      try { if (message.action === null || message.action && typeof message.action === "object" && JSON.stringify(message.action).length <= 16000) closing = message.action; }
      catch { /* A cyclic registration is not a closing action. */ }
      return;
    }
    if (message.type === "placement-slots" || message.type === "placement-open" || message.type === "placement-materials-sync" || message.type === "placement-material-act") { placement(message); return; }
    if (message.type === "surface-slot-open" || message.type === "surface-slot-layout" || message.type === "surface-slot-close") { surfaceSlot(message); return; }
    if (message.type === "review-show" || message.type === "review-layout" || message.type === "review-close") { void reviews(message); return; }
    if (message.type === "open-behind") {
      if (scope.visible && typeof message.itemId === "string" && message.itemId.length <= 1000 && typeof message.title === "string") {
        const paneId = root.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane;
        if (paneId) host.focusPane?.(paneId);
        host.openBehind?.(pack.id, message.itemId, message.title.slice(0, 1000));
      }
      return;
    }
    if (message.type === "workspace") { void workspaces(message); return; }
    if (message.type === "open-record-result" || message.type === "locate-text-result") { openRecord(message); return; }
    if (message.type === "embed-open" || message.type === "embed-layout" || message.type === "embed-close") { embed.receive(message); return; }
    if (message.type === "connection-need-open" || message.type === "connection-need-layout" || message.type === "connection-need-close") { connectionNeed(message); return; }
    if (message.type === "package-install-open" || message.type === "package-install-layout" || message.type === "package-install-close") {
      packageInstall(message);
      return;
    }
    if (message.type === "return-go" || message.type === "return-arrived" || message.type === "return-abort") { returns.receive(message); return; }
    if (message.type === "refresh-subscribe") { childSubscribed = message.active; updateSubscription(); return; }
    if (message.type === "invalidate") { refresh.invalidate(message.target); return; }
    if (message.type === "fetch" || message.type === "abort" || message.type === "pull") { void requests(message); return; }
    if (message.type === "draft") {
      if (transition.preparing && draftsPrepared) { port.postMessage({type: "draft-result", id: message.id, error: "Account is switching"}); return; }
      const work = drafts(message); draftWork.add(work);
      void work.then(() => draftWork.delete(work), () => draftWork.delete(work)); return;
    }
    if (message.type === "context-intake") { makeIntake(message); return; }
    if (message.type === "presentation") { presentation(message); return; }
    if (message.type.startsWith("transfer-")) { transfer(message); return; }
    if (message.type === "modal") { modal.report(message.open); return; }
    if (message.type === "interaction") {
      if (scope.visible) {
        const paneId = root.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane;
        if (paneId) host.focusPane?.(paneId);
        window.dispatchEvent(new CustomEvent("molis:surface-interaction"));
      }
      return;
    }
    if (message.type === "shortcut" || message.type === "close-side") {
      if (scope.visible && message.type === "shortcut") {
        const paneId = root.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane;
        if (paneId) host.focusPane?.(paneId);
      }
      navigation.receive(message);
      return;
    }
    if (message.type === "terminal") { void terminal(message); return; }
    if (message.type === "context-key" || message.type === "context-report" || message.type === "context-taken" || message.type === "context-call" || message.type === "context-unreadable") {
      if (scope.visible && message.type === "context-key") {
        const paneId = root.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane;
        if (paneId) host.focusPane?.(paneId);
      }
      void contextMessage(message);
      return;
    }
    if (message.type === "material-paste") {
      void (async () => {
        pasted = null;
        const text = businessScope.visible && document.activeElement === frame
          ? await pasteDialog.prompt(uiText.text("workbench.plugin-frame.paste-material")) : null;
        if (!businessScope.alive) return;
        const value = text?.trim() || null;
        pasted = value && /^https?:\/\//iu.test(value) ? value : null;
        port.postMessage({ type: "material-pasted", id: message.id, text: value } satisfies FrameDown);
      })();
      return;
    }
    if (message.type === "native-files") { void handoffPageFiles(port, scope, grant.page_id, route, message, interactionGate.consume); return; }
    if (message.type === "native-file-pick") { void pickFile(message); return; }
    if (message.type === "composer-picker-open" || message.type === "composer-picker-close") { composerSourcePicker(message); return; }
    if (message.type.startsWith("composer-")) { composer(message as Extract<FrameUp, { type: `composer-${string}` }>); return; }
    if (message.type === "knowledge-pick") { pickMaterials(message); return; }
    if (message.type === "skill-pick") { pickSkill(message); return; }
    if (["ui", "link", "navigate-own", "replace-own-url", "print", "download"].includes(message.type) && (!root.isConnected || !visible())) return;
    if (message.type === "navigate-own") {
      if (navigatedOwn || host.side || root.closest("[data-surface-host]")) return;
      const target = typeof message.path === "string" ? ownProjectRouteUrl(message.path, route(""), pageRoutes) : null;
      if (!target) return;
      navigatedOwn = true;
      const dest = target.pathname + target.search + target.hash;
      if (message.replace) location.replace(dest);
      else location.assign(dest);
      return;
    }
    if (message.type === "replace-own-url") {
      if (host.side || root.closest("[data-surface-host]") || document.querySelectorAll("[data-tab-pane]").length > 1) return;
      const target = typeof message.path === "string" ? ownProjectRouteUrl(message.path, route(""), pageRoutes) : null;
      if (!target) return;
      const dest = target.pathname + target.search + target.hash;
      if (message.push) history.pushState(history.state, "", dest);
      else history.replaceState(history.state, "", dest);
      return;
    }
    if (message.type === "read-page-fragment") {
      const id = message.id;
      if (!Number.isSafeInteger(id) || id <= 0 || fragmentReads.has(id)) return;
      const fragmentTarget = typeof message.path === "string" ? ownProjectRouteUrl(message.path, route(""), fragmentRoutes) : null;
      const pageTarget = !fragmentTarget && typeof message.path === "string" ? ownProjectRouteUrl(message.path, route(""), pageRoutes) : null;
      const target = fragmentTarget ?? pageTarget;
      if (!target) {
        if (scope.alive) port.postMessage({ type: "page-fragment-result", id, error: "View unavailable" } satisfies FrameDown);
        return;
      }
      const controller = new AbortController();
      fragmentReads.set(id, controller);
      void (async () => {
        try {
          const signal = AbortSignal.any([scope.signal, controller.signal]);
          await molisWorkRequest(route("/api/host/plugin-page-check"), { body: {}, scope, signal, headers: { "x-molis-plugin-page": grant.page_id } });
          scope.assertCurrent(signal);
          const response = await molisWorkRequest<Response>(target.pathname + target.search, { as: "response", scope, signal });
          // C-10: a declared path can also match another owner's route. Only the responding A2 handler identifies the owner.
          if (response.redirected || response.headers.get(PLUGIN_ROUTE_OWNER_HEADER) !== pack.plugin_id) {
            await response.body?.cancel();
            throw new Error("View unavailable");
          }
          const rawText = await response.text();
          let body: unknown = null;
          if (!response.ok) { try { body = rawText ? JSON.parse(rawText) : null; } catch { body = null; } }
          await molisWorkRequest(route("/api/host/plugin-page-check"), { body: {}, scope, signal, headers: { "x-molis-plugin-page": grant.page_id } });
          scope.assertCurrent(signal);
          let ok = response.ok;
          let status = response.status;
          let text = rawText;
          if (pageTarget) {
            if (response.ok) {
              const extracted = extractOwnPluginDocument(rawText, pack.id);
              if (extracted === null) {
                ok = false;
                status = 404;
                text = "";
                body = null;
              } else {
                text = extracted;
              }
            } else {
              text = "";
            }
          } else if (hasShellSessionMeta(rawText)) {
            ok = false;
            status = 403;
            text = "";
            body = null;
          }
          if (scope.alive && !controller.signal.aborted) {
            port.postMessage({ type: "page-fragment-result", id, result: { ok, status, text, body } } satisfies FrameDown);
          }
        } catch (error) {
          if (scope.alive && !controller.signal.aborted) {
            port.postMessage({ type: "page-fragment-result", id, error: error instanceof Error ? error.message : "View unavailable" } satisfies FrameDown);
          }
        } finally {
          if (fragmentReads.get(id) === controller) fragmentReads.delete(id);
        }
      })();
      return;
    }
    if (message.type === "read-document") {
      if (!Number.isSafeInteger(message.id) || message.id <= 0 || documentReads.has(message.id)) return;
      const controller = new AbortController(); documentReads.set(message.id, controller);
      void readPageDocument(port, message.id, root, route, grant.page_id, scope, assets.project, message.object, controller.signal, message.input)
        .finally(() => { if (documentReads.get(message.id) === controller) documentReads.delete(message.id); });
      return;
    }
    if (message.type === "copy") { void copyFromPage(port, message, interactionGate.consume); return; }
    // A plugin's words are said by this page's one announcer, and only while its view is in sight (S-47); an empty line says
    // nothing, and how often is held by the announcer's own queue.
    if (message.type === "announce") {
      const text = message.text;
      if (typeof text === "string" && text.trim() && scope.visible && !frame.hidden) window.molisAnnounce?.(text, { urgent: message.urgent === true });
      return;
    }
    try {
      if (message.type === "page-message") receiveMessage(message.message);
      else if (message.type === "download" && message.bytes instanceof ArrayBuffer && typeof message.filename === "string" && typeof message.mime === "string") {
        if (!scope.visible || frame.hidden || !interactionGate.consume(message.credential)) return;
        downloadPageBlob(new Blob([message.bytes], { type: message.mime }), message.filename, scope);
      }
      else if (message.type === "print" && typeof message.html === "string") {
        if (!scope.visible || frame.hidden || !interactionGate.consume(message.credential)) return;
        printPageDocument(message.html, scope);
      }
      else if (message.type === "ready") {
        settleSlow();
        childReady = true;
        frame.style.removeProperty("opacity");
        if (own) setSurfaceState(root, "ready");
        const sideRoot = root.closest<HTMLElement>("[data-side-view-root]");
        if (sideRoot) {
          sideRoot.inert = false;
          sideRoot.removeAttribute("aria-busy");
        }
        root.removeAttribute("data-deferred-surface"); toolbar.enable(); environment.reset(); state(); navigation.focus(); flushShelf(); readyResolve();
      }
      else if (message.type === "failed") fail(new Error(message.message));
      else if (message.type === "ui") {
        frameUi(host, pack, message, route(""), ownItemTab(root, pack)?.tabId, root, claimReload, port, scope, interactionGate.consume);
      } else if (message.type === "link") {
        if (message.download) void downloadFrameFile(new URL(message.url), grant.page_id, scope).catch(error => toastFailure(error));
        else navigate(root, message, route(""), returns.link, text => host.showToast?.(text), interactionGate.consume, pageRoutes);
      }
      else if (message.type === "context") {
        const { context, refusal } = frameAssistantContext(message.value, pack.plugin_id);
        if (context === null) root.removeAttribute("data-assistant-context"); else root.setAttribute("data-assistant-context", context);
        if (refusal) port.postMessage(refusal satisfies FrameDown);
        if (message.expanded === "true" || message.expanded === "false") { childExpanded = message.expanded; root.setAttribute("data-expanded", message.expanded); }
      } else if (message.type === "storage" && ["localStorage", "sessionStorage"].includes(message.area) && typeof message.key === "string") {
        if (transition.preparing && draftsPrepared) return;
        const refusal = writeFrameStorage(() => window[message.area], storagePrefix, message);
        if (refusal) {
          port.postMessage(refusal satisfies FrameDown);
          host.showToast?.(uiText.text("workbench.plugin-frame.storage-write-failed"), true);
        } else if (!staticFrame) {
          for (const peer of storagePeers.get(storagePrefix) ?? []) {
            if (peer.port !== port) peer.port.postMessage({ type: "storage-sync", area: message.area, key: message.key, newValue: message.value } satisfies FrameDown);
          }
        }
      }
    } catch (error) { toastFailure(error); }
  };
  if (!staticFrame) {
    const peer = { port };
    let peers = storagePeers.get(storagePrefix);
    if (!peers) { peers = new Set(); storagePeers.set(storagePrefix, peers); }
    peers.add(peer);
    scope.own(() => {
      peers?.delete(peer);
      if (peers && !peers.size) storagePeers.delete(storagePrefix);
    });
    scope.listen(window, "storage", event => {
      const storageEvent = event as StorageEvent;
      if (storageEvent.storageArea !== window.localStorage || typeof storageEvent.key !== "string" || !storageEvent.key.startsWith(storagePrefix)) return;
      port.postMessage({ type: "storage-sync", area: "localStorage", key: storageEvent.key.slice(storagePrefix.length), newValue: storageEvent.newValue } satisfies FrameDown);
    });
  }
  scope.listen(root, "molis-work:focus-object", () => {
    if (!visible() || frame.hidden) return;
    frame.focus({ preventScroll: true });
    frame.contentWindow?.focus();
    port.postMessage({ type: "focus" } satisfies FrameDown);
  });
  // A selection sent with the focus waits in the child until the focus reaches it (child.ts). The handoff ends when the focus here
  // goes to anything else, as the interaction credential reads it: then the child gives the page its selection without the focus.
  let handing = false;
  const handoffEnded = () => {
    if (!handing || document.activeElement === frame) return;
    handing = false;
    port.postMessage({ type: "focus-left" } satisfies FrameDown);
  };
  scope.listen(document, "focusin", handoffEnded);
  scope.listen(window, "focus", handoffEnded);
  scope.listen(root, "molis-work:select-item", event => {
    const detail = (event as CustomEvent<{ intent?: string; panel?: string } | undefined>).detail;
    const active = document.activeElement;
    // Never steal focus from an open popover/dialog or active shell chrome (tab strip, tab menu, directory pane, assistant, side panel) when a deferred frame finishes mounting.
    // A bar circle that only holds the focus for the place just chosen from its panel (`data-focus-holding`, bar-menus.ts) is not in use.
    const busyShell = Boolean(document.querySelector(":popover-open, dialog[open]"))
      || Boolean(active && active !== document.body && active !== document.documentElement && !root.contains(active)
        && !active.hasAttribute("data-focus-holding") && active.closest(".tab-item, [data-tab-strip], [data-titlebar-tabs], [data-workspace-tab-menu], #shell-directory-pane, [data-work-bar], [data-side-panel]"));
    const ownPane = root.closest<HTMLElement>("[data-tab-pane]");
    handing = false;
    if ((detail?.intent === "open" || detail?.panel) && visible() && frame.isConnected && !busyShell && (!ownPane || ownPane.classList.contains("is-focused"))) {
      frame.focus({ preventScroll: true });
      try { frame.contentWindow?.focus(); } catch { /* Ignore cross-origin focus handoff refusal. */ }
      handing = document.activeElement === frame;
    }
    // A selection can unhide this frame and ask it to focus a row in the same turn.
    if (stateChanges.takeRecords().length) state();
    port.postMessage({ type: "select", detail, itemTab: ownItemTab(root, pack), placeKey: placeKey(), ...(handing ? { focus: true as const } : {}) } satisfies FrameDown);
  });
  scope.observe(new MutationObserver(() => {
    if (root.dataset.expanded === "false" && childExpanded !== "false") port.postMessage({ type: "collapse" });
  }), root, { attributes: true, attributeFilter: ["data-expanded"] });
  scope.listen(document, "molis-work:model-ready", () => { state(); port.postMessage({ type: "model-ready" }); });
  bindFrameDocument(frame, businessScope, challenge => frameDocument(root, effectivePack, challenge, environment.initial, clientModule, content), channel.port2, async () => ({
    initial: content?.query ? assets.project(await readFrameData(root, route, grant.page_id, businessScope, { input: content.request })) : undefined,
    ...(staticFrame ? { static: true } : {}),
    interactionClaimSecret: interactionGate.claimSecret,
    teamDrafts: grant.team_drafts, realtime: grant.realtime, mount: clientMount, subjectSurfaces: surfaces, pluginTitles: readShellPluginTitles(),
    search: slot ? "" : location.search, origin: location.origin,
    pluginId: pack.plugin_id, bundle: pack.bundle, assets: pack.assets, surface: pack.id, ...(clientModule ? { module: clientModule } : {}),
    searchRow: pack.searchRow, recordRow: pack.recordRow,
    nativeFiles: Boolean(nativeFileInvoke()), shortcuts: navigation.shortcuts, bar: task || settingsSlot || slot ? false : barTakes(Boolean(host.side)), ...(task ? { task: task.input() } : {}), appearance: environment.initial, text: staticFrame
      ? { language: displayedLanguage(), owner: pack.plugin_id, packs: [] }
      : await openingFrameLanguage(route(""), grant, pack.plugin_id, businessScope),
    itemTab: ownItemTab(root, pack), placeKey: placeKey(), stage: frameStageWords(root, pack.id),
    projectId: host.projectId?.() ?? "", projectTitle: host.projectTitle?.() ?? "", routePrefix: route(""), side: Boolean(host.side),
    ownPathname: ownLocalPath(), ownHash: ownLocalPath() ? location.hash : "",
    sideHelp: !host.side && !settingsSlot && Boolean(document.querySelector('[data-side-tool="help"]')),
    page: page ?? host.page?.() ?? null,
    storage,
  }), fail, () => { childConnected = true; });
  frame.style.opacity = "0";
  frame.hidden = Boolean(root.dataset.previewTab);
  root.append(frame);
  await ready; return { frame, scope, pageId: grant.page_id, taskInput(input) { if (scope.alive && task) port.postMessage({ type: "task-input", input: { ...input } }); } };
  } catch (error) {
    if (error === reload) {
      scope.dispose();
      return mountFrame(root, host, pack, { task, own });
    }
    if (own) setSurfaceState(root, "failed");
    scope.dispose(); throw error;
  }
}
