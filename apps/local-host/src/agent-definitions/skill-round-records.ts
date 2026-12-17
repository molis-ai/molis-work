import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { ObservationSkillStage } from "@molis-ai/molis-work-contracts/services/observation";
import { skillRefKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { liveObservation } from "../observation-live.js";

/**
 * One stage of a running round's Skills, as a work record (63-1). It joins the round by the operation number the round's own records carry, and by
 * the tool attempt where the round's model made the read. What was read is the read's own record at the action exit, so the body is not kept twice.
 */
export function recordSkillStage(home: string, caller: ActionCallContext, stage: ObservationSkillStage, refs: readonly SkillSelection[]): void {
  liveObservation(home)?.sink("agent").bind(caller).record({ fact: "agent.skill", stage, outcome: stage === "rejected_over_limit" ? "refused" : "succeeded",
    subjects: refs.map(ref => ({ kind: "skill", id: skillRefKey(ref) })), detail: { count: refs.length, ...(stage === "offered" ? {} : { picked: "auto" }) },
    ...(stage === "effective" ? { evidence: [{ role: "body", ref: { kind: "missing", reason: "by_rule" } }] } : {}) });
}
