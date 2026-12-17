import { isTerminalEventType, type Runtime } from "@prologue/sdk";
import { exactBoundActionView, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionClient } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ANNOUNCE_HELD, BUTTON_CLAIM_HELD, SAVED_CLAIM_HELD, actedThisRound, emptyRoundFacts, hasStructuredWriteClaimSignal, memoryFormationOff, memoryHeld, noteRoundEvent,
  sanitizeInternalIds } from "./announce-guard.js";
import { GATEWAY_TOOLS, MEMORY_TOOLS } from "../gateway-prompts.js";
import { REVIEW_TIMEOUT_MS, reviewEnding, type EndingClaim, type EndingRound, type ReviewModel } from "./ending-review.js";
import type { PrologueStartInput } from "./prologue.js";
import type { HeldKind, RoundState } from "./prologue-node-kit.js";

/** How a held ending reads in the round: what was wrong with it, and that the round was let go on to correct it. */
const HELD_LABELS: Record<HeldKind, { target: string; summary: string }> = {
  announce: { target: "上一段只说了要做什么，没有实际执行", summary: "这一轮只说明了接下来要做什么、没有调用工具，已让它接着实际去做（每轮最多一次）" },
  memory: { target: "上一段说记住或删掉了，但这一轮没有做到", summary: "回答说已经记住或删掉，可这一轮没有成功的记忆调用，已让它真正去做或如实更正" },
  button: { target: "上一段说按钮准备好了，但这一轮没有做出按钮", summary: "回答说按钮已经准备好，可这一轮没有成功准备操作卡，已让它真正去准备或如实更正" },
  saved: { target: "上一段说已经保存或建好，但这一轮没有成功的改动", summary: "回答说已经保存或建好，可这一轮没有成功的改动，已让它真正去做或如实更正" },
};

/** What the stop check knows of the round a session runs now, and of each run it has seen end. */
export interface StopGuard {
  writing: boolean;
  /** The round acts through the Host's actions (the gateway or one tool each): its replies speak of their objects and results. */
  actions: boolean;
  /** Who reads the round's replies: the person, or the work that handed this one over. */
  reader: "person" | "work";
  /** The person's own words this round: an identifier they wrote is theirs to read back. */
  task: string;
  materials: readonly string[];
  /** The model and pre-dispatch check the review runs with; absent: no review (the adapter was not given one). */
  review?: ReviewModel;
  signal?: AbortSignal;
  readonly runs: Map<string, { held: Set<HeldKind>; reviewedAt?: number; announcedAt?: number }>;
}

/** The stop hook waits for the review; a hook that does not answer in time holds the ending, so it has room to spare. */
const STOP_HOOK_TIMEOUT_MS = REVIEW_TIMEOUT_MS + 15_000;

/** Whether any call this round finished was a change (a capability no longer offered counts as one: nothing is held then). */
async function changedThisRound(done: { client: AgentActionClient; invoked: ExactActionReference[] }): Promise<boolean> {
  if (!done.invoked.length) return false;
  if (done.client.discoverOne) {
    const unique = [...new Map(done.invoked.map(ref => [JSON.stringify([ref.capability_id, ref.provider_id]), ref])).values()];
    for (const reference of unique) {
      let view: ActionView | undefined;
      try { view = await exactBoundActionView(done.client, reference); } catch { return true; }
      if (!view || view.action.effect !== "read") return true;
    }
    return false;
  }
  const views = await done.client.discover().catch(() => null);
  if (!views) return true;
  return done.invoked.some(reference => {
    const view = views.find(row => row.capability_id === reference.capability_id && row.provider.provider_id === reference.provider_id);
    return !view || view.action.effect !== "read";
  });
}

/** Keeps the facts of a round as its events arrive: the calls, how each ended, what the results named. */
export function watchRoundFacts(state: RoundState, run: { ref: { id: string }; subscribe(listener: (event: { type: string }) => void): () => void }, keepCompletedForView = false): void {
  const facts = emptyRoundFacts();
  state.roundFacts.set(run.ref.id, facts);
  let done = false;
  let unsubscribe: (() => void) | undefined;
  unsubscribe = run.subscribe(event => {
    noteRoundEvent(facts, event as { type: string; [key: string]: unknown });
    if (!isTerminalEventType(event.type)) return;
    if (!done) {
      done = true;
      queueMicrotask(() => {
        unsubscribe?.();
        // A completed run's facts are read once more for how it ended (endedOnPromise), and dropped there.
        if (!(event.type === "completed" && keepCompletedForView)) {
          state.roundFacts.delete(run.ref.id);
          state.stopGuards.forEach(guard => guard.runs.delete(run.ref.id));
        }
      });
    }
  });
}

/** The round now starting, for the session's stop check: what it may do, who reads it, and how its ending is reviewed. */
export function guardRound(state: RoundState, input: PrologueStartInput, actions: boolean, review: ReviewModel | undefined, signal: AbortSignal): StopGuard {
  const round = { writing: input.provenance.frozen.execution !== "read-only", actions, reader: input.action_gateway?.client.reader ?? "person" as const,
    task: input.task, materials: (input.text_materials ?? []).map(material => material.title), ...(review ? { review } : {}), signal };
  const guard: StopGuard = Object.assign(state.stopGuards.get(input.session_id) ?? { runs: new Map() }, round);
  if (!review) delete guard.review;
  state.stopGuards.set(input.session_id, guard);
  return guard;
}

