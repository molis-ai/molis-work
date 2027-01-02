import { type UiPageData } from "@molis-ai/molis-work-contracts/platform/ui";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { accountTransition, type TransitionPurpose } from "../account-transition.js";
import { toastFailure } from "../browser-utils.js";
import { clearReload, offerReload, setSurfaceState, slowSurface } from "../shell/pane-messages.js";
import { pageAssistant } from "../assistant-shown.js";
import { displayedLanguage, frameEnvironment, openingFrameLanguage } from "./appearance.js";
import { pageNetwork } from "./agent-network.js";
import { pageMemory } from "./memory-kept.js";
import { barTakes, pageComposer } from "./composer-parent.js";
import { pageConnectionNeed, pageConnectionSlot } from "./connection-need.js";
import { pageLetter } from "./letter.js";
import { pageChecksCard } from "./checks-card.js";
import { pageSurfaceCard } from "./surface-card.js";
import { pageSendCard } from "./send-card.js";
import { closedPermissionNotice } from "./closed-notice.js";
import { settingsPath } from "../settings/assets.js";
import { pageDialogs } from "./dialogs.js";
import { pageFrameAssets, pageFrameAssetsConsumer } from "./frame-assets.js";
import { frameDocument, framePage, frameRequests, pageDrafts } from "./frame-io.js";
import { pageFramedAreas } from "./framed-area.js";
import { createFrameInteractionGate } from "./interaction-credential.js";
import { downloadFrameFile } from "./links.js";
import { pageMessages, pagePresentation, pageReturns } from "./messaging.js";
import { copyFromPage, dragOutLeave, handoffPageFiles, nativeFileInvoke, pageFilePicker } from "./native-files.js";
import { pageVoice } from "./voice.js";
import { frameContext, pageNavigation } from "./navigation.js";
import { embeddedView, pageEmbeds, pageModal } from "./over-frame.js";
import { pagePackageInstall } from "./install-loader.js";
import {
  bindFrameDocument, claimShellRefresh, codePageFiles, createPluginFrame, frameAssistantContext,
  frameUi, handleSurfaceBridgeMessage, matchesDeclaredRoute, navigate, openFrameGrant, ownItemTab, ownProjectRouteUrl,
  pageToolbarActions, readShellPluginTitles, readStoredPrefix, relayFrameEvents,
  sanitizeFrameToastOptions, saveSetting, subjectSurfaces, surfaceBridgeConfig, trustedMount, writeFrameStorage,
} from "./parent-shell.js";
import { intakeReceipts, type FrameStoragePeer } from "./intake-receipts.js";
import { pageComposerSourcePicker, pageIntake, pageNew, pageMaterialsPicker, pageSkillPicks, pageWorkspaces } from "./pickers.js";
import { pageOutput } from "./page-output.js";
import { focusPaneOf } from "./port-rpc.js";
import { pageProjectReview, pageReviews } from "./framed-reviews.js";
import { pagePlacement, pageSurfaceSlots } from "./surface-slot-parent.js";
import { frameTerminal } from "./terminal.js";
import { pageTransfer } from "./transfer.js";
import type { FrameDown, FrameHost, FramePack, FrameScope, FrameUp } from "./types.js";
import { collapsePage, pageOpenRecords, pageRefreshTransport, pageTaskFloat, readFrameData, replyPageData, type TaskFrame, type TaskFrameContext } from "./view.js";

export { frameUi, navigate, sanitizeFrameToastOptions };

const storagePeers = new Map<string, Set<FrameStoragePeer>>();

function taskMessages(
  root: HTMLElement, frame: HTMLIFrameElement, host: FrameHost, pack: FramePack,
  scope: FrameScope, port: MessagePort, pageId: string, route: (path: string) => string, task?: TaskFrameContext,
) {
  const open = pageTaskFloat({ root, frame, scope, port, pageId, route, mount: (child, context) => {
    const fresh = { ...pack }; delete fresh.authorization;
    return mountFrame(child, { ...host, side: false, surfaceBridge: undefined }, fresh, { task: context });
  } });
  return (message: FrameUp) => {
    if (message.type === "task-close") { task?.close(); return true; }
    if (message.type !== "task-open") return false;
    if (!task) void open(message); else port.postMessage({ type: "task-opened", id: message.id, error: "Task projections cannot open another float" });
    return true;
  };
}

function setupFrameStorageSync(staticFrame: boolean, storagePrefix: string, scope: FrameScope, port: MessagePort): FrameStoragePeer | undefined {
  if (staticFrame) return;
  const peer = { port };
  let peers = storagePeers.get(storagePrefix);
  if (!peers) { peers = new Set(); storagePeers.set(storagePrefix, peers); }
  peers.add(peer);
  scope.own(() => { peers?.delete(peer); if (peers && !peers.size) storagePeers.delete(storagePrefix); });
  scope.listen(window, "storage", event => {
    const storageEvent = event as StorageEvent;
    if (storageEvent.storageArea !== window.localStorage || typeof storageEvent.key !== "string" || !storageEvent.key.startsWith(storagePrefix)) return;
    port.postMessage({ type: "storage-sync", area: "localStorage", key: storageEvent.key.slice(storagePrefix.length), newValue: storageEvent.newValue } satisfies FrameDown);
  });
  return peer;
}

