import type { WriterFileTarget, WriterWorktree } from "./git-actions.js";
import { codingErrors, codingText } from "./words.js";
import { createInFlightCoalescer, type InFlightCaller } from "@molis-ai/molis-work-plugin-sdk";
import type { AgentWriteCheckResult, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isCancelledOrDenied } from "./errors.js";

/**
 * Parallel writers: each works in its own worktree, and the user chooses what
 * comes back.
 *
 * The shape follows what the work actually is. A writer is not "an agent with a
 * branch" — it is a slot the Host may or may not grant a workspace to, whose
 * changes are inspected file by file, and whose integration is a separate,
 * reviewable operation. Every step can be refused, and a refusal always says
 * which step and why.
 */

/** How far a slot got toward having somewhere to work. */
export type WriterAssignment =
  | "none"
  | "creating"
  | "ready"
  /** The Host refused this slot a workspace. */
  | "denied"
  | "failed"
  /** The build cannot create worktrees at all. */
  | "unavailable";

export interface WriterSlot {
  slot_id: string;
  task: string;
  assignment: WriterAssignment;
  worktree?: WriterWorktree;
  /** Why this slot is where it is. Present for denied, failed and unavailable. */
  message?: string;
}

export interface WriterFileChange {
  path: readonly string[];
  target: WriterFileTarget;
  selected: boolean;
  /** False when this file cannot be taken back, with `reason` saying why. */
  selectable: boolean;
  reason?: string;
}

export interface WriterChangesView {
  worktree_id: string;
  branch: string;
  base_commit: string;
  files: WriterFileChange[];
  /**
   * False when the writer is still working, so the list may still grow.
   *
   * Integrating an incomplete list would take half of a change the writer was
   * in the middle of making.
   */
  complete: boolean;
  /** Whether an integration may be prepared from the current selection. */
  can_prepare: boolean;
  blocked_reason?: string;
}

export interface CodingWritersView {
  available: boolean;
  unavailable_reason?: string;
  slots: WriterSlot[];
  /** No more slots once a run froze the set. */
  can_add: boolean;
  /** Every slot must have somewhere to work before anything starts. */
  can_start: boolean;
  frozen: boolean;
  blocked_reason?: string;
}

export interface WritersProjectionInput {
  /** False when this build cannot create worktrees. */
  worktrees_supported: boolean;
  slots: readonly WriterSlot[];
  /** True once a run froze the slot set. */
  frozen: boolean;
  /** Most writers one run may hold. */
  max_slots: number;
}

export function projectWriters(input: WritersProjectionInput): CodingWritersView {
  if (!input.worktrees_supported) {
    return {
      available: false,
      unavailable_reason: codingText("coding.writers.unavailable"),
      // Slots are still listed: the user made them, and hiding them would look
      // like they were lost rather than unusable.
      slots: input.slots.map((slot) => ({
        ...slot,
        assignment: "unavailable",
        message: codingText("coding.writers.slot-unavailable"),
      })),
      can_add: false,
      can_start: false,
      frozen: input.frozen,
    };
  }

  const slots = [...input.slots];
  const everyoneHasSomewhere = slots.length > 0
    && slots.every((slot) => slot.assignment === "ready" && slot.worktree !== undefined);
  const blocked = slots.find((slot) => slot.assignment === "denied" || slot.assignment === "failed");

  return {
    available: true,
    slots,
    can_add: !input.frozen && slots.length < input.max_slots,
    // Starting with a slot that has nowhere to work would silently drop that
    // writer's task, so the whole set waits.
    can_start: !input.frozen && everyoneHasSomewhere,
    frozen: input.frozen,
    ...(input.frozen
      ? { blocked_reason: codingText("coding.writers.frozen") }
      : blocked !== undefined
        ? { blocked_reason: blocked.message ?? codingText("coding.writers.blocked") }
        : slots.length === 0
          ? { blocked_reason: codingText("coding.writers.empty") }
          : everyoneHasSomewhere
            ? {}
            : { blocked_reason: codingText("coding.writers.waiting") }),
  };
}

export interface ChangesProjectionInput {
  worktree: WriterWorktree;
  files: readonly Omit<WriterFileChange, "selected" | "selectable" | "reason">[];
  /** Paths the user picked to bring back. */
  selected_paths: readonly string[];
  /** Paths that changed in the main workspace since this worktree branched. */
  conflicting_paths: readonly string[];
  /** False while the writer is still running. */
  writer_finished: boolean;
}

const pathKey = (path: readonly string[]) => path.join("/");

export function projectWriterChanges(input: ChangesProjectionInput): WriterChangesView {
  const chosen = new Set(input.selected_paths);
  const conflicting = new Set(input.conflicting_paths);
  const files: WriterFileChange[] = input.files.map((file) => {
    const key = pathKey(file.path);
    const conflicts = conflicting.has(key);
    return {
      path: [...file.path],
      target: file.target,
      // A conflicting file cannot be selected, and says so rather than being
      // dropped from the list: the user needs to see that it is why.
      selectable: !conflicts,
      selected: chosen.has(key) && !conflicts,
      ...(conflicts ? { reason: codingText("coding.writers.file-conflict") } : {}),
    };
  });
  const anySelected = files.some((file) => file.selected);
  return {
    worktree_id: input.worktree.worktree_id,
    branch: input.worktree.branch,
    base_commit: input.worktree.base_commit,
    files,
    complete: input.writer_finished,
    can_prepare: input.writer_finished && anySelected,
    ...(input.writer_finished
      ? anySelected ? {} : { blocked_reason: codingText("coding.writers.none-selected") }
      : { blocked_reason: codingText("coding.writers.running") }),
  };
}


