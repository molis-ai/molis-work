import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { isActionRecovery } from "@molis-ai/molis-work-contracts/platform/actions";
import { WORK_SURFACE } from "@molis-ai/molis-work-contracts/platform/object-link";
import { takenWorkKind } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import { UI_ITEM_TITLE_LIMIT, UI_TOAST_TEXT_LIMIT, type ToolbarActionEvent, type UiClientMount, type UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { sanitizeSvgDataUri, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { DirectoryViewToolbarAction } from "@molis-ai/molis-work-ui-host";
import type { SettingsEditor } from "../../settings-view.js";
import { accountTransition } from "../account-transition.js";
import { pageLanguage } from "./appearance.js";
import { toastFailure } from "../browser-utils.js";
import type { FrameGestureCheck } from "./interaction-credential.js";
import { embeddedView } from "./over-frame.js";
import { createSvgIcon, errorMessage, focusPaneOf, isSafePositiveId, plainRecord, safeBridgeKey, shellTopWindow } from "./port-rpc.js";
import type { FrameConfig, FrameDown, FrameHost, FramePack, FrameScope, FrameUp } from "./types.js";

/* ─── Declared subject surfaces (BL-458) ─── */

declare global {
  var molisWorkContextualSurfaces: ((address: string) => Promise<Record<string, { kind: string }>>) | undefined;
}

export async function subjectSurfaces(route: (path: string) => string, scope: FrameScope): Promise<Record<string, string>> {
  const read = globalThis.molisWorkContextualSurfaces;
  if (!document.body.dataset.projectId || !read) return {};
  try {
    const by = new Map<string, string[]>();
    for (const [surface, { kind }] of Object.entries(await read(route("/api/contextual/surfaces")))) by.set(kind, [...(by.get(kind) ?? []), surface]);
    return Object.fromEntries([...by].flatMap(([kind, surfaces]) => surfaces.length === 1 ? [[kind, surfaces[0]!]] : []));
  } catch { return {}; }
  finally { scope.assertCurrent(); }
}

/** Where objects of a kind open: on the surface that says so, or on the page of the plugin whose conversations of that kind the platform answers for. */
export const surfaceOf = (kind: string, { subjectSurfaces: said, pluginTitles }: Pick<FrameConfig, "subjectSurfaces" | "pluginTitles">): string | null =>
  said[kind] ?? Object.keys(pluginTitles ?? {}).find(plugin_id => takenWorkKind(plugin_id) === kind) ?? null;

/* ─── Settings frame write ─── */

export async function saveSetting(
  editor: SettingsEditor, message: Extract<FrameUp, { type: "setting-submit" }>, scope: FrameScope,
): Promise<Extract<FrameDown, { type: "setting-saved" }>["result"]> {
  const { key, value, revision } = message;
  const field = editor.form.rows.find(row => row.key === key)?.field;
  if (field) {
    try {
      const response = await molisWorkRequest<SettingsValues>("/api/settings/plugin-entries/write", {
        body: { ...editor.identity, key, layer: field.layer, expected_revision: revision, change: { set: value }, request_id: crypto.randomUUID() },
        scope,
      });
      const saved = response.values.find(item => item.key === key);
      if (saved?.state === "ok") return { value: saved.value, source: saved.source, revision: saved.layer_revisions?.[field.layer] ?? saved.revision };
    } catch (error) {
      const { callId, recovery } = error as { callId?: string | null; recovery?: unknown };
      return { error: molisWorkRequest.text(error), callId, recovery: isActionRecovery(recovery) ? recovery : undefined };
    }
  }
  return { error: uiText.text("workbench.settings.plugin-value-unavailable") };
}

/* ─── Assistant context & storage writes (P1-10) ─── */

type FrameRefusal = Extract<FrameDown, { type: "frame-refused" }>;

export function frameAssistantContext(value: Extract<FrameUp, { type: "context" }>["value"], pluginId: string): { context: string | null; refusal?: FrameRefusal } {
  if (typeof value !== "string") return { context: null };
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch (error) {
    return { context: null, refusal: { type: "frame-refused", of: "context", code: "workbench.frame_context_invalid", message: errorMessage(error) } };
  }
  const record = plainRecord(parsed);
  if (!record) {
    return { context: null, refusal: { type: "frame-refused", of: "context", code: "workbench.frame_context_invalid", message: "data-assistant-context must be a JSON object" } };
  }
  return { context: JSON.stringify({ ...record, plugin_id: pluginId }) };
}

export function writeFrameStorage(storageOf: () => Pick<Storage, "getItem" | "setItem" | "removeItem">, prefix: string, message: Extract<FrameUp, { type: "storage" }>): FrameRefusal | null {
  const { area, key, value } = message;
  let storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined;
  try {
    storage = storageOf();
    if (value === null) storage.removeItem(prefix + key);
    else if (typeof value === "string") storage.setItem(prefix + key, value);
    else throw new TypeError("a stored value must be a string or null");
    return null;
  } catch (error) {
    let current: string | null = null;
    try { current = storage?.getItem(prefix + key) ?? null; } catch { /* Storage is unavailable. */ }
    return { type: "frame-refused", of: "storage", code: "workbench.frame_storage_write_failed", message: errorMessage(error), area, key, current };
  }
}

/* ─── View header toolbar actions (S11) ─── */

const SPRITE_ICON_PATTERN = /^[a-z0-9-]+$/u;

function renderToolbarButtonIcon(action: DirectoryViewToolbarAction): Element | null {
  if (action.icon_svg_data_uri) {
    const clean = sanitizeSvgDataUri(action.icon_svg_data_uri);
    if (clean) {
      const img = document.createElement("img");
      img.className = "mw-plugin-svg-icon"; img.src = clean; img.alt = "";
      img.setAttribute("aria-hidden", "true"); img.draggable = false;
      return img;
    }
  }
  return action.icon && SPRITE_ICON_PATTERN.test(action.icon) ? createSvgIcon(action.icon) : null;
}

export function pageToolbarActions(options: {
  readonly root: HTMLElement; readonly port: MessagePort; readonly scope: FrameScope;
  readonly pack: Pick<FramePack, "toolbarActions">; readonly pageId: string;
  readonly route: (path: string) => string; readonly ready: () => boolean;
}): { enable(): void } {
  const actions = options.pack.toolbarActions;
  if (!Array.isArray(actions) || actions.length === 0) return { enable() {} };
  const { root, port, scope, pageId, route, ready } = options;
  const header = document.createElement("header");
  header.className = "mw-plugin-view-toolbar"; header.dataset.pluginViewToolbar = "";
  header.setAttribute("role", "toolbar");
  header.setAttribute("aria-label", root.dataset.workSurfaceLabel || uiText.text("workbench.immersive-shell.plugin"));
  const buttons: HTMLButtonElement[] = [];
  for (const action of actions) {
    const button = document.createElement("button");
    button.type = "button"; button.className = "mw-btn mw-btn--ghost mw-btn--sm mw-plugin-view-toolbar__btn";
    button.dataset.slot = "button"; button.dataset.toolbarActionId = action.id;
    if (action.event) button.dataset.toolbarActionEvent = action.event;
    if (action.action_id) button.dataset.toolbarActionCapability = action.action_id;
    button.disabled = !ready();
    const glyph = renderToolbarButtonIcon(action); if (glyph) button.append(glyph);
    const label = document.createElement("span"); label.dataset.slot = "button-label"; label.textContent = action.label_text; button.append(label);
    scope.listen(button, "click", () => {
      if (!scope.alive || !ready()) return;
      const notifyChild = () => {
        if (!scope.alive) return;
        try {
          port.postMessage({ type: "toolbar-action", id: action.id, ...(action.event ? { event: action.event } : {}), ...(action.action_id ? { action_id: action.action_id } : {}) } satisfies FrameDown);
        } catch { /* Frame port already closed. */ }
      };
      if (action.event) notifyChild();
      if (action.action_id && pageId) {
        button.disabled = true;
        void molisWorkRequest(route("/api/host/plugin-page-actions"), {
          body: { reference: { capability_id: action.action_id }, input: {} },
          headers: { "x-molis-plugin-page": pageId }, scope,
        }).then(() => { if (!action.event) notifyChild(); }, error => { if (scope.alive) toastFailure(error); })
          .finally(() => { if (scope.alive) button.disabled = false; });
      } else if (!action.event && action.action_id) notifyChild();
    });
    buttons.push(button); header.append(button);
  }
  root.dataset.hasPluginToolbar = "true"; root.prepend(header);
  scope.own(() => { header.remove(); delete root.dataset.hasPluginToolbar; });
  return { enable() { if (scope.alive) for (const button of buttons) button.disabled = false; } };
}

export function childToolbarActions(scope: FrameScope): {
  readonly onToolbarAction: NonNullable<UiPluginClientHost["onToolbarAction"]>;
  receive(message: Extract<FrameDown, { type: "toolbar-action" }>): void;
} {
  const listeners = new Set<(event: ToolbarActionEvent, signal: AbortSignal) => void | Promise<void>>();
  scope.own(() => { listeners.clear(); });
  return {
    onToolbarAction(handler) { listeners.add(handler); return () => { listeners.delete(handler); }; },
    receive(message) {
      if (!scope.alive) return;
      const detail: ToolbarActionEvent = { id: message.id, ...(message.event ? { event: message.event } : {}), ...(message.action_id ? { action_id: message.action_id } : {}) };
      window.dispatchEvent(new CustomEvent("molis:toolbar-action", { detail }));
      for (const listener of [...listeners]) {
        if (!scope.alive) break;
        void Promise.resolve(listener(detail, scope.signal)).catch(() => {});
      }
    },
  };
}

/* ─── Shell navigation, UI boundary, grant, document binding & surface bridge ─── */

export function readStoredPrefix(prefix: string): FrameConfig["storage"] {
  const storage: FrameConfig["storage"] = { localStorage: {}, sessionStorage: {} };
  for (const area of ["localStorage", "sessionStorage"] as const) {
    try {
      for (let index = 0; index < window[area].length; index++) {
        const key = window[area].key(index);
        if (key?.startsWith(prefix)) storage[area][key.slice(prefix.length)] = window[area].getItem(key) ?? "";
      }
    } catch { /* Storage can be unavailable. */ }
  }
  return storage;
}

function otherProjectHome(url: URL, prefix: string): string | null {
  if (!/^\/projects\/[A-Za-z0-9._~%-]{1,200}\/$/u.test(url.pathname) || url.search || url.hash) return null;
  const id = (path: string) => { try { return decodeURIComponent(path.split("/")[2] ?? ""); } catch { return null; } };
  const target = id(url.pathname);
  return target && target !== id(prefix + "/") ? url.pathname : null;
}

const PROJECT_JUMP_KEY = "molis-work:page-project-jump", PROJECT_JUMP_COOLDOWN_MS = 500;
function openProjectHome(path: string, held: () => void): void {
  try {
    const last = Number(sessionStorage.getItem(PROJECT_JUMP_KEY) ?? 0);
    if (Date.now() - last < PROJECT_JUMP_COOLDOWN_MS) { held(); return; }
    sessionStorage.setItem(PROJECT_JUMP_KEY, String(Date.now()));
  } catch { /* Without storage the jump still happens. */ }
  shellTopWindow(true)!.location.assign(path);
}

export function matchesDeclaredRoute(localPathname: string, patterns: readonly string[] | undefined): boolean {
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
      } else if (part !== value) { ok = false; break; }
    }
    if (ok) return true;
  }
  return false;
}

