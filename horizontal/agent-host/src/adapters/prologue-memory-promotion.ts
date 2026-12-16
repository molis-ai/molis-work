import type { MemoryCallerContext, MemoryPromotionIdentity, MemoryPromotionPolicy } from "@prologue/sdk";
import type { AgentMemoryCaller, AgentMemoryPromotion, AgentMemoryPromotionIdentity } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import { candidateView, fromSdkMemoryMeta, sourceSnapshotView } from "./prologue-memory-values.js";

const identity = (input: MemoryPromotionIdentity): AgentMemoryPromotionIdentity => ({ operation_id: input.operationId,
  candidate: { candidate_id: input.candidate.ref.id, version: input.candidate.version }, policy: input.policy, version: input.version });

/**
 * Only converts the App policy's decision. The SDK commits a promotion in one step after `decide`; the App's own history of
 * it is written by the memory owner that asked for the promotion, once the call returns (no hook, no SDK-side journal).
 */
export function prologueMemoryPromotion(promotion: AgentMemoryPromotion,
  callerFor: (context?: MemoryCallerContext) => Promise<AgentMemoryCaller | undefined>): MemoryPromotionPolicy {
  if (typeof promotion.decide !== "function") throw agentErrors.capability_unavailable("Memory promotion policy lacks a decision function", { key: "common.error.invalid" });
  const decide = promotion.decide.bind(promotion);
  return {
    policy: promotion.policy, version: promotion.version,
    async decide(input) {
      const bound = await callerFor(input.context);
      if (!bound) throw agentErrors.capability_unavailable("Memory promotion lacks a trusted caller", { key: "common.error.invalid" });
      // Callback code receives a separate projection, never the ALS binding itself.
      return decide(structuredClone(bound), { ...identity(input), proposed: candidateView(input.proposed),
        sources: input.sources.map(sourceSnapshotView), desired: { kind: input.desired.kind, change: { text: input.desired.change.text,
          ...(input.desired.change.origin === undefined ? {} : { origin: input.desired.change.origin }),
          ...(input.desired.change.meta === undefined ? {} : { meta: fromSdkMemoryMeta(input.desired.change.meta) }) },
          ...(input.desired.target ? { target: { memory_id: input.desired.target.ref.id, expected_version: input.desired.target.expectedVersion } } : {}) },
        ...(input.signal ? { signal: input.signal } : {}) });
    },
  };
}
