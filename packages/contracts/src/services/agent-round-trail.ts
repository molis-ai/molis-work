import { brokenGuards, type AgentCheckRun, type AgentRoundChecks } from "./agent-host-checks.js";
import type { AgentUnsettledItem } from "./agent-execution-reminders.js";
import type { AgentToolActivity, AgentTurnChanges } from "./agent-host-run-view.js";

/**
 * What a round's commands and the person's own checks came to, judged once for every reader: the page under the answer, the saved report, the
 * record a stopped round hands on, a goal's declared conditions and the look before a round ends (115-7). Only receipts are read, never what a
 * command printed or what the model says of it. A receipt does not say whether a command was a check or a look around, so order decides.
 */

export type TrailActivity = Pick<AgentToolActivity, "call_id" | "name" | "activity_kind" | "target" | "file_number" | "command_end" | "sequence"> & { readonly state: string; readonly at?: string | null; readonly ended_by?: AgentToolActivity["ended_by"]; readonly child_run?: AgentToolActivity["child_run"] };

export interface WriteRun {
  readonly activity: readonly TrailActivity[];
  readonly ref?: { readonly run_id: string };
  readonly frozen?: {
    readonly directory?: { readonly canonical_path?: string } | undefined;
    readonly text_materials?: readonly unknown[] | undefined;
    readonly goes_on?: "wait" | "answer" | undefined;
  };
  readonly turn_changes?: readonly Pick<AgentTurnChanges, "sequence" | "files">[];
  readonly checks?: AgentRoundChecks;
}

/** How a finished command ended; `unknown`: it has no receipt that can be read. */
export type CommandEnd = NonNullable<AgentToolActivity["command_end"]> | "unknown";

const completedCommand = (item: Pick<TrailActivity, "activity_kind" | "state">) => item.state === "completed" && item.activity_kind === "command";

/** Only started in the background, its end not on record: that it was started is all its step says. */
export const leftRunning = (item: Pick<TrailActivity, "name" | "command_end">): boolean => item.name === "start-command" && item.command_end === undefined;

/** Null: not a finished command. */
export function commandEnd(item: TrailActivity): CommandEnd | null {
  return !completedCommand(item) || leftRunning(item) ? null : item.command_end ?? "unknown";
}

/** It ran to an end that is not a success. A command the person stopped, or one with no receipt, came to no result at all. */
export const didNotPass = (end: CommandEnd | null): boolean => typeof end === "number" ? end !== 0 : end === "timed-out" || end === "signal";

/** One that never ran checked nothing; one whose end is not known may have, and so may one that still runs in the background. */
const mayHaveRun = (item: TrailActivity): boolean => item.activity_kind === "command" && item.state !== "failed";

/** Only a whole command line, file or folder names the same thing twice. */
export const namesItsObject = (target: string): boolean => target !== "" && !target.endsWith("…");

/** The round handed part of its work to subtasks, whose commands are not among its own steps. */
export const delegated = (run: { readonly activity: readonly Pick<TrailActivity, "name">[] }): boolean => run.activity.some(item => item.name === "subagent");

/** One thing done that bears on whether a change was looked at, in the order it was done. */
export type TrailStep =
  | { readonly kind: "change"; readonly key: string | number; readonly path: string }
  /** `key`: the same command line again; one whose line was cut is only itself. */
  | { readonly kind: "command"; readonly key: string; readonly command: string; readonly end: CommandEnd };

const cameToResult = ({ end }: { readonly end: CommandEnd }) => end === 0 || didNotPass(end);

/** The newest run of a command that `match` names, and whether a file changed after it. */
export function newestRun(trail: readonly TrailStep[], match: (step: Extract<TrailStep, { kind: "command" }>) => boolean): { readonly at: number; readonly end: CommandEnd; readonly stale: boolean } | undefined {
  for (let at = trail.length - 1, stale = false; at >= 0; at--) {
    const step = trail[at]!;
    if (step.kind === "change") stale = true;
    else if (match(step)) return { at, end: step.end, stale };
  }
  return undefined;
}