export function ownProjectRouteUrl(raw: string, prefix: string, patterns: readonly string[] | undefined): URL | null {
  if (!patterns?.length) return null;
  let url: URL;
  try { url = new URL(raw, location.origin); } catch { return null; }
  if (url.origin !== location.origin || url.username || url.password) return null;
  if (prefix && url.pathname !== prefix && !url.pathname.startsWith(prefix + "/")) return null;
  const localPathname = prefix ? (url.pathname.slice(prefix.length) || "/") : url.pathname;
  return matchesDeclaredRoute(localPathname, patterns) ? url : null;
}

export function readShellPluginTitles(): Readonly<Record<string, string>> {
  try {
    const parsed = plainRecord(JSON.parse(document.querySelector("#workbench-plugin-titles")?.textContent ?? "null"));
    if (!parsed) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) if (typeof v === "string") out[k] = v;
    return out;
  } catch { return {}; }
}

export function navigate(root: HTMLElement, message: Extract<FrameUp, { type: "link" }>, prefix: string, openSettings: (url: URL) => void, notice: (text: string) => void, consumeGesture: FrameGestureCheck, pageRoutes?: readonly string[]): void {
  let url: URL;
  try { url = new URL(message.url); } catch { return; }
  const only = (...names: string[]) => url.pathname === prefix + "/" && [...url.searchParams.keys()].every(key => names.includes(key));
  // The two addresses `objectLink` writes: a place, or an object by reference, which the workbench asks its owner where to open.
  const reference = only("openObject", "openItem") && !!url.searchParams.get("openObject") && !!url.searchParams.get("openItem");
  const objectLink = reference || only("openPlugin", "openItem", "openTitle", "openVersion") && WORK_SURFACE.test(url.searchParams.get("openPlugin") ?? "");
  if (url.origin !== location.origin) {
    if (!consumeGesture(message.credential)) return;
    if (url.protocol === "https:" || url.protocol === "http:") {
      const external = globalThis.molisWorkOpenExternalUrl;
      if (typeof external === "function") void (async () => external(url.href))().catch(error => {
        if (!isAbort(error)) notice(uiText.text("workbench.external.open-failed"));
      });
      else window.open(url.href, "_blank", "noopener,noreferrer");
    } else if (url.protocol === "mailto:") window.open(url.href, "_blank", "noopener,noreferrer");
    return;
  }
  const project = objectLink ? null : otherProjectHome(url, prefix);
  if (project) {
    if (!consumeGesture(message.credential)) return;
    openProjectHome(project, () => notice(uiText.text("workbench.plugin-frame.project-jump-held")));
    return;
  }
  if (!objectLink) {
    const ownPage = ownProjectRouteUrl(url.href, prefix, pageRoutes);
    if (ownPage) {
      if (!consumeGesture(message.credential)) return;
      shellTopWindow(true)!.location.assign(ownPage.pathname + ownPage.search + ownPage.hash);
      return;
    }
    openSettings(url);
    return;
  }
  const slot = embeddedView(root);
  if (slot && !reference) return slot.open({ surface: url.searchParams.get("openPlugin")!, itemId: url.searchParams.get("openItem") ?? "", title: url.searchParams.get("openTitle") ?? "" });
  const link = document.createElement("a"); link.href = url.pathname + url.search; link.hidden = true; root.append(link); link.click(); link.remove();
}

