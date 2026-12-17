import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { promptIncludesCache, runtimeFailureClass, usageFactDetail } from "@molis-ai/molis-work-service-agent-host";
import type { HostTextReceipt, HostTextRequestOptions } from "./host-complete-text.js";
import { liveObservation } from "./observation-live.js";

/** Bounded text calls use the same work records as Agent runs. The calling action gives each receipt its project and entry. */
export function observeHostTextUsage(home: string, caller: ActionCallContext, promptId: string): HostTextRequestOptions["onReceipt"] {
  const recorder = liveObservation(home)?.sink("agent").bind(caller);
  if (!recorder) return undefined;
  return ({ run_ref, attempts }: HostTextReceipt) => {
    // One record per request actually sent (104-1): the model it went to, whether it was the first, a retry or the backup, the
    // model that answered and its usage. A send refused before it left has no record.
    for (const attempt of attempts) {
      recorder.record({
        fact: "agent.usage", stage: "inference", outcome: attempt.outcome === "completed" ? "succeeded" : attempt.outcome === "cancelled" ? "cancelled" : "failed",
        work: { run_id: run_ref.id },
        conditions: { model: { provider: attempt.protocol, model_id: attempt.model } },
        detail: {
          prompt_id: promptId, prompt_includes_cache: attempt.usage.promptIncludesCache ?? promptIncludesCache(attempt.protocol),
          call_id: attempt.callId, attempt: attempt.sequence, attempt_kind: attempt.kind,
          ...(attempt.reportedModel ? { reported_model: attempt.reportedModel } : {}),
          ...(attempt.outcome === "failed" ? { failure_code: attempt.failure.code, failure_class: runtimeFailureClass(attempt.failure.code, { status: attempt.failure.status }) } : {}),
          ...usageFactDetail(attempt.usage),
        },
      });
    }
  };
}