export interface CommandCheck {
  /** Position in its round. A provider may reuse a call ID on a later attempt. */
  readonly activityIndex: number;
  /** The round before this one that ran it, where the platform went on with that one by itself. None: this round. */
  readonly run_id?: string;
  readonly call_id: string;
  readonly command: string;
  readonly end: CommandEnd;
  /** Files changed after it ran, and it did not run again. */
  readonly stale: boolean;
  /** The same command had already not passed before the first change, and it was not the work before this that had left it so. */
  readonly failed_before: boolean;
}

/** One check of the person's over what the round and its sub-tasks changed: the worst of its newest runs, one that looks at each file by itself counted once. */
export interface OwnCheck {
  readonly check_id: string;
  readonly name: string;
  readonly state: "passed" | "failed" | "not-run" | "running";
  /** The run that says so: the first that did not pass, else the newest. */
  readonly run: AgentCheckRun;
  /** All that still speak for it: one over each file, where it looks at each by itself. */
  readonly runs: readonly AgentCheckRun[];
  /** Something it looks at changed after it ran, and it did not run again. */
  readonly stale: boolean;
}

export interface RoundChecks {
  /** The files the round wrote, each once, in the order they were first written. */
  readonly edited: readonly string[];
  /**
   * Each command that ran since the first change, by its newest run: every one that did not pass, then the last that did. Of a round the platform went on
   * with by itself, those the rounds before it left not passing are among them: it is one piece of work.
   */
  readonly failed: readonly CommandCheck[];
  readonly passed?: CommandCheck;
  /** What its sub-tasks ran since the first change, where theirs was the newest run of that command line. */
  readonly helped: readonly HelperCommand[];
  /** The success to run again, when its receipt names it. */
  readonly rerun?: string;
  /** The person's checks and hooks after changes, each once, in the order they first ran. */
  readonly own: readonly OwnCheck[];
  /** The person's checks before a step that broke by themselves at some step, each once by the newest of those: that step went on, whatever it judged of a later one. */
  readonly broke: readonly AgentCheckRun[];
  /** Everything that looked at the changes passed, and nothing was left unlooked at: only then can it be said of all of them at once. */
  readonly clear: boolean;
  /** Files changed, and nothing was run or checked since. Not said while the record of a sub-task is not at hand, or one still goes on. */
  readonly none: boolean;
  /** Nothing has come of what ran since: the newest command of those left running in the background, where there is one. */
  readonly running?: string;
}

/** Pure POSIX path normalization shared by `activity.target` and `turn_changes` so `./`, `..`, `//`, and workspace-root prefixes agree. */
function normalizeWritePath(raw: string, root?: string): string {
  const slash = raw.trim().replaceAll("\\", "/");
  if (!slash) return "";
  const collapse = (input: string): string => {
    const abs = input.startsWith("/");
    const parts: string[] = [];
    for (const segment of input.split("/")) {
      if (!segment || segment === ".") continue;
      if (segment === "..") {
        if (parts.length && parts.at(-1) !== "..") parts.pop();
        else if (!abs) parts.push("..");
      } else parts.push(segment);
    }
    return (abs ? "/" : "") + parts.join("/");
  };
  let normalized = collapse(slash);
  if (root) {
    const normalizedRoot = collapse(root.trim().replaceAll("\\", "/")).replace(/\/+$/u, "");
    if (normalizedRoot && normalized.startsWith(`${normalizedRoot}/`)) normalized = normalized.slice(normalizedRoot.length + 1);
  }
  return normalized.replace(/^(?:\.\/)+/u, "").replace(/\/+$/u, "");
}

const isAbsolutePath = (value: string): boolean => value.startsWith("/") || /^[a-zA-Z]:\//u.test(value);

interface FileWrite { readonly item: TrailActivity; readonly at: number; readonly path: string; readonly key: string | number }

