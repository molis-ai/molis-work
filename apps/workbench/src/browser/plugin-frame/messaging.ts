import { connectionSettingsPath } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import type { UiPageMessage, UiPageMessages, UiPageReturns, UiReturnCarry, UiReturnOutcome } from "@molis-ai/molis-work-contracts/platform/ui";
import { accountTransition } from "../account-transition.js";
import { placeOf, returnGo } from "../return-trips.js";
import { fallbackGestureCheck, type FrameGestureCheck, type TakeInteractionCredential } from "./interaction-credential.js";
import { isSafePositiveId } from "./port-rpc.js";
import type { FrameDown, FramePack, FrameScope, FrameUp } from "./types.js";

/* ─── Presentation & declarative link events ─── */

export type PresentationMessage = { type: "presentation"; name: "assistant-message" | "assistant-open" | "assistant-surface-changed" | "placement-result" | "placement-request" | "placement-convert" | "acceptance-review-requested"; value: unknown; credential?: string };

const GESTURE_PRESENTATIONS = new Set<PresentationMessage["name"]>(["assistant-message", "assistant-open", "placement-convert", "placement-request", "acceptance-review-requested"]);

export function childPresentation(port: MessagePort, scope: FrameScope, takeCredential?: TakeInteractionCredential): void {
  const send = (name: PresentationMessage["name"]) => (event: Event) => {
    const credential = GESTURE_PRESENTATIONS.has(name) ? takeCredential?.() : undefined;
    port.postMessage({ type: "presentation", name, value: (event as CustomEvent).detail, ...(credential ? { credential } : {}) } satisfies PresentationMessage);
  };
  scope.listen(window, "molis:assistant-message", send("assistant-message"));
  scope.listen(document, "molis:assistant-open", send("assistant-open"));
  scope.listen(window, "molis:assistant-surface-changed", send("assistant-surface-changed"));
  scope.listen(window, "molis:placement-convert", send("placement-convert"));
  scope.listen(window, "molis:placement-result", send("placement-result"));
  scope.listen(window, "molis:placement-request", send("placement-request"));
  scope.listen(document, "molis:acceptance-review-requested", send("acceptance-review-requested"));
  for (const name of ["input", "pointerdown"]) scope.listen(document, name, event => {
    // The bar's words are copied into the page's own field, and that is nobody's hand on this page: it may be the other half's turn by then.
    if (name === "input" && !event.isTrusted) return;
    // Use the same clock as the parent even when the frame was created later.
    port.postMessage({ type: "interaction", at: performance.timeOrigin + event.timeStamp } satisfies FrameUp);
  });
  scope.listen(document, "click", event => {
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-workbench-item-plugin][data-workbench-item-id]") : null;
    if (!row || event.defaultPrevented) return;
    event.preventDefault();
    port.postMessage({ type: "ui", name: "openItem", args: [row.dataset.workbenchItemPlugin, row.dataset.workbenchItemId, row.dataset.workbenchItemTitle] });
  });
}

