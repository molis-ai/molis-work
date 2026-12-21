import { createFailureToast, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { createRefreshHandlers } from "@molis-ai/molis-work-plugin-sdk/refresh";
import type { InvalidateTarget } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pluginRouteBase } from "@molis-ai/molis-work-contracts/platform/plugin";
import { mountSettingsForm } from "../settings/editor.js";
import { renderSettingsOverview, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { childFrameAssets, childFrameAssetsConsumer } from "./frame-assets.js";
import { childProjectReview } from "./project-review.js";
import { childPlacement } from "./placement.js";
import { childReviews } from "./review-slots.js";
import { childConnectionNeed } from "./connection-need.js";
import { childPackageInstall } from "./package-install.js";
import { childReturns } from "./returns.js";
import { createUiFailureView, createUiRequest } from "@molis-ai/molis-work-ui-host";
import type { SearchReferencesResponse } from "@molis-ai/molis-work-contracts/services/search";
import type { UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { childMessages } from "./messages.js";
import { childConnectionSlot } from "./connection-slot.js";
import { pageFiles } from "./files.js";
import { childTerminal } from "./terminal.js";
import { pageConfirmBox } from "./confirm-box.js";
import { pageDialogs } from "./dialogs.js";
import { childView, collapsePage, pageSelection } from "./view.js";
import { frameRealtime } from './realtime.js';
import { frameRunFollower } from './run-stream.js';
import { frameBoardFollower } from './board-stream.js';
import { childDrafts } from "./drafts.js";
import { childNavigation } from "./navigation.js";
import { childIntake } from "./intake.js";
import { childWorkspaces } from "./workspaces.js";
import { childModal } from "./modal.js";
import { childPresentation } from "./presentation.js";
import { childCopy, childMaterialPaste } from "./clipboard.js";
import { childNativeFiles } from "./native-files.js";
import { pageEventSource } from "./events.js";
import { createFrameFetch } from "./fetch.js";
import { childContext } from "./context-child.js";
import { childMaterialsPicker } from "./materials-picker.js";
import { childSkillPicks } from "./skill-picks.js";
import { frameAppearance } from "./appearance.js";
import { frameLanguage } from "./language-child.js";
import type { FrameStageWords } from "./language.js";
import type { FrameConfig, FrameDown, FrameScope, FrameUp } from "./types.js";
import { childComposer } from "./composer-child.js";
import { childOpenRecords } from "./open-record.js";
import { childToolbarActions } from "./toolbar-actions.js";
import { childTransfer } from "./transfer-child.js";
import { hardenFramePort, installChildInteractionWallet } from "./interaction-credential.js";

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
    if (area === "localStorage") window.dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue }));
  };
}

function installFrameFailures(copy: (text: string) => Promise<void>) {
  const view = createUiFailureView({
    createElement: tag => document.createElement(tag), readText: uiText.text, copy,
    setTimeout: (callback, ms) => setTimeout(callback, ms), clearTimeout: id => clearTimeout(id as ReturnType<typeof setTimeout>),
  });
  view.install(document);
  return view;
}

