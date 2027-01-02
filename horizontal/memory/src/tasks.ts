import { isDeepStrictEqual } from "node:util";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import type { AgentMemoryBatchPreview } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  isMemorySessionScene, isMemorySessionTarget,
  type MemoryBatchRequest, type MemoryBatchResult, type MemoryChangeKind, type MemoryEvidence, type MemoryLedgerPort,
  type MemorySessionBinding, type MemorySessionPurgeTarget, type MemoryTaskKind, type MemoryUndoPlan, type MemoryUpkeepReport,
} from "@molis-ai/molis-work-contracts/services/memory";
import type { ForgetSoonPlan } from "./forget-soon.js";
import type { OperationRow } from "./operations.js";

/**
 * What `memory_pending` holds, one body shape for each kind: what is not finished yet, and what upkeep last did. Decisions to
 * forget, suggestions and pairs are in the same table behind their own ledger methods.
 */
export interface MemoryTaskBodies {
  /** One write, edit, erase, undo or decision under way: what each of its steps asked Prologue. Its steps join the change it records. */
  operation: OperationRow;
  /** Memories the person forgot and may still take back for a minute. */
  "forget-soon": ForgetSoonPlan;
  "scope-clear": SpaceClearPlan;
  batch: BatchPlan;
  "session-clear": MemorySessionClearPlan;
  /** A deleted project's memories. */
  "project-clear": SpaceClearPlan;
  "project-delete": { operation_id: string; complete: boolean };
  "upkeep-step": UpkeepStep;
  /** The last daily upkeep, the session its queued tasks hang on, and what tidying last saw of what is used in the same places. */
  upkeep: MemoryUpkeepReport;
  "upkeep-session": { session_id: string };
  /** `part`: of what is new, those being compared; `with`: what they have been compared with so far. */
  tidy: { fingerprint: string; part?: string[]; with?: string[] };
}
/** The id of a kind that a person has one of. */
export const ONLY = "current";

export const readTask = <K extends MemoryTaskKind>(ledger: MemoryLedgerPort, kind: K, actorId: string, id: string): MemoryTaskBodies[K] | undefined =>
  (ledger.task(kind, actorId, id)?.body ?? undefined) as MemoryTaskBodies[K] | undefined;
export const saveTask = <K extends MemoryTaskKind>(ledger: MemoryLedgerPort, kind: K, actorId: string, id: string, body: MemoryTaskBodies[K], at: string): void =>
  ledger.saveTask(kind, actorId, id, body, at);

/**
 * Clearing some spaces, fixed when it was asked: what is used nowhere else is forgotten as one decision (this operation's own), and
 * what is also used elsewhere stays there and only stops naming them.
 */
export interface SpaceClearPlan {
  spaces: string[];
  memories: Array<{ memory_id: string; version: number }>;
  candidates: Array<{ candidate_id: string; version: number }>;
  /** `spaces`: where it goes on being used. */
  kept: Array<{ memory_id: string; version: number; spaces: string[] }>;
  complete?: true;
}
export function isSpaceClearPlan(value: unknown): value is SpaceClearPlan {
  const plan = value as SpaceClearPlan | undefined, versioned = (item: { version?: unknown } | null | undefined) => Number.isSafeInteger(item?.version) && Number(item!.version) > 0;
  return !!plan && Array.isArray(plan.spaces) && plan.spaces.length > 0 && Array.isArray(plan.memories) && plan.memories.every(item => versioned(item) && isBoundedId(item.memory_id))
    && Array.isArray(plan.candidates) && plan.candidates.every(item => versioned(item) && isBoundedId(item.candidate_id))
    && Array.isArray(plan.kept) && plan.kept.every(item => versioned(item) && isBoundedId(item.memory_id) && Array.isArray(item.spaces) && item.spaces.length > 0)
    && (plan.complete === undefined || plan.complete === true);
}

