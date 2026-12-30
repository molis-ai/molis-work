import { isTerminalAgentPhase, type AgentToolActivity, type AgentTurnChanges } from "@molis-ai/molis-work-contracts/services/agent-host";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { completedCommand, lastSuccessfulCheck } from "./rounds.js";

/**
 * What a round's commands and after-write checks came to, judged once for the page and for the saved report. Only receipts are read, never what
 * a command printed or what the model says of it. A receipt does not say whether a command was a check or a look around, so the round's own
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
  readonly write_checks?: readonly WriteCheck[];
}

/** One write's after-write check as its receipt has it (CodingWriteCheck); a receipt that could not be read says so. */
export interface WriteCheck {
  readonly call_id: string;
  readonly checker?: string | null;
  readonly exit_code?: number | null;
  readonly timed_out?: boolean;
  readonly cancelled?: boolean;
  readonly unreadable?: boolean;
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

export interface RoundChecks {
  /** The files the round wrote, each once, in the order they were first written. */
  readonly edited: readonly string[];
  /** Each command that ran since the first change, by its newest run: every one that did not pass, then the last that did. */
  readonly failed: readonly CommandCheck[];
  readonly passed?: CommandCheck;
  /** The success to run again, when its receipt names it. */
  readonly rerun?: string;
  /** The after-write checks of each file's newest write; `unchecked` counts files only in a round that had such checks at all. */
  readonly writes: { readonly passed: number; readonly failed: number; readonly unknown: number; readonly unchecked: number };
  /** A receipt with more than one possible write cannot establish a result for any of them. */
  readonly writeByStep: ReadonlyMap<Step, WriteCheck>;
  /** Files changed, and nothing was run or checked since. Never said of a round whose after-write checks were not read, nor of one with subtasks: what they ran is in their own records. */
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
const checkFailedOrUnknown = (check: WriteCheck | undefined): boolean =>
  Boolean(check && !check.cancelled && (check.timed_out || check.exit_code !== 0));

/** A write of identical content also returns successfully. When the runtime reports changes, only a write through
 * that file's last receipt can have changed it. A later no-op must not cover the check on the actual write. */
function fileWrites(run: WriteRun) {
  const root = run.frozen?.directory?.canonical_path;
  const writeByCall = new Map(run.write_checks?.map(one => [one.call_id, one]));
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

  type Candidate = { readonly item: Step; readonly at: number; readonly path: string; readonly turnIndex: number; readonly receiptFiles?: readonly TurnFile[]; readonly bucketKey: string };
  const candidates: Candidate[] = [];
  for (const [at, item] of run.activity.entries()) {
    if (item.activity_kind !== "file-change" || item.state !== "completed") continue;
    const path = resolvePath(item.target);
    const hasCheck = writeByCall.has(item.call_id);
    const seq = item.sequence;
    const ownTurnIndex = seq !== undefined ? turns.findIndex(turn => turn.sequence >= seq) : -1;

    // 1. Prefer exact pre-redaction `file_number` match within the owning turn window.
    if (item.file_number !== undefined && lastTurnForNumber.has(item.file_number)) {
      const targetTurn = seq === undefined ? lastTurnForNumber.get(item.file_number)! : ownTurnIndex;
      const matched = targetTurn >= 0 ? turns[targetTurn]!.byNumber.get(item.file_number) : undefined;
      if (matched?.length) {
        candidates.push({ item, at, path: matched[0]!.path || path, turnIndex: targetTurn, receiptFiles: matched, bucketKey: `${targetTurn}:#${item.file_number}` });
        continue;
      }
      if (hasCheck) {
        candidates.push({ item, at, path, turnIndex: -1, bucketKey: `unmatched:${at}` });
      }
      continue;
    }

    // 2. Match by unified normalized path within the owning turn window.
    if (lastTurnForPath.has(path)) {
      const targetTurn = seq === undefined ? lastTurnForPath.get(path)! : ownTurnIndex;
      const matched = targetTurn >= 0 ? turns[targetTurn]!.byPath.get(path) : undefined;
      if (matched?.length) {
        candidates.push({ item, at, path, turnIndex: targetTurn, receiptFiles: matched, bucketKey: `${targetTurn}:p:${path}` });
        continue;
      }
      if (hasCheck) {
        candidates.push({ item, at, path, turnIndex: -1, bucketKey: `unmatched:${at}` });
      }
      continue;
    }

    // 3. Never drop a completed write that carries an after-write check receipt (e.g. failed/cancelled/unreadable) due to path mismatch.
    if (hasCheck) {
      candidates.push({ item, at, path, turnIndex: -1, bucketKey: `unmatched:${at}` });
    }
  }

  // Group matched candidates per `(turn, file)` bucket so turn boundaries stay isolated and a passing check never masks a later unchecked edit.
  const buckets = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    const list = buckets.get(candidate.bucketKey) ?? [];
    list.push(candidate);
    buckets.set(candidate.bucketKey, list);
  }