function setupFrameFocusAndSelection(
  root: HTMLElement, frame: HTMLIFrameElement, pack: FramePack, scope: FrameScope, port: MessagePort,
  visible: () => boolean, state: () => void, takeStateRecords: () => MutationRecord[], placeKey: () => string,
  childExpanded: () => string | null,
): void {
  let handing = false;
  scope.listen(root, "molis-work:focus-object", () => {
    if (!visible() || frame.hidden) return;
    // A tab click can reveal the frame and request focus before its visibility observer runs.
    if (takeStateRecords().length) state();
    frame.focus({ preventScroll: true }); frame.contentWindow?.focus();
    handing = document.hasFocus() && document.activeElement === frame;
    port.postMessage({ type: "focus" } satisfies FrameDown);
  });
  const handoffEnded = () => {
    if (!handing || document.activeElement === frame) return;
    handing = false; port.postMessage({ type: "focus-left" } satisfies FrameDown);
  };
  scope.listen(document, "focusin", handoffEnded);
  scope.listen(window, "focus", handoffEnded);
  scope.listen(root, "molis-work:select-item", event => {
    const detail = (event as CustomEvent<{ intent?: string; panel?: string } | undefined>).detail;
    const active = document.activeElement;
    const busyShell = Boolean(document.querySelector(":popover-open:not(.mw-transfer-stage), dialog[open]"))
      || Boolean(active && active !== document.body && active !== document.documentElement && !root.contains(active)
        && !active.hasAttribute("data-focus-holding") && active.closest(".tab-item, [data-tab-strip], [data-titlebar-tabs], [data-workspace-tab-menu], #shell-directory-pane, [data-work-bar], [data-side-panel]"));
    const ownPane = root.closest<HTMLElement>("[data-tab-pane]");
    handing = false;
    if ((detail?.intent === "open" || detail?.panel) && visible() && frame.isConnected && !busyShell && (!ownPane || ownPane.classList.contains("is-focused"))) {
      frame.focus({ preventScroll: true });
      try { frame.contentWindow?.focus(); } catch { /* Ignore cross-origin focus handoff refusal. */ }
      handing = document.hasFocus() && document.activeElement === frame;
    }
    if (takeStateRecords().length) state();
    port.postMessage({ type: "select", detail, itemTab: ownItemTab(root, pack), placeKey: placeKey(), ...(handing ? { focus: true as const } : {}) } satisfies FrameDown);
  });
  scope.observe(new MutationObserver(() => {
    if (root.dataset.expanded === "false" && childExpanded() !== "false") port.postMessage({ type: "collapse" });
  }), root, { attributes: true, attributeFilter: ["data-expanded"] });
  scope.listen(document, "molis-work:model-ready", () => { state(); port.postMessage({ type: "model-ready" }); });
}

interface MessageRouterDeps {
  root: HTMLElement; frame: HTMLIFrameElement; host: FrameHost; pack: FramePack; effectivePack: FramePack;
  scope: FrameScope; businessScope: FrameScope; port: MessagePort; route: (path: string) => string;
  grant: NonNullable<FramePack["authorization"]>; storagePrefix: string; staticFrame: boolean; settingsSlot: boolean;
  pageRoutes: readonly string[] | undefined; editor: ReturnType<typeof framePage> extends infer P ? P extends { editor?: infer E } ? E : undefined : undefined;
  transition: ReturnType<typeof accountTransition>; visible: () => boolean; own: boolean;
  flushes: Map<number, { resolve(edited: boolean): void; reject(error: Error): void }>;
  draftWork: Set<Promise<void>>; pageReads: Map<number, AbortController>;
  project: (page: UiPageData) => UiPageData;
  isDraftsPrepared: () => boolean; setDraftsPrepared: (v: boolean) => void;
  setClosing: (action: Extract<FrameUp, { type: "on-closing" }>["action"]) => void;
  columnReady: (id: number) => void;
  setChildReady: () => void; setChildExpanded: (value: string) => void;
  setChildSubscribed: (active: boolean) => void;
  takePasted: (value: string | null) => void; getPasted: () => string | null;
  /** A read or call of the page was refused (`closedPermissionNotice`); absent where the page is not in its own place. */
  refused?: (failure: unknown) => void;
  claimReload: () => boolean; settleSlow: () => void; fail: (error: Error) => void;
  readyResolve: () => void; state: () => void; flushBridge: () => void;
  handlers: {
    contextMessage: ReturnType<typeof frameContext>;
    toolbar: ReturnType<typeof pageToolbarActions>; drafts: ReturnType<typeof pageDrafts>;
    navigation: ReturnType<typeof pageNavigation>; pageMessage: ReturnType<typeof pageMessages>;
    interactionGate: ReturnType<typeof createFrameInteractionGate>; dragOut: ReturnType<typeof dragOutLeave>; makeIntake: ReturnType<typeof pageIntake>; makeNew: ReturnType<typeof pageNew>;
    placement: ReturnType<typeof pagePlacement>; presentation: ReturnType<typeof pagePresentation>;
    embed: ReturnType<typeof pageEmbeds>; workspaces: ReturnType<typeof pageWorkspaces>;
    modal: ReturnType<typeof pageModal>; reviews: ReturnType<typeof pageReviews>; network: ReturnType<typeof pageNetwork>; memory: ReturnType<typeof pageMemory>;
    surfaceSlot: ReturnType<typeof pageSurfaceSlots>; returns: ReturnType<typeof pageReturns>;
    connectionNeed: ReturnType<typeof pageConnectionNeed>; letter: ReturnType<typeof pageLetter>; sendCard: ReturnType<typeof pageSendCard>; checksCard: ReturnType<typeof pageChecksCard>; surfaceCard: ReturnType<typeof pageSurfaceCard>; packageInstall: ReturnType<typeof pagePackageInstall>;
    refresh: { subscribe(active: boolean): void; setVisible(shown: boolean): void; invalidate(target?: Parameters<ReturnType<typeof pageRefreshTransport>["invalidate"]>[0]): void };
    connectionSlot: ReturnType<typeof pageConnectionSlot>; pickFile: ReturnType<typeof pageFilePicker>; voice: ReturnType<typeof pageVoice>;
    pickMaterials: ReturnType<typeof pageMaterialsPicker>; pickSkill: ReturnType<typeof pageSkillPicks>;
    composerSourcePicker: ReturnType<typeof pageComposerSourcePicker>; composer: ReturnType<typeof pageComposer>;
    openRecord: ReturnType<typeof pageOpenRecords>; assets: ReturnType<typeof pageFrameAssets>;
    frameAssetsConsumer: ReturnType<typeof pageFrameAssetsConsumer>; projectReview: ReturnType<typeof pageProjectReview>;
    tasks: ReturnType<typeof taskMessages>; transfer: ReturnType<typeof pageTransfer>;
    terminal: ReturnType<typeof frameTerminal>; requests: ReturnType<typeof frameRequests>;
    pasteDialog: ReturnType<typeof pageDialogs>; output: ReturnType<typeof pageOutput>;
  };
}