/** A write of identical content also returns successfully. When the runtime reports changes, only a write through that file's last receipt can have changed it. */
function fileWrites(run: WriteRun): FileWrite[] {
  const root = run.frozen?.directory?.canonical_path;
  if (!run.turn_changes) {
    return run.activity.flatMap((item, at) => {
      if (item.activity_kind !== "file-change" || item.state !== "completed") return [];
      const path = normalizeWritePath(item.target, root);
      return [{ item, at, path, key: item.file_number ?? path }];
    });
  }

  type TurnFile = { readonly path: string; readonly key: string | number; readonly fileNumber?: number };
  type TurnBucket = { readonly sequence: number; readonly files: readonly TurnFile[]; readonly byNumber: Map<number, TurnFile[]>; readonly byPath: Map<string, TurnFile[]> };
  const turns: TurnBucket[] = [...run.turn_changes]
    .sort((a, b) => a.sequence - b.sequence)
    .map(turn => {
      const files: TurnFile[] = [];
      const byNumber = new Map<number, TurnFile[]>();
      const byPath = new Map<string, TurnFile[]>();
      for (const file of turn.files) {
        const shown = normalizeWritePath(file.display_path ?? file.path, root);
        const raw = normalizeWritePath(file.path, root);
        const entry: TurnFile = { path: shown, key: file.file_number ?? raw, ...(file.file_number !== undefined ? { fileNumber: file.file_number } : {}) };
        files.push(entry);
        if (entry.fileNumber !== undefined) {
          const list = byNumber.get(entry.fileNumber) ?? [];
          list.push(entry);
          byNumber.set(entry.fileNumber, list);
        }
        const byShown = byPath.get(shown) ?? [];
        byShown.push(entry);
        byPath.set(shown, byShown);
      }
      return { sequence: turn.sequence, files, byNumber, byPath };
    });

  const allPaths = new Set(turns.flatMap(turn => [...turn.byPath.keys()]));
  const lastTurnForNumber = new Map<number, number>();
  const lastTurnForPath = new Map<string, number>();
  turns.forEach((turn, idx) => {
    for (const num of turn.byNumber.keys()) lastTurnForNumber.set(num, idx);
    for (const p of turn.byPath.keys()) lastTurnForPath.set(p, idx);
  });

  const resolvePath = (rawTarget: string): string => {
    const normalized = normalizeWritePath(rawTarget, root);
    if (!normalized || allPaths.has(normalized) || !isAbsolutePath(normalized)) return normalized;
    const suffixMatches = [...allPaths].filter(candidate => candidate && !isAbsolutePath(candidate) && normalized.endsWith(`/${candidate}`));
    return suffixMatches.length === 1 ? suffixMatches[0]! : normalized;
  };

  const named = new Map<string, number>();
  return run.activity.flatMap((item, at) => {
    if (item.activity_kind !== "file-change" || item.state !== "completed") return [];
    const path = resolvePath(item.target), number = item.file_number, seq = item.sequence;
    // The file's own number, kept from before its path was shortened, says more than the path.
    const byNumber = number === undefined ? undefined : lastTurnForNumber.get(number), last = byNumber ?? lastTurnForPath.get(path);
    if (last === undefined) return [];
    const turn = seq === undefined ? last : turns.findIndex(one => one.sequence >= seq);
    const files = turn < 0 ? undefined : byNumber === undefined ? turns[turn]!.byPath.get(path) : turns[turn]!.byNumber.get(number!);
    if (!files?.length) return [];
    if (number !== undefined) return [{ item, at, path: byNumber === undefined ? path : files[0]!.path || path, key: number as string | number }];
    // Two files can have one shown path; each write of it in turn is another of them.
    const bucket = `${turn}:${path}`, next = named.get(bucket) ?? 0;
    named.set(bucket, next + 1);
    return [{ item, at, path, key: files[Math.min(next, files.length - 1)]!.key }];
  });
}

/** The files a round wrote, each once, in the order they were first written. */
const pathsOf = (writes: readonly FileWrite[]) => [...new Map(writes.map(one => [one.key, one.path])).values()].filter(Boolean);
export const editedPaths = (run: WriteRun): string[] => pathsOf(fileWrites(run));

/** What one round did that bears on its changes, in the order of its steps. */
export const trailOf = (run: WriteRun): TrailStep[] => placedOf(run).map(({ step }) => step);

interface Placed<Step = TrailStep> { readonly step: Step; readonly index: number }

