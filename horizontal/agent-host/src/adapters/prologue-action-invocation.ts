import { ActionError, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionClient } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk/execution";
import { createPrologueError, type ToolRunner } from "@prologue/sdk";
import type { PrologueActionReviews } from "./prologue-action-reviews.js";
import { accountPostQuery, actionReads } from "./prologue-gateway-declared.js";

type HeldReview = ReturnType<PrologueActionReviews["forCall"]>;
export interface ActionToolExecution {
  signal: AbortSignal;
  dispatchWrite<T>(name: string, send: () => Promise<T>, review?: HeldReview): Promise<T>;
  invoke(client: AgentActionClient, view: ActionView, input: unknown, review?: HeldReview): Promise<unknown>;
}

/** Stop waiting even during discovery or a provider that ignores abort. Only a dispatched write needs its original receipt. */
export async function runActionTool(call: Parameters<ToolRunner>[0], runSignal: AbortSignal | undefined,
  run: (execution: ActionToolExecution) => Promise<string>, reviews?: PrologueActionReviews): Promise<string> {
  const controller = new AbortController();
  const stop = () => controller.abort(new ActionError("actions.cancelled", "Agent action cancelled"));
  const unsubscribe = call.abort?.subscribe(stop);
  if (call.abort?.requested()) stop();
  const signal = AbortSignal.any([controller.signal, ...call.signal ? [call.signal] : [], ...runSignal ? [runSignal] : []]);
  const lifetime = createExecutionLifetime({ signal });
  let write: { name: string; result?: Promise<unknown>; review?: HeldReview } | undefined;
  const dispatchWrite: ActionToolExecution["dispatchWrite"] = <T>(name: string, send: () => Promise<T>, review?: HeldReview) => {
    signal.throwIfAborted();
    write = { name, review };
    const result = send();
    write.result = result;
    return result;
  };
  const invoke: ActionToolExecution["invoke"] = async (client, view, input, review) => {
    signal.throwIfAborted();
    const reference = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
    const ms = view.action.execution?.timeout_ms;
    // Fixed tools already register the owner's deadline with the SDK. A gateway selects its owner only at invocation.
    const deadline = ms !== undefined && ms < (call.registration?.timeoutMs ?? Infinity)
      ? createExecutionLifetime({ timeout: { milliseconds: ms, reason: new ActionError("actions.timeout", "The action reached its declared time limit.") } })
      : undefined;
    const expire = () => controller.abort(deadline!.signal.reason);
    deadline?.signal.addEventListener("abort", expire, { once: true });
    try {
      const send = () => client.invoke(reference, input, signal, undefined, review?.control);
      const result = actionReads(view) && !review ? send() : dispatchWrite(`${view.provider.title} · ${view.action.title}`, send, review);
      // Both continuations stay attached to the original call, including when it aborts synchronously inside invoke.
      return await lifetime.wait(result);
    } catch (error) {
      if (error instanceof ActionError && error.code === "service.review_required" && !review && accountPostQuery(view)) {
        await reviews?.noteRefusedQuery(call.callId, reference, input, error);
        throw createPrologueError("HOST_RESPONSE_INVALID", `${error.code}: Nothing was sent. Call change-capability with the same input and identity ${JSON.stringify(reference)} for the person's approval.`);
      }
      throw error;
    } finally {
      // Disarming the timer must not abort a stream or BlobHandle returned by the owner.
      deadline?.signal.removeEventListener("abort", expire);
      deadline?.dispose();
    }
  };
  try {
    signal.throwIfAborted();
    const value = await lifetime.wait(run({ signal, dispatchWrite, invoke }));
    signal.throwIfAborted();
    return value;
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    if (error instanceof ActionError && code === "actions.outcome_unknown") {
      throw createPrologueError("EFFECT_RECONCILE_REQUIRED", `${error.code}: ${error.message}`);
    }
    if (write && (signal.aborted || code === "actions.timeout")) {
      if (write.result) write.review?.keepLateResult?.(write.result);
      throw createPrologueError("EFFECT_RECONCILE_REQUIRED", `actions.outcome_unknown: "${write.name}" was sent but did not finish (it was stopped or reached its declared time limit); it may or may not have taken effect. Do not submit it again: first check the original result or read the object back and tell the person what happened.`);
    }
    if (error instanceof ActionError && code === "actions.timeout") throw createPrologueError("TOOL_TIMEOUT", error.message);
    if (signal.aborted) throw createPrologueError("CANCELLED", "The action was cancelled.");
    throw error;
  } finally {
    lifetime.dispose();
    unsubscribe?.();
  }
}
