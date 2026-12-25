import type { UiPageReviewOutcome, UiPageReviewQuery, UiPageReviews, UiPageView } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AgentReviewDecisionInput, AgentReviewReceipt } from "@molis-ai/molis-work-contracts/services/agent-host";
import { childPlaces } from "./over-frame.js";
import type { FrameDown, FrameScope, FrameUp, SurfaceSlotDown, SurfaceSlotUp } from "./types.js";

/**
 * A conversation that follows its newest line has grown by a review card, and nothing it says changed to tell it: without this the card
 * stands cut off at its foot until something else is drawn there, and then moves up under the person about to press it.
 */
export function keepLatest(card: HTMLElement): void {
  const conversation = card.closest<HTMLElement>("[data-follow=following]");
  if (conversation) window.molisFollow?.(conversation).pin();
}

/** The room a review card takes in the page. */
function takeRoom(element: HTMLElement, height: number): void {
  element.style.height = Math.max(0, height) + "px";
  keepLatest(element);
}

/** The page owns only the empty slot. Review text, controls and receipts never cross this channel. */
export function childReviews(port: MessagePort, scope: FrameScope): UiPageReviews<HTMLElement> {
  let sequence = 0;
  const slots = new Map<number, { element: HTMLElement; query: string; onDecision?: (outcome: UiPageReviewOutcome) => void;
    stop?: () => void; signal?: AbortSignal; nonce: number; pending: { nonce: number; resolve(): void; reject(error: Error): void }[] }>();
  const close = (id: number, keepHeight = false) => {
    const entry = slots.get(id); if (!entry) return;
    for (const pending of entry.pending) pending.resolve();
    entry.stop?.(); slots.delete(id); places.untrack(id);
    if (!keepHeight) entry.element.style.removeProperty("height");
    port.postMessage({ type: "review-close", id } satisfies FrameUp);
  };
  const places = childPlaces(scope, (id, box) => port.postMessage({ type: "review-layout", id, box } satisfies FrameUp), id => close(id));
  scope.own(() => { for (const id of slots.keys()) close(id); });
  port.addEventListener("message", (event: MessageEvent<FrameDown>) => {
    const message = event.data;
    if (message.type !== "review-size" && message.type !== "review-shown" && message.type !== "review-decided") return;
    const entry = slots.get(message.id); if (!entry) return;
    if (message.type === "review-size") takeRoom(entry.element, message.height);
    else if (message.type === "review-decided") entry.onDecision?.(message.outcome);
    else {
      places.resend(message.id);
      const settled = entry.pending.filter(pending => pending.nonce <= message.nonce);
      entry.pending = entry.pending.filter(pending => pending.nonce > message.nonce);
      for (const pending of settled) { if (message.error) pending.reject(new Error(message.error)); else pending.resolve(); }
    }
  });
  return { show(element, query, options = {}) {
    if (!scope.alive || options.signal?.aborted) return Promise.resolve();
    let found = [...slots].find(([, slot]) => slot.element === element);
    if (!found) {
      const id = ++sequence, entry = { element, query: "", nonce: 0, pending: [] };
      slots.set(id, entry); places.track(id, element); found = [id, entry];
    }
    const [id, entry] = found;
    const value = JSON.stringify(query);
    if (entry.query !== value) { entry.query = value; places.resend(id); }
    entry.onDecision = options.onDecision; element.hidden = false;
    const nonce = ++entry.nonce;
    const waiting = new Promise<void>((resolve, reject) => entry.pending.push({ nonce, resolve, reject }));
    if (entry.signal !== options.signal) {
      entry.stop?.(); entry.signal = options.signal;
      const abort = () => close(id, scope.alive && document.body.hidden);
      options.signal?.addEventListener("abort", abort, { once: true });
      entry.stop = () => options.signal?.removeEventListener("abort", abort);
    }
    port.postMessage({ type: "review-show", id, nonce, query } satisfies FrameUp);
    return waiting;
  } };
}

/** The child owns only an empty element and receives no state about the objects in it. */
export function childSurfaceSlots(port: MessagePort, scope: FrameScope): UiPageView<HTMLElement>["surfaceSlot"] {
  let sequence = 0;
  const mounts = new Map<number, { element: HTMLElement; resolve(): void; reject(error: Error): void }>();
  const send = (message: SurfaceSlotUp) => port.postMessage(message);
  const close = (id: number) => {
    const mount = mounts.get(id);
    if (!mount) return;
    mounts.delete(id); places.untrack(id);
    mount.element.style.removeProperty("height");
    mount.reject(new DOMException("Slot closed", "AbortError"));
    send({ type: "surface-slot-close", id });
  };
  const places = childPlaces(scope, (id, box) => send({ type: "surface-slot-layout", id, box }), close, "framed");
  scope.own(() => { for (const id of mounts.keys()) close(id); });
  port.addEventListener("message", (event: MessageEvent<SurfaceSlotDown>) => {
    const message = event.data;
    if (message.type !== "surface-slot-ready" && message.type !== "surface-slot-size") return;
    const mount = mounts.get(message.id);
    if (!mount) return;
    if (message.type === "surface-slot-size") mount.element.style.height = Math.max(0, message.height) + "px";
    else if (message.error) { mount.reject(new Error("Surface slot unavailable")); close(message.id); }
    else { mount.resolve(); places.resend(message.id); }
  });
  return (element, options) => {
    if (!scope.alive) return { ready: Promise.reject(new DOMException("Page closed", "AbortError")), dispose() {} };
    for (const [id, old] of mounts) if (old.element === element) close(id);
    if (!Array.isArray(options.subjects))
      return { ready: Promise.reject(new Error("Surface slot unavailable")), dispose() {} };
    const id = ++sequence;
    const ready = new Promise<void>((resolve, reject) => {
      mounts.set(id, { element, resolve, reject });
      try { send({ type: "surface-slot-open", id, slot_id: options.slot_id, subjects: options.subjects }); }
      catch { reject(new Error("Surface slot unavailable")); close(id); return; }
      places.track(id, element);
    });
    return { ready, dispose: () => close(id) };
  };
}

export interface HostReviewFactory {
  (host: { mountPluginClient(root: HTMLElement): FrameScope | null; route(path: string): string; headers(): Record<string, string>;
    decide?(input: Omit<AgentReviewDecisionInput, "actor_id">, signal: AbortSignal): Promise<{ receipt: AgentReviewReceipt }>;
    permission?(trigger: HTMLElement, id: string, version: string): Promise<boolean>;
    confirm(message: string): Promise<boolean>; onDecision(result: { error?: string | null; receipt?: { status?: string; effect_uncertain?: unknown; effect_error?: unknown; reconciliation?: unknown; effect_settled?: boolean } | null }): void }):
    (container: HTMLElement, refs: { run_id: string }[], session: string | null, workspace: string | null,
      query: Pick<UiPageReviewQuery, "runSession" | "handing" | "limit">, control: { lifetime: FrameScope; signal: AbortSignal }) => Promise<void>;
}
