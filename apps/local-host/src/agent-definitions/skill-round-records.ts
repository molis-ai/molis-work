import { AsyncLocalStorage } from "node:async_hooks";
import { resolve } from "node:path";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { ObservationRecorder, ObservationSkillStage, ObservationSubject } from "@molis-ai/molis-work-contracts/services/observation";
import { skillRefKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { withToolAttempt } from "@molis-ai/molis-work-service-observation";
import { liveObservation } from "../observation-live.js";

/** R8: Match `SkillCatalog`'s `ROUNDS_KEPT = 512` bound so aborted pre-start round listings never grow unboundedly. */
const MAX_PENDING_OFFERED = 512;
const pendingOffered = new Map<string, Map<string, SkillSelection>>();
const activeToolAttempt = new AsyncLocalStorage<{ readonly run_id: string; readonly tool_call_id: string }>();

const pendingKey = (home: string, callId: string): string => `${resolve(home)}\0${callId}`;

/** Wraps `withToolAttempt` so `recordSkillStage` can tell a running round's tool call from pre-start role-skill assembly. */
export function withSkillToolAttempt<T>(attempt: { readonly run_id: string; readonly tool_call_id: string }, run: () => Promise<T>): Promise<T> {
  return withToolAttempt(attempt, () => activeToolAttempt.run(attempt, run));
}

/**
 * One stage of a running round's Skills, as a work record (63-1). It joins the round by the run id and operation number the round's own records
 * carry, and by the tool attempt where the round's model made the read. Pre-start `offered` listings (before `run_id` exists) wait under the
 * round's `call_id` until `observeRun` starts and stamps the round's `run_id`, so `group_by: "run" | "role" | "prompt"` never drops them.
 * What was read is the read's own record at the action exit, so the body is not kept twice.
 */
export function recordSkillStage(home: string, caller: ActionCallContext, stage: ObservationSkillStage, refs: readonly SkillSelection[], runId?: string): void {
  if (!refs.length) return;
  if (stage === "offered" && !runId && !activeToolAttempt.getStore() && caller.skill_round?.assembled !== undefined && caller.call_id) {
    const key = pendingKey(home, caller.call_id);
    let held = pendingOffered.get(key);
    if (!held) {
      if (pendingOffered.size >= MAX_PENDING_OFFERED) pendingOffered.delete(pendingOffered.keys().next().value!);
      pendingOffered.set(key, held = new Map());
    }
    for (const ref of refs) held.set(skillRefKey(ref), ref);
    return;
  }
  liveObservation(home)?.sink("agent").bind(caller).record({ fact: "agent.skill", stage, outcome: stage === "rejected_over_limit" ? "refused" : "succeeded",
    ...(runId ? { work: { run_id: runId } } : {}),
    subjects: refs.map(ref => ({ kind: "skill", id: skillRefKey(ref) })), detail: { count: refs.length, ...(stage === "offered" ? {} : { picked: "auto" }) },
    ...(stage === "effective" ? { evidence: [{ role: "body", ref: { kind: "missing", reason: "by_rule" } }] } : {}) });
}

/** Flush pre-start `offered` Skills once the round has a `run_id`, binding them to the round's run and session subjects. */
export function flushPendingOfferedSkills(home: string, callId: string, runId: string, recorder: ObservationRecorder, sessionSubjects: readonly ObservationSubject[] = []): void {
  const key = pendingKey(home, callId);
  const held = pendingOffered.get(key);
  if (!held || !held.size) return;
  pendingOffered.delete(key);
  const ids = [...held.keys()];
  recorder.record({
    fact: "agent.skill",
    stage: "offered",
    outcome: "succeeded",
    work: { run_id: runId },
    subjects: [...sessionSubjects, ...ids.map(id => ({ kind: "skill", id }))],
    detail: { count: ids.length },
  });
}
