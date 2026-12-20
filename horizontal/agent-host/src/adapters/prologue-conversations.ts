import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentConversationCapability, AgentForkOrigin } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import type { AgentSessionRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import { goalObjective, goalOf } from "./prologue-goals.js";
import type { RunDeps } from "./prologue-run-deps.js";
import { acknowledgeWrites } from "./prologue-handoff.js";
import { latestPlan, SESSION_INDEX_SCHEMA } from "./prologue-session-index.js";
import { withoutQueuedReminders } from "./prologue-execution-reminders.js";

/** Where a branched conversation came from, as a session view and the conversation's state say it. */
export const forkOrigin = (ref: AgentSessionRef, from: { session: string; run?: string }): AgentForkOrigin =>
  ({ session: { ...ref, session_id: from.session }, ...(from.run ? { run: { session_id: from.session, run_id: from.run } } : {}) });

/** A conversation's goal, its step pause and the sessions it runs in, on the records the runtime and the session index already keep. */
export function conversationPort(deps: Pick<RunDeps, "runtime" | "index" | "state" | "conversationBoards" | "effects">): AgentConversationCapability {
  const { runtime, index, state, conversationBoards: boards, effects } = deps;
  const open = async ({ session_id }: AgentSessionRef) => {
    const saved = await index.read(session_id), session = saved && await runtime.sessions.open(saved.ref);
    if (!saved || !session || session.state === "purged") throw agentErrors.session_unknown("Session missing or permanently closed", { key: "workbench.prologue.error.session-ended" });
    return { saved, session };
  };
  return {
    async read(ref) {
      const { saved, session } = await open(ref), goal = goalOf(await session.objective()), at = (session_id: string) => ({ ...ref, session_id });
      return { session: { ...ref }, step_pause_mode: saved.step_pause_mode ?? "auto", ...(goal ? { goal } : {}),
        ...(saved.continues ? { continues: at(saved.continues) } : {}), ...(saved.continued_by ? { continued_by: at(saved.continued_by) } : {}),
        ...(saved.forked_from ? { forked_from: forkOrigin(ref, saved.forked_from) } : {}) };
    },
    async setGoal(ref, goal) {
      const { session } = await open(ref), board = await boards.read(ref.session_id);
      if (goal.task_id && !board.nodes.some(node => node.id === goal.task_id)) throw agentErrors.collaboration_unknown("The goal's task is not on the conversation board", { key: "workbench.agent-host.error.step-missing" });
      await session.setObjective(goalObjective(goal, board, await session.objective()));
    },
    async closeGoal(ref) { await (await open(ref)).session.closeObjective(); },
    async setStepPause(ref, mode) {
      await index.update(ref.session_id, saved => { if (mode === "auto") delete saved.step_pause_mode; else saved.step_pause_mode = mode; });
    },
    async continue(ref, writes) {
      const { saved, session } = await open(ref);
      if (saved.continued_by) return { ...ref, session_id: saved.continued_by };
      const conversation = saved.conversation ?? saved.ref.id;
      // Unread platform execution reminders belong only to the round that emitted them; strip them before handoff so none
      // migrate into the successor's queue without `supplements` metadata to hide them.
      await withoutQueuedReminders(saved, session);
      // The board exists before the hand-over, so what this session holds on it moves with everything else it holds.
      await boards.open(saved.ref.id);
      // A session is handed over once, so its own id is the key: asked again after a crash, the runtime answers the same successor.
      const { sessionSuccessor: next, checkFirst } = await runtime.handoffSession({ from: saved.ref, idempotencyKey: `continue-${saved.ref.id}`, boards: "assigned",
        ...(session.state === "active" && writes && { acknowledgeUnknown: await acknowledgeWrites(runtime, writes) }) }).catch(error => {
        if (error?.code === "SESSION_HANDOFF_BUSY") throw agentErrors.session_busy("The session still has work or results to settle", { key: "workbench.handoff.busy" });
        if (error?.code === "RUNTIME_IDEMPOTENCY_CONFLICT") throw new ActionError("actions.conflict", "Session already handed off by another request", { text_key: "workbench.handoff.conflict" });
        throw error;
      });
      const ids = checkFirst.map(item => item.effect.id);
      if (!await index.read(next.id)) await index.save({ schema: SESSION_INDEX_SCHEMA, ref: next, title: saved.title, owner: saved.owner, attempts: [], conversation, continues: saved.ref.id,
        earlier_plan: latestPlan(saved), ...(saved.step_pause_mode ? { step_pause_mode: saved.step_pause_mode } : {}), ...(ids.length ? { handoff_effects: ids } : {}) });
      await boards.moved(saved.ref.id, next.id);
      await index.update(saved.ref.id, held => { held.continued_by = next.id; });
      state.sessions.set(next.id, next);
      return { ...ref, session_id: next.id };
    },
    async fork(ref, run_id) {
      const { saved, session } = await open(ref);
      const anchor = run_id === undefined ? undefined : (await session.terminalRuns()).find(run => run.id === run_id);
      if (run_id !== undefined && !anchor) throw agentErrors.session_unknown("Not a finished round of this conversation", { key: "common.error.invalid" });
      const { session: branch, receipt } = await session.fork(anchor ? { inheritance: "anchored", anchor } : { inheritance: "all" }).catch(error => {
        if (error?.code === "SESSION_NOT_ACTIVE") throw agentErrors.session_unknown("Conversation is not active", { key: "workbench.prologue.error.session-ended" });
        throw error;
      });
      try {
        const after = receipt.inherited.at(-1);
        await index.save({ schema: SESSION_INDEX_SCHEMA, ref: branch.ref, title: saved.title, owner: saved.owner, attempts: [],
          forked_from: { session: saved.ref.id, ...(after ? { run: after.id } : {}), inherited: receipt.inherited.map(run => run.id) } });
      } catch (error) {
        // A branch no owner record names is no one's: it goes again with the conversation it copied, as a new session would.
        try { if (!await index.read(branch.ref.id)) await effects.detach(async () => branch.purge(await branch.previewPurge())); }
        catch (cleanup) { throw new AggregateError([error, cleanup], "Branch rejected and cleanup incomplete"); }
        throw error;
      }
      state.sessions.set(branch.ref.id, branch.ref);
      return { ...ref, session_id: branch.ref.id };
    },
  };
}
