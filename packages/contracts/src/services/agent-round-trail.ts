import { brokenGuards, standingCheckRuns, type AgentCheckRun, type AgentRoundChecks } from "./agent-host-checks.js";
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
  readonly frozen?: {
    readonly directory?: { readonly canonical_path?: string } | undefined;
    readonly text_materials?: readonly unknown[] | undefined;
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

/** One that never ran, or was only left running in the background, checked nothing; one whose end is not known may have. */
const mayHaveRun = (item: TrailActivity): boolean => item.activity_kind === "command" && item.state !== "failed" && !leftRunning(item);

/** Only a whole command line, file or folder names the same thing twice. */
export const namesItsObject = (target: string): boolean => target !== "" && !target.endsWith("…");

/** The round handed part of its work to subtasks, whose commands are not among its own steps. */
export const delegated = (run: { readonly activity: readonly Pick<TrailActivity, "name">[] }): boolean => run.activity.some(item => item.name === "subagent");

/** One thing done that bears on whether a change was looked at, in the order it was done. */
export type TrailStep =
  | { readonly kind: "change"; readonly key: string | number; readonly path: string }
  /** `key`: the same command line again; one whose line was cut is only itself. */
  | { readonly kind: "command"; readonly key: string; readonly command: string; readonly end: CommandEnd };

/** A command that came to a result, by where it stands among the steps. */
interface Ran { readonly key: string | number; readonly at: number; readonly end: CommandEnd }
const cameToResult = ({ end }: Pick<Ran, "end">) => end === 0 || didNotPass(end);
/** Each command that ran since the first change, by its newest run, in the order those ran. */
const newestSince = <One extends Ran>(ran: readonly One[], first: number): One[] => [...new Map(ran.map(one => [one.key, one])).values()].filter(one => one.at > first).sort((a, b) => a.at - b.at);
/** The same command had already not passed before the first change. */
const failedBefore = (ran: readonly Ran[], { key }: Pick<Ran, "key">, first: number) => ran.some(other => other.key === key && other.at < first && didNotPass(other.end));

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
  /** Position in this round. A provider may reuse a call ID on a later attempt. */
  readonly activityIndex: number;
  readonly call_id: string;
  readonly command: string;
  readonly end: CommandEnd;
  /** Files changed after it ran, and it did not run again. */
  readonly stale: boolean;
  /** The same command had already not passed before the round's first change. */
  readonly failed_before: boolean;
}

/** One check of the person's over what the round changed: the worst of its newest runs, one that looks at each file by itself counted once. */
export interface OwnCheck {
  readonly check_id: string;
  readonly name: string;
  readonly state: "passed" | "failed" | "not-run" | "running";
  /** The run that says so: the first that did not pass, else the newest. */
  readonly run: AgentCheckRun;
  /** Something it looks at changed after it ran, and it did not run again. */
  readonly stale: boolean;
}

