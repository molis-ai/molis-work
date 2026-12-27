import { isTerminalAgentPhase, type AgentRunView, type AgentSessionStatus } from "@molis-ai/molis-work-contracts/services/agent-host";

/**
 * Pure projections behind Coding's session directory.
 *
 * Everything here turns facts into what the shell shows. No rendering, no I/O:
 * the interesting decision — what counts as needing you — is made once, here,
 * and asserted in tests.
 */

export type CodingSessionState =
  | "idle"
  | "running"
  /** Held by the person at a step boundary; resumes with its context intact. */
  | "paused"
  | "waiting-answer"
  | "waiting-approval"
  | "failed"
  /** The user stopped it. Distinct from failing: nothing went wrong. */
  | "stopped"
  | "cancelled"
  /**
   * The Runtime and the Host disagree about what happened and a person has to
   * settle it. Folding this into `failed` would hide that the work may have
   * partly landed.
   */
  | "reconcile-required"
  /** Its next round waits for another session's work in the project to finish, then starts on its own. */
  | "queued"
  | "done";

export function sessionState(run: Pick<AgentRunView, "phase">): CodingSessionState {
  if (run.phase === "completed") return "done";
  if (run.phase === "awaiting-input") return "waiting-answer";
  if (run.phase === "awaiting-review") return "waiting-approval";
  if (run.phase === "paused") return "paused";
  if (["failed", "stopped", "cancelled", "reconcile-required"].includes(run.phase)) return run.phase as CodingSessionState;
  return "running";
}

/**
 * A write nobody knows the outcome of waits for the person's word, and no round runs. Rounds that only look may come and go meanwhile: once
 * none does, the session stands there again.
 */
export const waitsForWord = (read: { readonly unsettled_write?: true }, latest: AgentRunView["phase"] | null | undefined): boolean =>
  Boolean(read.unsettled_write && latest && isTerminalAgentPhase(latest));

/** An unreadable runtime cannot establish that the last round completed. */
export function stateFromStatus(status: AgentSessionStatus | { error: string } | undefined): CodingSessionState {
  if (!status || "error" in status || status.recovery) return "reconcile-required";
  if (waitsForWord(status, status.latest_phase)) return "reconcile-required";
  return status.latest_phase ? sessionState({ phase: status.latest_phase }) : "idle";
}

export interface CodingSessionEntry {
  session_id: string;
  /** The user's own task title. Run ids are secondary facts and never the label. */
  title: string;
  untitled?: boolean;
  state: CodingSessionState;
  updated_at: string;
  /** The Goal this session hangs under, when the user attached one. */
  goal_id?: string;
  goal_title?: string;
}

/** The states only the person can end: an answer, an approval, or what really happened (nobody else can decide that). One rule for every list. */
export const waitsOnPerson = (state: string): boolean => state === "waiting-answer" || state === "waiting-approval" || state === "reconcile-required";
/** Under way, or held at a step until it goes on. */
export const underWay = (state: string): boolean => state === "running" || state === "paused" || state === "queued";