/** The opaque child receives public presentation data and one capability port, never owner credentials. */
export async function startChild(port: MessagePort, config: FrameConfig): Promise<void> {
  hardenFramePort(port);
  const send = (message: FrameUp) => port.postMessage(message), fetchThroughPort = createFrameFetch(port, config.origin);
  // The frame keeps no read-out region of its own: what it has to say is said by the host page's one announcer. Set before the shared
  // page scripts run, so they find it and make no regions here.
  window.molisAnnounce = (text, options) => { if (text) send({ type: "announce", text: String(text), ...(options?.urgent ? { urgent: true } : {}) }); };
  const settingsSlot = config.mount?.target_slot_id === "workbench.settings";
  if (config.text.owner !== config.pluginId) throw new Error("View text owner does not match");
  frameLanguage(config.text);
  if (config.static) {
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
    port.addEventListener("message", (event: MessageEvent<FrameDown>) => {
      const message = event.data;
      if (message.type === "state") {
        document.body.hidden = !message.visible;
        Object.assign(document.documentElement.dataset, message.theme);
        if (!message.visible) updateAppearance(undefined);
      } else if (message.type === "environment") updateAppearance({ snapshot: message.snapshot, stylesheet: message.skin_href });
      else if (message.type === "dispose") scope.dispose();
    });
    document.addEventListener("click", event => {
      const target = event.target instanceof Element ? event.target : null;
      const link = target?.closest<HTMLAnchorElement>("a[href]");
      if (!link || event.defaultPrevented || event.button !== 0) return;
      const href = link.getAttribute("href"); if (!href || href.startsWith("#")) return;
      event.preventDefault();
      let parsed: URL;
      try { parsed = new URL(href, config.origin); } catch { return; }
      const download = link.hasAttribute("download");
      if ((download || parsed.origin !== config.origin) && !event.isTrusted) return;
      const credential = event.isTrusted ? credentials.take() : undefined;
      send({ type: "link", url: parsed.href, download, ...(credential !== undefined ? { credential } : {}) });
    });
    send({ type: "ready" });
    return;
  }
  const showStageWords = ({ title, description }: FrameStageWords) => {
    root.style.setProperty("--stage-title", title); root.style.setProperty("--stage-desc", description);
  };
  globalThis.fetch = fetchThroughPort;
  const syncStorage = bindStorage(port, config);
  const call = createUiRequest({ fetch: fetchThroughPort, origin: config.origin, token: () => "", newKey: () => crypto.randomUUID(), readText: uiText.text }, UI_HOST_CLIENT_CODES);
  const view = installFrameFailures(text => copyText(text));
  globalThis.molisWorkRequest = Object.assign(call, {
    text: view.text,
    show: view.show,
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
  showStageWords(config.stage);
  root.hidden = false;
  document.body.dataset.projectId = config.projectId;
  document.body.dataset.pluginId = config.pluginId;
  document.body.dataset.routePrefix = config.routePrefix;
  document.body.dataset.sideHelpAvailable = config.sideHelp ? "1" : "0";
  const route = (path: string) => config.routePrefix + path;
  const ui = globalThis.molisFrameUi(), scope = ui.mountPluginClient(document.body);
  if (!scope) throw new Error("Cannot mount plugin document");
  const credentials = installChildInteractionWallet(port, scope, { claimSecret: config.interactionClaimSecret });
  const shelfCalls = new Map<number, (value: unknown) => void>();
  let shelfSeq = 0;
  if (config.pluginId === "system.shelf" && settingsSlot) {
    globalThis.molisShelfSettingsBridge = {
      invoke: (name) => new Promise((resolve) => {
        const id = ++shelfSeq;
        shelfCalls.set(id, resolve);
        send({ type: "shelf-settings-invoke", id, name });
      }),
      refreshPreferences: () => new Promise<void>((resolve) => {
        const id = ++shelfSeq;
        shelfCalls.set(id, () => resolve());
        send({ type: "shelf-settings-refresh-prefs", id });
      }),
      notifyRefresh: () => send({ type: "shelf-settings-notify" }),
    };
    scope.own(() => {
      for (const resolve of shelfCalls.values()) resolve(null);
      shelfCalls.clear();
      globalThis.molisShelfSettingsBridge = undefined;
    });
  }
  const updateAppearance = frameAppearance(config.origin, config.appearance, scope);
  childComposer(port, scope, config.bar, credentials.take);
  childIntake(port, scope, credentials.take); childMaterialsPicker(port, scope, credentials.take); childSkillPicks(port, scope, credentials.take);
  childContext(port, scope, root); ui.surfaceFocus({ surfaceOnly: true });
  globalThis.EventSource = pageEventSource(scope, config.origin);
  const copyText = childCopy(port, scope, credentials.take);
  Object.defineProperty(navigator, "clipboard", { value: { writeText: copyText } });
  Object.assign(globalThis, { molisWorkOpenExternalUrl: async (url: string) => {
    let parsed: URL;
    try { parsed = new URL(url, config.origin); } catch { return; }
    const credential = parsed.origin !== config.origin ? credentials.take() : undefined;
    send({ type: "link", url: parsed.href, download: false, ...(credential !== undefined ? { credential } : {}) });
  } });
  const terminal = globalThis.molisPageTerminal = childTerminal(port, scope, config.origin);
  const select = pageSelection(root, scope, config.searchRow);
  let itemTab = config.itemTab;
  let placeKey = config.placeKey;
  const intent = (name: Extract<FrameUp, { type: "ui" }>["name"], args: unknown[]) => {
    const credential = name === "openPlugin" ? credentials.take() : undefined;
    send({ type: "ui", name, args, ...(credential !== undefined ? { credential } : {}) });
  };
  // A function cannot cross the frame: the toast's 「撤销」 (`undo`) stays here under a token, and the parent sends the token back when pressed.
  const undos = new Map<string, () => void>();
  let undoSeq = 0;
  const toastArgument = (arg: unknown): unknown => {
    if (!arg || typeof arg !== "object") return arg;
    const fields = Object.entries(arg).filter(([key, value]) => key !== "undo" && typeof value !== "function");
    const undo = (arg as { undo?: unknown }).undo;
    if (typeof undo !== "function") return Object.fromEntries(fields);
    const token = String(++undoSeq);
    undos.set(token, () => undo());
    const oldest = undos.size > 20 ? undos.keys().next().value : undefined;
    if (oldest !== undefined) undos.delete(oldest);
    return Object.fromEntries([...fields, ["undo", token]]);
  };
  const refreshFailure = createFailureToast(root, scope);
  const refresh = createRefreshHandlers(scope.signal, active => send({ type: "refresh-subscribe", active }), error => refreshFailure(error, undefined, { retry: () => refresh.receive({ trigger: "manual" }) }));
  refresh.setVisible(scope.visible);
  const records = childOpenRecords(port, scope, select, root);
  const toolbarActions = childToolbarActions(scope);
  const frameAssetsConsumer = childFrameAssetsConsumer(port, scope);
  const projectReview = childProjectReview(port, scope, credentials.take);
  let ownPathname = config.ownPathname ?? "";
  let ownHash = config.ownHash ?? "";
  const ownUrlListeners = new Set<(change: { readonly pathname: string; readonly hash: string }) => void>();
  scope.own(() => { ownUrlListeners.clear(); });
  const host = { root, scope, onRefresh: refresh.onRefresh, onOpenRecord: records.onOpenRecord, onToolbarAction: toolbarActions.onToolbarAction, invalidate: (target?: InvalidateTarget) => send({ type: "invalidate", target }), mountPluginClient: ui.mountPluginClient, side: config.side,
    ...(config.realtime ? { realtime: frameRealtime(route('/api/host/plugin-realtime'), fetchThroughPort, scope.signal) } : {}),
    runs: frameRunFollower(route('/api/host/plugin-run-stream'), fetchThroughPort, scope.signal),
    boards: frameBoardFollower(route('/api/host/plugin-board-stream'), fetchThroughPort, scope.signal),
    get placeKey() { return placeKey; },
    mount: config.mount, search: config.search, connectionSlot: childConnectionSlot(port, scope), connectionNeed: childConnectionNeed(port, scope), packageInstall: childPackageInstall(port, scope),
    openView: (selection: import("@molis-ai/molis-work-contracts/platform/ui").UiViewSelection) => send({ type: "view-open", selection }),
    ...pageDialogs(scope, uiText.text), pickMaterialText: childMaterialPaste(port, scope), confirmBox: pageConfirmBox(scope, uiText.text), drafts: childDrafts(port, scope, config.teamDrafts, config.realtime),
    reviews: childReviews(port, scope), view: childView(port, scope, config.task, config.initial), workspaces: childWorkspaces(port, scope, credentials.take),
    returns: childReturns(port, scope),
    ...pageFiles(port, scope, globalThis.molisWorkRequest, copyText, credentials.take),
    ...(config.nativeFiles ? { nativeFiles: childNativeFiles(port, scope, credentials.take) } : {}),
    terminal,
    messages: childMessages(port),
    transfer: childTransfer(port, scope),
    invokeAction: <Output = unknown>(reference: ActionReference, input: unknown) => call<Output>(route("/api/host/plugin-page-actions"), { body: { reference, input }, scope }),
    actionAvailability: (reference: ActionReference) => call<import("@molis-ai/molis-work-contracts/platform/actions").ActionAvailability>(route("/api/host/plugin-page-actions"), { body: { mode: "availability", reference }, scope }),
    surfaceFor: (kind: string) => config.subjectSurfaces[kind] ?? null,
    subjectKinds: () => Object.keys(config.subjectSurfaces),
    pluginTitle: (surface: string) => config.pluginTitles?.[surface],
    pluginId: config.pluginId, pluginRoute: (path: string) => route(pluginRouteBase(config.pluginId) + path),
    projectId: () => config.projectId, projectTitle: () => config.projectTitle, route, headers: call.headers,
    // What a page says when the Host's router refused its read for who-may-read reasons (403 `actions.*`); empty for any other failure.
    readRefusal: (status: number, code: unknown) => status === 403 && String(code).startsWith("actions.") ? uiText.text(code === "actions.plugin_disabled" ? "common.child.project-has-turned-plugin-off-so-can-t" : "common.child.don-t-have-permission-read-so-can-t") : "",
    api: (path: string, method: "GET" | "POST", body: unknown, fallback = uiText.text("common.child.source-operation-failed")) => call(route(path), { method, body, fallback }),
    openItem: (...args: unknown[]) => intent("openItem", args), openBeside: (...args: unknown[]) => intent("openBeside", args), openPlugin: (...args: unknown[]) => intent("openPlugin", args),
    setItemView: (view: string | undefined) => intent("setItemView", [view ?? null]),
    recordGone: (itemId: string) => intent("recordGone", [itemId]),
    recordSelected: (itemId: string, title: string) => intent("recordSelected", [itemId, title]),
    setTitle: (title: string) => intent("setTitle", [title]),
    navigateOwn: (path: string, options?: { readonly replace?: boolean }) => send({ type: "navigate-own", path, ...(options?.replace ? { replace: true } : {}) }),
    replaceOwnUrl: (path: string, options?: { readonly push?: boolean }) => {
      try {
        const parsed = new URL(path, config.origin);
        const prefix = config.routePrefix;
        ownPathname = prefix && parsed.pathname.startsWith(prefix) ? (parsed.pathname.slice(prefix.length) || "/") : parsed.pathname;
        ownHash = parsed.hash;
      } catch { /* keep last known own path */ }
      send({ type: "replace-own-url", path, ...(options?.push ? { push: true } : {}) });
    },
    ownPathname: () => ownPathname,
    ownHash: () => ownHash,
    onOwnUrlChange: (handler: (change: { readonly pathname: string; readonly hash: string }) => void) => {
      ownUrlListeners.add(handler);
      return () => { ownUrlListeners.delete(handler); };
    },
    frameAssets: frameAssetsConsumer,
    projectReview,
    hideDirectory: () => intent("hideDirectory", []),
    showToast: (...args: unknown[]) => intent("showToast", args.map(toastArgument)), page: () => config.page,
    status: (status: unknown) => intent("status", [status]), interaction: (element: HTMLElement, options: { onSubmit?: () => void }) => ui.interaction(element, {
      references: (source: string, query: string) => call<SearchReferencesResponse>(route("/api/host/plugin-page-actions"), {
        body: { reference: { capability_id: "search.references" }, input: { kinds: source.split(","), query } }, scope,
      }).then(found => ({ items: found.candidates.map(item => ({ value: item.kind + " " + item.id, label: item.label, meta: item.plugin_title })) })),
      ...options,
    }), receipts: ui.receipts,
  };
  // A preview this page hands the side panel to read beside it (`target.preview.origin`, as in the workbench's own document): its
  // `back` stays here under a number, which the parent sends back when the reading returns; the page ending the reading tells the parent.
  const readings = new Map<number, () => void>();
  let readingSeq = 0;
  scope.listen(document, "molis:side-open", event => {
    event.preventDefault();
    const detail = (event as CustomEvent<Record<string, unknown>>).detail;
    const target = detail?.target as { preview?: { origin?: { signal?: unknown; back?: unknown } } & Record<string, unknown> } | undefined;
    const origin = target?.preview?.origin;
    if (!origin) { send({ type: "page-message", message: { ...detail, type: "molis:side-open" } }); return; }
    const { signal, back } = origin, { origin: _kept, ...preview } = target.preview!;
    if (!(signal instanceof AbortSignal) || typeof back !== "function" || signal.aborted) return;
    const reading = ++readingSeq;
    readings.set(reading, () => back());
    signal.addEventListener("abort", () => { if (readings.delete(reading)) send({ type: "side-reading-end", reading }); }, { once: true });
    send({ type: "page-message", message: { ...detail, target: { ...target, preview: { ...preview, reading } }, type: "molis:side-open" } });
  });
  // The layout menu takes browser focus before moving an opaque page. Only
  // this page can restore the editor, and only for the same tab.
  let lastEditor: HTMLElement | null = null;
  if (!config.side) scope.listen(document, "focusin", event => {
    const node = event.target;
    lastEditor = node instanceof HTMLElement && (node.isContentEditable || node.matches("textarea,input")) ? node : null;
  });
  let blurs = 0;
  scope.listen(window, "blur", () => { blurs++; });
  // A selection the shell sent with the focus reaches the page once this window holds that focus. The focus comes through the browser
  // and can land after the selection's message; until it does, the browser refuses a focus() from this opaque document (Linux CI's
  // Chrome 158), and the page's focus on what it opened would be lost. Every other message first gives the page a waiting selection,
  // so the order stays; only the shell's own messages about the focus and the frame's state may come in between. The focus going
  // elsewhere in the shell (`focus-left`) or this page being hidden gives it without the focus. Nothing waits on time.
  let waiting: (() => void) | null = null;
  const deliver = () => { const select = waiting; waiting = null; select?.(); };
  scope.listen(window, "focus", () => { if (document.hasFocus()) deliver(); });
  scope.own(() => { waiting = null; });
  port.addEventListener("message", (event: MessageEvent<FrameDown>) => {
    const message = event.data;
    if (message.type === "page-column") {
      document.documentElement.style.setProperty("--mw-page-insets", message.insets);
      return;
    }
    if (waiting && !(message.type === "focus" || message.type === "environment" || message.type.startsWith("interaction-credential")
      || (message.type === "state" && message.visible))) deliver();
    if (message.type === "refresh") { const { trigger, target } = message; refresh.receive({ trigger, ...(target ? { target } : {}) }); }
    else if (message.type === "refresh-revoke") refresh.revoke();
    else if (message.type === "state") {
      const prior = document.documentElement.dataset.resolvedTerminalTheme;
      document.body.hidden = !message.visible; refresh.setVisible(message.visible); Object.assign(document.documentElement.dataset, message.theme);
      if (prior !== document.documentElement.dataset.resolvedTerminalTheme) dispatchEvent(new CustomEvent("molis-work:terminal-theme-change"));
      if (!message.visible) updateAppearance(undefined);
    }
    else if (message.type === "environment") updateAppearance({ snapshot: message.snapshot, stylesheet: message.skin_href });
    else if (message.type === "focus") {
      // The handoff lands a frame later; a focus the person moved elsewhere in between (this window blurred) is not taken back.
      const asked = blurs;
      scope.frame(() => {
        if (!scope.visible || blurs !== asked) return;
        if (config.side) dispatchEvent(new Event("focus"));
        else if (document.hasFocus() && document.activeElement === document.body && lastEditor?.isConnected) lastEditor.focus({ preventScroll: true });
      });
    }
    else if (message.type === "select") {
      const give = () => {
        if (placeKey !== message.placeKey) lastEditor = null;
        itemTab = message.itemTab;
        placeKey = message.placeKey;
        void select(message.detail, undefined, itemTab ? config.recordRow : undefined);
      };
      if (message.focus && !document.hasFocus()) waiting = give; else give();
    }
    else if (message.type === "open-record") records.receive(message);
    else if (message.type === "open-record-cancel") records.cancel(message);
    else if (message.type === "locate-text") records.locate(message);
    else if (message.type === "collapse") collapsePage(root);
    else if (message.type === "model-ready") document.dispatchEvent(new CustomEvent("molis-work:model-ready"));
    else if (message.type === "shelf-event") {
      const init = message.detail !== null && message.detail !== undefined ? { detail: message.detail } : undefined;
      if (message.name === "molis:shelf-refresh") window.dispatchEvent(new CustomEvent("molis:shelf-refresh", init));
      else if (message.name === "molis:shelf-notice") window.dispatchEvent(new CustomEvent("molis:shelf-notice", init));
    }
    else if (message.type === "shelf-settings-result") {
      const done = shelfCalls.get(message.id);
      if (done) { shelfCalls.delete(message.id); done(message.value); }
    }
    else if (message.type === "own-url-changed") {
      ownPathname = message.pathname;
      ownHash = message.hash;
      for (const listener of [...ownUrlListeners]) listener({ pathname: ownPathname, hash: ownHash });
    }
    else if (message.type === "side-reading-back") {
      const back = readings.get(message.reading);
      readings.delete(message.reading);
      back?.();
    }
    else if (message.type === "toast-undo") {
      const undo = undos.get(message.token);
      undos.delete(message.token);
      undo?.();
    }
    else if (message.type === "storage-sync") syncStorage(message.area, message.key, message.newValue);
    else if (message.type === "frame-refused") {
      // The page's own copy follows what is actually kept, and the refusal is said where the page's author looks.
      if (message.of === "storage") syncStorage(message.area, message.key, message.current);
      console.error(`${message.code}: ${message.message}`);
    }
    else if (message.type === "toolbar-action") toolbarActions.receive(message);
    else if (message.type === "character-run-open" && canTakeCharacterRun) {
      window.dispatchEvent(new CustomEvent("molis-work:character-run-open", { detail: message.detail }));
    }
    else if (message.type === "dispose") scope.dispose();
  });
  const canTakeCharacterRun = !config.side && !settingsSlot;
  let lastCharacterRunTarget: boolean | undefined;
  const syncCharacterRunTarget = () => {
    if (!canTakeCharacterRun) return;
    const active = root.hasAttribute("data-character-run-target");
    if (active === lastCharacterRunTarget) return;
    lastCharacterRunTarget = active;
    send({ type: "character-run-target", active });
  };
  const context = () => send({ type: "context", value: root.getAttribute("data-assistant-context"), expanded: root.getAttribute("data-expanded") });
  scope.observe(new MutationObserver(() => { context(); syncCharacterRunTarget(); }), root, { attributes: true, attributeFilter: ["data-assistant-context", "data-expanded", "data-character-run-target"] });
  document.addEventListener("click", event => {
    const target = event.target instanceof Element ? event.target : null;
    if (event.isTrusted && scope.visible && target?.closest("[data-automation-open]")) {
      send({ type: "automation-suggestions" });
      return;
    }
    const link = target?.closest<HTMLAnchorElement>("a[href]");
    if (!link || event.defaultPrevented || event.button !== 0) return;
    const href = link.getAttribute("href"); if (!href || href.startsWith("#")) return;
    event.preventDefault();
    let parsed: URL;
    try { parsed = new URL(href, config.origin); } catch { return; }
    const download = link.hasAttribute("download");
    if ((download || parsed.origin !== config.origin) && !event.isTrusted) return;
    const credential = event.isTrusted ? credentials.take() : undefined;
    send({ type: "link", url: parsed.href, download, ...(credential !== undefined ? { credential } : {}) });
  });
  if (!config.module) await new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = new URL("/assets/molis-work-plugins/" + encodeURIComponent(config.bundle) + ".js", config.origin).href;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(uiText.text("common.child.view-code-not-fetched")));
    document.head.append(script);
  });
  const factory = config.module ? await moduleFactory(config.module) : globalThis.molisWorkbenchPluginFactories?.[config.bundle];
  if (typeof factory !== "function") throw new Error(uiText.text("common.child.view-entry-missing"));
  childPresentation(port, scope, credentials.take);
  childModal(port, scope);
  await factory(host satisfies UiPluginClientHost<HTMLElement, HTMLDialogElement, HTMLImageElement | HTMLIFrameElement>);
  scope.assertCurrent();
  childPlacement(port, scope, path => config.routePrefix + path, credentials.take);
  childFrameAssets(port, scope, root);
  childNavigation(port, scope, config, () => itemTab);
  mountDeclaredHelp(config.side || settingsSlot, root, scope);
  context();
  syncCharacterRunTarget();
  send({ type: "ready" });
}