export interface RoundChecks {
  /** The files the round wrote, each once, in the order they were first written. */
  readonly edited: readonly string[];
  /** Each command that ran since the first change, by its newest run: every one that did not pass, then the last that did. */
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
  /** Files changed, and nothing was run or checked since. Never said of a round with subtasks: what they ran is in their own records. */
  readonly none: boolean;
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

/** The person's checks after changes, by the newest run over each thing one looked at that is still there. */
function ownChecks(run: WriteRun, writes: readonly FileWrite[]): OwnCheck[] {
  const calls = new Map(run.activity.map((item, at) => [item.call_id, at]));
  // It is known by the reply it looked at, not by the clock: the results of a reply are told only once its checks are over.
  const since = (one: AgentCheckRun) => one.call_id === undefined ? Infinity : calls.get(one.call_id) ?? Infinity;
  return [...standingCheckRuns(run.checks?.runs ?? [], "after-changes")].map(([check_id, all]) => {
    const said = (["running", "failed", "not-run"] as const).map(state => all.find(one => one.state === state)).find(Boolean) ?? all.at(-1)!;
    // A change to a file it does not look at leaves what it found as it was.
    const wrote = writes.filter(({ path }) => !said.endings?.length || said.endings.some(ending => path.endsWith(ending))).at(-1)?.at ?? -1;
    return { check_id, name: said.display_name, state: said.state === "stopped-step" ? "failed" : said.state, run: said, stale: all.every(one => since(one) < wrote) };
  });
}

/**
 * `children`: what the round's sub-tasks did in its folder, where that is at hand. One order holds for all of them, so a command counts by its newest
 * run whoever ran it, and a file a sub-task changed since makes what was run before it old. The person's checks are judged by the round's own writes:
 * those over a sub-task's are in its record.
 */
export function roundChecks(run: WriteRun, children: WorkRound["children"] = []): RoundChecks {
  const writes = fileWrites(run), steps = workOf({ run, children });
  const changes = steps.flatMap(({ step }, at) => step.kind === "change" ? [at] : []), first = changes[0] ?? Infinity, last = changes.at(-1) ?? -1;
  const ran = steps.flatMap(({ step, index, by }, at) => step.kind === "command" && cameToResult(step) ? [{ ...step, at, index, by }] : []);
  // Within one record a line that was cut is only itself; between two it is the same command, so that none is called failed that has passed since.
  const same = (one: (typeof ran)[number], other: (typeof ran)[number]) => one.by === other.by ? one.key === other.key : one.command !== "" && one.command === other.command;
  const newest = ran.filter(one => one.at > first && !ran.some(other => other.at > one.at && same(one, other)));
  const judge = (one: (typeof ran)[number]) => ({ command: one.command, end: one.end, stale: one.at < last, failed_before: ran.some(other => other.at < first && didNotPass(other.end) && same(one, other)) });
  const mine = newest.filter(one => one.by === undefined), check = (one: (typeof ran)[number]): CommandCheck => ({ activityIndex: one.index, call_id: run.activity[one.index]!.call_id, ...judge(one) });
  const good = mine.filter(one => one.end === 0).at(-1), passed = good && check(good), latest = lastSuccessfulCheck(run.activity)?.receipt?.call_id;
  const helped = newest.flatMap(one => one.by === undefined ? [] : [{ ...judge(one), session_id: one.by }]), theirs = helped.filter(one => one.end === 0).at(-1);
  const own = ownChecks(run, writes), failed = mine.filter(one => one.end !== 0).map(check);
  const broke = brokenGuards(run.checks?.runs ?? []);
  const clear = !failed.length && helped.every(one => one.end === 0) && !broke.length && !passed?.stale && !theirs?.stale && !run.checks?.unseen && !run.checks?.blind && own.every(one => one.state === "passed" && !one.stale);
  return { edited: pathsOf(writes), failed, ...(passed ? { passed } : {}), helped, ...(passed?.stale && latest === passed.call_id ? { rerun: latest } : {}), own, broke, clear,
    none: writes.length > 0 && own.every(one => one.run.origin === "platform") && !run.checks?.unseen && !run.checks?.blind && !delegated(run) && !run.activity.some((item, at) => at > writes[0]!.at && mayHaveRun(item)) };
}

type OwnRun = { readonly kind: "own"; readonly run: AgentCheckRun };
type Refused = { readonly kind: "refused"; readonly command: string };
/** A step of a whole piece of work: the person's checks stand where the reply they looked at does, and so does a command the person declined. */
type WorkStep = TrailStep | OwnRun | Refused;

/** `looks`: a file with another ending changes nothing about what the check found. */
const looks = (run: AgentCheckRun, path: string) => !run.endings?.length || run.endings.some(ending => path.endsWith(ending));

/** One round of a piece of work, with what its sub-tasks did in the same folder. `session_id`: the sub-task's own session, which the round's step names. */
export interface WorkRound { readonly run: WriteRun; readonly children?: readonly { readonly session_id: string; readonly run: WriteRun }[] }

/** `by`: the sub-task whose step it is; none for the round's own, whose `index` is its place among the round's activity. */
interface Stood extends Placed<WorkStep> { readonly by?: string }

const inOrder = (steps: readonly Stood[]) => [...steps].sort((a, b) => a.index === b.index ? 0 : a.index - b.index);

function stepsOf(run: WriteRun): Placed<WorkStep>[] {
  const calls = new Map(run.activity.map((item, at) => [item.call_id, at]));
  const own = (run.checks?.runs ?? []).filter(one => one.when === "after-changes" && one.state !== "running")
    // What the language server found is told of by itself, and is none of the person's checks.
    .filter(one => one.origin !== "platform").map((one): Placed<WorkStep> => ({ step: { kind: "own", run: one }, index: one.call_id === undefined ? Infinity : calls.get(one.call_id) ?? Infinity }));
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

/** A command a sub-task ran that came to a result. */
export interface HelperCommand extends Pick<CommandCheck, "command" | "end" | "stale" | "failed_before"> { readonly session_id: string }

/** The person took it back themselves, so its not running says nothing of the work. */
const TAKEN_BACK: ReadonlySet<AgentCheckRun["reason"]> = new Set<AgentCheckRun["reason"]>(["turned-off", "cancelled"]);

/**
 * What a piece of work leaves unsettled, its rounds in order. Facts only. Which of them matters is for the model to say: a search that found nothing
 * ends as a failed test does. Nothing when no file changed.
 */
export function unsettledWork(rounds: readonly WorkRound[]): AgentUnsettledItem[] {
  const steps = rounds.flatMap(round => workOf(round).map(({ step }) => step));
  const changes = steps.flatMap((step, at) => step.kind === "change" ? [{ ...step, at }] : []), first = changes[0]?.at, last = changes.at(-1)?.at;
  if (first === undefined || last === undefined) return [];
  const own = steps.flatMap((step, at) => step.kind === "own" ? [{ run: step.run, at }] : []);
  const standing = new Map<string, Map<string, { readonly run: AgentCheckRun; readonly at: number }>>();
  for (const one of own) {
    const held = standing.get(one.run.check_id) ?? new Map<string, { readonly run: AgentCheckRun; readonly at: number }>();
    held.set(one.run.pace === "file" ? one.run.files[0] ?? "" : "", one);
    standing.set(one.run.check_id, held);
  }
  const checks = [...standing].flatMap(([check_id, held]): AgentUnsettledItem[] => {
    // One over a file that is gone is about nothing any more, and neither is what was found of that file before.
    const all = [...held.values()].filter(({ run }) => !run.gone);
    if (!all.length) return [];
    const amiss = all.find(({ run }) => run.state === "failed") ?? all.find(({ run }) => run.state === "not-run" && !TAKEN_BACK.has(run.reason)), { run } = amiss ?? all.at(-1)!;
    const wrote = changes.filter(({ path }) => looks(run, path)).at(-1)?.at ?? -1, stale = all.every(({ at }) => at < wrote);
    if (!amiss && (!stale || run.state !== "passed")) return [];
    return [{ what: "check", check_id, name: run.display_name, state: amiss ? run.state === "failed" ? "failed" : "not-run" : "stale", ...(amiss && run.exit_code !== undefined ? { end: run.exit_code } : {}) }];
  });
  // A line that was cut counts as the same command again: two that only begin alike are told of too seldom, never one that has succeeded since.
  const ran = steps.flatMap((step, at) => step.kind === "command" ? [{ ...step, key: step.command || step.key, at }] : []), looked = ran.at(-1)?.at ?? -1;
  const unlooked = new Set(changes.filter(one => one.at > looked && !own.some(({ run, at }) => at > one.at && run.state !== "not-run" && !run.gone && looks(run, one.path))).map(({ key }) => key));
  const results = ran.filter(cameToResult), commands = newestSince(results, first).filter(one => didNotPass(one.end) && !steps.some((step, at) => step.kind === "refused" && step.command === one.command && at > one.at)).map((one): AgentUnsettledItem => ({ what: "command", command: one.command,
    end: one.end as Exclude<CommandEnd, "unknown" | "cancelled">, ...(one.at < last ? { changed_since: true as const } : {}), ...(failedBefore(results, one, first) ? { failed_before: true as const } : {}) }));
  // A command the person declined is not asked for again, and neither is anything else to be run after they declined one.
  return [...checks, ...(unlooked.size && !steps.some(step => step.kind === "refused") ? [{ what: "unchecked" as const, files: unlooked.size }] : []), ...commands];
}

/** The same thing again: it is said once in a piece of work, whatever it comes to later. */
export const unsettledKey = (item: AgentUnsettledItem): string => item.what === "check" ? `check:${item.check_id}` : item.what === "command" ? `command:${item.command}` : item.what;