function handleEarlyFrameMessage(message: FrameUp, d: MessageRouterDeps): boolean {
  const { scope, port, root, route, grant, transition, visible, editor } = d;
  if (message.type === "draft-flushed") {
    const pending = d.flushes.get(message.id); if (!pending) return true;
    d.flushes.delete(message.id); d.setDraftsPrepared(true);
    if (message.error) pending.reject(new Error(uiText.text("common.parent.draft-could-not-be-saved-return-page-try")));
    else void Promise.all([...d.draftWork]).then(() => pending.resolve(message.edited === true), error => pending.reject(error));
    return true;
  }
  if (transition.preparing && !d.isDraftsPrepared() && message.type === "context-report") { void d.handlers.contextMessage(message); return true; }
  if (message.type === "page-data-cancel") { d.pageReads.get(message.id)?.abort(); d.pageReads.delete(message.id); return true; }
  if (message.type === "read-page-data") {
    if (!Number.isSafeInteger(message.id) || message.id <= 0 || d.pageReads.has(message.id)) return true;
    if (transition.preparing) { port.postMessage({ type: "page-data", id: message.id, error: { message: uiText.text("common.error.cancelled") } } satisfies FrameDown); return true; }
    const controller = new AbortController(); d.pageReads.set(message.id, controller);
    void replyPageData(port, message.id, root, route, grant.page_id, scope, d.project, message.object, controller.signal, message.input, d.refused)
      .finally(() => { if (d.pageReads.get(message.id) === controller) d.pageReads.delete(message.id); });
    return true;
  }
  if (message.type === "setting-submit") {
    if (!editor) return true;
    const reply = (result: Extract<FrameDown, { type: "setting-saved" }>["result"]) => {
      if (scope.alive) port.postMessage({ type: "setting-saved", key: message.key, result } satisfies FrameDown);
    };
    if (transition.preparing || !root.isConnected || !visible()) reply({ error: uiText.text("common.error.cancelled") });
    else if (!d.handlers.interactionGate.consume(message.credential)) reply({ error: editor.form.invalid });
    else void saveSetting(editor, message, d.businessScope).then(reply);
    return true;
  }
  if (transition.preparing && !["draft", "storage", "fetch", "abort", "pull", "ready", "context-placement-flushed"].includes(message.type)) return true;
  if (message.type === "interaction-claim") { d.handlers.interactionGate.onClaim(message.secret, message.claimId); return true; }
  if (message.type === "bridge") {
    handleSurfaceBridgeMessage(message, d.staticFrame ? undefined : d.host.surfaceBridge, scope, port);
    return true;
  }
  return false;
}