export function pagePresentation(scope: FrameScope, frame: HTMLIFrameElement, root: HTMLElement, pack: FramePack, pageId: string, consumeGesture: FrameGestureCheck = fallbackGestureCheck) {
  scope.listen(window, "beforeunload", event => {
    const context = JSON.parse(root.getAttribute("data-assistant-context") ?? "{}") as { unsaved?: unknown; draft_kept?: unknown };
    if (scope.alive && !accountTransition().preparing && context.unsaved === true && context.draft_kept !== true) {
      event.preventDefault(); (event as BeforeUnloadEvent).returnValue = "";
    }
  });
  return (message: PresentationMessage): void => {
    if (!scope.alive || !message.value || typeof message.value !== "object" || Array.isArray(message.value)) return;
    const detail = JSON.parse(JSON.stringify(message.value)) as Record<string, unknown>;
    const gesture = () => scope.visible && document.activeElement === frame && consumeGesture(message.credential, { requireFocus: true });
    if (message.name === "assistant-message") {
      if (!["background", "change", "suggest", "delegate"].includes(String(detail.purpose))) return;
      detail.source = { surface: pack.id, title: root.dataset.workSurfaceLabel ?? pack.id, plugin_id: pack.plugin_id };
      if (!gesture()) { delete detail.card; if (detail.purpose === "delegate") detail.purpose = "suggest"; }
      window.dispatchEvent(new CustomEvent("molis:assistant-message", { detail }));
    } else if (message.name === "assistant-open" && gesture()) {
      detail.source = { surface: pack.id, title: root.dataset.workSurfaceLabel ?? pack.id };
      document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail }));
    } else if (message.name === "assistant-surface-changed") {
      detail.plugin_id = pack.plugin_id;
      window.dispatchEvent(new CustomEvent("molis:assistant-surface-changed", { detail }));
    } else if (message.name === "placement-convert" && gesture()) {
      detail.page_id = pageId;
      window.dispatchEvent(new CustomEvent("molis:placement-convert", { detail }));
    } else if (message.name === "placement-result") window.dispatchEvent(new CustomEvent("molis:placement-result", { detail }));
    else if (message.name === "placement-request" && gesture()) {
      // Whose page asked is the port's to say, never the page's.
      detail.plugin_id = pack.plugin_id;
      window.dispatchEvent(new CustomEvent("molis:placement-request", { detail }));
    }
    else if (message.name === "acceptance-review-requested" && gesture()) {
      const subject = detail.subject as { provider_id?: unknown; subject?: { kind?: unknown; id?: unknown } } | undefined;
      if (subject && subject.provider_id === pack.plugin_id && typeof subject.subject?.kind === "string" && typeof subject.subject?.id === "string") {
        document.dispatchEvent(new CustomEvent("molis:acceptance-review-requested", { detail: { subject } }));
      }
    }
  };
}

/* ─── Side-panel & page messages ─── */

export function childMessages(port: MessagePort): UiPageMessages {
  return {
    send: message => port.postMessage({ type: "page-message", message } satisfies FrameUp),
    listen: receive => {
      const listener = (event: MessageEvent<FrameDown>) => { if (event.data.type === "page-message") receive(event.data.message); };
      port.addEventListener("message", listener); return () => port.removeEventListener("message", listener);
    },
  };
}

export function pageMessages(port: MessagePort, scope: FrameScope, pluginId: string, side: boolean, root: HTMLElement, frame?: HTMLIFrameElement) {
  const send = (message: UiPageMessage) => port.postMessage({ type: "page-message", message } satisfies FrameDown);
  if (side) scope.listen(window, "message", event => {
    const received = event as MessageEvent<UiPageMessage>;
    if (parent === window || received.source !== parent || received.origin !== location.origin) return;
    if (["molis:side-context", "molis:side-shown", "molis:side-context-result"].includes(received.data?.type)) send(received.data);
  });
  else scope.listen(root, "molis:side-context-command", event => {
    const detail = (event as CustomEvent<{ context?: { plugin_id?: string; pane_id?: string } }>).detail;
    const ownPane = root.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane;
    if (event.target === root && scope.visible && detail?.context?.plugin_id === pluginId && ownPane && detail.context.pane_id === ownPane)
      send({ ...detail, type: "molis:side-context-command" });
  });
  const readings = new Map<number, AbortController>();
  const reading = (target: unknown): unknown => {
    const preview = (target as { preview?: unknown } | null)?.preview as { reading?: unknown } & Record<string, unknown> | undefined;
    if (!preview || typeof preview !== "object" || !("reading" in preview)) return target;
    const { reading: number, ...plain } = preview;
    if (side || !Number.isSafeInteger(number) || readings.has(number as number)) return { ...(target as object), preview: plain };
    const controller = new AbortController();
    readings.set(number as number, controller);
    controller.signal.addEventListener("abort", () => readings.delete(number as number), { once: true });
    const back = () => {
      if (controller.signal.aborted || !scope.alive) return;
      if (scope.visible) frame?.focus({ preventScroll: true });
      port.postMessage({ type: "side-reading-back", reading: number as number } satisfies FrameDown);
      controller.abort();
    };
    return { ...(target as object), preview: { ...plain, origin: { signal: controller.signal, back } } };
  };
  const receive = (message: UiPageMessage): void => {
    if (!message || typeof message !== "object") return;
    if (side && ["molis:side-ready", "molis:side-context-command"].includes(message.type)) {
      if (parent !== window) parent.postMessage(message, location.origin);
    } else if (message.type === "molis:side-open") {
      // Never forward `close` from a framed page; a view may only close itself via `close-side` / `molis:side-close` (S-30).
      const { tab, view, target, focus, follow } = message as { tab?: unknown; view?: unknown; target?: unknown; focus?: unknown; follow?: unknown };
      const clean: UiPageMessage = {
        type: "molis:side-open",
        ...(typeof tab === "string" || tab === null ? { tab } : {}),
        ...(typeof view === "string" ? { view } : {}),
        ...(target !== undefined ? { target: reading(target) } : {}),
        ...(typeof focus === "boolean" ? { focus } : {}),
        ...(follow === true ? { follow } : {}),
      };
      if (side && parent !== window && scope.visible) parent.postMessage(clean, location.origin);
      else if (!side && scope.visible) document.dispatchEvent(new CustomEvent("molis:side-open", { detail: clean }));
    } else if (!side && message.type === "molis:side-context-result") {
      if (scope.visible) root.dispatchEvent(new CustomEvent("molis:side-context-result", { bubbles: true, detail: message }));
    }
  };
  return Object.assign(receive, {
    endReading: (number: unknown) => { if (Number.isSafeInteger(number)) readings.get(number as number)?.abort(); },
    endAll: () => { for (const each of [...readings.values()]) each.abort(); },
  });
}