export function claimShellRefresh(storageScope: string, alreadyRefreshed: boolean): boolean {
  if (alreadyRefreshed) return false;
  const key = "molis-shell-refresh:" + storageScope + ":" + location.pathname;
  try {
    const last = Number(sessionStorage.getItem(key) ?? 0), now = Date.now();
    if (!Number.isFinite(last) || now - last < 5000) return false;
    sessionStorage.setItem(key, String(now));
  } catch { return false; }
  return true;
}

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

export function surfaceBridgeConfig(bridge: FrameHost["surfaceBridge"]): FrameConfig["bridge"] {
  if (!bridge) return undefined;
  const globalName = safeBridgeKey(bridge.globalName) ? bridge.globalName : undefined;
  const methods = globalName && bridge.methods ? Object.keys(bridge.methods).filter(safeBridgeKey) : [];
  const events = bridge.events ? [...new Set(bridge.events.filter(safeBridgeKey))] : [];
  return methods.length || events.length ? { globalName, methods, events } : undefined;
}

export function handleSurfaceBridgeMessage(
  message: Extract<FrameUp, { type: "bridge" }>,
  bridge: FrameHost["surfaceBridge"],
  scope: FrameScope,
  port: MessagePort,
): void {
  const { id, method, args } = message;
  if (!bridge?.methods || !isSafePositiveId(id) || !Array.isArray(args) || args.length > 4 || !Object.hasOwn(bridge.methods, method)) return;
  const handler = bridge.methods[method];
  if (typeof handler !== "function") return;
  void Promise.resolve().then(() => handler(...args)).catch(() => null)
    .then(value => { if (scope.alive) port.postMessage({ type: "bridge-result", id, value } satisfies FrameDown); });
}