function createFrameMessageRouter(d: MessageRouterDeps, slot: ReturnType<typeof embeddedView>): (event: MessageEvent<FrameUp>) => void {
  const { scope, port, root, frame, host, pack, route, grant, transition, visible, handlers: h } = d;
  let navigatedOwn = false;
  return event => {
    const message = event.data;
    if (!scope.alive || !message || typeof message.type !== "string") return;
    if (slot && ["view-open", "open-behind", "navigate-own", "replace-own-url"].includes(message.type)) return;
    if (message.type === "page-column-ready") { d.columnReady(message.id); return; }
    if (handleEarlyFrameMessage(message, d)) return;
    if (message.type === "frame-assets-list" || message.type === "frame-assets-resolve" || message.type === "frame-assets-drag" || message.type === "frame-assets-read-block" || message.type === "frame-assets-cancel") { void h.frameAssetsConsumer(message); return; }
    if (message.type === "project-review-request" || message.type === "project-review-decide") { void h.projectReview(message); return; }
    if (message.type === "frame-asset-layout") { h.assets.layout(message); return; }
    if (message.type === "connection-slot-cancel") { h.connectionSlot.cancel(message.id); return; }
    if (message.type === "connection-slot") { void h.connectionSlot(message); return; }
    if (message.type === "automation-suggestions") { if (visible() && root.isConnected && document.body.dataset.projectId) document.dispatchEvent(new CustomEvent("molis:automation-suggestions-open", { detail: { trigger: frame } })); return; }
    if (message.type === "view-open") {
      const value = message.selection;
      if (scope.visible && value && typeof value.surface === "string" && value.surface.length < 200
        && (value.id === undefined || typeof value.id === "string" && value.id.length <= 1000)
        && (value.panel === undefined || typeof value.panel === "string" && value.panel.length <= 100)
        && (value.intent === undefined || value.intent === "open" || value.intent === "select")) host.openView?.(root, value);
      return;
    }
    if (h.tasks(message)) return;
    if (message.type === "on-closing") {
      try { if (message.action === null || message.action && typeof message.action === "object" && JSON.stringify(message.action).length <= 16000) d.setClosing(message.action); } catch { /* ignore */ }
      return;
    }
    if (message.type === "placement-slots" || message.type === "placement-open" || message.type === "placement-materials-sync" || message.type === "placement-material-act") { h.placement(message); return; }
    if (message.type === "surface-slot-open" || message.type === "surface-slot-layout" || message.type === "surface-slot-close") { h.surfaceSlot(message); return; }
    if (message.type === "review-show" || message.type === "review-layout" || message.type === "review-close") { void h.reviews(message); return; }
    if (message.type === "agent-network-show" || message.type === "agent-network-layout" || message.type === "agent-network-close") { void h.network(message); return; }
    if (message.type === "memory-kept-show" || message.type === "memory-kept-layout" || message.type === "memory-kept-close") { void h.memory(message); return; }
    if (message.type === "open-behind") {
      if (scope.visible && typeof message.itemId === "string" && message.itemId.length <= 1000 && typeof message.title === "string") {
        focusPaneOf(host, root); host.openBehind?.(pack.id, message.itemId, message.title.slice(0, 1000));
      }
      return;
    }
    if (message.type === "workspace") { void h.workspaces(message); return; }
    if (message.type === "open-record-result" || message.type === "locate-text-result") { h.openRecord(message); return; }
    if (message.type === "embed-open" || message.type === "embed-layout" || message.type === "embed-close" || message.type === "embed-mark" || message.type === "embed-mark-end") { h.embed.receive(message); return; }
    if (message.type === "letter-open" || message.type === "letter-update" || message.type === "letter-layout" || message.type === "letter-close") { h.letter(message); return; }
    if (message.type === "connection-need-open" || message.type === "connection-need-layout" || message.type === "connection-need-close") { h.connectionNeed(message); return; }
    if (message.type === "send-card-open" || message.type === "send-card-layout" || message.type === "send-card-close") { h.sendCard(message); return; }
    if (message.type === "checks-card-open" || message.type === "checks-card-layout" || message.type === "checks-card-close") { h.checksCard(message); return; }
    if (message.type === "surface-card-open" || message.type === "surface-card-layout" || message.type === "surface-card-close") { h.surfaceCard(message); return; }
    if (message.type === "package-install-open" || message.type === "package-install-layout" || message.type === "package-install-close") { h.packageInstall(message); return; }
    if (message.type === "return-go" || message.type === "return-arrived" || message.type === "return-abort") { h.returns.receive(message); return; }
    if (message.type === "refresh-subscribe") { d.setChildSubscribed(message.active); return; }
    if (message.type === "invalidate") { h.refresh.invalidate(message.target); return; }
    if (message.type === "fetch" || message.type === "abort" || message.type === "pull") { void h.requests(message); return; }
    if (message.type === "draft") {
      if (transition.preparing && d.isDraftsPrepared()) { port.postMessage({ type: "draft-result", id: message.id, error: "Account is switching" }); return; }
      const work = h.drafts(message); d.draftWork.add(work);
      void work.then(() => d.draftWork.delete(work), () => d.draftWork.delete(work)); return;
    }
    if (message.type === "context-intake" || message.type === "context-receipt-shown") { h.makeIntake(message); return; }
    if (message.type === "context-new") { h.makeNew(message); return; }
    if (message.type === "presentation") { h.presentation(message); return; }
    if (message.type.startsWith("transfer-")) { h.transfer(message); return; }
    if (message.type === "modal") { h.modal.report(message.open); return; }
    if (message.type === "interaction") { if (scope.visible) { focusPaneOf(host, root); window.dispatchEvent(new CustomEvent("molis:surface-interaction", { detail: message.at })); } return; }
    if (message.type === "shortcut" || message.type === "close-side") { if (scope.visible && message.type === "shortcut") focusPaneOf(host, root); h.navigation.receive(message); return; }
    if (message.type === "terminal") { void h.terminal(message); return; }
    if (message.type === "context-key" || message.type === "context-report" || message.type === "context-taken" || message.type === "context-call" || message.type === "context-unreadable" || message.type === "context-landing-answer" || message.type === "context-carry" || message.type === "context-put" || message.type === "context-files" || message.type === "context-placement-flushed") {
      if (scope.visible && message.type === "context-key") focusPaneOf(host, root);
      void h.contextMessage(message); return;
    }
    if (message.type === "material-paste") {
      void (async () => {
        d.takePasted(null);
        const text = d.businessScope.visible && document.activeElement === frame ? await h.pasteDialog.prompt(uiText.text("workbench.plugin-frame.paste-material")) : null;
        if (!d.businessScope.alive) return;
        const value = text?.trim() || null;
        d.takePasted(value && /^https?:\/\//iu.test(value) ? value : null);
        port.postMessage({ type: "material-pasted", id: message.id, text: value } satisfies FrameDown);
      })();
      return;
    }
    if (message.type === "native-files") { void handoffPageFiles(port, scope, grant.page_id, route, message, h.interactionGate.consume, h.dragOut); return; }
    if (message.type === "native-file-pick") { void h.pickFile(message); return; }
    if (message.type === "voice-open" || message.type === "voice-box" || message.type === "voice-inserted" || message.type === "voice-close") { h.voice(message); return; }
    if (message.type === "composer-picker-open" || message.type === "composer-picker-close") { h.composerSourcePicker(message); return; }
    if (message.type.startsWith("composer-")) { h.composer(message as Extract<FrameUp, { type: `composer-${string}` }>); return; }
    if (message.type === "knowledge-pick") { h.pickMaterials(message); return; }
    if (message.type === "skill-pick") { h.pickSkill(message); return; }
    if (message.type === "download" || message.type === "print") { h.output(message); return; }
    if (["ui", "link", "navigate-own", "replace-own-url"].includes(message.type) && (!root.isConnected || !visible())) return;
    if (message.type === "navigate-own") {
      if (navigatedOwn || host.side || root.closest("[data-surface-host]")) return;
      const target = typeof message.path === "string" ? ownProjectRouteUrl(message.path, route(""), d.pageRoutes) : null;
      if (!target) return;
      navigatedOwn = true; const dest = target.pathname + target.search + target.hash;
      if (message.replace) location.replace(dest); else location.assign(dest);
      return;
    }
    if (message.type === "replace-own-url") {
      if (host.side || root.closest("[data-surface-host]") || document.querySelectorAll("[data-tab-pane]").length > 1) return;
      const target = typeof message.path === "string" ? ownProjectRouteUrl(message.path, route(""), d.pageRoutes) : null;
      if (!target) return;
      const dest = target.pathname + target.search + target.hash;
      if (message.push) history.pushState(history.state, "", dest); else history.replaceState(history.state, "", dest);
      return;
    }
    if (message.type === "copy") { void copyFromPage(port, message, h.interactionGate.consume); return; }
    if (message.type === "announce") {
      if (typeof message.text === "string" && message.text.trim() && scope.visible && !frame.hidden) window.molisAnnounce?.(message.text, { urgent: message.urgent === true, hold: false });
      return;
    }
    dispatchFrameUiEffect(message, d);
  };
}

function dispatchFrameUiEffect(message: FrameUp, d: MessageRouterDeps): void {
  const { scope, port, root, frame, host, pack, route, grant, own, handlers: h } = d;
  try {
    if (message.type === "page-message") h.pageMessage(message.message);
    else if (message.type === "side-reading-end") h.pageMessage.endReading(message.reading);
    else if (message.type === "ready") {
      d.settleSlow(); d.setChildReady(); frame.style.removeProperty("opacity");
      if (own) setSurfaceState(root, "ready");
      const sideRoot = root.closest<HTMLElement>("[data-side-view-root]");
      if (sideRoot) { sideRoot.inert = false; sideRoot.removeAttribute("aria-busy"); }
      root.removeAttribute("data-deferred-surface"); h.toolbar.enable(); d.state(); h.reviews.ready(); h.navigation.focus(); d.flushBridge(); d.readyResolve();
    } else if (message.type === "failed") d.fail(new Error(message.message));
    else if (message.type === "ui") frameUi(host, pack, message, route(""), ownItemTab(root, pack)?.tabId, root, d.claimReload, port, scope, h.interactionGate.consume);
    else if (message.type === "link") {
      if (message.download) {
        if (!scope.visible || frame.hidden || !h.interactionGate.consume(message.credential)) return;
        void downloadFrameFile(new URL(message.url), grant.page_id, scope).catch(error => toastFailure(error));
      } else navigate(root, message, route(""), h.returns.link, text => host.showToast?.(text), h.interactionGate.consume, d.pageRoutes);
    } else if (message.type === "context") {
      const { context, refusal } = frameAssistantContext(message.value, pack.plugin_id);
      if (context === null) root.removeAttribute("data-assistant-context"); else root.setAttribute("data-assistant-context", context);
      if (refusal) port.postMessage(refusal satisfies FrameDown);
      if (message.expanded === "true" || message.expanded === "false") { d.setChildExpanded(message.expanded); root.setAttribute("data-expanded", message.expanded); }
    } else if (message.type === "storage" && ["localStorage", "sessionStorage"].includes(message.area) && typeof message.key === "string") {
      if (d.transition.preparing && d.isDraftsPrepared()) return;
      const refusal = writeFrameStorage(() => window[message.area], d.storagePrefix, message);
      if (refusal) { port.postMessage(refusal satisfies FrameDown); host.showToast?.(uiText.text("workbench.plugin-frame.storage-write-failed"), true); }
      else if (!d.staticFrame) {
        for (const peer of storagePeers.get(d.storagePrefix) ?? []) {
          if (peer.port !== port) peer.port.postMessage({ type: "storage-sync", area: message.area, key: message.key, newValue: message.value } satisfies FrameDown);
        }
      }
    }
  } catch (error) { toastFailure(error); }
}

function createFrameHandlers(ctx: {
  root: HTMLElement; frame: HTMLIFrameElement; host: FrameHost; pack: FramePack; effectivePack: FramePack;
  scope: FrameScope; businessScope: FrameScope; port: MessagePort; route: (path: string) => string;
  grant: NonNullable<FramePack["authorization"]>; storagePrefix: string; staticFrame: boolean;
  mount: ReturnType<typeof trustedMount>; slot: ReturnType<typeof embeddedView>; task?: TaskFrameContext;
  editor: boolean; placeKey: () => string; ready: Promise<void>; childReady: () => boolean;
  environment: ReturnType<typeof frameEnvironment>; getPasted: () => string | null; setPasted: (v: string | null) => void;
  refused?: (failure: unknown) => void;
}) {
  const { root, frame, host, pack, effectivePack, scope, businessScope, port, route, grant, storagePrefix, staticFrame, mount, slot, task, environment } = ctx;
  const { visible } = environment;
  const pasteDialog = pageDialogs(businessScope, uiText.text, true);
  const interactionGate = createFrameInteractionGate({ frame, port, scope }), dragOut = dragOutLeave();
  const requests = frameRequests(port, grant.page_id, businessScope, { root, pluginId: pack.plugin_id, actionPath: new URL(route("/api/host/plugin-page-actions"), location.origin).pathname },
    value => { if (!businessScope.visible || !value || value !== ctx.getPasted()) return false; ctx.setPasted(null); return true; }, ctx.refused,
    credential => interactionGate.consume(credential, { requirePress: true }));
  const terminal = frameTerminal(port, scope, grant.page_id);
  const output = pageOutput(port, scope, interactionGate, () => frame.title);
  const contextMessage = frameContext(port, scope, root, frame, pack.plugin_id, grant.page_id, { canFlushPlacement: () => !staticFrame && ctx.childReady(), consumeGesture: interactionGate.consume,
    mayLeave: dragOut.give });
  const toolbar = pageToolbarActions({ root, port, scope, pack: effectivePack, pageId: grant.page_id, route, ready: ctx.childReady });
  const drafts = pageDrafts(port, scope, storagePrefix, grant.team_drafts ? body => molisWorkRequest(route("/api/host/plugin-page-drafts"), { body, scope, headers: { "x-molis-context-page": grant.page_id } }) : undefined);
  const navigation = pageNavigation(scope, port, Boolean(host.side), frame, ctx.childReady, ctx.editor);
  const pageMessage = pageMessages(port, scope, pack.plugin_id, Boolean(host.side), root, frame);
  scope.own(pageMessage.endAll);
  const peer = setupFrameStorageSync(staticFrame, storagePrefix, scope, port);
  const receipts = peer && intakeReceipts(grant.storage_scope, peer, () => storagePeers.get(storagePrefix));
  const makeIntake = pageIntake(scope, frame, root, interactionGate.consume, receipts), makeNew = pageNew(port, scope, frame, root, pack.plugin_id, interactionGate.consume);
  const placement = pagePlacement(port, scope, root, frame, pack.plugin_id, grant.page_id, route, interactionGate.consume);
  const presentation = pagePresentation(scope, frame, root, pack, grant.page_id, interactionGate.consume);
  const embed = pageEmbeds(port, scope, root, frame, grant.page_id, route, ctx.placeKey, host.mountObject, interactionGate.consume);
  const workspaces = pageWorkspaces(port, scope, grant.page_id, route, frame.title, host.projectTitle?.() ?? "", interactionGate.consume);
  const refresh = staticFrame ? { subscribe: () => {}, setVisible: () => {}, invalidate: () => {} }
    : pageRefreshTransport(root, scope, pack.plugin_id, grant, route, visible,
      event => port.postMessage({ type: "refresh", ...event } satisfies FrameDown),
      () => { port.postMessage({ type: "refresh-revoke" } satisfies FrameDown); embed.revoke(); },
      error => { if (scope.alive) toastFailure(error); });
  const modal = pageModal(scope, frame, visible);
  const reviews = pageReviews(port, scope, root, frame, grant.page_id, route, host, visible, !staticFrame && !slot && !task && !host.side && (!mount || mount.target_slot_id === "workbench.main"));
  const network = pageNetwork(port, scope, root, frame, grant.page_id, route, host, visible);
  const memory = pageMemory(port, scope, root, frame, grant.page_id, pack.plugin_id, route, host, visible);
  const areas = pageFramedAreas(scope, root, frame, visible, uiText.text), owner = frame.title;
  let childSubscribed = false, slotsSubscribed = false;
  const updateSubscription = () => refresh.subscribe(childSubscribed || slotsSubscribed);
  const surfaceSlot = pageSurfaceSlots(port, scope, areas, grant.page_id, JSON.stringify([grant.storage_scope, mount ?? pack.id]), route, host, root, active => { slotsSubscribed = active; updateSubscription(); });
  const returns = pageReturns(port, scope, root, pack, grant.storage_scope, visible);
  const connectionNeed = pageConnectionNeed(port, scope, areas, grant.page_id, route, uiText.text, owner, returns.connection);
  const letter = pageLetter(port, scope, areas, grant.page_id, route, uiText.text, owner, returns.connection);
  const sendCard = pageSendCard(port, scope, areas, grant.page_id, route, uiText.text, owner);
  const checksCard = pageChecksCard(port, scope, areas, grant.page_id, route), surfaceCard = pageSurfaceCard(port, scope, areas, grant.page_id, pack.plugin_id, route);
  const packageInstall = pagePackageInstall(port, scope, areas, grant.page_id, route, uiText.text, () => frame.title,
    surface => location.assign(route("") + "/?openSurface=" + encodeURIComponent(surface)), () => returns.link(new URL(route("/settings/plugins"), location.origin)));
  const connectionSlot = pageConnectionSlot(port, scope, frame, grant.page_id, route);
  const pickFile = pageFilePicker(port, scope, frame, grant.page_id, route, interactionGate.consume);
  const voice = pageVoice(port, scope, frame, visible, interactionGate.consume);
  const pickMaterials = pageMaterialsPicker(port, scope, grant.page_id, route, text => host.showToast?.(text, true), interactionGate.consume);
  const pickSkill = pageSkillPicks(port, scope, frame, grant.page_id, interactionGate.consume);
  const composerSourcePicker = pageComposerSourcePicker(port, scope, frame, pack, grant.page_id, route, visible, interactionGate.consume);
  const composer = task ? () => {} : pageComposer(port, scope, root, frame, pack, visible, () => ownItemTab(root, pack)?.tabId ?? null);
  const openRecord = pageOpenRecords(port, scope, root, pack, visible, ctx.ready);
  const assets = pageFrameAssets(port, scope, root, frame);
  const frameAssetsConsumer = pageFrameAssetsConsumer(port, scope, grant.page_id, route, visible);
  const projectReview = pageProjectReview(port, scope, root, frame, pack.plugin_id, grant.page_id, route, visible, interactionGate.consume);
  const tasks = taskMessages(root, frame, host, pack, scope, port, grant.page_id, route, task);
  const transfer = pageTransfer(port, scope, frame, pack.plugin_id, visible);
  return {
    setChildSubscribed(active: boolean) { childSubscribed = active; updateSubscription(); },
    handlers: {
      contextMessage, toolbar, drafts, navigation, pageMessage, interactionGate, output, dragOut, makeIntake, makeNew, placement,
      presentation, embed, workspaces, modal, reviews, network, memory, surfaceSlot, returns, connectionNeed, letter, sendCard, checksCard, surfaceCard, packageInstall, refresh,
      connectionSlot, pickFile, voice, pickMaterials, pickSkill, composerSourcePicker, composer, openRecord, assets,
      frameAssetsConsumer, projectReview, tasks, transfer, terminal, requests, pasteDialog,
    },
  };
}

export async function mountFrame(
  root: HTMLElement, host: FrameHost, pack: FramePack,
  { task, scope: prepared, own: reloaded }: { task?: TaskFrameContext; scope?: FrameScope; own?: boolean } = {},
): Promise<TaskFrame> {
  const transition = accountTransition();
  if (transition.preparing) throw new Error("Account is switching");
  const route = host.route ?? (path => path), scope = prepared ?? host.mountPluginClient(root);
  if (!scope) throw new Error("View is already mounted");
  const own = reloaded ?? root.dataset.uiClientState !== "loading";
  if (own) setSurfaceState(root, "loading");
  const reload = new Error("View reloaded");
  try {
    scope.assertCurrent();
    const mount = trustedMount(root, pack.plugin_id), slot = embeddedView(root);
    const settingsSlot = mount?.target_slot_id === "workbench.settings";
    const placeKey = () => task ? `task:${pack.plugin_id}/${root.dataset.pluginContribution}`
      : pack.placeKey || root.closest<HTMLElement>("[data-pane-tab]")?.dataset.paneTab
      || (mount ? `${mount.target_slot_id}:${mount.contribution_id}/${mount.surface}` : `surface:${pack.id}`);
    const staticFrame = Boolean(pack.static || root.dataset.pluginStatic === "true");
    const effectivePack: FramePack = staticFrame ? { ...pack, static: true } : pack;
    let closing: Extract<FrameUp, { type: "on-closing" }>["action"] = null;
    const surfacesRead = staticFrame ? Promise.resolve({}) : subjectSurfaces(route, scope);
    surfacesRead.catch(() => undefined);
    const { grant, page } = staticFrame
      ? { grant: { page_id: "", storage_scope: "static:" + pack.plugin_id }, page: undefined }
      : await openFrameGrant(root, effectivePack, scope, route, mount, () => closing);
    const pageRoutes = page?.pageRoutes ?? pack.pageRoutes, content = framePage(root);
    const editor = staticFrame && settingsSlot && content?.editor?.identity.plugin_id === pack.plugin_id ? content.editor : undefined;
    const code = staticFrame ? {} : codePageFiles(page ?? host.page?.() ?? null);
    const surfaces = await surfacesRead;
    scope.assertCurrent();
    if (transition.preparing) throw new Error("Account is switching");
    if (grant.page_id) root.dataset.pluginPage = grant.page_id;
    const storagePrefix = "molis-plugin-page:" + grant.storage_scope + ":";
    const storage = staticFrame ? { localStorage: {}, sessionStorage: {} } : readStoredPrefix(storagePrefix);
    const frame = createPluginFrame(root, effectivePack, settingsSlot), channel = new MessageChannel(), port = channel.port1;
    const businessScope = new Proxy(scope, { get(target, key) {
      if (key === "assertCurrent") return () => { target.assertCurrent(); if (transition.preparing) throw new Error("Account is switching"); };
      return Reflect.get(target, key);
    } });
    let flushSequence = 0, draftsPrepared = false, childConnected = false, childReady = false, childExpanded: string | null = null;
    let pasted: string | null = null, shellRefreshed = false, dismissSlow: (() => void) | undefined;
    businessScope.whenVisible(() => () => { pasted = null; });
    const draftWork = new Set<Promise<void>>(), pageReads = new Map<number, AbortController>();
    const flushes = new Map<number, { resolve(edited: boolean): void; reject(error: Error): void }>();
    const flush = (purpose: TransitionPurpose) => new Promise<boolean>((resolve, reject) => {
      scope.assertCurrent(); draftsPrepared = false;
      if (!childConnected || (staticFrame && !editor)) { resolve(false); return; }
      const id = ++flushSequence; flushes.set(id, { resolve, reject }); port.postMessage({ type: "draft-flush", id, quitting: purpose === "quit" });
    });
    scope.own(transition.page(root, flush, () => scope.dispose(), () => { draftsPrepared = false; flushes.clear(); port.postMessage({ type: "draft-resume" }); }));
    scope.own(() => { for (const pending of flushes.values()) pending.reject(new Error("View closed")); flushes.clear(); for (const c of pageReads.values()) c.abort(); pageReads.clear(); });
    const ownLocalPath = () => {
      if (slot || root.closest("[data-surface-host]")) return "";
      const prefix = route("");
      const pathname = prefix && location.pathname.startsWith(prefix) ? (location.pathname.slice(prefix.length) || "/") : location.pathname;
      return pageRoutes?.length && matchesDeclaredRoute(pathname, pageRoutes) ? pathname : "";
    };
    if (pageRoutes?.length && !slot && !host.side) {
      const notifyOwnUrl = () => { if (!scope.alive) return; const pathname = ownLocalPath(); if (pathname) port.postMessage({ type: "own-url-changed", pathname, hash: location.hash } satisfies FrameDown); };
      scope.listen(window, "popstate", notifyOwnUrl); scope.listen(window, "hashchange", notifyOwnUrl);
    }
    let readyResolve!: () => void, readyReject!: (error: Error) => void;
    const ready = new Promise<void>((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
    // A plugin's own place in the workbench, not a preview, a setting or a view inside another page: there the person is told at the place it belongs to.
    const redraw = async (): Promise<void> => {
      if (!root.isConnected) return;
      clearReload(root);
      scope.dispose();
      try { await mountFrame(root, host, pack, { own: true }); } catch (error) { toastFailure(error); if (root.isConnected) offerReload(root, redraw); }
    };
    // Words on the page that could not be kept stay on it: the person draws it again when they are done with them.
    const again = async () => {
      if (!childReady || await transition.saveBeforeMove(root).catch(() => false)) return redraw();
      // Said beside the button, not in the toast, which now holds 「撤销」.
      offerReload(root, redraw, uiText.text("common.parent.draft-could-not-be-saved-return-page-try"));
    };
    const refused = staticFrame || settingsSlot || slot || task ? undefined : closedPermissionNotice(root, pack.plugin_id, route, again);
    if (refused && grant.version_notice) void (import(settingsPath("version")) as Promise<typeof import("./version-entry.js")>).then(({ versionNotice }) => versionNotice({ root, plugin_id: pack.plugin_id, project_id: host.projectId?.() ?? "", route, again, signal: scope.signal })).catch(() => { /* It adds to the page; the plugin's row in the settings has the same. */ });
    const slow = () => { if (transition.preparing) { deadline = setTimeout(slow, 10000); return; } if (scope.alive && !childReady) dismissSlow = slowSurface(root, uiText.text, () => readyReject(reload)); };
    let deadline = setTimeout(slow, 10000);
    const settleSlow = () => { clearTimeout(deadline); dismissSlow?.(); };
    scope.own(() => { if (closing) collapsePage(root); settleSlow(); readyReject(new Error("View closed")); port.postMessage({ type: "dispose" }); port.close(); frame.remove(); });
    const environment = frameEnvironment(port, scope, root, frame, !staticFrame && !host.side && !slot && !settingsSlot && !task);
    const { handlers, setChildSubscribed } = createFrameHandlers({
      root, frame, host, pack, effectivePack, scope, businessScope, port, route, grant, storagePrefix, staticFrame,
      mount, slot, task, editor: Boolean(editor), placeKey, ready, childReady: () => childReady, environment, getPasted: () => pasted, setPasted: v => { pasted = v; }, ...(refused ? { refused } : {}),
    });
    const state = () => { const shown = environment.visible(); handlers.reviews.sync(shown); handlers.network.sync(); handlers.memory.sync(); handlers.modal.sync(shown); environment.publishState(shown); handlers.refresh.setVisible(shown); };
    const stateChanges = environment.observeState(state);
    scope.whenVisible(() => { state(); handlers.navigation.focus(); return state; });
    const fail = (error: Error) => { settleSlow(); if (own) setSurfaceState(root, "failed"); readyReject(error); };
    const project = (data: UiPageData) => { handlers.assets.project(data); return handlers.connectionSlot.project(data); };
    const bridge = surfaceBridgeConfig(staticFrame ? undefined : host.surfaceBridge);
    const flushBridge = relayFrameEvents(bridge?.events, scope, port, () => childReady);
    port.onmessage = createFrameMessageRouter({
      root, frame, host, pack, effectivePack, scope, businessScope, port, route, grant, storagePrefix, staticFrame, settingsSlot, pageRoutes, editor,
      transition, visible: environment.visible, columnReady: environment.columnReady, own, flushes, draftWork, pageReads, project,
      isDraftsPrepared: () => draftsPrepared, setDraftsPrepared: v => { draftsPrepared = v; },
      setClosing: action => { closing = action; }, setChildReady: () => { childReady = true; environment.reset(); },
      setChildExpanded: value => { childExpanded = value; }, setChildSubscribed,
      takePasted: v => { pasted = v; }, getPasted: () => pasted,
      claimReload: () => { if (!claimShellRefresh(grant.storage_scope, shellRefreshed)) return false; shellRefreshed = true; return true; },
      settleSlow, fail, readyResolve, state, flushBridge, handlers, ...(refused ? { refused } : {}),
    }, slot);
    setupFrameFocusAndSelection(root, frame, pack, scope, port, environment.visible, state, () => stateChanges.takeRecords(), placeKey, () => childExpanded);
    bindFrameDocument(frame, businessScope, challenge => frameDocument(root, effectivePack, challenge, environment.initial, code.module, content, code.style), channel.port2, async () => ({
      initial: content?.query ? project(await readFrameData(root, route, grant.page_id, businessScope, { input: content.request }).catch(error => { refused?.(error); throw error; })) : content?.initial,
      ...(staticFrame ? { static: true, settingsForm: editor?.form } : {}),
      ...(bridge ? { bridge } : {}),
      interactionClaimSecret: handlers.interactionGate.claimSecret,
      readActions: grant.read_actions, teamDrafts: grant.team_drafts, realtime: grant.realtime, mount, subjectSurfaces: surfaces, pluginTitles: readShellPluginTitles(),
      search: slot ? "" : location.search, origin: location.origin, pluginId: pack.plugin_id, bundle: pack.bundle, surface: pack.id,
      ...(code.module ? { module: code.module } : {}), searchRow: pack.searchRow, recordRow: pack.recordRow,
      nativeFiles: Boolean(nativeFileInvoke()), shortcuts: handlers.navigation.shortcuts, bar: task || settingsSlot || slot ? false : barTakes(Boolean(host.side)),
      ...(task ? { task: task.input() } : {}), appearance: environment.initial,
      text: { ...(staticFrame ? { language: displayedLanguage(), owner: pack.plugin_id, packs: editor?.words ?? [] } : await openingFrameLanguage(route(""), grant, pack.plugin_id, businessScope)),
        ...(pageAssistant().name ? { assistant: pageAssistant().name } : {}) },
      itemTab: ownItemTab(root, pack), placeKey: placeKey(),
      projectId: host.projectId?.() ?? "", projectTitle: host.projectTitle?.() ?? "", routePrefix: route(""), side: Boolean(host.side),
      ownPathname: ownLocalPath(), ownHash: ownLocalPath() ? location.hash : "",
      sideHelp: !host.side && !settingsSlot && Boolean(document.querySelector('[data-side-tool="help"]')),
      page: page ?? host.page?.() ?? null, storage,
    }), fail, () => { childConnected = true; });
    frame.style.opacity = "0"; frame.hidden = Boolean(root.dataset.previewTab); root.append(frame);
    await ready;
    return { frame, scope, pageId: grant.page_id, taskInput(input) { if (scope.alive && task) port.postMessage({ type: "task-input", input: { ...input } }); } };
  } catch (error) {
    if (error === reload) { scope.dispose(); return mountFrame(root, host, pack, { task, own }); }
    if (own) setSurfaceState(root, "failed");
    scope.dispose(); throw error;
  }
}