/* ─── Settings return trips ─── */

const RETURNS_UNAVAILABLE = "Unavailable";

function outerDocument(): Document {
  try { if (window.top && window.top !== window) return window.top.document; } catch { /* A cross-origin embedder keeps its own documents. */ }
  return document;
}

export function openSettings(url: URL, trip: Record<string, unknown> = {}): void {
  outerDocument().dispatchEvent(new CustomEvent("molis-work:open-settings-path", { detail: { href: url.href, ...trip } }));
}

type Claimed = { status: "ready" | "not_ready"; carry: UiReturnCarry } | { open: string } | null;

export function pageReturns(port: MessagePort, scope: FrameScope, root: HTMLElement, pack: FramePack, storageScope: string, visible: () => boolean) {
  const mount = crypto.randomUUID(), surface = root.dataset.workSurface || pack.id, outer = outerDocument();
  const from = () => ({ kind: "page", mount, scope: storageScope, plugin: pack.plugin_id, surface, place: placeOf(root, surface) });
  const claim = (ask: { return_id?: string; drop?: true }): Claimed => {
    const detail: Record<string, unknown> = { ...ask, origin: { scope: storageScope, surface, place: placeOf(root, surface) } };
    outer.dispatchEvent(new CustomEvent("molis-work:return-claim", { detail }));
    const answer = detail.answer as Claimed | undefined;
    return answer && typeof answer === "object" ? answer : null;
  };
  const answer = (id: number, result: { outcome?: UiReturnOutcome | null; error?: string }) => {
    if (scope.alive) port.postMessage({ type: "return-result", id, ...result } satisfies FrameDown);
  };
  const outcome = (got: Claimed): UiReturnOutcome | null => got && "status" in got ? { status: got.status, carry: got.carry ?? {} } : null;
  type Going = { id: number; carry: UiReturnCarry; finish(result: { outcome?: UiReturnOutcome | null; error?: string }): void };
  const goes = new Map<string, Going>();
  let arrived: { id: number; trip?: string } | null = null, asked = false;
  const finishArrived = (result: UiReturnOutcome | null) => { if (!arrived) return; answer(arrived.id, { outcome: result }); arrived = null; };
  const tryArrived = () => {
    if (!arrived || !visible()) return;
    const got = claim({});
    if (got && "open" in got) arrived.trip = got.open; else finishArrived(outcome(got));
  };
  const tryGo = (returnId: string) => {
    const waiting = goes.get(returnId), got = waiting ? claim({ return_id: returnId }) : null;
    if (waiting && got && "status" in got) { goes.delete(returnId); waiting.finish({ outcome: outcome(got) }); }
  };
  scope.listen(outer, "molis-work:return-settled", event => {
    const detail = (event as CustomEvent<{ return_id?: unknown; status?: unknown }>).detail, returnId = detail?.return_id;
    if (typeof returnId !== "string") return;
    const waiting = goes.get(returnId);
    if (waiting && detail?.status === "refused") { goes.delete(returnId); waiting.finish({ error: RETURNS_UNAVAILABLE }); }
    else if (waiting && detail?.status === "ended") { goes.delete(returnId); waiting.finish({ outcome: { status: "not_ready", carry: waiting.carry } }); }
    else if (waiting) tryGo(returnId);
    else if (arrived && detail?.status === "ended" && arrived.trip === returnId) finishArrived(null);
    else tryArrived();
  });
  scope.whenVisible(() => { for (const returnId of [...goes.keys()]) tryGo(returnId); tryArrived(); return () => undefined; });
  scope.own(() => {
    for (const returnId of goes.keys()) claim({ return_id: returnId, drop: true });
    goes.clear(); arrived = null;
  });
  const trip = (path: string, need: Record<string, unknown>, going: Going) => {
    const returnId = crypto.randomUUID();
    goes.set(returnId, going);
    openSettings(new URL(path, location.origin), { return_id: returnId, need, from: from(), ...(going.id ? { carry: going.carry } : {}) });
    if (goes.has(returnId) && !claim({ return_id: returnId })) { goes.delete(returnId); going.finish({ error: RETURNS_UNAVAILABLE }); }
  };
  return {
    link: (url: URL) => openSettings(url, { from: from() }),
    connection(service_id: string, slot: { slot_id: string; record_key?: string } | null, back: () => void) {
      const need = service_id === "model-api"
        ? { kind: "model" }
        : { kind: "connection", service_id, ...(slot ? { slot } : {}) };
      trip(connectionSettingsPath(service_id), need, { id: 0, carry: {}, finish: back });
    },
    receive(message: Extract<FrameUp, { type: "return-go" | "return-arrived" | "return-abort" }>) {
      if (message.type === "return-go") {
        const request = returnGo(message), id = Number.isSafeInteger(message.id) ? message.id : 0;
        if (!request || !visible() || !scope.alive) { if (id > 0) answer(id, { error: RETURNS_UNAVAILABLE }); return; }
        trip("/settings/models", request.need, { id: request.id, carry: request.carry, finish: result => answer(request.id, result) });
        return;
      }
      if (message.type === "return-abort") {
        for (const [returnId, waiting] of goes) if (waiting.id && waiting.id === message.id) { goes.delete(returnId); claim({ return_id: returnId, drop: true }); }
        return;
      }
      if (!isSafePositiveId(message.id)) return;
      if (asked) { answer(message.id, { outcome: null }); return; }
      asked = true; arrived = { id: message.id }; tryArrived();
    },
  };
}

