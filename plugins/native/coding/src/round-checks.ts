import { brokenGuards, isTerminalAgentPhase, standingCheckRuns, type AgentCheckRun, type AgentRoundChecks, type AgentToolActivity, type AgentTurnChanges } from "@molis-ai/molis-work-contracts/services/agent-host";
import { checkReasonText, format, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { completedCommand, lastSuccessfulCheck } from "./rounds.js";

/**
 * What a round's commands and the person's own checks came to, judged once for the page and for the saved report. Only receipts are read, never
 * what a command printed or what the model says of it. A receipt does not say whether a command was a check or a look around, so the round's own
 * order decides: only what ran since its first change speaks for the change.
 */

type Step = Pick<AgentToolActivity, "call_id" | "name" | "activity_kind" | "target" | "file_number" | "command_end" | "sequence"> & { readonly state: string };

export interface WriteRun {
  readonly activity: readonly Step[];
  readonly frozen?: {
    readonly directory?: { readonly canonical_path?: string } | undefined;
    readonly text_materials?: readonly unknown[] | undefined;
  };
  readonly turn_changes?: readonly Pick<AgentTurnChanges, "sequence" | "files">[];
  readonly checks?: AgentRoundChecks;
}

/** How a finished command ended; `unknown`: it has no receipt that can be read. */
export type CommandEnd = NonNullable<AgentToolActivity["command_end"]> | "unknown";

/** Only started in the background, its end not on record: that it was started is all its step says. */
export const leftRunning = (item: Step): boolean => item.name === "start-command" && item.command_end === undefined;

/** Null: not a finished command. */
export function commandEnd(item: Step): CommandEnd | null {
  return !completedCommand(item) || leftRunning(item) ? null : item.command_end ?? "unknown";
}

/** It ran to an end that is not a success. A command the person stopped, or one with no receipt, came to no result at all. */
export const didNotPass = (end: CommandEnd | null): boolean => typeof end === "number" ? end !== 0 : end === "timed-out" || end === "signal";

/** One that never ran, or was only left running in the background, checked nothing; one whose end is not known may have. */
const mayHaveRun = (item: Step): boolean => item.activity_kind === "command" && item.state !== "failed" && !leftRunning(item);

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

/** A write of identical content also returns successfully. When the runtime reports changes, only a write through that file's last receipt can have changed it. */
function fileWrites(run: WriteRun) {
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
const pathsOf = (writes: ReturnType<typeof fileWrites>) => [...new Map(writes.map(one => [one.key, one.path])).values()].filter(Boolean);
export const editedPaths = (run: WriteRun): string[] => pathsOf(fileWrites(run));

/**
 * The latest round that changed files and came to its end, with no commit known since: Git takes the files over from there. A commit the
 * person makes themselves is known once a later round starts from it.
 */
export function waitsForCommit<Run extends WriteRun & { readonly phase: string; readonly commits?: unknown; readonly code_revision?: string | null; readonly light?: unknown }>(run: Run, all: readonly Run[]): boolean {
  return !run.light && run.phase === "completed" && !run.commits && editedPaths(run).length > 0
    && all.slice(all.indexOf(run) + 1).every(later => !later.light && isTerminalAgentPhase(later.phase) && !later.commits && later.code_revision === run.code_revision && !editedPaths(later).length);
}

/** The round handed part of its work to subtasks, whose commands are not among its own steps. */
export const delegated = (run: { readonly activity: readonly Step[] }): boolean => run.activity.some(item => item.name === "subagent");

/** Only a whole command line, file or folder names the same thing twice. */
export const namesItsObject = (target: string): boolean => target !== "" && !target.endsWith("…");

/** The person's checks after changes, by the newest run over each thing one looked at that is still there. */
function ownChecks(run: WriteRun, writes: ReturnType<typeof fileWrites>): OwnCheck[] {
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

export function roundChecks(run: WriteRun): RoundChecks {
  const writes = fileWrites(run), first = writes[0]?.at ?? Infinity, last = writes.at(-1)?.at ?? -1;
  const ran = run.activity.flatMap((item, at) => { const end = commandEnd(item); return end === 0 || didNotPass(end) ? [{ item, at, end: end!, key: namesItsObject(item.target) ? item.target : at }] : []; });
  const newest = [...new Map(ran.map(one => [one.key, one])).values()].filter(one => one.at > first).sort((a, b) => a.at - b.at);
  const check = ({ item, at, end, key }: (typeof ran)[number]): CommandCheck => ({ activityIndex: at, call_id: item.call_id, command: item.target, end, stale: at < last, failed_before: ran.some(other => other.key === key && other.at < first && didNotPass(other.end)) });
  const good = newest.filter(one => one.end === 0).at(-1), passed = good && check(good), latest = lastSuccessfulCheck(run.activity)?.receipt?.call_id;
  const own = ownChecks(run, writes), failed = newest.filter(one => one.end !== 0).map(check);
  const broke = brokenGuards(run.checks?.runs ?? []);
  const clear = !failed.length && !broke.length && !passed?.stale && !run.checks?.unseen && !run.checks?.blind && own.every(one => one.state === "passed" && !one.stale);
  return { edited: pathsOf(writes), failed, ...(passed ? { passed } : {}), ...(passed?.stale && latest === passed.call_id ? { rerun: latest } : {}), own, broke, clear,
    none: writes.length > 0 && !own.length && !run.checks?.unseen && !run.checks?.blind && !delegated(run) && !run.activity.some((item, at) => at > first && mayHaveRun(item)) };
}

/** A finished command's end from its verified receipt: its exit code, or why it has none. */
export const endWords = (end: CommandEnd): string => typeof end === "number" ? end === 0 ? uiText.text("coding.timeline.end.ok") : uiText.text("coding.timeline.end.exit", { code: end })
  : { cancelled: uiText.text("coding.timeline.end.cancelled"), "timed-out": uiText.text("coding.timeline.end.timed-out"), signal: uiText.text("coding.timeline.end.signal"), unknown: uiText.text("coding.timeline.end.unknown") }[end];

/** What a command's newest run came to, as its row under the answer and the saved report both say it. */
export const checkWords = (check: CommandCheck): string => check.end === 0 ? uiText.text(check.stale ? "coding.reading.check-stale" : "coding.reading.check-passed")
  : [uiText.text(check.stale ? "coding.reading.check-failed-stale" : "coding.reading.check-failed", { end: endWords(check.end) }), ...(check.failed_before ? [uiText.text("coding.reading.check-failed-before")] : [])].join(" · ");

const FAILED = { running: "coding.checks.running", passed: "coding.checks.passed", failed: "coding.checks.failed", "not-run": "coding.checks.not-run" } as const;
/** One check of the person's and what it came to, in one phrase. */
export const ownCheckName = ({ state, name, run }: Pick<OwnCheck, "state" | "name"> & { readonly run?: Pick<AgentCheckRun, "waiting"> }): string => uiText.text(state === "running" && run?.waiting ? "coding.checks.waiting" : FAILED[state], { name });

/** What the person's own checks came to, as the rows under the answer and the saved report both say it: each that did not pass by itself, the rest in one. */
export function ownCheckLines({ own, broke, clear }: Pick<RoundChecks, "own" | "broke" | "clear">): readonly { readonly key: string; readonly kind: "failed" | "not-run" | "stale" | "passed"; readonly name: string; readonly meta: string; readonly check?: Pick<OwnCheck, "state" | "run"> }[] {
  const amiss = own.filter(one => one.state === "failed" || one.state === "not-run"), good = own.filter(one => one.state === "passed"), fresh = good.filter(one => !one.stale), stale = good.filter(one => one.stale);
  const names = (checks: readonly OwnCheck[]) => format.list.text(checks.map(one => one.name)), loosened = [...new Set(fresh.flatMap(one => one.run.loosened_by ?? []))];
  const facts = (one: OwnCheck) => [one.state === "not-run" ? checkReasonText(one.run.reason) : one.run.exit_code === undefined ? "" : endWords(one.run.exit_code), one.stale ? uiText.text("coding.checks.stale") : ""].filter(Boolean).join(" · ");
  return [...amiss.map(one => ({ key: one.check_id, kind: one.state as "failed" | "not-run", name: ownCheckName(one), meta: facts(one), check: one })),
    ...broke.map(one => ({ key: one.check_id, kind: "not-run" as const, name: uiText.text("coding.checks.let-by", { name: one.display_name }), meta: one.exit_code === undefined ? "" : endWords(one.exit_code), check: { state: "not-run" as const, run: one } })),
    ...(stale.length ? [{ key: "stale", kind: "stale" as const, name: names(stale), meta: uiText.text("coding.reading.check-stale") }] : []),
    ...(fresh.length ? [{ key: "passed", kind: "passed" as const, name: clear ? uiText.text("coding.checks.all-passed") : uiText.text("coding.checks.passed", { name: names(fresh) }),
      meta: [clear ? names(fresh) : "", loosened.length ? uiText.text("coding.checks.loosened", { files: format.list.text(loosened) }) : ""].filter(Boolean).join(" · ") }] : [])];
}

/** What the AI is told for one of them to be put right: only what still stands of it, none of what it has mended since. */
export function fixWords(runs: readonly AgentCheckRun[], checkId: string): string | undefined {
  const found = standingCheckRuns(runs, "after-changes").get(checkId)?.filter(one => one.state === "failed") ?? [];
  if (!found.length) return undefined;
  const name = found[0]!.display_name, said = [...new Set(found.flatMap(one => one.output?.trim() ? [one.output.trim()] : []))].join("\n\n");
  return said ? uiText.text("coding.checks.fix-prompt", { name, said }) : uiText.text("coding.checks.fix-prompt-bare", { name });
}

/** What of the round's changes nothing of the person's looked at, and why. */
export const uncheckedLines = (checks: AgentRoundChecks | undefined): readonly { readonly key: string; readonly name: string; readonly meta: string }[] => [
  ...(checks?.unseen ? [{ key: "unseen", name: uiText.text("coding.checks.unseen", { count: checks.unseen }), meta: uiText.text("coding.checks.unseen-why") }] : []),
  ...(checks?.blind ? [{ key: "blind", name: uiText.text("coding.checks.blind"), meta: uiText.text(checks.blind === "no-git" ? "coding.checks.blind-why" : checks.blind === "background" ? "coding.checks.blind-background" : "coding.checks.blind-unknown") }] : [])];