export function relayFrameEvents(events: readonly string[] | undefined, scope: FrameScope, port: MessagePort, isReady: () => boolean): () => void {
  if (!events?.length) return () => {};
  const queue: Array<{ name: string; detail: unknown }> = [];
  const post = (name: string, detail: unknown) => {
    try { port.postMessage({ type: "bridge-event", name, detail } satisfies FrameDown); } catch { /* ignore uncloneable detail */ }
  };
  const relay = (name: string) => (event: Event) => {
    const detail = (event as CustomEvent).detail ?? null;
    if (!isReady()) { if (queue.length < 64) queue.push({ name, detail }); }
    else if (scope.alive) post(name, detail);
  };
  for (const name of new Set(events)) scope.listen(window, name, relay(name));
  return () => { while (queue.length && scope.alive) { const next = queue.shift()!; post(next.name, next.detail); } };
}

export function sanitizeFrameToastOptions(opt: unknown): boolean | { tone?: "default" | "success" | "warning" | "error"; duration?: "short" | "normal" | "long" | number } | null {
  if (opt === undefined || typeof opt === "boolean") return opt === true;
  const record = plainRecord(opt);
  if (!record) return null;
  const tone = record.tone === "error" || record.tone === "warning" || record.tone === "success" || record.tone === "default" ? record.tone : undefined;
  const duration = typeof record.duration === "number"
    ? (Number.isFinite(record.duration) && record.duration >= 0 ? Math.min(30_000, record.duration) : undefined)
    : (record.duration === "short" || record.duration === "normal" || record.duration === "long" ? record.duration : undefined);
  return { tone, duration };
}

