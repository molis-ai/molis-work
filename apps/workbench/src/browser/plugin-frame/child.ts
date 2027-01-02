import type { ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginRouteBase } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { InvalidateTarget } from "@molis-ai/molis-work-contracts/platform/refresh";
import { PAGE_PRESS_HEADER, UI_HOST_CLIENT_CODES, type UiPluginClientHost, type UiViewSelection } from "@molis-ai/molis-work-contracts/platform/ui";
import type { SearchReferencesResponse } from "@molis-ai/molis-work-contracts/services/search";
import { createFailureToast, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { installAnchoredMenu } from "@molis-ai/molis-work-design-system/browser";
import { createRefreshHandlers } from "@molis-ai/molis-work-plugin-sdk/refresh";
import { renderSettingsOverview, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createUiFailureView, createUiRequest } from "@molis-ai/molis-work-ui-host";
import { mountSettingsForm } from "../settings/editor.js";
import { frameAppearance, frameLanguage } from "./appearance.js";
import { childComposer } from "./composer-child.js";
import { childVoice } from "./voice.js";
import { childNetwork } from "./agent-network.js";
import { childMemory } from "./memory-kept.js";
import { childConnectionNeed, childConnectionSlot } from "./connection-need.js";
import { childLetter } from "./letter.js";
import { childChecksCard } from "./checks-card.js";
import { childSurfaceCard } from "./surface-card.js";
import { childSendCard } from "./send-card.js";
import { pageConfirmBox, pageDialogs } from "./dialogs.js";
import { childFrameAssets, childFrameAssetsConsumer } from "./frame-assets.js";
import { childDrafts, createFrameFetch } from "./frame-io.js";
import { hardenFramePort, installChildInteractionWallet } from "./interaction-credential.js";
import { pageFiles } from "./links.js";
import { childMessages, childPresentation, childReturns } from "./messaging.js";
import { childCopy, childMaterialPaste, childNativeFiles } from "./native-files.js";
import { childContext, childNavigation } from "./navigation.js";
import { childModal } from "./over-frame.js";
import { childPackageInstall } from "./package-install.js";
import { childToolbarActions, surfaceOf } from "./parent-shell.js";
import { childIntake, childNew, childMaterialsPicker, childSkillPicks, childWorkspaces } from "./pickers.js";
import { createSvgIcon, safeBridgeKey } from "./port-rpc.js";
import { childProjectReview } from "./framed-reviews.js";
import { childReviews } from "./review-slots.js";
import { frameBoardFollower, frameRealtime, frameRunFollower, pageEventSource } from "./streams.js";
import { childPlacement } from "./surface-slot-parent.js";
import { answerSketches } from "./sketch.js";
import { childTerminal } from "./terminal.js";
import { childTransfer } from "./transfer.js";
import { createPageDirectory } from "./directory-page.js";
import type { FrameConfig, FrameDown, FrameScope, FrameUp } from "./types.js";
import { childOpenRecords, childView, collapsePage, pageSelection } from "./view.js";

function bindStorage(port: MessagePort, config: FrameConfig): (area: "localStorage" | "sessionStorage", key: string, newValue: string | null) => void {
  const stores = new Map<"localStorage" | "sessionStorage", Map<string, string>>();
  for (const area of ["localStorage", "sessionStorage"] as const) {
    const values = new Map(Object.entries(config.storage[area]));
    stores.set(area, values);
    const write = (key: string, value: string | null) => {
      if (document.body.inert) throw new Error("Account is switching");
      if (value === null) values.delete(key); else values.set(key, value);
      port.postMessage({ type: "storage", area, key, value } satisfies FrameUp);
    };
    const store: Storage = { get length() { return values.size; }, key: index => [...values.keys()][index] ?? null,
      getItem: key => values.get(String(key)) ?? null, setItem: (key, value) => write(String(key), String(value)),
      removeItem: key => write(String(key), null), clear: () => { for (const key of values.keys()) write(key, null); } };
    Object.defineProperty(globalThis, area, { value: store });
  }
  return (area, key, newValue) => {
    const values = stores.get(area);
    if (!values) return;
    const oldValue = values.get(key) ?? null;
    if (newValue === null) values.delete(key); else values.set(key, newValue);
    // Both areas, as a browser tells the other frames of one tab: a plugin's two pages side by side share this window's storage too.
    window.dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue }));
  };
}

export function installFrameFailures(copy: (text: string) => Promise<void>) {
  const view = createUiFailureView({
    createElement: tag => document.createElement(tag), readText: uiText.text, copy,
    setTimeout: (callback, ms) => setTimeout(callback, ms), clearTimeout: id => clearTimeout(id as ReturnType<typeof setTimeout>),
  });
  view.install(document);
  return view;
}