/** A code package's page: its `client.mjs`, whose default export mounts the page with the same host a bundle's factory is given. */
async function moduleFactory(url: string): Promise<unknown> {
  try { return ((await import(url)) as { default?: unknown }).default; }
  catch (error) { throw new Error(uiText.text("common.child.view-code-not-fetched"), { cause: error }); }
}

/**
 * Every framed plugin that declares `ui.help` gets a uniform Scheme A 「帮助」 trigger even if its own
 * view does not place a custom `[data-mw-help-trigger]` button. Plugins that draw their own button keep it.
 */
function mountDeclaredHelp(side: boolean, root: HTMLElement, scope: FrameScope): void {
  if (side || !document.querySelector("script[data-mw-help-declaration]")) return;
  let floatingBtn: HTMLButtonElement | null = null;
  let mutating = false;
  let scheduled = false;
  const avoidOverlap = () => {
    if (!floatingBtn || !floatingBtn.isConnected) return;
    floatingBtn.classList.remove("mw-help-auto-trigger--top");
    const rect = floatingBtn.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const points: Array<[number, number]> = [
      [rect.left + rect.width / 2, rect.top + rect.height / 2],
      [rect.left + 4, rect.top + rect.height / 2],
      [rect.right - 4, rect.top + rect.height / 2],
    ];
    const blocked = points.some(([x, y]) => document.elementsFromPoint(x, y).some((el) => {
      if (el === floatingBtn || floatingBtn?.contains(el)) return false;
      return Boolean(el.closest('button, a, input, select, summary, [role="button"]'));
    }));
    if (blocked) floatingBtn.classList.add("mw-help-auto-trigger--top");
  };
  const makeButton = (): HTMLButtonElement => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "mw-btn mw-btn--ghost";
    btn.dataset.slot = "button";
    btn.dataset.mwHelpTrigger = "true";
    btn.dataset.mwHelpAuto = "true";
    btn.dataset.helpTopic = "page";
    btn.setAttribute("aria-expanded", "false");
    btn.setAttribute("aria-controls", "mw-help-region");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", "#icon-question");
    svg.append(use);
    const label = document.createElement("span");
    label.dataset.slot = "button-label";
    label.textContent = uiText.text("common.help.title");
    btn.title = label.textContent;
    btn.setAttribute("aria-label", label.textContent);
    btn.append(svg, label);
    return btn;
  };
  const ensure = () => {
    if (mutating) return;
    mutating = true;
    try {
      if (document.querySelector('[data-mw-help-trigger]:not([data-mw-help-auto="true"])')) {
        document.querySelectorAll('.mw-help-auto-host, [data-mw-help-auto="true"]').forEach(node => node.remove());
        floatingBtn = null;
        return;
      }
      const slot = root.querySelector<HTMLElement>("[data-help-slot], .pc-app-actions, .mw-frame__actions, .plugin-stage-chrome");
      const existing = document.querySelector<HTMLButtonElement>('[data-mw-help-auto="true"]');
      if (slot) {
        if (existing && existing.parentElement === slot) return;
        document.querySelectorAll(".mw-help-auto-host").forEach(node => node.remove());
        floatingBtn = null;
        const btn = existing ?? makeButton();
        btn.classList.remove("mw-help-auto-trigger", "mw-help-auto-trigger--top");
        slot.append(btn);
        return;
      }
      if (existing?.isConnected) return;
      const btn = makeButton();
      btn.classList.add("mw-help-auto-trigger");
      const host = document.createElement("div");
      host.className = "mw-help-auto-host";
      host.append(btn);
      document.body.append(host);
      floatingBtn = btn;
      requestAnimationFrame(avoidOverlap);
    } finally {
      mutating = false;
    }
  };
  const scheduleEnsure = () => {
    if (mutating || scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      ensure();
    });
  };
  ensure();
  scope.observe(new MutationObserver(scheduleEnsure), root, { childList: true, subtree: true });
  scope.listen(window, "resize", avoidOverlap);
}