function placedOf(run: WriteRun): Placed[] {
  const changes = fileWrites(run).map(({ at, key, path }): Placed => ({ step: { kind: "change", key, path }, index: at }));
  const commands = run.activity.flatMap((item, at): Placed[] => {
    const end = mayHaveRun(item) ? commandEnd(item) ?? "unknown" : null;
    return end === null ? [] : [{ step: { kind: "command", key: namesItsObject(item.target) ? item.target : `${item.call_id}@${at}`, command: item.target, end }, index: at }];
  });
  return [...changes, ...commands].sort((a, b) => a.index - b.index);
}

/** A successful receipt can be stale even if it can no longer be identified for a rerun.
 * Never substitute a later unknown or failed command, or fall back to an older successful one. */
export function lastSuccessfulCheck<Item extends Pick<TrailActivity, "call_id" | "target" | "activity_kind" | "state" | "command_end">>(activity: readonly Item[]) {
  for (let index = activity.length - 1; index >= 0; index--) {
    const row = activity[index]!;
    if (!completedCommand(row) || row.command_end !== 0) continue;
    const identified = row.call_id?.trim() && row.target?.trim()
      && !activity.some((other, at) => at !== index && other.call_id === row.call_id);
    return { index, receipt: identified ? row : undefined };
  }
  return undefined;
}

type OwnRun = { readonly kind: "own"; readonly run: AgentCheckRun };
type Refused = { readonly kind: "refused"; readonly command: string };
/** A step of a whole piece of work: the person's checks stand where the reply they looked at does, and so does a command the person declined. */
type WorkStep = TrailStep | OwnRun | Refused;

/** `looks`: a file with another ending changes nothing about what the check found. */
const looks = (run: AgentCheckRun, path: string) => !run.endings?.length || run.endings.some(ending => path.endsWith(ending));

/**
 * One round of a piece of work, with what its sub-tasks did in the same folder. `session_id`: the sub-task's own session, which the round's step names;
 * `going`: it goes on, and what it has not run yet it still may.
 */
export interface WorkRound { readonly run: WriteRun; readonly children?: readonly { readonly session_id: string; readonly run: WriteRun; readonly going?: true }[] }

/** `by`: the sub-task whose step it is; none for the round's own, whose `index` is its place among the round's activity. */
interface Stood extends Placed<WorkStep> { readonly by?: string }

const inOrder = (steps: readonly Stood[]) => [...steps].sort((a, b) => a.index === b.index ? 0 : a.index - b.index);

function stepsOf(run: WriteRun): Placed<WorkStep>[] {
  // A check is known by the reply it looked at, not by the clock: the results of a reply are told only once its checks are over.
  const calls = new Map(run.activity.map((item, at) => [item.call_id, at])), own: Placed<OwnRun>[] = [];
  let next = Infinity;
  // One that names no reply was run by the person's hand: it stands before the next that does.
  for (const one of [...run.checks?.runs ?? []].reverse()) if (one.when === "after-changes") {
    next = one.call_id === undefined ? next : calls.get(one.call_id) ?? Infinity;
    own.unshift({ step: { kind: "own", run: one }, index: next });
  }
  const refused = run.activity.flatMap((item, index): Placed<WorkStep>[] => item.activity_kind === "command" && item.ended_by === "person-declined" ? [{ step: { kind: "refused", command: item.target }, index }] : []);
  // Of one place, what was done comes before the check that looked at it.
  return inOrder([...placedOf(run), ...refused, ...own]);
}

/**
 * A sub-task's steps keep their own order and stand together in the round, for its record has no times. One that changed files stands where it ended: the
 * change was there only then. One that only looked stands where it was sent off: what the round changed after that, it may not have seen.
 */
function workOf({ run, children = [] }: WorkRound): Stood[] {
  const beside = children.flatMap(({ session_id, run: child }) => {
    const steps = stepsOf(child), start = run.activity.map(item => item.child_run?.session_id).lastIndexOf(session_id), step = run.activity[start];
    let index = start;
    if (steps.some(one => one.step.kind === "change")) {
      const after = step && step.state !== "started" && step.at ? run.activity.findIndex((item, at) => at > start && Boolean(item.at) && item.at! > step.at!) : -1;
      index = after < 0 ? run.activity.length : after - 0.5;
    } else if (start < 0) return [];
    return steps.map(({ step }) => ({ step, index, by: session_id }));
  });
  return inOrder([...stepsOf(run), ...beside]);
}