/**
 * User-owned next-run draft: each writer named by the Host's worktree it works in (`worktree_id`), never by a folder of the project.
 * Where the worktree is, and whether it is still the Host's, is resolved again when sending.
 */
export interface CodingWriterAssignment { worktree_id: string; task: string }
export function codingWriterAssignments(value: unknown, requireTasks = false): CodingWriterAssignment[] {
  if (!Array.isArray(value) || value.length > 4 || requireTasks && !value.length) throw codingErrors.invalid("Invalid number of writer assignments", { key: "coding.server.writers-count" });
  const rows = value.map(row => {
    if (!row || typeof row !== "object" || typeof row.worktree_id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._~-]{0,63}$/.test(row.worktree_id)
      || typeof row.task !== "string" || requireTasks && !row.task.trim()) throw codingErrors.invalid("Incomplete writer assignment", { key: "coding.server.writers-task-shape" });
    return { worktree_id: row.worktree_id, task: row.task };
  });
  if (new Set(rows.map(row => row.worktree_id)).size !== rows.length) throw codingErrors.invalid("Duplicate worktree assignment", { key: "coding.server.writers-duplicate" });
  return rows;
}

// Merged from write-checks.ts
/**
 * What the person's after-write check of one write came to, as the timeline shows it on that write's row
 * (specs/prologue-adoption §6.0p.5, PA-35).
 *
 * Every fact here is read from the check's own command receipt (`<write call id>:diagnostics` in the round's
 * `command_outputs`), never from the words the model was given. A write with no entry had no check run for it; a receipt
 * that exists but cannot be read is said to be unreadable, never passed off as "not checked".
 */
export type CodingWriteCheck =
  | AgentWriteCheckResult
  | { call_id: string; unreadable: true };

const RECEIPT = ":diagnostics";
/** Upper bound for cached settled receipts (oldest-used evicted first). */
const MAX_ENTRIES = 1000;

type Load = (runId: string, writeIds: string[], signal?: AbortSignal) => Promise<AgentWriteCheckResult[]>;

function rememberBounded<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
  for (const oldest of map.keys()) {
    if (map.size <= MAX_ENTRIES) break;
    map.delete(oldest);
  }
}

async function verifyCaller(caller?: InFlightCaller): Promise<void> {
  if (!caller) return;
  caller.assertCurrent?.();
  caller.signal?.throwIfAborted();
  if (caller.beforeReturn) {
    await caller.beforeReturn();
    caller.assertCurrent?.();
    caller.signal?.throwIfAborted();
  }
}

/** Immutable successes scoped to session, round and write; every read and settled hit revalidates the caller with no negative cache. */
export function writeCheckCache(_now: () => number = Date.now) {
  const settled = new Map<string, AgentWriteCheckResult>();
  const coalescer = createInFlightCoalescer<AgentWriteCheckResult | null>();
  return {
    async attach<Run extends Pick<AgentRunView, "ref" | "command_outputs">>(
      session: string,
      runs: readonly Run[],
      load: Load,
      caller?: InFlightCaller,
    ) {
      caller?.assertCurrent?.();
      caller?.signal?.throwIfAborted();
      const attached = await Promise.all(runs.map(async run => {
        const runId = run.ref.run_id;
        const ids = [...new Set((run.command_outputs ?? []).filter(ref => ref.run_id === runId && ref.call_id.endsWith(RECEIPT))
          .map(ref => ref.call_id.slice(0, -RECEIPT.length)).filter(Boolean))];
        const key = (id: string) => JSON.stringify([session, runId, id]);
        const due = ids.filter(id => {
          const entryKey = key(id);
          return !settled.has(entryKey) && !coalescer.has(entryKey);
        });
        let batchPromise: Promise<Map<string, AgentWriteCheckResult>> | undefined;
        const loadDue = (signal: AbortSignal) => batchPromise ??= Promise.resolve()
          .then(() => load(runId, due, signal))
          .then(rows => {
            const results = new Map(rows.map(result => [result.call_id, result]));
            if (!signal.aborted) {
              for (const id of due) {
                const hit = results.get(id);
                if (hit) rememberBounded(settled, key(id), hit);
              }
            }
            return results;
          });
        const dueSet = new Set(due);
        const resolveOne = async (id: string): Promise<CodingWriteCheck> => {
          const entryKey = key(id);
          const cached = settled.get(entryKey);
          if (cached) {
            caller?.assertCurrent?.();
            caller?.signal?.throwIfAborted();
            rememberBounded(settled, entryKey, cached);
            return cached;
          }
          for (;;) {
            let led = false;
            try {
              const found = await coalescer.run(
                entryKey,
                async signal => {
                  led = true;
                  const row = dueSet.has(id)
                    ? (await loadDue(signal)).get(id) ?? null
                    : (await load(runId, [id], signal)).find(result => result.call_id === id) ?? null;
                  if (row && !signal.aborted) rememberBounded(settled, entryKey, row);
                  return row;
                },
                caller,
              );
              return found ?? { call_id: id, unreadable: true };
            } catch (error) {
              caller?.assertCurrent?.();
              caller?.signal?.throwIfAborted();
              if (isCancelledOrDenied(error)) {
                if (led || !caller) throw error;
                await caller.beforeReturn?.();
                caller.assertCurrent?.();
                caller.signal?.throwIfAborted();
                dueSet.delete(id);
                continue;
              }
              return { call_id: id, unreadable: true };
            }
          }
        };
        const write_checks: CodingWriteCheck[] = await Promise.all(ids.map(resolveOne));
        return { ...run, write_checks };
      }));
      await verifyCaller(caller);
      return attached;
    },
  };
}
