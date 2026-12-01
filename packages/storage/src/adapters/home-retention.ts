import { randomUUID } from "node:crypto";
import { closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { atomicWriteFileSync } from "./atomic-write.js";

/**
 * What a Home restore must not bring back (spec slimming-and-unified-permissions §5.9 #18): memories removed, switched off or switched back
 * on, and memory candidates removed or turned down, recorded by identity and time only. The directory is never in a snapshot and a
 * restore never replaces it, so the record outlives the whole-Home swap. It is small and kept: pruning by "is the snapshot still where it was"
 * would forget it the moment someone moves a snapshot, and restoring from the moved copy would bring the deleted items back.
 *
 * A change is written before it is made and its outcome after: a change that failed is not made again after a restore, and a switch back on
 * counts only once it is known to have happened, so a cut-off start never turns on what the person had switched off.
 */
export const HOME_RETENTION_DIRECTORY = "home-retention";
const RECORD = "deletions.jsonl";

export type HomeRetentionState = "purged" | "disabled" | "paused" | "active" | "tombstoned" | "discarded";
export interface HomeRetentionTarget {
  readonly kind: "memory" | "memory-candidate";
  readonly id: string;
  /** Memory scope and owner, as the memory port names them. */
  readonly scope?: string;
  readonly owner?: string;
  /** The item's state after the change. The last line for an item that counts wins, so a later "active" undoes an earlier "disabled". */
  readonly state: HomeRetentionState;
}
export interface HomeRetentionEntry extends HomeRetentionTarget { readonly at: string; readonly op: string }
export interface HomeRetentionOutcome { readonly op: string; readonly made: boolean }
/** Each part of the Home that re-applies the record after a restore keeps its own mark, so one finishing never stands in for another. */
export type HomeRetentionPart = "memory-runtime" | "memory-ledger";
const PARTS: readonly HomeRetentionPart[] = ["memory-runtime", "memory-ledger"];

const STATES = new Set<HomeRetentionState>(["purged", "disabled", "paused", "active", "tombstoned", "discarded"]);
const isKind = (value: unknown): value is HomeRetentionTarget["kind"] => value === "memory" || value === "memory-candidate";
const isState = (value: unknown): value is HomeRetentionState => STATES.has(value as HomeRetentionState);
const directory = (home: string) => join(home, HOME_RETENTION_DIRECTORY);
const mark = (home: string, part: HomeRetentionPart) => join(directory(home), `reapply-${part}.json`);

function invalid(message: string): ActionError {
  return new ActionError("actions.input_invalid", message, { kind: "invalid" });
}

function append(home: string, lines: string): void {
  mkdirSync(directory(home), { recursive: true, mode: 0o700 });
  const descriptor = openSync(join(directory(home), RECORD), "a+", 0o600);
  try {
    // An append cut short leaves a last line without its newline: end it first, so the new lines never run into it.
    const size = fstatSync(descriptor).size, last = Buffer.alloc(1);
    const torn = size > 0 && readSync(descriptor, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a;
    const bytes = Buffer.from((torn ? "\n" : "") + lines);
    for (let written = 0; written < bytes.length;) written += writeSync(descriptor, bytes, written, bytes.length - written);
    fsyncSync(descriptor);
  } finally { closeSync(descriptor); }
}

/** Appends and flushes before returning; the caller makes its change only after this. One operation id per target, in order. */
export function recordHomeRetention(home: string, targets: readonly HomeRetentionTarget[], at: Date = new Date()): string[] {
  if (!targets.length) return [];
  const stamp = at.toISOString(), ops = targets.map(() => randomUUID());
  append(home, targets.map((target, index) => {
    if (!isKind(target.kind) || !isState(target.state) || typeof target.id !== "string" || !target.id) throw invalid("删除记录的条目无效");
    return JSON.stringify({ kind: target.kind, id: target.id, ...(target.scope === undefined ? {} : { scope: target.scope }),
      ...(target.owner === undefined ? {} : { owner: target.owner }), state: target.state, at: stamp, op: ops[index] }) + "\n";
  }).join(""));
  return ops;
}

/** Whether each recorded change was made, written once the call that made it has returned or failed. */
export function settleHomeRetention(home: string, outcomes: readonly HomeRetentionOutcome[]): void {
  if (!outcomes.length) return;
  append(home, outcomes.map(outcome => JSON.stringify({ op: outcome.op, outcome: outcome.made ? "made" : "failed" }) + "\n").join(""));
}

function entry(value: unknown): HomeRetentionEntry | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { kind, id, scope, owner, state, at, op } = value as Record<string, unknown>;
  if (!isKind(kind) || !isState(state) || typeof id !== "string" || !id || typeof at !== "string" || !Number.isFinite(Date.parse(at))
    || typeof op !== "string" || !op) return undefined;
  if (scope !== undefined && typeof scope !== "string" || owner !== undefined && typeof owner !== "string") return undefined;
  return { kind, id, ...(scope === undefined ? {} : { scope }), ...(owner === undefined ? {} : { owner }), state, at, op };
}
function outcome(value: unknown): HomeRetentionOutcome | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { op, outcome: result } = value as Record<string, unknown>;
  if (typeof op !== "string" || !op || result !== "made" && result !== "failed") return undefined;
  return { op, made: result === "made" };
}