function bindDocumentClicks(origin: string, scope: FrameScope, takeCredential: () => string | undefined, send: (message: FrameUp) => void): void {
  document.addEventListener("click", event => {
    const target = event.target instanceof Element ? event.target : null;
    if (event.isTrusted && scope.visible && target?.closest("[data-automation-open]")) {
      send({ type: "automation-suggestions" }); return;
    }
    const link = target?.closest<HTMLAnchorElement>("a[href]");
    if (!link || event.defaultPrevented || event.button !== 0) return;
    const href = link.getAttribute("href"); if (!href || href.startsWith("#")) return;
    event.preventDefault();
    let parsed: URL;
    try { parsed = new URL(href, origin); } catch { return; }
    const download = link.hasAttribute("download");
    if ((download || parsed.origin !== origin) && !event.isTrusted) return;
    const credential = event.isTrusted ? takeCredential() : undefined;
    send({ type: "link", url: parsed.href, download, ...(credential !== undefined ? { credential } : {}) });
  });
}

function startStaticChild(port: MessagePort, config: FrameConfig, settingsSlot: boolean, send: (message: FrameUp) => void): void {
  const ownRoots = config.mount ? [...document.querySelectorAll<HTMLElement>("[data-ui-client-root]")] : [];
  const root = ownRoots[0] ?? document.querySelector<HTMLElement>("[data-work-surface]") ?? document.body;
  if (settingsSlot && config.initial?.settings) {
    root.classList.add("settings-document");
    root.innerHTML = renderSettingsOverview(config.initial.settings);
  }
  root.hidden = false;
  const ui = globalThis.molisFrameUi(), scope = ui.mountPluginClient(document.body);
  if (!scope) throw new Error("Cannot mount plugin document");
  const credentials = installChildInteractionWallet(port, scope, { claimSecret: config.interactionClaimSecret });
  childNavigation(port, scope, config, () => null);
  if (settingsSlot && config.settingsForm) {
    childDrafts(port, scope);
    const view = installFrameFailures(childCopy(port, scope, credentials.take));
    mountSettingsForm(root, config.settingsForm, port, scope, credentials.take, view.show);
  }
  const updateAppearance = frameAppearance(config.origin, config.appearance, scope);
  answerSketches(scope);
  port.addEventListener("message", (event: MessageEvent<FrameDown>) => {
    const message = event.data;
    if (message.type === "state") {
      document.body.hidden = !message.visible;
      Object.assign(document.documentElement.dataset, message.theme);
      if (!message.visible) updateAppearance(undefined);
    } else if (message.type === "environment") updateAppearance({ snapshot: message.snapshot, stylesheet: message.skin_href });
    else if (message.type === "dispose") scope.dispose();
  });
  bindDocumentClicks(config.origin, scope, credentials.take, send);
  send({ type: "ready" });
}

function installSurfaceBridge(bridge: FrameConfig["bridge"], scope: FrameScope, send: (message: FrameUp) => void) {
  const calls = new Map<number, (value: unknown) => void>();
  const globalName = bridge?.globalName, methods = bridge?.methods?.filter(safeBridgeKey);
  if (!safeBridgeKey(globalName) || !methods?.length) return calls;
  let seq = 0;
  const api: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
  for (const method of methods) api[method] = (...args) => new Promise(resolve => { const id = ++seq; calls.set(id, resolve); send({ type: "bridge", id, method, args }); });
  const globals = globalThis as Record<string, unknown>;
  globals[globalName] = api;
  scope.own(() => { for (const resolve of calls.values()) resolve(null); calls.clear(); if (globals[globalName] === api) globals[globalName] = undefined; });
  return calls;
}