/** A step among all of a piece of work: `at`, its place there; `round`, which of its rounds it is of. */
type Told<Step extends WorkStep = WorkStep> = Omit<Stood, "step"> & { readonly step: Step; readonly at: number; readonly round: number };
const toldOf = (rounds: readonly WorkRound[]): Told[] => rounds.flatMap((one, round) => workOf(one).map(step => ({ ...step, round }))).map((step, at) => ({ ...step, at }));
const ofKind = <Kind extends WorkStep["kind"]>(told: readonly Told[], kind: Kind) => told.filter((one): one is Told<Extract<WorkStep, { kind: Kind }>> => one.step.kind === kind);

type Ran = Told<Extract<TrailStep, { kind: "command" }>>;
type Same = (one: Ran, other: Ran) => boolean;
/** A line that was cut counts as the same command again: two that only begin alike are told of too seldom, never one that has succeeded since. */
const sameLine: Same = ({ step: one }, { step: other }) => (one.command || one.key) === (other.command || other.key);

/** A command that came to a result since the first change, by its newest run, and how that stands to the changes. */
interface Result { readonly ran: Ran; readonly stale: boolean; readonly failed_before: boolean }
/** In the order those ran. The one judgement of what a piece of work ran: the page, the record of a step and the look before a round ends all go by it. */
function resultsOf(told: readonly Told[], same: Same = sameLine): Result[] {
  const changes = ofKind(told, "change"), first = changes[0]?.at ?? Infinity, last = changes.at(-1)?.at ?? -1, ran = ofKind(told, "command").filter(one => cameToResult(one.step));
  return ran.filter(one => one.at > first && !ran.some(other => other.at > one.at && same(one, other))).map(one => {
    // What passed in between is none of what was so before.
    const before = ran.filter(other => other.at < one.at && same(one, other)), mended = before.map(other => other.step.end).lastIndexOf(0);
    return { ran: one, stale: one.at < last, failed_before: before.slice(mended + 1).some(other => other.at < first) };
  });
}

/** Whether the platform went on with the round before by itself: nothing of the person's stands between the two. */
const goesOn = ({ run }: WorkRound) => run.frozen?.goes_on === "wait";
/** The rounds of a conversation as pieces of work, oldest first: each begins with words of the person's. */
function piecesOf(rounds: readonly WorkRound[]): WorkRound[][] {
  const pieces: WorkRound[][] = [];
  for (const one of rounds) if (goesOn(one) && pieces.length) pieces.at(-1)!.push(one); else pieces.push([one]);
  return pieces;
}

/**
 * Whether it was the work before that left a command not passing: asked of one piece of work after another, the newest first, until one knows. `false`:
 * it passed there. A piece that changed nothing only looked: what it saw fail was brought about by a change before it, if there was one.
 */
export function leftBroken(command: string): (piece: readonly WorkRound[]) => boolean | undefined {
  let looked = false;
  return piece => {
    const told = toldOf(piece), changed = ofKind(told, "change").length > 0, last = ofKind(told, "command").filter(one => one.step.command === command && cameToResult(one.step)).at(-1);
    if (!last) return looked && changed ? true : undefined;
    if (last.step.end === 0) return false;
    if (changed && resultsOf(told).some(({ ran, failed_before }) => ran.step.command === command && !failed_before)) return true;
    // It failed there before anything changed: whose that is, only what came before can say.
    looked = !changed;
    return undefined;
  };
}
/** The same of pieces that are all at hand, oldest first. */
const broughtBy = (before: readonly (readonly WorkRound[])[], command: string): boolean => {
  const asked = command === "" ? undefined : leftBroken(command);
  for (let at = before.length - 1; asked && at >= 0; at--) { const known = asked(before[at]!); if (known !== undefined) return known; }
  return false;
};

