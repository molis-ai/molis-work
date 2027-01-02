import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { visibleRun } from "../rounds.js";
import { shownActivity } from "../shown-round.js";
import type { RunView } from "./main/shapes.js";

/**
 * A followed round as the conversation draws it: the stream's newest facts, with what only a read of the session gives (`held`). Its words
 * are drawn by the turns themselves (run-turn.ts), the reply being written a paragraph at a time.
 */
export function liveRound() {
  return (view: AgentRunView, held: RunView): RunView => {
    const { round, cards, next_steps, skill_picks, code_revision, commits, step_board, before, second_look } = held;
    // What only a read of the round finds out about a step — the Host's own code for a refusal, a receipt read late — is kept while the step stands as it did.
    const known = new Map(held.activity.map(item => [item.call_id, item as Partial<AgentRunView["activity"][number]>]));
    const activity = view.activity.map(item => {
      const last = known.get(item.call_id);
      if (last?.state !== item.state) return item;
      const { command_end = last.command_end, cut_off = last.cut_off, error_code = last.error_code, failure_reason = last.failure_reason } = item;
      return { ...item, ...(command_end === undefined ? cut_off ? { cut_off } : {} : { command_end }), ...(error_code === undefined ? {} : { error_code }), ...(failure_reason === undefined ? {} : { failure_reason }) };
    });
    const run = visibleRun({ ...view, activity, ...(round ? { round } : {}) });
    const asked = new Set(view.awaiting_input.map(question => JSON.stringify([question.pending_id, question.pending_revision])));
    return {
      ...run, activity: shownActivity(run.activity), ...(step_board && !run.step_board ? { step_board } : {}), ...(before && !run.before ? { before } : {}), ...(second_look && !run.second_look ? { second_look } : {}),
      // The Host draws a question's card: one asked since the last read comes with the next, which the service asks for (`tellSessionChanged`).
      awaiting_input: (held.awaiting_input ?? []).filter(question => asked.has(JSON.stringify([question.pending_id, question.pending_revision]))),
      ...(cards ? { cards } : {}), ...(next_steps ? { next_steps } : {}), ...(skill_picks ? { skill_picks } : {}),
      ...(code_revision ? { code_revision } : {}), ...(commits ? { commits } : {}),
    };
  };
}