function bindChildReadingsAndFocus(scope: FrameScope, side: boolean, send: (message: FrameUp) => void) {
  const readings = new Map<number, () => void>();
  let readingSeq = 0, lastEditor: HTMLElement | null = null, blurs = 0, waiting: (() => void) | null = null;
  scope.listen(document, "molis:side-open", event => {
    event.preventDefault();
    const detail = (event as CustomEvent<Record<string, unknown>>).detail;
    const target = detail?.target as { preview?: { origin?: { signal?: unknown; back?: unknown } } & Record<string, unknown> } | undefined;
    const origin = target?.preview?.origin;
    if (!origin) { send({ type: "page-message", message: { ...detail, type: "molis:side-open" } }); return; }
    const { signal, back } = origin, { origin: _kept, ...preview } = target.preview!;
    if (!(signal instanceof AbortSignal) || typeof back !== "function" || signal.aborted) return;
    const reading = ++readingSeq; readings.set(reading, () => back());
    signal.addEventListener("abort", () => { if (readings.delete(reading)) send({ type: "side-reading-end", reading }); }, { once: true });
    send({ type: "page-message", message: { ...detail, target: { ...target, preview: { ...preview, reading } }, type: "molis:side-open" } });
  });
  // Returning to a tab can focus the document before its root is shown, or the
  // other way round. Consume the handoff once both are true. A later click wins.
  let resuming = false;
  const cancelResume = () => { resuming = false; };
  const resume = () => {
    if (!resuming || !scope.visible || !document.hasFocus()) return;
    resuming = false;
    if (document.activeElement !== document.body) return;
    // Chromium can retain the exact caret but give focus to BODY. Use the live
    // selection in this document, without copying offsets between editors.
    const selection = getSelection(), at = selection?.anchorNode;
    const editable = at instanceof Element ? at : at?.parentElement;
    const writing = editable?.closest<HTMLElement>("[contenteditable]");
    const editor = lastEditor?.isConnected && lastEditor.checkVisibility() ? lastEditor : writing?.isContentEditable ? writing : null;
    if (!editor) return;
    const offset = selection?.isCollapsed && at instanceof Text && editor.contains(at) ? selection.anchorOffset : null;
    editor.focus({ preventScroll: true });
    if (offset !== null && at instanceof Text && document.activeElement === editor && editor.contains(at) && offset <= at.length)
      selection?.collapse(at, offset);
  };
  if (!side) {
    scope.listen(document, "focusin", event => {
      const node = event.target;
      if (node === document.body) return;
      lastEditor = node instanceof HTMLElement && (node.isContentEditable || node.matches("textarea,input")) ? node : null;
    });
    scope.listen(document, "pointerdown", cancelResume);
    scope.whenVisible(() => { if (resuming) scope.frame(resume); return cancelResume; });
  }
  scope.listen(window, "blur", () => { blurs++; cancelResume(); });
  const deliver = () => { const run = waiting; waiting = null; run?.(); };
  scope.listen(window, "focus", () => { if (document.hasFocus()) { deliver(); if (resuming) scope.frame(resume); } });
  scope.own(() => { waiting = null; });
  return {
    readings, deliver, cancelResume,
    getBlurs: () => blurs,
    resumeEditor() { resuming = true; scope.frame(resume); },
    clearLastEditor: () => { lastEditor = null; cancelResume(); },
    deferSelection: (fn: () => void) => { waiting = fn; },
    hasWaiting: () => Boolean(waiting),
  };
}

