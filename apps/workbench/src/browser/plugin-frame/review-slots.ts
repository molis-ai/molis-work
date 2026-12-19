import type { UiPageReviews, UiPageReviewQuery, UiPageReviewOutcome } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AgentReviewDecisionInput, AgentReviewReceipt } from "@molis-ai/molis-work-contracts/services/agent-host";
import { childPlaces } from "./over-frame.js";
import type { FrameDown, FrameScope, FrameUp } from "./types.js";

/** The page owns only the empty slot. Review text, controls and receipts never cross this channel. */
export function childReviews(port: MessagePort, scope: FrameScope): UiPageReviews<HTMLElement> {
  let sequence = 0;
  const slots = new Map<number, { element: HTMLElement; query: string; onDecision?: (outcome: UiPageReviewOutcome) => void;
    stop?: () => void; signal?: AbortSignal; nonce: number; pending: { nonce: number; resolve(): void; reject(error: Error): void }[] }>();
  const close = (id: number, keepHeight = false) => {
    const entry = slots.get(id); if (!entry) return;
    for (const pending of entry.pending) pending.resolve();
    entry.stop?.();
    slots.delete(id); places.untrack(id);
    if (!keepHeight) entry.element.style.removeProperty("height");
    port.postMessage({ type: "review-close", id } satisfies FrameUp);
  };
  const places = childPlaces(scope, (id, box) => port.postMessage({ type: "review-layout", id, box } satisfies FrameUp), id => close(id));
  scope.own(() => { for (const id of slots.keys()) close(id); });
  port.addEventListener("message", (event: MessageEvent<FrameDown>) => {
    const message = event.data;
    if (message.type !== "review-size" && message.type !== "review-shown" && message.type !== "review-decided") return;
    const entry = slots.get(message.id); if (!entry) return;
    if (message.type === "review-size") entry.element.style.height = Math.max(0, message.height) + "px";
    else if (message.type === "review-decided") entry.onDecision?.(message.outcome);
    else {
      // An answer settles the shows up to the one it names; a later show of the same slot keeps waiting for its own (BL-1016).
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
      // A temporary cover ends the trusted slot but leaves room at the reader's scroll position.
      const abort = () => close(id, scope.alive && document.body.hidden);
      options.signal?.addEventListener("abort", abort, { once: true });
      entry.stop = () => options.signal?.removeEventListener("abort", abort);
    }
    port.postMessage({ type: "review-show", id, nonce, query } satisfies FrameUp);
    return waiting;
  } };
}

export interface HostReviewFactory {
  (host: { mountPluginClient(root: HTMLElement): FrameScope | null; route(path: string): string; headers(): Record<string, string>;
    /** Host-only routing to an original owner; never included in the plugin page bridge. */
    decide?(input: Omit<AgentReviewDecisionInput, "actor_id">, signal: AbortSignal): Promise<{ receipt: AgentReviewReceipt }>;
    permission?(trigger: HTMLElement, id: string, version: string): Promise<boolean>;
    confirm(message: string): Promise<boolean>; onDecision(result: {error?: string | null; receipt?: {status?: string; effect_uncertain?: unknown; effect_error?: unknown; reconciliation?: unknown; effect_settled?: boolean} | null}): void }):
    (container: HTMLElement, refs: {run_id: string}[], session: string | null, workspace: string | null,
      query: Pick<UiPageReviewQuery, "runSession" | "limit">, control: {lifetime: FrameScope; signal: AbortSignal}) => Promise<void>;
}
