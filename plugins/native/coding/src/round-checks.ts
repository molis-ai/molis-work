import type { AgentToolActivity } from "@molis-ai/molis-work-contracts/services/agent-host";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { completedCommand, lastSuccessfulCheck } from "./rounds.js";

/**
 * What a round's commands and after-write checks came to, judged once for the page and for the saved report. Only receipts are read, never what
 * a command printed or what the model says of it. A receipt does not say whether a command was a check or a look around, so the round's own
 * order decides: only what ran since its first change speaks for the change.
 */

type Step = Pick<AgentToolActivity, "call_id" | "name" | "activity_kind" | "target" | "command_end"> & { readonly state: string };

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
  /** Files changed, and nothing was run or checked since. Never said of a round whose after-write checks were not read, nor of one with subtasks: what they ran is in their own records. */
  readonly none: boolean;
}

/** The files a round wrote, each once, in the order they were first written. */
export const editedPaths = (run: { readonly activity: readonly Step[] }): string[] =>
  [...new Set(run.activity.flatMap(item => item.activity_kind === "file-change" && item.state === "completed" && item.target ? [item.target] : []))];

/** The round handed part of its work to subtasks, whose commands are not among its own steps. */
export const delegated = (run: { readonly activity: readonly Step[] }): boolean => run.activity.some(item => item.name === "subagent");

/** Only a whole command line, file or folder names the same thing twice. */
export const namesItsObject = (target: string): boolean => target !== "" && !target.endsWith("…");

export function roundChecks(run: { readonly activity: readonly Step[]; readonly write_checks?: readonly WriteCheck[] }): RoundChecks {
  const writes = run.activity.flatMap((item, at) => item.activity_kind === "file-change" && item.state === "completed" ? [{ item, at }] : []), first = writes[0]?.at ?? Infinity, last = writes.at(-1)?.at ?? -1;
  const ran = run.activity.flatMap((item, at) => { const end = commandEnd(item); return end === 0 || didNotPass(end) ? [{ item, at, end: end!, key: namesItsObject(item.target) ? item.target : item.call_id }] : []; });
  const newest = [...new Map(ran.map(one => [one.key, one])).values()].filter(one => one.at > first).sort((a, b) => a.at - b.at);
  const check = ({ item, at, end, key }: (typeof ran)[number]): CommandCheck => ({ call_id: item.call_id, command: item.target, end, stale: at < last, failed_before: ran.some(other => other.key === key && other.at < first && didNotPass(other.end)) });
  const good = newest.filter(one => one.end === 0).at(-1), passed = good && check(good), latest = lastSuccessfulCheck(run.activity)?.receipt?.call_id;
  const files = new Map(writes.map(({ item }) => [item.target || item.call_id, item.call_id])), all = run.write_checks ?? [], checks = all.filter(one => [...files.values()].includes(one.call_id));
  const failed = checks.filter(one => one.timed_out || !one.cancelled && typeof one.exit_code === "number" && one.exit_code !== 0).length;
  const cancelled = checks.filter(one => !one.timed_out && one.cancelled).length;
  const unknown = checks.filter(one => !one.timed_out && !one.cancelled && typeof one.exit_code !== "number").length;
  const writesPassed = checks.filter(one => !one.timed_out && !one.cancelled && one.exit_code === 0).length;
  return { edited: editedPaths(run), failed: newest.filter(one => one.end !== 0).map(check), ...(passed ? { passed } : {}), ...(passed?.stale && latest === passed.call_id ? { rerun: latest } : {}),
    writes: { passed: writesPassed, failed, unknown, unchecked: all.length ? files.size - checks.length + cancelled : 0 },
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