function bindChildMessages(ctx: {
  port: MessagePort; scope: FrameScope; root: HTMLElement; config: FrameConfig;
  refresh: ReturnType<typeof createRefreshHandlers>; updateAppearance: ReturnType<typeof frameAppearance>;
  focus: ReturnType<typeof bindChildReadingsAndFocus>; select: ReturnType<typeof pageSelection>; showPage(): void;
  records: ReturnType<typeof childOpenRecords>; toolbarActions: ReturnType<typeof childToolbarActions>;
  bridgeCalls: Map<number, (value: unknown) => void>; bridgeEvents: ReadonlySet<string>; undos: Map<string, () => void>;
  syncStorage: ReturnType<typeof bindStorage>;
  setItemTab: (tab: FrameConfig["itemTab"]) => void; getItemTab: () => FrameConfig["itemTab"];
  setPlaceKey: (key: string) => void; getPlaceKey: () => string;
  onOwnUrl: (pathname: string, hash: string) => void;
}): void {
  const { port, scope, root, config, focus, refresh, updateAppearance } = ctx;
  const page = document.documentElement;
  let fromRight = false, waiting: Extract<FrameDown, { type: "page-column" }> | undefined;
  // A centre counted from the left is right only at the width it was measured for, and that width can arrive after it.
  // Until then the centre counted from the right edge holds at both widths.
  const placeColumn = () => {
    if (!waiting || (fromRight && waiting.center !== null && Math.abs(innerWidth - waiting.frame) >= 1)) return;
    const { center, width, gap, side } = waiting;
    page.toggleAttribute("data-page-side", !!side);
    waiting = undefined; fromRight = false;
    page.style.setProperty("--mw-page-center", center === null ? null : center + "px");
    page.style.setProperty("--mw-page-width", center === null ? null : width + "px");
    page.style.setProperty("--mw-page-gap", center === null ? null : gap + "px");
    page.toggleAttribute("data-page-column", true);
  };
  scope.listen(window, "resize", placeColumn);
  port.addEventListener("message", (event: MessageEvent<FrameDown>) => {
    const message = event.data;
    if (message.type === "page-column-edge") {
      // Both the old and new viewport share this right edge. CSS tracks the resize in the same paint.
      waiting = undefined; fromRight = true;
      page.style.setProperty("--mw-page-center", `calc(100vw - ${message.end}px)`);
      port.postMessage({ type: "page-column-ready", id: message.id } satisfies FrameUp);
      return;
    }
    if (message.type === "page-column") { waiting = message; placeColumn(); return; }
    if (focus.hasWaiting() && !(message.type === "focus" || message.type === "environment" || message.type.startsWith("interaction-credential") || (message.type === "state" && message.visible))) focus.deliver();
    if (message.type === "refresh") refresh.receive({ trigger: message.trigger, ...(message.target ? { target: message.target } : {}) });
    else if (message.type === "refresh-revoke") refresh.revoke();
    else if (message.type === "state") {
      document.documentElement.toggleAttribute("data-directory-beside", message.directoryBeside);
      const prior = document.documentElement.dataset.resolvedTerminalTheme;
      document.body.hidden = !message.visible; refresh.setVisible(message.visible); Object.assign(document.documentElement.dataset, message.theme);
      if (prior !== document.documentElement.dataset.resolvedTerminalTheme) dispatchEvent(new CustomEvent("molis-work:terminal-theme-change"));
      if (!message.visible) updateAppearance(undefined);
    } else if (message.type === "environment") updateAppearance({ snapshot: message.snapshot, stylesheet: message.skin_href });
    else if (message.type === "focus-left") focus.cancelResume();
    else if (message.type === "focus") {
      if (!config.side) return focus.resumeEditor();
      const asked = focus.getBlurs();
      scope.frame(() => {
        if (scope.visible && focus.getBlurs() === asked) dispatchEvent(new Event("focus"));
      });
    } else if (message.type === "select") {
      const give = () => {
        if (ctx.getPlaceKey() !== message.placeKey) focus.clearLastEditor();
        ctx.setItemTab(message.itemTab); ctx.setPlaceKey(message.placeKey);
        void ctx.select(message.detail, undefined, message.itemTab ? config.recordRow : undefined);
      };
      if (message.focus && !document.hasFocus()) focus.deferSelection(give); else give();
    } else if (message.type === "open-record") {
      ctx.showPage();
      ctx.records.receive(message);
    }
    else if (message.type === "open-record-cancel") ctx.records.cancel(message);
    else if (message.type === "locate-text") ctx.records.locate(message);
    else if (message.type === "collapse") collapsePage(root);
    else if (message.type === "model-ready") document.dispatchEvent(new CustomEvent("molis-work:model-ready"));
    else if (message.type === "bridge-event") {
      if (ctx.bridgeEvents.has(message.name)) {
        const init = message.detail !== null && message.detail !== undefined ? { detail: message.detail } : undefined;
        window.dispatchEvent(new CustomEvent(message.name, init));
      }
    } else if (message.type === "bridge-result") {
      const done = ctx.bridgeCalls.get(message.id); if (done) { ctx.bridgeCalls.delete(message.id); done(message.value); }
    } else if (message.type === "own-url-changed") ctx.onOwnUrl(message.pathname, message.hash);
    else if (message.type === "side-reading-back") { const back = focus.readings.get(message.reading); focus.readings.delete(message.reading); back?.(); }
    else if (message.type === "toast-undo") { const undo = ctx.undos.get(message.token); ctx.undos.delete(message.token); undo?.(); }
    else if (message.type === "storage-sync") ctx.syncStorage(message.area, message.key, message.newValue);
    else if (message.type === "frame-refused") {
      if (message.of === "storage") ctx.syncStorage(message.area, message.key, message.current);
      console.error(`${message.code}: ${message.message}`);
    } else if (message.type === "toolbar-action") ctx.toolbarActions.receive(message);
    else if (message.type === "dispose") scope.dispose();
  });
}