export interface UpkeepStep {
  operation_id: string; change_id: string; spaces: string[]; memory_id: string; expected_version: number;
  kind: "disable" | "resume" | "merge"; count: "expired" | "basis_gone" | "overturned" | "sorted" | "resumed" | "merged"; reason: string; change: MemoryChangeKind; overturned_by?: string;
  undo: MemoryUndoPlan | null; trigger_evidence?: MemoryEvidence[]; at: string;
  authority: { actor_id: string; project_id: string | null; consumer: string; plugin_id: string | null; character_id: string | null; session_id: string | null;
    current_scene: string | null; person: boolean; purpose: string };
  drop?: { memory_id: string; expected_version: number; operation_id: string };
  phase: "pending" | "committed" | "closed";
}
/** Upkeep's own steps that are begun and not finished: at most one for each memory, and none beside one the run can still finish. */
export const pendingUpkeepSteps = (ledger: MemoryLedgerPort, actorId: string): UpkeepStep[] =>
  ledger.tasks("upkeep-step", actorId, { state: "pending" }).map(row => row.body as UpkeepStep);

export type BatchPlan = { action: MemoryBatchRequest["action"]; operation_id: string; binding: string; selection: MemoryBatchRequest["items"];
  preview: AgentMemoryBatchPreview; active: string[]; results: MemoryBatchResult["items"]; started: boolean; complete: boolean };

export type SessionClearTarget = Omit<MemorySessionPurgeTarget, "selection"> & { learned: boolean };
/** What the plan's one decision names, body-free. */
export interface SessionClearSelection {
  operation_id: string;
  memories: Array<{ memory_id: string; version: number }>;
  candidates: Array<{ candidate_id: string; version: number }>;
}
export interface MemorySessionClearPlan {
  version: 1; actor_id: string; operation_id: string; binding: MemorySessionBinding;
  selection: SessionClearSelection; targets: SessionClearTarget[]; started: boolean; complete: boolean; done: number;
}
export const sessionClearKey = (item: Pick<MemorySessionPurgeTarget, "kind" | "id">) => JSON.stringify([item.kind, item.id]);
export const sessionClearOrder = (a: SessionClearTarget, b: SessionClearTarget) =>
  Number(a.kind !== "memory") - Number(b.kind !== "memory") || compareCodeUnits(a.id, b.id);
export const isBoundedId = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= 200;
const hasExactFields = (value: object, allowed: readonly string[]) =>
  Object.keys(value).length === allowed.length && Object.keys(value).every(field => allowed.includes(field));

/** Strict original plans only. Missing or altered selection is reconciliation, never permission to scan again. */
export function isMemorySessionClearPlan(value: unknown): value is MemorySessionClearPlan {
  if (!value || typeof value !== "object") return false;
  const plan = value as MemorySessionClearPlan, binding = plan.binding;
  if (!hasExactFields(plan, ["version", "actor_id", "operation_id", "binding", "selection", "targets", "started", "complete", "done"]) || plan.version !== 1
    || !isBoundedId(plan.actor_id) || !isBoundedId(plan.operation_id) || !binding || !isMemorySessionScene(binding.current_scene)
    || !binding.session || !isBoundedId(binding.session.session_id) || binding.session.runtime_id !== "prologue"
    || !isMemorySessionTarget(binding.target) || binding.target.kind !== binding.current_scene
    || !Array.isArray(plan.targets) || !plan.selection || !hasExactFields(plan.selection, ["operation_id", "memories", "candidates"]) || !isBoundedId(plan.selection.operation_id)
    || typeof plan.started !== "boolean" || typeof plan.complete !== "boolean" || !Number.isSafeInteger(plan.done) || plan.done < 0 || plan.done > plan.targets.length
    || plan.complete && plan.done !== plan.targets.length) return false;
  const seen = new Set<string>(), operations = new Set<string>();
  for (const item of plan.targets) {
    if (!item || !hasExactFields(item, ["kind", "id", "version", "operation_id", "learned"]) || !["memory", "memory-candidate"].includes(item.kind)
      || !isBoundedId(item.id) || !isBoundedId(item.operation_id)
      || !Number.isSafeInteger(item.version) || item.version < 1 || typeof item.learned !== "boolean"
      || seen.has(sessionClearKey(item)) || operations.has(item.operation_id)) return false;
    seen.add(sessionClearKey(item)); operations.add(item.operation_id);
  }
  if (!isDeepStrictEqual(plan.targets, [...plan.targets].sort(sessionClearOrder))) return false;
  return !operations.has(plan.selection.operation_id)
    && isDeepStrictEqual(plan.selection.memories, plan.targets.filter(item => item.kind === "memory").map(item => ({ memory_id: item.id, version: item.version })))
    && isDeepStrictEqual(plan.selection.candidates, plan.targets.filter(item => item.kind === "memory-candidate").map(item => ({ candidate_id: item.id, version: item.version })));
}