export function childReturns(port: MessagePort, scope: FrameScope): UiPageReturns {
  let sequence = 0;
  const pending = new Map<number, { resolve(value: UiReturnOutcome | null): void; reject(error: Error): void; arrived: boolean }>();
  const abort = () => new DOMException("The view closed", "AbortError");
  scope.own(() => { for (const entry of pending.values()) entry.arrived ? entry.resolve(null) : entry.reject(abort()); pending.clear(); });
  port.addEventListener("message", (event: MessageEvent<FrameDown>) => {
    if (event.data.type !== "return-result") return;
    const entry = pending.get(event.data.id);
    if (!entry) return;
    pending.delete(event.data.id);
    if (event.data.error) entry.reject(new Error(RETURNS_UNAVAILABLE)); else entry.resolve(event.data.outcome ?? null);
  });
  const send = (message: FrameUp) => { try { port.postMessage(message); return true; } catch { return false; } };
  return {
    go: (need, carry, options) => new Promise<UiReturnOutcome>((resolve, reject) => {
      const signal = options?.signal;
      if (!scope.alive || signal?.aborted) { reject(abort()); return; }
      const id = ++sequence;
      pending.set(id, { resolve: value => value ? resolve(value) : reject(new Error(RETURNS_UNAVAILABLE)), reject, arrived: false });
      signal?.addEventListener("abort", () => {
        if (!pending.delete(id)) return;
        send({ type: "return-abort", id }); reject(abort());
      }, { once: true });
      if (!send({ type: "return-go", id, need, ...(carry === undefined ? {} : { carry }) })) { pending.delete(id); reject(new Error(RETURNS_UNAVAILABLE)); }
    }),
    arrived: () => new Promise<UiReturnOutcome | null>((resolve, reject) => {
      if (!scope.alive) { resolve(null); return; }
      const id = ++sequence;
      pending.set(id, { resolve, reject, arrived: true });
      if (!send({ type: "return-arrived", id })) { pending.delete(id); resolve(null); }
    }),
  };
}