function createChildHost(ctx: {
  port: MessagePort; config: FrameConfig; root: HTMLElement; scope: FrameScope; ui: ReturnType<typeof globalThis.molisFrameUi>;
  call: ReturnType<typeof createUiRequest>; fetchThroughPort: typeof fetch; route: (path: string) => string;
  takeCredential: () => string | undefined; copyText: (text: string) => Promise<void>;
  terminal: ReturnType<typeof childTerminal>; refresh: ReturnType<typeof createRefreshHandlers>;
  records: ReturnType<typeof childOpenRecords>; toolbarActions: ReturnType<typeof childToolbarActions>;
  frameAssetsConsumer: ReturnType<typeof childFrameAssetsConsumer>; projectReview: ReturnType<typeof childProjectReview>;
  getPlaceKey: () => string; getOwnUrl: () => { pathname: string; hash: string };
  setOwnUrl: (pathname: string, hash: string) => void;
  ownUrlListeners: Set<(change: { readonly pathname: string; readonly hash: string }) => void>;
  intent: (name: Extract<FrameUp, { type: "ui" }>["name"], args: unknown[]) => void;
  toastArgument: (arg: unknown) => unknown; send: (message: FrameUp) => void;
}) {
  const { port, config, root, scope, ui, call, fetchThroughPort, route, takeCredential, copyText, terminal, refresh, records, toolbarActions, intent, send } = ctx;
  return {
    root, scope, onRefresh: refresh.onRefresh, onOpenRecord: records.onOpenRecord, onToolbarAction: toolbarActions.onToolbarAction,
    invalidate: (target?: InvalidateTarget) => send({ type: "invalidate", target }), mountPluginClient: ui.mountPluginClient, side: config.side,
    ...(config.realtime ? { realtime: frameRealtime(route("/api/host/plugin-realtime"), fetchThroughPort, scope.signal) } : {}),
    runs: frameRunFollower(route("/api/host/plugin-run-stream"), fetchThroughPort, scope.signal),
    boards: frameBoardFollower(route("/api/host/plugin-board-stream"), fetchThroughPort, scope.signal),
    get placeKey() { return ctx.getPlaceKey(); },
    mount: config.mount, search: config.search, connectionSlot: childConnectionSlot(port, scope), connectionNeed: childConnectionNeed(port, scope), letter: childLetter(port, scope), ...childSendCard(port, scope), checksCard: childChecksCard(port, scope), surfaceCard: childSurfaceCard(port, scope), packageInstall: childPackageInstall(port, scope),
    openView: (selection: UiViewSelection) => send({ type: "view-open", selection }),
    ...pageDialogs(scope, uiText.text), pickMaterialText: childMaterialPaste(port, scope), confirmBox: pageConfirmBox(scope),
    drafts: childDrafts(port, scope, config.teamDrafts, config.realtime),
    reviews: childReviews(port, scope), network: childNetwork(port, scope), memory: childMemory(port, scope), view: childView(port, scope, config.task, config.initial, takeCredential), workspaces: childWorkspaces(port, scope, takeCredential),
    returns: childReturns(port, scope), ...pageFiles(port, scope, globalThis.molisWorkRequest, copyText, takeCredential),
    ...(config.nativeFiles ? { nativeFiles: childNativeFiles(port, scope, takeCredential) } : {}),
    terminal, messages: childMessages(port), transfer: childTransfer(port, scope),
    invokeAction: <Output = unknown>(reference: ActionReference, input: unknown, options?: { readonly readOnly?: boolean; readonly pressed?: boolean }) => call<Output>(route("/api/host/plugin-page-actions"), {
      body: { reference, input }, scope, ...(options?.pressed ? { headers: { [PAGE_PRESS_HEADER]: "1" } } : {}), readOnly: options?.readOnly ?? ((!reference.provider_id || reference.provider_id === config.pluginId) && config.readActions?.includes(reference.capability_id)),
    }),
    actionAvailability: (reference: ActionReference) => call<import("@molis-ai/molis-work-contracts/platform/actions").ActionAvailability>(route("/api/host/plugin-page-actions"), { body: { mode: "availability", reference }, readOnly: true, scope }),
    surfaceFor: (kind: string) => surfaceOf(kind, config), subjectKinds: () => Object.keys(config.subjectSurfaces),
    pluginTitle: (surface: string) => config.pluginTitles?.[surface], pluginId: config.pluginId, pluginRoute: (path: string) => route(pluginRouteBase(config.pluginId) + path),
    projectId: () => config.projectId, projectTitle: () => config.projectTitle, route, headers: call.headers,
    readRefusal: (status: number, code: unknown) => status === 403 && String(code).startsWith("actions.") ? uiText.text(code === "actions.plugin_disabled" ? "common.child.project-has-turned-plugin-off-so-can-t" : "common.child.don-t-have-permission-read-so-can-t") : "",
    api: (path: string, method: "GET" | "POST", body: unknown, fallback = uiText.text("common.child.source-operation-failed")) => call(route(path), { method, body, fallback }),
    openItem: (...args: unknown[]) => intent("openItem", args), openBeside: (...args: unknown[]) => intent("openBeside", args), openPlugin: (...args: unknown[]) => intent("openPlugin", args),
    recordGone: (itemId: string) => intent("recordGone", [itemId]), closeItem: (...args: unknown[]) => intent("closeItem", args),
    recordSelected: (itemId: string, title: string) => intent("recordSelected", [itemId, title]), setTitle: (title: string) => intent("setTitle", [title]),
    navigateOwn: (path: string, options?: { readonly replace?: boolean }) => send({ type: "navigate-own", path, ...(options?.replace ? { replace: true } : {}) }),
    replaceOwnUrl: (path: string, options?: { readonly push?: boolean }) => {
      try {
        const parsed = new URL(path, config.origin), prefix = config.routePrefix;
        ctx.setOwnUrl(prefix && parsed.pathname.startsWith(prefix) ? (parsed.pathname.slice(prefix.length) || "/") : parsed.pathname, parsed.hash);
      } catch { /* keep last known own path */ }
      send({ type: "replace-own-url", path, ...(options?.push ? { push: true } : {}) });
    },
    ownPathname: () => ctx.getOwnUrl().pathname, ownHash: () => ctx.getOwnUrl().hash,
    onOwnUrlChange: (handler: (change: { readonly pathname: string; readonly hash: string }) => void) => { ctx.ownUrlListeners.add(handler); return () => { ctx.ownUrlListeners.delete(handler); }; },
    frameAssets: ctx.frameAssetsConsumer, projectReview: ctx.projectReview,
    hideDirectory: () => intent("hideDirectory", []), showToast: (...args: unknown[]) => intent("showToast", args.map(ctx.toastArgument)),
    page: () => config.page, status: (status: unknown) => intent("status", [status]),
    interaction: (element: HTMLElement, options: { onSubmit?: () => void }) => ui.interaction(element, {
      references: (source, query) => call<SearchReferencesResponse>(route("/api/host/plugin-page-actions"), {
        body: { reference: { capability_id: "search.references" }, input: { kinds: source.split(","), query } }, readOnly: true, scope,
      }).then(found => ({ items: found.candidates.map(item => ({ value: item.kind + " " + item.id, label: item.label, meta: item.plugin_title })) })),
      ...options,
    }), receipts: ui.receipts,
  };
}

