import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ObservationBackgroundOrigin } from "@molis-ai/molis-work-contracts/services/observation";
import { currentCallId } from "@molis-ai/molis-work-kernel";
import { promptIncludesCache, runtimeFailureClass, usageFactDetail } from "@molis-ai/molis-work-service-agent-host";
import type { HostTextReceipt, HostTextRequestOptions } from "./host-complete-text.js";
import { liveObservation } from "./observation-live.js";

export type HostTextObservationOrigin = ActionCallContext | ObservationBackgroundOrigin;

/** Background/host origin for single-call AI sites that run outside a direct `ActionCallContext`. */
export function hostTextOrigin(fields: {
  readonly actor_id?: string;
  readonly project_id?: string | null;
  readonly entry?: ObservationBackgroundOrigin["entry"];
  readonly call_id?: string;
  readonly install_id?: string;
} = {}): ObservationBackgroundOrigin {
  const call_id = fields.call_id ?? currentCallId();
  return {
    kind: "background",
    entry: fields.entry ?? "agent",
    actor_id: fields.actor_id ?? LOCAL_PERSON_ACTOR_ID,
    project_id: fields.project_id ?? null,
    ...(call_id ? { call_id } : {}),
    ...(fields.install_id ? { install_id: fields.install_id } : {}),
  };
}

/** Extract the prompt id from a register key (`<owner_id>/<prompt_id>`). */
export function promptIdFromKey(key: string): string {
  const slash = key.indexOf("/");
  return slash >= 0 ? key.slice(slash + 1) : key;
}

/** Compose multiple receipt listeners without dropping any. */
export function mergeHostTextReceipts(
  ...handlers: ReadonlyArray<HostTextRequestOptions["onReceipt"] | undefined>
): HostTextRequestOptions["onReceipt"] {
  const active = handlers.filter((fn): fn is NonNullable<HostTextRequestOptions["onReceipt"]> => fn !== undefined);
  if (!active.length) return undefined;
  if (active.length === 1) return active[0];
  return receipt => { for (const fn of active) fn(receipt); };
}

/** Bounded text calls use the same work records as Agent runs. The calling action or origin gives each receipt its project and entry. */
export function observeHostTextUsage(home: string, caller: HostTextObservationOrigin, promptId: string): HostTextRequestOptions["onReceipt"] {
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