/**
 * What an append cut short leaves: the start of a record that never closed. The change it was written for was never made (the record is
 * written first), so there is nothing to re-apply for it.
 */
const torn = (line: string) => line.startsWith("{") && !line.endsWith("}");

function read(home: string): { entries: HomeRetentionEntry[]; outcomes: Map<string, boolean> } {
  let text: string;
  try { text = readFileSync(join(directory(home), RECORD), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { entries: [], outcomes: new Map() };
    throw error;
  }
  const lines = text.split("\n"), entries: HomeRetentionEntry[] = [], outcomes = new Map<string, boolean>();
  lines.forEach((line, index) => {
    if (!line) return;
    let parsed: unknown;
    try { parsed = JSON.parse(line); } catch { parsed = undefined; }
    const change = entry(parsed), settled = change ? undefined : outcome(parsed);
    if (change) entries.push(change);
    else if (settled) outcomes.set(settled.op, settled.made);
    else if (!torn(line) && index !== lines.length - 1) throw invalid("删除记录有无法读取的行");
  });
  return { entries, outcomes };
}

/**
 * Every recorded change, oldest first. A torn line (an append cut short, ended by the next append) is skipped; any other unreadable line
 * refuses, because silently dropping it could bring a deleted item back.
 */
export function readHomeRetention(home: string): HomeRetentionEntry[] {
  return read(home).entries;
}

/**
 * Each item's last state that counts, over the whole record: what a restored Home must be brought back to. Re-applying is idempotent, so
 * nothing depends on the snapshot's time (a snapshot taken while the Host runs can copy a library after a change recorded before it began).
 * A change that failed does not count; a switch back on counts only once it was made; a removal or switch-off whose outcome never arrived
 * (the process stopped in between) counts, so the restore errs toward keeping it removed.
 */
export function homeRetentionLatest(home: string): HomeRetentionEntry[] {
  const { entries, outcomes } = read(home), latest = new Map<string, HomeRetentionEntry>();
  for (const item of entries) {
    const made = outcomes.get(item.op);
    if (made === false || item.state === "active" && made !== true) continue;
    latest.set(JSON.stringify([item.kind, item.scope ?? null, item.owner ?? null, item.id]), item);
  }
  return [...latest.values()];
}

/** Written by a finished restore; each part re-applies the record on its first use afterwards and then clears its own mark. */
export function markHomeRetentionReapply(home: string): void {
  mkdirSync(directory(home), { recursive: true, mode: 0o700 });
  for (const part of PARTS) atomicWriteFileSync(mark(home, part), "{}\n", { durable: true });
}

/** With a part, whether that part still has to re-apply the record; without one, whether any part has. */
export function pendingHomeRetentionReapply(home: string, part?: HomeRetentionPart): boolean {
  return (part ? [part] : PARTS).some(one => Boolean(lstatSync(mark(home, one), { throwIfNoEntry: false })));
}

export function clearHomeRetentionReapply(home: string, part: HomeRetentionPart): void {
  rmSync(mark(home, part), { force: true });
}
