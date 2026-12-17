import { createHash } from "node:crypto";
import type { Effect, ExactRef, Runtime, UnknownForHandoff } from "@prologue/sdk";
import type { AgentHandoffWrite } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentErrors } from "../errors.js";
import { inspectReviewEffect, readReviewEffect } from "./prologue-review-effects.js";

const effectRef = (id: string): ExactRef<"effect"> => ({ kind: "effect", id, revision: 1 });
const stamp = (fingerprint: string) => createHash("sha256").update(fingerprint).digest("hex");

/** Only the SDK knows which writes are still open. Include original effects inherited through earlier handoffs. */
export async function handoffWrites(runtime: Runtime, session: string, inherited: readonly string[]): Promise<AgentHandoffWrite[]> {
  const children = new Map<string, string[]>();
  for (const child of runtime.subagents.list()) {
    const ids = children.get(child.parentSession.id) ?? [];
    ids.push(child.session.id);
    children.set(child.parentSession.id, ids);
  }
  const tree = new Set([session]);
  for (const parent of tree) for (const child of children.get(parent) ?? []) tree.add(child);
  const writes: AgentHandoffWrite[] = [];
  for (const { ref, proposal, state, pending } of runtime.effects.openEffects()) {
    const origin = proposal.origin;
    if (state !== "reconcile-required" || proposal.kind === "read" || !origin?.run || !origin.session ||
      !(tree.has(origin.session) || inherited.includes(ref.id))) continue;
    const dispatch = await runtime.effects.inspectDispatch(ref);
    if (dispatch.state !== "unknown") continue;
    writes.push({ effect_id: ref.id, run_id: origin.run, call_id: origin.toolCall, summary: proposal.summary,
      ...(pending && { review_id: "prologue:" + pending.ref.id }),
      revision: stamp(dispatch.fingerprint) });
  }
  return writes.sort((a, b) => a.effect_id.localeCompare(b.effect_id));
}

/** Re-read exactly the confirmed references. Never expand the set between confirmation and the SDK's atomic check. */
export async function acknowledgeWrites(runtime: Runtime, writes: readonly AgentHandoffWrite[]): Promise<UnknownForHandoff[]> {
  return Promise.all(writes.map(async write => {
    const effect = effectRef(write.effect_id);
    const { fingerprint } = await runtime.effects.inspectDispatch(effect);
    if (stamp(fingerprint) !== write.revision)
      throw new ActionError("actions.conflict", "Original dispatch changed", { text_key: "workbench.handoff.changed" });
    return { run: { kind: "run", id: write.run_id, revision: 1 }, effect, dispatchFingerprint: fingerprint };
  }));
}

function writeState(effect: Effect | undefined) {
  if (!effect) throw agentErrors.review_unreadable("Original write unavailable", { key: "common.error.unavailable" });
  return effect.state === "completed" || effect.state === "failed" ? effect.state : "pending" as const;
}

export async function readHandoffWrite(runtime: Runtime, effect_id: string) {
  return { effect_id, state: writeState(await readReviewEffect(runtime, effectRef(effect_id))) };
}

/** Use the same original receipt and in-flight settlement as the review queue. Never invoke the tool here. */
export async function checkHandoffWrite(runtime: Runtime, id: string) {
  const { effect, inspectionFailure } = await inspectReviewEffect(runtime, effectRef(id));
  if (inspectionFailure) throw agentErrors.review_unreadable("Cannot inspect the original dispatch", { key: "common.error.unavailable" });
  return writeState(effect);
}
