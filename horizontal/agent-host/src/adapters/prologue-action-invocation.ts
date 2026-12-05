import { ActionError, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionClient } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk/execution";
import { createPrologueError, type ToolRunner } from "@prologue/sdk";
import type { PrologueActionReviews } from "./prologue-action-reviews.js";
import { actionReads } from "./prologue-gateway-declared.js";

type HeldReview = ReturnType<PrologueActionReviews["forCall"]>;
export interface ActionToolExecution {
  signal: AbortSignal;
  invoke(client: AgentActionClient, view: ActionView, input: unknown, review?: HeldReview): Promise<unknown>;
}

/** Stop waiting even during discovery or a provider that ignores abort. Only a dispatched write needs its original receipt. */
export async function runActionTool(call: Parameters<ToolRunner>[0], runSignal: AbortSignal | undefined,
  run: (execution: ActionToolExecution) => Promise<string>): Promise<string> {
  const controller = new AbortController();
  const stop = () => controller.abort(new ActionError("actions.cancelled", "Agent action cancelled"));
  const unsubscribe = call.abort?.subscribe(stop);
  call.signal?.addEventListener("abort", stop, { once: true });
  runSignal?.addEventListener("abort", stop, { once: true });
  if (call.signal?.aborted || runSignal?.aborted || call.abort?.requested()) stop();
  const signal = controller.signal;
  const lifetime = createExecutionLifetime({ signal });
  let write: { view: ActionView; result: Promise<unknown>; review?: HeldReview } | undefined;
  const invoke: ActionToolExecution["invoke"] = async (client, view, input, review) => {
    signal.throwIfAborted();
    const reference = { capability_id: view.capability_id, version: view.version, provider_id: view.provider.provider_id };
    const ms = view.action.execution?.timeout_ms;
    // Fixed tools already register the owner's deadline with the SDK. A gateway selects its owner only at invocation.
    const deadline = ms !== undefined && ms < (call.registration?.timeoutMs ?? Infinity)
      ? createExecutionLifetime({ signal, timeout: { milliseconds: ms, reason: new ActionError("actions.timeout", "The action reached its declared time limit.") } })
      : undefined;
    try {
      const result = client.invoke(reference, input, deadline?.signal ?? signal, undefined, review?.control);
      if (!actionReads(view)) write = { view, result, review };
      // Both continuations stay attached to the original call, including when it aborts synchronously inside invoke.
      return await (deadline ?? lifetime).wait(result);
    } finally { deadline?.dispose(); }
  };
  try {
    signal.throwIfAborted();
    const value = await lifetime.wait(run({ signal, invoke }));
    signal.throwIfAborted();
    return value;
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    if (error instanceof ActionError && code === "actions.outcome_unknown") {
      throw createPrologueError("EFFECT_RECONCILE_REQUIRED", `${error.code}: ${error.message}`);
    }
    if (write && (signal.aborted || code === "actions.timeout" || code === "actions.output_invalid_after_effect")) {
      if (signal.aborted || code === "actions.timeout") write.review?.keepLateResult?.(write.result);
      const reason = code === "actions.output_invalid_after_effect" ? "its result was invalid" : "it was stopped or reached its declared time limit";
      throw createPrologueError("EFFECT_RECONCILE_REQUIRED", `actions.outcome_unknown: "${write.view.provider.title} · ${write.view.action.title}" was sent but did not finish (${reason}); it may or may not have taken effect. Do not submit it again: first check the original result or read the object back and tell the person what happened.`);
    }
    if (signal.aborted) throw createPrologueError("CANCELLED", "The action was cancelled.");
    if (error instanceof ActionError && code === "actions.timeout") throw createPrologueError("TOOL_TIMEOUT", error.message);
    throw error;
  } finally {
    lifetime.dispose();
    unsubscribe?.();
    call.signal?.removeEventListener("abort", stop);
    runSignal?.removeEventListener("abort", stop);
  }
}