/** One check of the person's, by the newest run over each thing it looked at that is still there; one over a file that is gone is about nothing any more. */
function standingOf(told: readonly Told<OwnRun>[]): (readonly Told<OwnRun>[])[] {
  const held = new Map<string, Map<string, Told<OwnRun>>>();
  for (const one of told) {
    const { check_id, pace, files } = one.step.run, newest = held.get(check_id) ?? new Map<string, Told<OwnRun>>();
    newest.set(pace === "file" ? files[0] ?? "" : "", one);
    held.set(check_id, newest);
  }
  return [...held.values()].map(newest => [...newest.values()].filter(one => !one.step.run.gone)).filter(all => all.length > 0);
}
/** Whether something one of these looked at changed after all of them: a change to a file with another ending leaves what was found as it was. */
const staleOf = (all: readonly Told<OwnRun>[], said: AgentCheckRun, changes: readonly Told<Extract<TrailStep, { kind: "change" }>>[]) => {
  const wrote = changes.filter(one => looks(said, one.step.path)).at(-1)?.at ?? -1;
  return all.every(one => one.at < wrote);
};

/**
 * `children`: what the round's sub-tasks did in its folder, where that is at hand. One order holds for all of them, so a command and a check of the
 * person's count by their newest run whoever's it was, and a file a sub-task changed since makes what was run before it old. `earlier`: the conversation's
 * rounds before it, oldest first, as far as they are at hand without a gap. They say what this one goes on with, and what the work before it had broken.
 */
export function roundChecks(run: WriteRun, children: WorkRound["children"] = [], earlier: readonly WorkRound[] = []): RoundChecks {
  const folder = run.frozen?.directory?.canonical_path, pieces = piecesOf([...earlier.filter(one => one.run.frozen?.directory?.canonical_path === folder), { run, children }]);
  const work = pieces.pop()!, now = work.length - 1, told = toldOf(work), mine = told.filter(one => one.round === now), changes = ofKind(told, "change"), wrote = ofKind(mine, "change")[0]?.at;
  // Within one record a line that was cut is only itself; between two it is the same command, so that none is called failed that has passed since.
  const same: Same = (one, other) => one.round === other.round && one.by === other.by ? one.step.key === other.step.key : one.step.command !== "" && one.step.command === other.step.command;
  const newest = resultsOf(told, same).map(one => one.failed_before && broughtBy(pieces, one.ran.step.command) ? { ...one, failed_before: false } : one)
    // Of the rounds it goes on with, only what they left is still said here.
    .filter(one => one.ran.round === now || one.ran.step.end !== 0 && !one.failed_before);
  const judged = ({ ran: { step }, stale, failed_before }: Result) => ({ command: step.command, end: step.end, stale, failed_before });
  const check = (one: Result): CommandCheck => { const { run: at } = work[one.ran.round]!; return { activityIndex: one.ran.index, ...(one.ran.round === now || !at.ref ? {} : { run_id: at.ref.run_id }), call_id: at.activity[one.ran.index]!.call_id, ...judged(one) }; };
  const ours = newest.filter(one => one.ran.by === undefined), helped = newest.flatMap(one => one.ran.by === undefined ? [] : [{ ...judged(one), session_id: one.ran.by }]), theirs = helped.filter(one => one.end === 0).at(-1);
  const good = ours.filter(one => one.ran.step.end === 0).at(-1), passed = good && check(good), latest = lastSuccessfulCheck(run.activity)?.receipt?.call_id, failed = ours.filter(one => one.ran.step.end !== 0).map(check);
  const own = standingOf(ofKind(told, "own")).flatMap((all): OwnCheck[] => {
    const runs = all.map(one => one.step.run), said = (["running", "failed", "not-run"] as const).map(state => runs.find(one => one.state === state)).find(Boolean) ?? runs.at(-1)!, stale = staleOf(all, said, changes);
    return said.state === "passed" && !stale && all.every(one => one.round !== now) ? [] : [{ check_id: said.check_id, name: said.display_name, state: said.state === "stopped-step" ? "failed" : said.state, run: said, runs, stale }];
  });
  const broke = brokenGuards(run.checks?.runs ?? []), unlooked = Boolean(run.checks?.unseen || run.checks?.blind);
  const clear = !failed.length && helped.every(one => one.end === 0) && !broke.length && !passed?.stale && !theirs?.stale && !unlooked && own.every(one => one.state === "passed" && !one.stale);
  // A sub-task whose record is not at hand may have run anything.
  const known = run.activity.every(item => item.name !== "subagent" || children.some(one => one.session_id === item.child_run?.session_id && !one.going));
  const since = ofKind(mine, "command").filter(one => one.at > (wrote ?? Infinity)), bare = wrote !== undefined && known && !unlooked && own.every(one => one.run.origin === "platform");
  const running = bare && !since.some(one => one.step.end !== "unknown") ? since.at(-1) : undefined, left = running && (running.by === undefined ? run : children.find(one => one.session_id === running.by)?.run)?.activity.some(item => leftRunning(item) && item.target === running.step.command);
  return { edited: pathsOf(fileWrites(run)), failed, ...(passed ? { passed } : {}), helped, ...(passed?.stale && latest === passed.call_id ? { rerun: latest } : {}), own, broke, clear, none: bare && !since.length, ...(left ? { running: running.step.command } : {}) };
}