export function ownItemTab(root: HTMLElement, pack: FramePack): FrameConfig["itemTab"] {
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

export function frameUi(host: FrameHost, pack: FramePack, message: Extract<FrameUp, { type: "ui" }>, prefix: string, tabId: string | undefined, root: HTMLElement, claimReload: () => boolean, port: MessagePort, scope: FrameScope, consumeGesture: FrameGestureCheck): void {
  const args = message.args;
  if (!Array.isArray(args) || args.length > 4) return;
  const slot = embeddedView(root);
  if (slot && !["openItem", "recordGone", "showToast", "status"].includes(message.name)) return;
  const text = (value: unknown, limit = 1000): value is string => typeof value === "string" && value.length <= limit;
  const paneId = root.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane;
  if (message.name === "showToast") {
    if (!text(args[0], UI_TOAST_TEXT_LIMIT)) return;
    const normalized = sanitizeFrameToastOptions(args[1]);
    if (normalized === null) return;
    const token = args[1] && typeof args[1] === "object" ? (args[1] as Record<string, unknown>).undo : undefined;
    const undo = typeof token === "string" && /^[0-9]{1,9}$/u.test(token)
      ? () => {
        const gone = () => host.showToast?.(uiText.text("workbench.plugin-frame.undo-gone"), true);
        if (!scope.alive) return gone();
        try { port.postMessage({ type: "toast-undo", token } satisfies FrameDown); } catch { gone(); }
      } : undefined;
    host.showToast?.(args[0], undo ? { ...(typeof normalized === "object" ? normalized : { tone: normalized ? "error" : "default" }), undo } : normalized);
  } else if (message.name === "openPlugin") {
    if ((args[1] === undefined || text(args[1])) && (args[2] === undefined || text(args[2], 100))) {
      focusPaneOf(host, root); openPlugin(host, args[0], prefix, claimReload, consumeGesture, message.credential, args[1], args[2]);
    }
  } else if (message.name === "openItem" || message.name === "openBeside") {
    if (message.name === "openBeside" && args[1] === undefined && !slot && text(args[0], 101) && WORK_SURFACE.test(args[0])) {
      focusPaneOf(host, root); host.openBeside?.(args[0]); return;
    }
    if (!text(args[0], 101) || !WORK_SURFACE.test(args[0]) || !text(args[1]) || !args[1] || (args[2] !== undefined && !text(args[2], UI_ITEM_TITLE_LIMIT)) || (args[3] !== undefined && !text(args[3], 100))) return;
    const view = typeof args[3] === "string" ? args[3] : undefined;
    if (slot) { if (message.itemTabId === undefined) slot.open({ surface: args[0], itemId: args[1], title: args[2] }, view); return; }
    focusPaneOf(host, root);
    if (message.itemTabId !== undefined) {
      if (message.name !== "openItem" || message.itemTabId !== tabId) return;
      host.openItem?.(pack.id, args[1], args[2], view, { from: pack.id });
    } else if (message.name === "openItem") host.openItem?.(args[0], args[1], args[2], view, { from: pack.id });
    else host.openBeside?.(args[0], args[1], args[2]);
  } else if (message.name === "closeItem") {
    // Its own tab and no other: a page closes nothing it is not (S-30).
    const item = ownItemTab(root, pack), { said, show } = (args[1] ?? {}) as { said?: unknown; show?: { itemId?: unknown; title?: unknown } };
    if (args.length > 2 || !item || item.itemId !== args[0] || said !== undefined && !text(said, 4000)) return;
    if (show && !(text(show.itemId) && show.itemId && text(show.title, UI_ITEM_TITLE_LIMIT))) return;
    const { itemId } = item, title = root.ownerDocument.querySelector(`[data-tab-id="${CSS.escape(item.tabId)}"] .tab-item-name`)?.textContent ?? undefined;
    host.closeItem?.(pack.id, itemId, show);
    if (said) host.showToast?.(said, { undo: () => host.openBeside?.(pack.id, itemId, title) });
  } else if (message.name === "recordGone") {
    if (args.length === 1 && text(args[0], 1000) && args[0]) {
      if (slot) { slot.unavailable(args[0]); return; }
      const item = ownItemTab(root, pack);
      if (item && item.itemId !== args[0]) return;
      root.dispatchEvent(new CustomEvent("molis-work:record-gone", { bubbles: true, detail: { plugin: pack.id, itemId: args[0] } }));
    }
  } else if (message.name === "recordSelected") {
    if (scope.visible && args.length === 2 && text(args[0], 1000) && args[0] && text(args[1], 1000)) {
      document.dispatchEvent(new CustomEvent("molis-work:record-selected", { detail: { plugin: pack.id, itemId: args[0], title: args[1], paneId, paneTab: root.dataset.paneTab } }));
    }
  } else if (message.name === "setTitle") {
    if (args.length === 1 && text(args[0], 300) && args[0] && !host.side && !root.closest("[data-surface-host]")) {
      const focusedPane = document.querySelector<HTMLElement>("[data-tab-pane].is-focused");
      if (!paneId || !focusedPane || focusedPane.dataset.tabPane === paneId) document.title = args[0] + " · Molis Work";
    }
  } else if (message.name === "hideDirectory" && !args.length) host.hideDirectory?.();
  else if (message.name === "status" && args.length === 1 && (args[0] === null || text(args[0], 4000))) host.status?.(args[0]);
}

export function bindFrameDocument(frame: HTMLIFrameElement, scope: FrameScope, documentFor: (challenge: string) => string,
  port: MessagePort, config: () => Promise<FrameConfig>, fail: (error: Error) => void, connected: () => void): void {
  let loaded = false;
  const transition = accountTransition();
  const settledConfig = async (): Promise<FrameConfig> => {
    for (;;) {
      while (scope.alive && transition.preparing) await new Promise(resolve => setTimeout(resolve, 50));
      try { const prepared = await config(); scope.assertCurrent(); return prepared; }
      catch (error) { if (!scope.alive || !transition.preparing) throw error; }
    }
  };
  const reject = (error: Error) => { fail(error); scope.dispose(); };
  frame.onload = () => { if (loaded) { reject(new Error("Plugin page navigated")); return; } loaded = true; };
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

export async function openFrameGrant(root: HTMLElement, pack: Pick<FramePack, "plugin_id" | "view_id" | "projection" | "authorization">, scope: FrameScope, route: (path: string) => string,
  mount: UiClientMount | null, leaving: () => Extract<FrameUp, { type: "on-closing" }>["action"]) {
  const projected = pack.projection ? await molisWorkRequest<{ authorization: NonNullable<FramePack["authorization"]>; page: { mode: string; plugin_id: string } & Pick<FramePack, "pageRoutes"> }>(
    pack.projection, { control: true, headers: { accept: "application/json" }, signal: scope.signal }) : null;
  if (pack.projection && (!projected?.authorization?.page_id || !projected.authorization.storage_scope
    || projected.page?.mode !== "code" || projected.page.plugin_id !== pack.plugin_id)) throw new Error("Invalid installed view");
  const grant = pack.authorization ?? projected?.authorization ?? await molisWorkRequest<NonNullable<FramePack["authorization"]>>(route("/api/host/plugin-pages"), { body: { plugin_id: pack.plugin_id, ...(pack.view_id ? { view_id: pack.view_id } : {}), ...(mount ? { mount, ...(root.dataset.pluginProducer ? { producer: root.dataset.pluginProducer } : {}) } : {}) }, scope });
  scope.own(() => {
    if (root.dataset.pluginPage === grant.page_id) delete root.dataset.pluginPage;
    const closing = leaving();
    void molisWorkRequest(route("/api/host/plugin-pages/" + encodeURIComponent(grant.page_id)), { method: "DELETE", body: closing ? { closing } : {}, keepalive: true }).catch(() => {});
  });
  return { grant, page: projected?.page };
}

export function trustedMount(root: HTMLElement, plugin: string) {
  const { pluginContribution, pluginSurface, pluginSlot, pluginOwner } = root.dataset;
  if (!pluginContribution || !pluginSurface || !pluginSlot) return null;
  if (pluginOwner !== plugin) throw new Error("View owner changed");
  return { contribution_id: pluginContribution, surface: pluginSurface, target_slot_id: pluginSlot };
}

export function codePageFiles(page: unknown): { module?: string; style?: string } {
  const value = page && typeof page === "object" ? page as { mode?: unknown; client?: unknown; style?: unknown } : null;
  if (value?.mode !== "code") return {};
  const own = (address: unknown) => {
    if (typeof address !== "string") return undefined;
    const resolved = new URL(address, location.origin);
    if (resolved.origin !== location.origin || resolved.username || resolved.password) throw new Error("Invalid installed view");
    return resolved.href;
  };
  const module = own(value.client), style = own(value.style);
  return { ...(module ? { module } : {}), ...(style ? { style } : {}) };
}

export function createPluginFrame(root: HTMLElement, pack: FramePack, settingsSlot = false): HTMLIFrameElement {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts allow-forms"); frame.setAttribute("referrerpolicy", "no-referrer");
  frame.title = root.dataset.workSurfaceLabel || uiText.text("workbench.immersive-shell.plugin");
  frame.dataset.pluginFrame = settingsSlot ? pack.id + ":settings" : root.dataset.workSurface || pack.id;
  // Under the platform's own row of actions and what of the plugin's waits for the person (`pageReviews`): the page gives way to both.
  const top = `calc(${pack.toolbarActions?.length ? "var(--mw-plugin-toolbar-h,40px)" : "0px"} + var(--mw-review-head,0px))`;
  frame.style.cssText = `position:absolute;top:${top};right:0;bottom:0;left:0;width:100%;height:calc(100% - ${top});border:0;padding:0;background:transparent`;
  return frame;
}
