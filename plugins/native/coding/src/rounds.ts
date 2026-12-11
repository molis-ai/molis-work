import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { CodingPlanContent } from "./plan-content.js";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";

/**
 * How Coding put a round's text together, kept when the round starts (decision 90). The model reads one text: the
 * digest of earlier rounds, the round's own request, the files named with @. Every reader that needs one of those
 * parts reads this record, never the markers inside the text.
 */
export interface CodingRound {
  /** What this round was asked, before Coding added the digest of earlier rounds or the files named with @. */
  readonly request: string;
  /** The person's task this round serves: its own request, or the one a continuation, a nudge or a plan carries on. */
  readonly origin_task: string;
  /** The round goes on from an unfinished one; `line` is what the continuation says it picks up. */
  readonly continues?: { readonly line: string };
  /** The account of earlier rounds the round carried ahead of its request, who wrote it, and how many rounds it covers. */
  readonly digest?: { readonly account: string; readonly by: "model" | "records"; readonly rounds: number };
  /** Original reply when the Host could not validate the title drafted during this round. */
  readonly title_draft_reply?: string;
  /** Files and folders named with @ travelled after the request, as they were when sent. */
  readonly mentions?: { readonly files: number; readonly folders: number };
  /** A parallel-writers round: the split the person confirmed, one row per granted directory, in grant order. */
  readonly writers?: readonly { readonly directory: string; readonly task: string; readonly branch: string; readonly base_commit: string }[];
}

/** A run as the Agent Host returned it, with Coding's record of how its text was put together when Coding started it. */
export type CodingRunView = AgentRunView & { readonly round?: CodingRound; readonly proposed_plan?: CodingPlanContent };

type Storage = NonNullable<NonNullable<PluginStartContext["services"]>["storage"]>;
const key = (ref: AgentRunView["ref"]) => `round:${ref.session_id}:${ref.run_id}`;

export function saveRound(storage: Storage, ref: AgentRunView["ref"], round: CodingRound): void {
  storage.set(key(ref), JSON.stringify(round));
}

export function readRound(storage: Storage | undefined, ref: AgentRunView["ref"]): CodingRound | undefined {
  const saved = storage?.get(key(ref));
  if (saved) try { return JSON.parse(saved) as CodingRound; } catch { /* Unreadable record. */ }
  return undefined;
}

/** Kept separately from the start receipt: a fast tool call may arrive before startRound saves that receipt. */
export function savePlanProposal(storage: Storage, ref: AgentRunView["ref"], plan: CodingPlanContent): void {
  storage.set(`plan-proposal:${key(ref)}`, JSON.stringify(plan));
}

/** The run with its Coding records attached. */
export function withRound(context: Pick<PluginStartContext, "services">, run: AgentRunView): CodingRunView {
  const round = readRound(context.services?.storage, run.ref);
  const proposal = run.frozen.role_id === "planner" && context.services?.storage?.get(`plan-proposal:${key(run.ref)}`);
  if (!round && !proposal) return run;
  return { ...run, ...(round ? { round } : {}), ...(proposal ? { proposed_plan: JSON.parse(proposal) as CodingPlanContent } : {}) };
}

/** A run as any of Coding's readers holds it: the Host's view, or the page's copy of it. */
type RoundRun = { readonly turns: ReadonlyArray<{ readonly kind: string; readonly text: string; readonly steer?: unknown }>; readonly round?: CodingRound };

/** The text the round opened with, as the model read it. */
const opening = (run: RoundRun) => run.turns.find(turn => turn.kind === "user" && !turn.steer)?.text ?? "";

/** What the round was asked, without what Coding put around it; a round Coding has no record of shows its text as it was. */
export const roundRequest = (run: RoundRun): string => run.round?.request ?? opening(run);

/** The person's task the round serves (a continuation's original task, not its own wording). */
export const roundTask = (run: RoundRun): string => run.round?.origin_task ?? roundRequest(run);