/** A command a sub-task ran that came to a result. */
export interface HelperCommand extends Pick<CommandCheck, "command" | "end" | "stale" | "failed_before"> { readonly session_id: string }

/** The person took it back themselves, so its not running says nothing of the work. */
const TAKEN_BACK: ReadonlySet<AgentCheckRun["reason"]> = new Set<AgentCheckRun["reason"]>(["turned-off", "cancelled"]);

/**
 * What a piece of work leaves unsettled, its rounds in order. Facts only. Which of them matters is for the model to say: a search that found nothing
 * ends as a failed test does. Nothing when no file changed.
 */
export function unsettledWork(rounds: readonly WorkRound[]): AgentUnsettledItem[] {
  const told = toldOf(rounds), changes = ofKind(told, "change"), refused = ofKind(told, "refused");
  if (!changes.length) return [];
  // What the language server found is told of by itself, and is none of the person's checks.
  const own = ofKind(told, "own").filter(({ step: { run } }) => run.state !== "running" && run.origin !== "platform");
  const checks = standingOf(own).flatMap((all): AgentUnsettledItem[] => {
    const runs = all.map(one => one.step.run), amiss = runs.find(run => run.state === "failed") ?? runs.find(run => run.state === "not-run" && !TAKEN_BACK.has(run.reason)), run = amiss ?? runs.at(-1)!;
    if (!amiss && (run.state !== "passed" || !staleOf(all, run, changes))) return [];
    return [{ what: "check", check_id: run.check_id, name: run.display_name, state: amiss ? run.state === "failed" ? "failed" : "not-run" : "stale", ...(amiss && run.exit_code !== undefined ? { end: run.exit_code } : {}) }];
  });
  const looked = ofKind(told, "command").at(-1)?.at ?? -1;
  const unlooked = new Set(changes.filter(one => one.at > looked && !own.some(({ step: { run }, at }) => at > one.at && run.state !== "not-run" && !run.gone && looks(run, one.step.path))).map(one => one.step.key));
  const commands = resultsOf(told).filter(({ ran }) => ran.step.end !== 0 && !refused.some(one => one.step.command === ran.step.command && one.at > ran.at)).map(({ ran, stale, failed_before }): AgentUnsettledItem => ({ what: "command", command: ran.step.command,
    end: ran.step.end as Exclude<CommandEnd, "unknown" | "cancelled">, ...(stale ? { changed_since: true as const } : {}), ...(failed_before ? { failed_before: true as const } : {}) }));
  // A command the person declined is not asked for again, and neither is anything else to be run after they declined one.
  return [...checks, ...(unlooked.size && !refused.length ? [{ what: "unchecked" as const, files: unlooked.size }] : []), ...commands];
}

/** The same thing again: it is said once in a piece of work, whatever it comes to later. */
export const unsettledKey = (item: AgentUnsettledItem): string => item.what === "check" ? `check:${item.check_id}` : item.what === "command" ? `command:${item.command}` : item.what;