/** The opaque child receives public presentation data and one capability port, never owner credentials. */
export async function startChild(port: MessagePort, config: FrameConfig): Promise<void> {
  hardenFramePort(port);
  let credentials: ReturnType<typeof installChildInteractionWallet> | undefined;
  const send = (message: FrameUp) => port.postMessage(message), fetchThroughPort = createFrameFetch(port, config.origin, () => credentials?.take());
  window.molisAnnounce = (text, options) => { if (text) send({ type: "announce", text: String(text), ...(options?.urgent ? { urgent: true } : {}) }); };
  const settingsSlot = config.mount?.target_slot_id === "workbench.settings";
  if (config.text.owner !== config.pluginId) throw new Error("View text owner does not match");
  frameLanguage(config.text);
  if (config.static) { startStaticChild(port, config, settingsSlot, send); return; }
  globalThis.fetch = fetchThroughPort;
  const syncStorage = bindStorage(port, config);
  const call = createUiRequest({ fetch: fetchThroughPort, origin: config.origin, token: () => "", newKey: () => crypto.randomUUID(), readText: uiText.text }, UI_HOST_CLIENT_CODES);
  const view = installFrameFailures(text => copyText(text));
  globalThis.molisWorkRequest = Object.assign(call, {
    text: view.text, show: view.show,
    toast: ((target, error, fallback, options) => {
      if (isAbort(error)) return;
      view.toast(target, error, fallback, options);
      if (target instanceof Element) target.setAttribute("data-mw-state", "failed");
    }) as typeof view.toast,
  });
  globalThis.molisWorkControlHeaders = call.headers;
  const ownRoots = config.mount ? [...document.querySelectorAll<HTMLElement>("[data-ui-client-root]")] : [];
  if (config.mount && ownRoots.length !== 1) throw new Error("View unavailable");
  const root = ownRoots[0] ?? document.querySelector<HTMLElement>("[data-work-surface]") ?? document.body;
  root.hidden = false;
  Object.assign(document.body.dataset, { projectId: config.projectId, pluginId: config.pluginId, routePrefix: config.routePrefix, sideHelpAvailable: config.sideHelp ? "1" : "0" });
  const route = (path: string) => config.routePrefix + path;
  const ui = globalThis.molisFrameUi(), scope = ui.mountPluginClient(document.body);
  if (!scope) throw new Error("Cannot mount plugin document");
  const wallet = credentials = installChildInteractionWallet(port, scope, { claimSecret: config.interactionClaimSecret });
  const bridgeCalls = installSurfaceBridge(config.bridge, scope, send);
  const bridgeEvents = new Set(config.bridge?.events ?? []);
  const updateAppearance = frameAppearance(config.origin, config.appearance, scope);
  answerSketches(scope);
  childComposer(port, scope, config.bar, wallet.take); childVoice(port, scope, wallet.take);
  childIntake(port, scope, wallet.take); childNew(port, scope, wallet.take); childMaterialsPicker(port, scope, wallet.take); childSkillPicks(port, scope, wallet.take);
  childContext(port, scope, root, wallet.take, config.recordRow ?? config.searchRow, config.origin); ui.surfaceFocus({ surfaceOnly: true });
  globalThis.EventSource = pageEventSource(scope, config.origin);
  const copyText = childCopy(port, scope, wallet.take);
  Object.defineProperty(navigator, "clipboard", { value: { writeText: copyText } });
  Object.assign(globalThis, { molisWorkOpenExternalUrl: async (url: string) => {
    let parsed: URL; try { parsed = new URL(url, config.origin); } catch { return; }
    const credential = parsed.origin !== config.origin ? wallet.take() : undefined;
    send({ type: "link", url: parsed.href, download: false, ...(credential !== undefined ? { credential } : {}) });
  } });
  const terminal = globalThis.molisPageTerminal = childTerminal(port, scope, config.origin);
  const select = pageSelection(root, scope, config.searchRow);
  let itemTab = config.itemTab, placeKey = config.placeKey, ownPathname = config.ownPathname ?? "", ownHash = config.ownHash ?? "";
  const undos = new Map<string, () => void>(); let undoSeq = 0;
  const toastArgument = (arg: unknown): unknown => {
    if (!arg || typeof arg !== "object") return arg;
    const fields = Object.entries(arg).filter(([key, value]) => key !== "undo" && typeof value !== "function");
    const undo = (arg as { undo?: unknown }).undo;
    if (typeof undo !== "function") return Object.fromEntries(fields);
    const token = String(++undoSeq); undos.set(token, () => undo());
    if (undos.size > 20) { const oldest = undos.keys().next().value; if (oldest !== undefined) undos.delete(oldest); }
    return Object.fromEntries([...fields, ["undo", token]]);
  };
  // Outside the plugin's own root, which it may draw again.
  const refreshFailure = createFailureToast(document.body, scope);
  const refresh = createRefreshHandlers(scope.signal, active => send({ type: "refresh-subscribe", active }), error => refreshFailure(error, undefined, { retry: () => refresh.receive({ trigger: "manual" }) }));
  refresh.setVisible(scope.visible);
  const records = childOpenRecords(port, scope, select, root), toolbarActions = childToolbarActions(scope);
  const frameAssetsConsumer = childFrameAssetsConsumer(port, scope), projectReview = childProjectReview(port, scope, wallet.take);
  const ownUrlListeners = new Set<(change: { readonly pathname: string; readonly hash: string }) => void>();
  scope.own(() => { ownUrlListeners.clear(); });
  const host = createChildHost({
    port, config, root, scope, ui, call, fetchThroughPort, route, takeCredential: wallet.take, copyText, terminal, refresh, records,
    toolbarActions, frameAssetsConsumer, getPlaceKey: () => placeKey,
    projectReview: {
      request: (...args) => call.trackWrite(projectReview.request(...args)),
      decide: (...args) => call.trackWrite(projectReview.decide(...args)),
    },
    getOwnUrl: () => ({ pathname: ownPathname, hash: ownHash }), setOwnUrl: (p, h) => { ownPathname = p; ownHash = h; }, ownUrlListeners,
    intent: (name, args) => { const credential = name === "openPlugin" ? wallet.take() : undefined; send({ type: "ui", name, args, ...(credential !== undefined ? { credential } : {}) }); },
    toastArgument, send,
  });
  const directory = createPageDirectory(host, scope, itemId => select({ itemId, intent: "open" }, undefined, config.recordRow));
  const focus = bindChildReadingsAndFocus(scope, config.side, send);
  bindChildMessages({
    port, scope, root, config, refresh, updateAppearance, focus, select, showPage: directory.showPage, records, toolbarActions, bridgeCalls, bridgeEvents, undos, syncStorage,
    setItemTab: tab => { itemTab = tab; }, getItemTab: () => itemTab, setPlaceKey: key => { placeKey = key; }, getPlaceKey: () => placeKey,
    onOwnUrl: (p, h) => { ownPathname = p; ownHash = h; for (const listener of [...ownUrlListeners]) listener({ pathname: ownPathname, hash: ownHash }); },
  });
  const context = () => send({ type: "context", value: root.hidden ? null : root.getAttribute("data-assistant-context"),
    expanded: root.hidden ? "false" : root.getAttribute("data-expanded") });
  scope.observe(new MutationObserver(context), root, { attributes: true, attributeFilter: ["data-assistant-context", "data-expanded", "hidden"] });
  bindDocumentClicks(config.origin, scope, wallet.take, send);
  if (!config.module) await new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = new URL("/assets/molis-work-plugins/" + encodeURIComponent(config.bundle) + ".js", config.origin).href;
    script.onload = () => resolve(); script.onerror = () => reject(new Error(uiText.text("common.child.view-code-not-fetched")));
    document.head.append(script);
  });
  const factory = config.module ? await moduleFactory(config.module) : globalThis.molisWorkbenchPluginFactories?.[config.bundle];
  if (typeof factory !== "function") throw new Error(uiText.text("common.child.view-entry-missing"));
  childPresentation(port, scope, wallet.take); childModal(port, scope);
  const client = Object.assign(host, { bindDirectoryPage: directory.bind });
  await factory(client satisfies UiPluginClientHost<HTMLElement, HTMLDialogElement, HTMLImageElement | HTMLIFrameElement>);
  scope.assertCurrent();
  childPlacement(port, scope, path => config.routePrefix + path, wallet.take);
  childFrameAssets(port, scope, root);
  childNavigation(port, scope, config, () => itemTab);
  installAnchoredMenu();
  mountDeclaredHelp(config.side || settingsSlot, root, scope);
  context(); send({ type: "ready" });
}

