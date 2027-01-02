import { isTerminalAgentPhase, stoppedByPerson } from "./agent-host-runtime.js";
import { childWork, editedPaths, stepsInOrder, type WorkAttempt, type WorkRound } from "./agent-round-trail.js";
import type { AgentSubagentView } from "./agent-host-ports.js";
import type { AgentDeeperLook, AgentSecondLook } from "./agent-second-look.js";

/**
 * What a conversation's work changed and no other AI has looked over yet (115-8). The Host goes by it as it looks, and the page as it says that nobody
 * has: one judgement, so that what is offered is what is then looked at.
 */
export interface EndedRound extends WorkRound {
  readonly run: WorkRound["run"] & { readonly phase?: string; readonly stop_reason_code?: "person" | "host" | undefined; readonly started_at?: string | null; readonly ended_at?: string | null;
    readonly second_look?: Pick<AgentSecondLook, "state" | "review" | "by_person" | "started_at" | "looks"> & { readonly deeper?: Pick<AgentDeeperLook, "state" | "started_at"> | undefined } | undefined };
}

/** It did not get done, and the person did not stop it: nobody looked over what it changed, for that is done as a round ends by itself. */
export const wasCutOff = ({ phase, stop_reason_code }: EndedRound["run"]): boolean => phase !== undefined && phase !== "completed" && isTerminalAgentPhase(phase) && !stoppedByPerson({ phase, stop_reason_code });

export const changedFiles = (rounds: readonly WorkRound[]): boolean => rounds.some(round => stepsInOrder(round).some(({ step }) => step.kind === "change"));

const later = (one: string | null | undefined, then: string | null | undefined) => one != null && then != null && Date.parse(one) > Date.parse(then);
const latest = (times: readonly (string | null | undefined)[]) => times.reduce<string | undefined>((a, b) => b != null && (a === undefined || later(b, a)) ? b : a, undefined);
/** When another AI last began to look at the files, closer or not. One that came to nothing has seen none; one that goes on is not to have another beside it. */
export const lookedFrom = ({ state, started_at, looks, deeper }: NonNullable<EndedRound["run"]["second_look"]>): string | undefined => deeper && deeper.state !== "not-done" ? deeper.started_at
  : state !== "not-done" ? latest([started_at, ...looks.flatMap(one => one.found !== undefined && one.part === undefined ? [one.started_at] : [])]) : undefined;
/** The same of a round that is over. One made before the round was cut off has not seen all of it: only the person has one made after that. */
const seenFrom = ({ second_look: look, ...run }: EndedRound["run"]) => !look || look.review || wasCutOff(run) && !look.by_person && (look.deeper?.state ?? "not-done") === "not-done" ? undefined : lookedFrom(look);

/**
 * A sub-task of it worked on past its end, and is done by now: such a round waits for that, and nobody looks over it until the work goes on. One whose end
 * nobody wrote down was still at it as the Host went away.
 */
const waitedOn = (piece: readonly EndedRound[]) => { const ended = piece.at(-1)?.run.ended_at, children = piece.flatMap(one => one.children ?? []); return !children.some(child => child.going) && children.some(({ attempts = [] }) => attempts.some(one => one.started_at !== undefined && one.ended_at === undefined || later(one.ended_at, ended))); };

/**
 * What a piece of work, its rounds oldest first, leaves to the one after it in this folder. `take`: it was cut off, or left waiting for a sub-task when the
 * person said something else, so what it changed is looked over with what comes of it. `pass`: it changed nothing, and what stands before it may still be
 * unseen. `settled`: it was looked over, or ended as work does or as the person had it, and its own page says so. Up to that time nothing is unseen; a
 * sub-task may have been sent on since, also while the look went on.
 */
export function leavesUnseen(piece: readonly EndedRound[], folder: string | undefined): "take" | "pass" | { readonly settled: string | undefined } {
  const last = piece.at(-1), changed = piece.filter(one => changedFiles([one])).at(-1), cut = last !== undefined && wasCutOff(last.run);
  // What was changed after a look, by a round that went on by itself, that look has not seen.
  const seen = piece.flatMap(({ run }) => { const from = seenFrom(run); return from !== undefined && (!changed || later(from, changed.run.started_at)) ? [from] : []; });
  if (!seen.length && !changed) return "pass";
  if (!seen.length && (cut || waitedOn(piece)) && piece.every(one => worksIn(one, folder))) return "take";
  return { settled: latest(seen.length ? seen : [last?.run.ended_at]) };
}
export const worksIn = ({ run }: WorkRound, folder: string | undefined): boolean => run.frozen?.directory?.canonical_path === folder;

/**
 * What sub-tasks of these rounds did after that time, by their attempts that were `sent` on after it, or that `worked` past it: a later round may send one on,
 * and one in the background goes on past the end of its round, while its work is still named by the step that first sent it off. One that runs now is left
 * out, for what it does is not done.
 */
export function helpedSince(rounds: readonly WorkRound[], then: string | undefined, by: "sent" | "worked"): NonNullable<WorkRound["children"]> {
  return rounds.flatMap(({ children = [] }) => children.flatMap(({ session_id, run, going, attempts = [] }) => {
    const since = going ? [] : attempts.filter(one => later(by === "sent" ? one.started_at : one.ended_at ?? one.started_at, then) && editedPaths(one).length > 0), last = since.at(-1);
    return last ? [{ session_id, run: { ...run, ...childWork({ ...last, earlier: since.slice(0, -1) }) }, attempts: since }] : [];
  }));
}

/** A sub-task's attempts apart, oldest first. */
export const attemptsOf = ({ child_run, activity = [], checks, started_at, ended_at, earlier = [] }: Partial<Pick<AgentSubagentView, "child_run" | "checks" | "started_at" | "ended_at" | "earlier">> & { readonly activity?: WorkAttempt["activity"] }): WorkAttempt[] =>
  [...earlier, { run_id: child_run?.run_id, activity, ...(checks ? { checks } : {}), started_at, ended_at }];
