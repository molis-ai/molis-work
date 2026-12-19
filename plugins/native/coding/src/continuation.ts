import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { activeLeafSteps } from "./active-steps.js";
import { codingErrors } from "./words.js";
import { roundTaskText, type CodingRunView } from "./rounds.js";

/**
 * Continuing an unfinished round from where it stopped: whether this round may go on, the way it goes on, and the line the
 * new round shows for it. What the stopped round did is not Coding's to state: the new round is started with `resume:
 * "from-stop"` and the Agent Host gives it its own record of that round (agent-host continuation-facts.ts). Its task stays
 * the person's original task, as Coding recorded it when that round started (rounds.ts).
 */

/** The intent a role was started with; parallel rounds carry assignments a continuation cannot re-derive. */
const INTENT_BY_ROLE: Record<string, string> = {
  builder: "execute", writer: "edit", reader: "discuss", planner: "plan", reviewer: "review",
  // A coordinator or parallel round goes on with its own subtasks; the Host's record lists the finished ones so they are not sent again.
  coordinator: "collaborate", writers: "parallel",
};

interface ContinuationInput {
  /** 1-based position of the round in its session. */
  number: number;
  run: CodingRunView;
  /** The round ran a confirmed plan whose graph still has steps to do; it continues on that same graph. */
  plan_unfinished?: boolean;
}

export function codingContinuation(input: ContinuationInput): { intent: string; line: string } {
  const { run } = input;
  const left = activeLeafSteps(run.step_board?.nodes ?? []).filter(node => node.unknown_outcome || !["succeeded", "cancelled"].includes(node.state)).length;
  if (!(["failed", "stopped", "cancelled"].includes(run.phase) || run.phase === "completed" && input.plan_unfinished && left)) {
    throw run.phase === "completed"
      ? codingErrors.invalid("Cannot resume a completed round", { key: "coding.server.continue-already-done" })
      : codingErrors.invalid("Cannot resume an active round", { key: "coding.server.continue-not-ended" });
  }
  const intent = INTENT_BY_ROLE[run.frozen.role_id];
  if (!intent) throw codingErrors.invalid("Round mode does not support resuming", { key: "coding.server.continue-unsupported-mode" });
  if (!roundTaskText(run).text.trim()) throw codingErrors.invalid("Original task is missing", { key: "coding.server.continue-missing-task" });
  const state = run.phase === "completed" ? tryUiText("coding.round.plan-left", { count: left })
    : run.phase === "stopped" ? tryUiText("coding.round.stopped") : run.phase === "cancelled" ? tryUiText("coding.resume.cancelled")
    : run.stop_category === "interrupted" ? tryUiText("coding.resume.interrupted") : tryUiText("coding.round.failed");
  const line = tryUiText("coding.resume.line", { number: input.number, state: state ?? run.phase }) ?? `#${input.number} · ${run.phase}`;
  return { intent, line };
}
