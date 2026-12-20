import { randomUUID } from "node:crypto";
import type { Runtime } from "@prologue/sdk";
import type { AgentRunRef, AgentStepContinuationReviewDocument } from "@molis-ai/molis-work-contracts/services/agent-host";
import { REJECTED_EDIT, hostNote } from "../coordination-prompts.js";
import { reviewProposalVersion } from "../review-decisions.js";
import type { AgentReviewQueue } from "../reviews.js";
import { TOOL_PROMPTS, toolReply } from "../tool-prompts.js";
import { ENDED_CELL, type ConversationBoards } from "./prologue-conversation-board.js";
import type { RoundState } from "./prologue-node-kit.js";
import type { SessionIndex, SessionIndexStore } from "./prologue-session-index.js";

/** How a round begins a step of its board: it takes one up itself, or hands a new or ready one to a sub-task. */
const TAKE_UP_STEP = "board-open", HAND_OUT_STEP = "dispatch-subagent";

/** When the person last started a round here: steps finished after that were not followed by their word. A round that went on by itself is not one. */
const personSpoke = (index: SessionIndex) => Date.parse([...index.attempts].reverse().find(attempt => attempt.run_id && !attempt.by_itself)?.started_at ?? "") || 0;

/** This conversation's own session and the sub-tasks it handed steps to: a step any of them finished was this conversation's. */
const ownSessions = (index: SessionIndex) => new Set([index.ref.id,
  ...index.attempts.flatMap(attempt => [...(attempt.child_openings ?? []).map(opening => opening.session.id), ...Object.keys(attempt.subagent_nodes ?? {})])]);

/**
 * The step a `board-open` or a sub-task's dispatch would begin and the one finished before it, or undefined when nothing was finished since
 * the person spoke. A dispatch names a step only when it hands over a ready one; otherwise its instruction says what the new step is.
 */
async function nextStep(boards: ConversationBoards, index: SessionIndex, input: { node?: string; id?: string; title?: string; idempotencyKey?: string; instruction?: string }): Promise<AgentStepContinuationReviewDocument | undefined> {
  const { nodes } = await boards.read(index.ref.id), since = personSpoke(index), own = ownSessions(index);
  const [finished] = nodes.filter(node => ENDED_CELL.includes(node.state) && (node.endedAtMs ?? 0) > since && node.assignee?.kind === "session" && own.has(node.assignee.id))
    .sort((a, b) => b.endedAtMs! - a.endedAtMs!);
  const cell_id = input.node ?? input.id ?? input.idempotencyKey, title = input.title ?? nodes.find(node => node.id === cell_id)?.title ?? input.instruction;
  return finished && cell_id && title ? { kind: "step-continuation", finished: { cell_id: finished.id, title: finished.title }, next: { cell_id, title } } : undefined;
}

/**
 * A conversation set to ask before each next step (`step_pause_mode`): once a step is finished, the round stands still at the next one until
 * the person answers in the review queue. A yes lets it continue subsequent steps after that finished step until a newer step finishes;
 * a no, a stopped round or a closed queue does not, and the round takes up none.
 */
