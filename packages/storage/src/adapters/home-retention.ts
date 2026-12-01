import { closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { atomicWriteFileSync } from "./atomic-write.js";

/**
 * What a Home restore must not bring back (spec slimming-and-unified-permissions §5.9 #18): memories removed, switched off or switched back
 * on, and memory candidates removed or turned down, recorded by identity and time only. The directory is never in a snapshot and a
 * restore never replaces it, so the record outlives the whole-Home swap. It is small and kept: pruning by "is the snapshot still where it was"
 * would forget it the moment someone moves a snapshot, and restoring from the moved copy would bring the deleted items back.
 */
export const HOME_RETENTION_DIRECTORY = "home-retention";
const RECORD = "deletions.jsonl";
const REAPPLY = "reapply.json";

export type HomeRetentionState = "purged" | "disabled" | "paused" | "active" | "tombstoned" | "discarded";
export interface HomeRetentionTarget {
  readonly kind: "memory" | "memory-candidate";
  readonly id: string;
  /** Memory scope and owner, as the memory port names them. */
  readonly scope?: string;
  readonly owner?: string;
  /** The item's state after the change. The last line for an item wins, so a later "active" undoes an earlier "disabled". */
  readonly state: HomeRetentionState;
}
export interface HomeRetentionEntry extends HomeRetentionTarget { readonly at: string }

const STATES = new Set<HomeRetentionState>(["purged", "disabled", "paused", "active", "tombstoned", "discarded"]);
const isKind = (value: unknown): value is HomeRetentionTarget["kind"] => value === "memory" || value === "memory-candidate";
const isState = (value: unknown): value is HomeRetentionState => STATES.has(value as HomeRetentionState);
const directory = (home: string) => join(home, HOME_RETENTION_DIRECTORY);

function invalid(message: string): ActionError {
  return new ActionError("actions.input_invalid", message, { kind: "invalid" });
}

/** Appends and flushes before returning; the caller makes its change only after this. */
export function recordHomeRetention(home: string, targets: readonly HomeRetentionTarget[], at: Date = new Date()): void {
  if (!targets.length) return;
  const stamp = at.toISOString();
  const lines = targets.map(target => {
    if (!isKind(target.kind) || !isState(target.state) || typeof target.id !== "string" || !target.id) throw invalid("删除记录的条目无效");
    return JSON.stringify({ kind: target.kind, id: target.id, ...(target.scope === undefined ? {} : { scope: target.scope }),
      ...(target.owner === undefined ? {} : { owner: target.owner }), state: target.state, at: stamp }) + "\n";
  }).join("");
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

function entry(value: unknown): HomeRetentionEntry | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { kind, id, scope, owner, state, at } = value as Record<string, unknown>;
  if (!isKind(kind) || !isState(state) || typeof id !== "string" || !id || typeof at !== "string" || !Number.isFinite(Date.parse(at))) return undefined;
  if (scope !== undefined && typeof scope !== "string" || owner !== undefined && typeof owner !== "string") return undefined;
  return { kind, id, ...(scope === undefined ? {} : { scope }), ...(owner === undefined ? {} : { owner }), state, at };
}

/**
 * What an append cut short leaves: the start of a record that never closed. The change it was written for was never made (the record is
 * written first), so there is nothing to re-apply for it.
 */
const torn = (line: string) => line.startsWith("{") && !line.endsWith("}");

/**
 * Every recorded change, oldest first. A torn line (an append cut short, ended by the next append) is skipped; any other unreadable line
 * refuses, because silently dropping it could bring a deleted item back.
 */
export function readHomeRetention(home: string): HomeRetentionEntry[] {
  let text: string;
  try { text = readFileSync(join(directory(home), RECORD), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const lines = text.split("\n"), result: HomeRetentionEntry[] = [];
  lines.forEach((line, index) => {
    if (!line) return;
    let parsed: unknown;
    try { parsed = JSON.parse(line); } catch { parsed = undefined; }
    const decoded = entry(parsed);
    if (decoded) result.push(decoded);
    else if (!torn(line) && index !== lines.length - 1) throw invalid("删除记录有无法读取的行");
  });
  return result;
}

/** Each item's last recorded state at or after `since` (the snapshot's time): what the restored Home must be brought back to. */
export function homeRetentionSince(home: string, since: string): HomeRetentionEntry[] {
  const from = Date.parse(since), latest = new Map<string, HomeRetentionEntry>();
  for (const item of readHomeRetention(home)) if (Date.parse(item.at) >= from) latest.set(JSON.stringify([item.kind, item.scope ?? null, item.owner ?? null, item.id]), item);
  return [...latest.values()];
}

/** Written by a finished restore; the first start afterwards re-applies the record and then clears this mark. */
export function markHomeRetentionReapply(home: string, snapshotCreatedAt: string): void {
  if (!Number.isFinite(Date.parse(snapshotCreatedAt))) throw invalid("快照时间无效");
  mkdirSync(directory(home), { recursive: true, mode: 0o700 });
  atomicWriteFileSync(join(directory(home), REAPPLY), JSON.stringify({ snapshot_created_at: snapshotCreatedAt }) + "\n", { durable: true });
}

export function pendingHomeRetentionReapply(home: string): { readonly snapshot_created_at: string } | null {
  const file = join(directory(home), REAPPLY);
  if (!lstatSync(file, { throwIfNoEntry: false })) return null;
  const value = JSON.parse(readFileSync(file, "utf8")) as { snapshot_created_at?: unknown };
  if (typeof value?.snapshot_created_at !== "string" || !Number.isFinite(Date.parse(value.snapshot_created_at))) throw invalid("恢复后的重做标记无效");
  return { snapshot_created_at: value.snapshot_created_at };
}

export function clearHomeRetentionReapply(home: string): void {
  rmSync(join(directory(home), REAPPLY), { force: true });
}
