import type { ModelRequestObserved } from "@prologue/sdk";
import type { Sent } from "../model-dispatch.js";
import type { RoundState } from "./prologue-node-kit.js";
import { toolClauses, type ActionLabels } from "./prologue-tool-clauses.js";

/**
 * The transport proves a POST was sent. The SDK later identifies its exact run and the tools it exposed.
 * Either can arrive first on cancellation. While a run has no children its base use can be recorded promptly.
 * When a child shares the parent's authority only the exact run may release its pending pages.
 */
export function modelReceipts(state: Pick<RoundState, "modelRequests">, session: string, parent?: Sent,
  children?: ReadonlyMap<string, Sent>, labels?: ReadonlyMap<string, ActionLabels>, onIdle?: (runId: string) => void, cleanupSignal?: AbortSignal) {
  const lastTools = new WeakMap<Sent, string>();
  return (callId: string, idle: () => boolean) => {
    const branched = Boolean(children?.size);
    if (!parent && !branched && !onIdle) return;
    if (cleanupSignal?.aborted) return;
    let written = false, deliver: (() => void) | undefined;
    const drop = () => {
      state.modelRequests.delete(match);
      cleanupSignal?.removeEventListener("abort", drop);
    };
    const match = (request: ModelRequestObserved) => {
      if (request.callId !== callId) return;
      drop();
      // Host 5 serializes only SDK error fields. Attribute a watchdog cancellation by the exact settled call.
      if (request.sessionId === session && idle()) onIdle?.(request.runId);
      if (request.status === "not-dispatched") return;
      const sent = request.sessionId === session ? parent : children?.get(request.runId);
      if (!sent) return;
      const { toolsHash } = request;
      // Transient SDK bytes are never kept here. The last fingerprint avoids re-reading unchanged schemas.
      const clauses = toolsHash && lastTools.get(sent) === toolsHash ? [] : toolClauses(request, labels?.get(request.sessionId));
      deliver = () => {
        if (branched) sent();
        if (clauses.length) sent(undefined, clauses);
        if (toolsHash) lastTools.set(sent, toolsHash);
      };
      if (written) deliver();
    };
    state.modelRequests.add(match);
    // Fallback cleanup when a round ends without the SDK emitting a matching ModelRequestObserved (P2-10).
    cleanupSignal?.addEventListener("abort", drop, { once: true });
    return () => {
      written = true;
      if (!branched) parent?.();
      deliver?.();
    };
  };
}