export function registerStepPause(deps: { readonly runtime: Runtime; readonly index: Pick<SessionIndexStore, "read">; readonly conversationBoards: ConversationBoards;
  readonly state: Pick<RoundState, "heldSteps" | "activeRuns">; readonly queue: AgentReviewQueue }): void {
  const { runtime, index, conversationBoards, state, queue } = deps;
  // Per round, the finished step the person said yes after: what the round takes up next under that yes is not asked again.
  const approved = new Map<string, string>();
  // In-flight review per (run, finished step) so concurrent board-open / dispatch-subagent calls share one card.
  const pending = new Map<string, Promise<boolean>>();
  const ask = async (saved: SessionIndex, run: AgentRunRef, document: AgentStepContinuationReviewDocument) => {
    const active = state.activeRuns.get(run.run_id), signal = active?.signal;
    if (!active || !signal || signal.aborted) return false;
    try { active.assertAuthority(); } catch { return false; }
    const review_id = `step:${randomUUID()}`, owner = { kind: "agent-review" as const, project_id: saved.owner.project_id, plugin_id: saved.owner.plugin_id, install_id: saved.owner.install_id };
    let answer!: (yes: boolean) => void;
    const answered = new Promise<boolean>(resolve => { answer = resolve; });
    const ended = () => { queue.cancel(review_id, { code: "agent.pending_not_open", text_key: "workbench.agent-review.no-waiter" }); answer(false); };
    queue.request({ review_id, reference: { owner, id: review_id, version: reviewProposalVersion({ owner, id: review_id, run, document }) }, run, project_id: owner.project_id, plugin_id: owner.plugin_id,
      kind: document.kind, document, requested_at: new Date().toISOString() });
    try {
      queue.registerDecisionHandler(review_id, async (decision, commit) => {
        const receipt = await commit(), yes = decision.decision === "approve";
        if (yes) {
          queue.consumeApproval(review_id);
          answer(true);
          return queue.settle(review_id, { ok: true });
        }
        try {
          if (decision.note?.trim()) await active.steer(hostNote(REJECTED_EDIT, { source: "review-rejected", review_id, target: document.next.title, reason: decision.note }), REJECTED_EDIT);
        } finally {
          answer(false);
        }
        return receipt;
      }, { available: async () => () => !signal.aborted, assertApprovalCurrent: active.assertAuthority });
    } catch (error) {
      queue.cancel(review_id, { code: "agent.pending_not_open", text_key: "workbench.agent-review.no-waiter" });
      throw error;
    }
    if (signal.aborted) ended(); else signal.addEventListener("abort", ended, { once: true });
    try { return await answered; } finally { signal.removeEventListener("abort", ended); }
  };
  runtime.hooks.register({ id: "molis-step-pause", event: "tool-before", toolFilter: [TAKE_UP_STEP, HAND_OUT_STEP], timeoutMs: Infinity, handler: async ({ origin, input }) => {
    const saved = origin?.session && origin.run ? await index.read(origin.session) : undefined;
    if (!saved || saved.parent_run || saved.step_pause_mode !== "ask_before_next_step") return { kind: "allow" };
    const run = { session_id: saved.ref.id, run_id: origin!.run! }, held = () => ({ kind: "deny" as const, why: toolReply(TOOL_PROMPTS.stepHeld, state.activeRuns.get(run.run_id)?.selectPrompt) });
    if (state.heldSteps.has(run.run_id)) return held();
    const step = await nextStep(conversationBoards, saved, input as Parameters<typeof nextStep>[2]);
    if (state.heldSteps.has(run.run_id)) return held();
    const after = step?.finished?.cell_id;
    if (!step || !after || approved.get(run.run_id) === after) return { kind: "allow" };
    const key = `${run.run_id}\0${after}`;
    let waiting = pending.get(key);
    if (!waiting) {
      waiting = (async () => {
        try {
          const yes = await ask(saved, run, step);
          const current = state.activeRuns.get(run.run_id);
          if (yes && current?.signal && !current.signal.aborted) {
            try { current.assertAuthority(); } catch {
              if (state.activeRuns.has(run.run_id)) state.heldSteps.add(run.run_id);
              return false;
            }
            if (current.signal.aborted) return false;
            const hadApproved = approved.has(run.run_id);
            approved.set(run.run_id, after);
            if (!hadApproved) current.signal.addEventListener("abort", () => approved.delete(run.run_id), { once: true });
            return true;
          }
          if (state.activeRuns.has(run.run_id)) state.heldSteps.add(run.run_id);
          return false;
        } finally {
          if (pending.get(key) === waiting) pending.delete(key);
        }
      })();
      pending.set(key, waiting);
    }
    return (await waiting) ? { kind: "allow" } : held();
  } });
}