  const kept = new Map<Candidate, string | number>();
  for (const list of buckets.values()) {
    const receiptFiles = list[0]!.receiptFiles;
    if (!receiptFiles) {
      for (const entry of list) kept.set(entry, entry.item.file_number ?? entry.path);
      continue;
    }
    const checkedCount = list.filter(entry => writeByCall.has(entry.item.call_id)).length;
    let lastChecked: WriteCheck | undefined;
    const filtered: Candidate[] = [];
    for (const entry of list) {
      const check = writeByCall.get(entry.item.call_id);
      if (check) {
        lastChecked = check;
        filtered.push(entry);
        continue;
      }
      // Keep unchecked writes unless every turn receipt in this bucket is already accounted for by checked writes
      // AND keeping this unchecked call would hide an earlier failed/unknown check (identical no-op retry in the same batch).
      if (checkedCount < receiptFiles.length || !checkFailedOrUnknown(lastChecked)) {
        filtered.push(entry);
      }
    }
    let next = 0;
    for (const entry of filtered) {
      const key = entry.item.file_number !== undefined
        ? entry.item.file_number
        : receiptFiles[Math.min(next++, receiptFiles.length - 1)]!.key;
      kept.set(entry, key);
    }
  }

  return candidates.flatMap(entry => {
    const key = kept.get(entry);
    return key === undefined ? [] : [{ item: entry.item, at: entry.at, path: entry.path, key }];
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

export function roundChecks(run: WriteRun): RoundChecks {
  const writes = fileWrites(run), first = writes[0]?.at ?? Infinity, last = writes.at(-1)?.at ?? -1;
  const ran = run.activity.flatMap((item, at) => { const end = commandEnd(item); return end === 0 || didNotPass(end) ? [{ item, at, end: end!, key: namesItsObject(item.target) ? item.target : at }] : []; });
  const newest = [...new Map(ran.map(one => [one.key, one])).values()].filter(one => one.at > first).sort((a, b) => a.at - b.at);
  const check = ({ item, at, end, key }: (typeof ran)[number]): CommandCheck => ({ activityIndex: at, call_id: item.call_id, command: item.target, end, stale: at < last, failed_before: ran.some(other => other.key === key && other.at < first && didNotPass(other.end)) });
  const good = newest.filter(one => one.end === 0).at(-1), passed = good && check(good), latest = lastSuccessfulCheck(run.activity)?.receipt?.call_id;
  const files = new Map<string | number, Step>(), seen = new Set<string>();
  const writeByCall = new Map(run.write_checks?.map(one => [one.call_id, one]));
  for (const { key, item } of writes) {
    const { call_id } = item;
    files.set(key === "" ? call_id : key, item);
    if (seen.has(call_id) && writeByCall.has(call_id)) writeByCall.set(call_id, { call_id, unreadable: true });
    seen.add(call_id);
  }
  const writeByStep = new Map<Step, WriteCheck>();
  for (const { item } of writes) {
    const receipt = writeByCall.get(item.call_id);
    if (receipt) writeByStep.set(item, receipt);
  }
  const checks = [...files.values()].flatMap(item => writeByStep.get(item) ?? []);
  const failed = checks.filter(one => one.timed_out || !one.cancelled && typeof one.exit_code === "number" && one.exit_code !== 0).length;
  const cancelled = checks.filter(one => !one.timed_out && one.cancelled).length;
  const unknown = checks.filter(one => !one.timed_out && !one.cancelled && typeof one.exit_code !== "number").length;
  const writesPassed = checks.filter(one => !one.timed_out && !one.cancelled && one.exit_code === 0).length;
  return { edited: pathsOf(writes), failed: newest.filter(one => one.end !== 0).map(check), ...(passed ? { passed } : {}), ...(passed?.stale && latest === passed.call_id ? { rerun: latest } : {}),
    writeByStep, writes: { passed: writesPassed, failed, unknown, unchecked: writeByCall.size ? files.size - checks.length + cancelled : 0 },
    none: writes.length > 0 && run.write_checks?.length === 0 && !delegated(run) && !run.activity.some((item, at) => at > first && mayHaveRun(item)) };
}

/** A finished command's end from its verified receipt: its exit code, or why it has none. */
export const endWords = (end: CommandEnd): string => typeof end === "number" ? end === 0 ? uiText.text("coding.timeline.end.ok") : uiText.text("coding.timeline.end.exit", { code: end })
  : { cancelled: uiText.text("coding.timeline.end.cancelled"), "timed-out": uiText.text("coding.timeline.end.timed-out"), signal: uiText.text("coding.timeline.end.signal"), unknown: uiText.text("coding.timeline.end.unknown") }[end];

/** What a command's newest run came to, as its row under the answer and the saved report both say it. */
export const checkWords = (check: CommandCheck): string => check.end === 0 ? uiText.text(check.stale ? "coding.reading.check-stale" : "coding.reading.check-passed")
  : [uiText.text(check.stale ? "coding.reading.check-failed-stale" : "coding.reading.check-failed", { end: endWords(check.end) }), ...(check.failed_before ? [uiText.text("coding.reading.check-failed-before")] : [])].join(" · ");

/** What the after-write checks of a round's files came to, as its rows under the answer and the saved report both say it. */
export const writeCheckWords = ({ passed, failed, unknown, unchecked }: RoundChecks["writes"]): readonly { readonly kind: "failed" | "unknown" | "unchecked" | "passed"; readonly text: string }[] => [
  ...(failed ? [{ kind: "failed" as const, text: uiText.text("coding.round.write-checks-failed", { count: failed }) }] : []),
  ...(unknown ? [{ kind: "unknown" as const, text: uiText.text("coding.reading.write-checks-unknown", { count: unknown }) }] : []),
  ...(unchecked ? [{ kind: "unchecked" as const, text: uiText.text("coding.round.unchecked-files", { count: unchecked }) }] : []),
  ...(passed && !failed && !unknown && !unchecked ? [{ kind: "passed" as const, text: uiText.text("coding.round.write-checks-passed", { count: passed }) }] : [])];
