import type { AgentCheckReason } from "@molis-ai/molis-work-contracts/services/agent-host";
import { renderStatusMark, type MwStatusTone } from "./feedback.js";
import type { StateRingState } from "./state-ring.js";
import { t } from "#ui-text";

/**
 * How a round of an AI's work stands, as a person reads it: one name, one ring and one tone for each state, in the Assistant, in a subtask, in a
 * plugin's conversation and in the diagnostics. A conversation goes by its latest round. The several spellings the services use for one state are
 * listed here together, so a page looks its state up and keeps no words of its own.
 */
const NEEDS_ANSWER = ["common.run-state.needs-answer", "answer", "attention"], NEEDS_DECISION = ["common.run-state.needs-decision", "approval", "attention"],
  NEEDS_CHECK = ["common.run-state.needs-check", "verify", "attention"], STOPPED = ["common.run-state.stopped", "stopped", "quiet"],
  ENDED = ["common.run-state.ended", "round-ended", "quiet"], UNREADABLE = ["common.run-state.unreadable", "unavailable", "quiet"];
const RUN_STATES = {
  idle: ["common.run-state.idle", "idle", "quiet"], queued: ["common.run-state.queued", "queued", "quiet"], starting: ["common.run-state.starting", "running", "progress"],
  running: ["common.run-state.running", "running", "progress"], compacting: ["common.run-state.compacting", "running", "progress"],
  "awaiting-input": NEEDS_ANSWER, "waiting-input": NEEDS_ANSWER, "waiting-answer": NEEDS_ANSWER,
  "awaiting-review": NEEDS_DECISION, "waiting-review": NEEDS_DECISION, "waiting-approval": NEEDS_DECISION,
  waiting: ["common.run-state.waiting", "waiting", "quiet"], held: ["common.run-state.held", "answer", "attention"],
  pausing: ["common.run-state.pausing", "paused", "hold"], paused: ["common.run-state.paused", "paused", "hold"],
  stopping: ["common.run-state.stopping", "stopped", "quiet"], stopped: STOPPED, cancelled: STOPPED,
  completed: ENDED, done: ENDED, failed: ["common.run-state.failed", "failed", "blocked"],
  "reconcile-required": NEEDS_CHECK, "needs-check": NEEDS_CHECK, unreadable: UNREADABLE, unknown: UNREADABLE,
} as const;

/** A state nobody here knows is one that could not be read. */
const stands = (state: string): readonly string[] => Object.hasOwn(RUN_STATES, state) ? RUN_STATES[state as keyof typeof RUN_STATES] : UNREADABLE;
export const runStateText = (state: string): string => t.text(stands(state)[0]!);
export const runStateRing = (state: string): StateRingState => stands(state)[1] as StateRingState;
export const renderRunState = (state: string, plain = false): string =>
  renderStatusMark({ state: runStateRing(state), label: runStateText(state), tone: stands(state)[2] as MwStatusTone, plain });

/** Why one of the person's checks has no result (115-3), by the code its record keeps. */
const CHECK_REASONS = {
  "timed-out": "common.agent.check.timed-out", "program-missing": "common.agent.check.program-missing", "turned-off": "common.agent.check.turned-off", cancelled: "common.agent.check.cancelled",
  "not-started": "common.agent.check.not-started", "asks-to-rewrite": "common.agent.check.asks-to-rewrite", "no-git": "common.agent.check.no-git", "no-sandbox": "common.agent.check.no-sandbox", "nobody-to-ask": "common.agent.check.nobody-to-ask", "file-unreadable": "common.agent.check.file-unreadable",
} as const satisfies Record<AgentCheckReason, string>;
export const checkReasonText = (reason: AgentCheckReason | undefined): string => t.text(CHECK_REASONS[reason ?? "not-started"]);
