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

import type { WriterFileTarget, WriterWorktree } from "./git-actions.js";
import { codingErrors, codingText } from "./words.js";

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