/**
 * The session's stop check, registered once (`D-61` / Decision 88 `D18`).
 * Leaked internal IDs are sanitized inline on presentation (`sanitizeRoundReply`) and never deny or trigger a rewrite turn.
 * `reviewEnding` runs only when a writable round changed nothing AND carries a structured write-claim signal (failed/unknown
 * write attempt, suggestion-only call, or literal structured tool-call syntax), so ordinary Q&A incurs zero extra model calls.
 */
export function ensureStopGuard(runtime: Runtime, state: RoundState, sessionId: string): void {
  if (state.stopHooks.has(sessionId)) return;
  state.stopHooks.add(sessionId);
  runtime.hooks.register({ id: `molis-announce-guard-${sessionId}`, event: "session-stop", forSession: sessionId, timeoutMs: STOP_HOOK_TIMEOUT_MS, handler: async context => {
    const run = context.origin?.run, text = (context.input as { text?: unknown } | undefined)?.text, guard = state.stopGuards.get(sessionId);
    if (!run || typeof text !== "string" || !guard) return { kind: "allow" as const };
    const record = guard.runs.get(run) ?? { held: new Set<HeldKind>() };
    guard.runs.set(run, record);
    const facts = state.roundFacts.get(run) ?? emptyRoundFacts();
    const hold = (kinds: HeldKind[], why: string) => {
      for (const kind of kinds) record.held.add(kind);
      if (kinds.includes("announce")) record.announcedAt = facts.calls.length;
      state.heldLabels.set(run, [...(state.heldLabels.get(run) ?? []), HELD_LABELS[kinds[0]!]]);
      return { kind: "deny" as const, why };
    };
    // Reviewed once for what the round has done so far: after a hold, only new calls make a new review worth its cost.
    if (!guard.writing || !guard.review || record.reviewedAt === facts.calls.length) return { kind: "allow" as const };
    const done = state.changeRounds.get(sessionId), memory = state.memoryRounds.get(sessionId);
    const suggestionTools = new Set<string>([GATEWAY_TOOLS.suggest, MEMORY_TOOLS.propose]);
    const invokedChanged = done ? await changedThisRound(done) : false;
    const actualChanged = guard.actions ? actedThisRound(facts, { except: suggestionTools }) || (memory ? memory.keep + memory.forget > 0 : false) || invokedChanged : facts.calls.length > 0;
    if (actualChanged) return { kind: "allow" as const };
    const returned = facts.calls.filter(call => call.ended === "returned");
    const suggestionsOnly = returned.some(call => suggestionTools.has(call.tool));
    const suggestedAction = returned.some(call => call.tool === GATEWAY_TOOLS.suggest);
    // D-61 / D18: ordinary replies with no structured write-claim signal never invoke `reviewEnding`.
    if (!hasStructuredWriteClaimSignal(facts, text, { suggestionsOnly, actions: guard.actions })) return { kind: "allow" as const };
    record.reviewedAt = facts.calls.length;
    const round: EndingRound = { actions: guard.actions, reply: text, facts, materials: guard.materials, request: guard.task,
      ...(memory ? { memory: memoryFormationOff(memory) ? "switched-off" : memory.without.keep ? "not-given" : "available" } : {}) };
    const signal = AbortSignal.any([AbortSignal.timeout(REVIEW_TIMEOUT_MS), ...(guard.signal ? [guard.signal] : [])]);
    const held = heldFor(await reviewEnding(runtime, guard.review, round, signal), memory, guard.actions, suggestedAction).filter(([kind]) => !record.held.has(kind));
    return held.length ? hold(held.map(([kind]) => kind), held.map(([, why]) => why).join("\n\n")) : { kind: "allow" as const };
  } });
}

/** Sanitizes leaked internal identifiers inline for a person-facing reply of a round that acts through actions (`D-61` / `D18`). */
export function sanitizeRoundReply(state: RoundState, runId: string, sessionId: string, text: string): string {
  const guard = state.stopGuards.get(sessionId);
  if (!guard?.actions || guard.reader !== "person" || !text) return text;
  const facts = state.roundFacts.get(runId);
  return sanitizeInternalIds(text, [...(state.gatewayKnown.get(sessionId) ?? []), ...(facts?.ids ?? [])], guard.task).text;
}

/** What each claim the facts do not bear out is held as, and what the model reads; a claim the round could not make is none. */
function heldFor(claims: readonly EndingClaim[], memory: { off: boolean; without: { keep: boolean; forget: boolean } } | undefined, actions: boolean, suggestedAction = false): Array<[HeldKind, string]> {
  const held: Array<[HeldKind, string]> = [];
  const memoryClaim = claims.includes("kept") ? "keep" : claims.includes("forgot") ? "forget" : undefined;
  if (memoryClaim && memory) held.push(["memory", memoryHeld(memory, memoryClaim)]);
  if (claims.includes("button") && actions && !suggestedAction) held.push(["button", BUTTON_CLAIM_HELD]);
  if (claims.includes("changed")) held.push(["saved", SAVED_CLAIM_HELD]);
  if (claims.includes("will_do")) held.push(["announce", ANNOUNCE_HELD]);
  return held;
}

/** Whether a completed run was held for only announcing and called nothing after: it ended with nothing done. Taken once. */
export function endedOnPromise(state: RoundState, runId: string, sessionId: string): boolean {
  const guard = state.stopGuards.get(sessionId), record = guard?.runs.get(runId), facts = state.roundFacts.get(runId);
  guard?.runs.delete(runId);
  state.roundFacts.delete(runId);
  return Boolean(guard?.writing && record?.held.has("announce") && record.announcedAt === (facts?.calls.length ?? 0));
}