async function moduleFactory(url: string): Promise<unknown> {
  try { return ((await import(url)) as { default?: unknown }).default; }
  catch (error) { throw new Error(uiText.text("common.child.view-code-not-fetched"), { cause: error }); }
}

function mountDeclaredHelp(side: boolean, root: HTMLElement, scope: FrameScope): void {
  if (side || !document.querySelector("script[data-mw-help-declaration]")) return;
  let floatingBtn: HTMLButtonElement | null = null, mutating = false, scheduled = false;
  const avoidOverlap = () => {
    if (!floatingBtn || !floatingBtn.isConnected) return;
    floatingBtn.classList.remove("mw-help-auto-trigger--top");
    const rect = floatingBtn.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const points: Array<[number, number]> = [[rect.left + rect.width / 2, rect.top + rect.height / 2], [rect.left + 4, rect.top + rect.height / 2], [rect.right - 4, rect.top + rect.height / 2]];
    const blocked = points.some(([x, y]) => document.elementsFromPoint(x, y).some(el => el !== floatingBtn && !floatingBtn?.contains(el) && Boolean(el.closest('button, a, input, select, summary, [role="button"]'))));
    if (blocked) floatingBtn.classList.add("mw-help-auto-trigger--top");
  };
  const makeButton = (): HTMLButtonElement => {
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "mw-btn mw-btn--ghost";
    Object.assign(btn.dataset, { slot: "button", mwHelpTrigger: "true", mwHelpAuto: "true", helpTopic: "page" });
    btn.setAttribute("aria-expanded", "false"); btn.setAttribute("aria-controls", "mw-help-region");
    const label = document.createElement("span"); label.dataset.slot = "button-label"; label.textContent = uiText.text("common.help.title");
    btn.title = label.textContent;
    btn.setAttribute("aria-label", label.textContent);
    btn.append(createSvgIcon("question"), label);
    return btn;
  };
  const ensure = () => {
    if (mutating) return;
    mutating = true;
    try {
      if (document.querySelector('[data-mw-help-trigger]:not([data-mw-help-auto="true"])')) {
        document.querySelectorAll('.mw-help-auto-host, [data-mw-help-auto="true"]').forEach(node => node.remove());
        floatingBtn = null; return;
      }
      const slot = root.querySelector<HTMLElement>("[data-help-slot], .pc-app-actions, .mw-frame__actions");
      const existing = document.querySelector<HTMLButtonElement>('[data-mw-help-auto="true"]');
      if (slot) {
        if (existing && existing.parentElement === slot) return;
        document.querySelectorAll(".mw-help-auto-host").forEach(node => node.remove()); floatingBtn = null;
        const btn = existing ?? makeButton(); btn.classList.remove("mw-help-auto-trigger", "mw-help-auto-trigger--top"); slot.append(btn);
        return;
      }
      if (existing?.isConnected) return;
      const btn = makeButton(); btn.classList.add("mw-help-auto-trigger");
      const host = document.createElement("div"); host.className = "mw-help-auto-host"; host.append(btn); document.body.append(host);
      floatingBtn = btn; requestAnimationFrame(avoidOverlap);
    } finally { mutating = false; }
  };
  const scheduleEnsure = () => { if (mutating || scheduled) return; scheduled = true; queueMicrotask(() => { scheduled = false; ensure(); }); };
  ensure();
  scope.observe(new MutationObserver(scheduleEnsure), root, { childList: true, subtree: true });
  scope.listen(window, "resize", avoidOverlap);
}
