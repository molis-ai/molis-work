import { isDeepStrictEqual } from "node:util";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import type { AgentMemoryBatchPreview, AgentMemoryScopePreview } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  isMemorySessionScene, isMemorySessionTarget,
  type MemoryBatchRequest, type MemoryBatchResult, type MemoryChangeKind, type MemoryEvidence, type MemoryLedgerPort, type MemoryScope,
  type MemorySessionBinding, type MemorySessionPurgeTarget, type MemoryTaskKind, type MemoryUndoPlan, type MemoryUpkeepReport,
} from "@molis-ai/molis-work-contracts/services/memory";
import type { OperationRow } from "./operations.js";
import { sdkScope } from "./support.js";

/**
 * What `memory_tasks` holds, one body shape for each kind: what is not finished yet, and what upkeep last did. Decisions to
 * forget, suggestions and pairs are in the same table behind their own ledger methods.
 */
export interface MemoryTaskBodies {
  /** One write, edit, move, erase, undo or decision under way: what each of its steps asked Prologue. Its steps join the change it records. */
  operation: OperationRow;
  "scope-clear": MemoryClearPlan;
  batch: BatchPlan;
  "session-clear": MemorySessionClearPlan;
  /** A deleted project: its spaces, and for each of them the fixed selection. */
  "project-clear": { scopes: Array<{ scope: MemoryScope; owner: string }>; complete?: boolean } | ProjectClearSelection;
  "project-delete": { operation_id: string; complete: boolean };
  "upkeep-step": UpkeepStep;
  /** The last daily upkeep and when this Home began its log, the session its queued tasks hang on, and what tidying last saw in a space. */
  upkeep: MemoryUpkeepReport & { since: string };
  "upkeep-session": { session_id: string };
  tidy: { fingerprint: string };
}
/** The id of a kind that a person has one of. */
export const ONLY = "current";
export const placeTaskId = (place: { scope: MemoryScope; owner: string }): string => JSON.stringify([place.scope, place.owner]);

export const readTask = <K extends MemoryTaskKind>(ledger: MemoryLedgerPort, kind: K, actorId: string, id: string): MemoryTaskBodies[K] | undefined =>
  (ledger.task(kind, actorId, id)?.body ?? undefined) as MemoryTaskBodies[K] | undefined;
export const saveTask = <K extends MemoryTaskKind>(ledger: MemoryLedgerPort, kind: K, actorId: string, id: string, body: MemoryTaskBodies[K], at: string): void =>
  ledger.saveTask(kind, actorId, id, body, at);

export interface ProjectClearSelection { preview: AgentMemoryScopePreview; candidates: Array<{ candidate_id: string; version: number }> }

export interface UpkeepStep {
  operation_id: string; change_id: string; scope: MemoryScope; owner: string; memory_id: string; expected_version: number;
  kind: "disable" | "resume" | "merge"; count: "expired" | "unused" | "basis_gone" | "resumed" | "merged"; reason: string; change: MemoryChangeKind;
  undo: MemoryUndoPlan | null; trigger_evidence?: MemoryEvidence[]; at: string;
  authority: { actor_id: string; project_id: string | null; consumer: string; plugin_id: string | null; character_id: string | null; session_id: string | null;
    current_scene: string | null; person: boolean; purpose: string };
  drop?: { memory_id: string; expected_version: number; operation_id: string };
  phase: "pending" | "committed" | "closed";
}
/** Upkeep's own steps that are begun and not finished: at most one, as each is committed before the next begins. */
export const pendingUpkeepSteps = (ledger: MemoryLedgerPort, actorId: string): UpkeepStep[] =>
  ledger.tasks("upkeep-step", actorId, { state: "pending" }).map(row => row.body as UpkeepStep);

export type BatchGroup = { scope: MemoryScope; owner: string; preview: AgentMemoryBatchPreview; active: string[]; results: MemoryBatchResult["items"] };
export type BatchPlan = { scope: MemoryScope; owner: string; action: MemoryBatchRequest["action"]; operation_id: string;
  binding: string; selection: MemoryBatchRequest["items"]; groups: BatchGroup[]; started: boolean; complete: boolean };

export type MemoryClearPlan = {
  scope: MemoryScope; owner: string;
  parts: Array<{ scope: MemoryScope; owner: string } & AgentMemoryScopePreview>;
  started: boolean; complete?: true;
};

/** The operations a batch or a clear decides under, one for each space it names; `undefined` when the plan cannot be read. */
export function planOperations(body: unknown): string[] | undefined {
  const plan = body as { groups?: unknown; parts?: unknown } | null, parts = plan?.groups ?? plan?.parts;
  if (!Array.isArray(parts) || !parts.length) return undefined;
  const ids = (parts as Array<{ operation_id?: unknown; preview?: { operation_id?: unknown } } | null>).map(one => one?.preview?.operation_id ?? one?.operation_id);
  return ids.every(id => typeof id === "string") ? ids as string[] : undefined;
}

/** The original clear request is recoverable from its fixed SDK decisions, not from a missing completion flag. */
export function isMemoryClearPlan(value: unknown, scopes: readonly { scope: MemoryScope; owner: string }[]): value is MemoryClearPlan {
  const plan = value as MemoryClearPlan | undefined;
  const allowed = (scope: MemoryScope, owner: string) => scopes.some(one => one.scope === scope && one.owner === owner);
  if (!plan || !allowed(plan.scope, plan.owner) || typeof plan.started !== "boolean" || plan.complete !== undefined && plan.complete !== true
    || !Array.isArray(plan.parts) || !plan.parts.length || !plan.parts.some(part => part?.scope === plan.scope && part.owner === plan.owner)) return false;
  const owners = new Set<string>(), identities = new Set<string>();
  return plan.parts.every(part => {
    const decision = part?.decision, key = JSON.stringify([part?.scope, part?.owner]);
    if (!part || !allowed(part.scope, part.owner) || owners.has(key) || typeof part.operation_id !== "string" || !part.operation_id
      || typeof part.fingerprint !== "string" || !part.fingerprint || !Array.isArray(part.items) || part.count !== part.items.length
      || decision?.version !== 1 || typeof decision.binding !== "string" || !decision.binding || decision.scope !== sdkScope(part.scope) || decision.owner !== part.owner
      || !Array.isArray(decision.items) || decision.items.length !== part.items.length) return false;
    owners.add(key);
    return part.items.every((item, index) => {
      const selected = decision.items[index];
      if (!item || typeof item.memory_id !== "string" || !item.memory_id || identities.has(item.memory_id)
        || !Number.isSafeInteger(item.version) || item.version < 1 || selected?.ref?.kind !== "memory" || selected.ref.revision !== 1
        || selected.ref.id !== item.memory_id || selected.expectedVersion !== item.version
        || selected.operationId !== `${part.operation_id}:${item.memory_id}` || selected.mutation?.kind !== "purge") return false;
      identities.add(item.memory_id);
      return true;
    });
  });
}

export type SessionClearTarget = Omit<MemorySessionPurgeTarget, "selection"> & { learned: boolean };
export interface SessionClearGroup {
  scope: MemoryScope; owner: string; operation_id: string;
  memories: Array<{ memory_id: string; version: number }>;
  candidates: Array<{ candidate_id: string; version: number }>;
}
export interface MemorySessionClearPlan {
  version: 1; actor_id: string; operation_id: string; binding: MemorySessionBinding;
  groups: SessionClearGroup[]; targets: SessionClearTarget[]; started: boolean; complete: boolean; done: number;
}
export const sessionClearKey = (item: Pick<MemorySessionPurgeTarget, "scope" | "owner" | "kind" | "id">) =>
  JSON.stringify([item.scope, item.owner, item.kind, item.id]);
export const sessionClearOrder = (a: SessionClearTarget, b: SessionClearTarget) =>
  compareCodeUnits(a.scope, b.scope) || compareCodeUnits(a.owner, b.owner)
  || Number(a.kind !== "memory") - Number(b.kind !== "memory") || compareCodeUnits(a.id, b.id);
export const isBoundedId = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= 200;
const hasExactFields = (value: object, allowed: readonly string[]) =>
  Object.keys(value).length === allowed.length && Object.keys(value).every(field => allowed.includes(field));

/** Strict original plans only. Missing or altered selection is reconciliation, never permission to scan again. */
export function isMemorySessionClearPlan(value: unknown): value is MemorySessionClearPlan {
  if (!value || typeof value !== "object") return false;
  const plan = value as MemorySessionClearPlan, binding = plan.binding;
  if (!hasExactFields(plan, ["version", "actor_id", "operation_id", "binding", "groups", "targets", "started", "complete", "done"]) || plan.version !== 1
    || !isBoundedId(plan.actor_id) || !isBoundedId(plan.operation_id) || !binding || !isMemorySessionScene(binding.current_scene)
    || !binding.session || !isBoundedId(binding.session.session_id) || binding.session.runtime_id !== "prologue"
    || !isMemorySessionTarget(binding.target) || binding.target.kind !== binding.current_scene
    || !Array.isArray(plan.targets) || !Array.isArray(plan.groups)
    || typeof plan.started !== "boolean" || typeof plan.complete !== "boolean" || !Number.isSafeInteger(plan.done) || plan.done < 0 || plan.done > plan.targets.length
    || plan.complete && plan.done !== plan.targets.length) return false;
  const seen = new Set<string>(), operations = new Set<string>();
  for (const item of plan.targets) {
    if (!item || !hasExactFields(item, ["kind", "id", "scope", "owner", "version", "operation_id", "learned"]) || !["memory", "memory-candidate"].includes(item.kind)
      || !["personal", "project", "character"].includes(item.scope) || !isBoundedId(item.id) || !isBoundedId(item.owner) || !isBoundedId(item.operation_id)
      || !Number.isSafeInteger(item.version) || item.version < 1 || typeof item.learned !== "boolean"
      || seen.has(sessionClearKey(item)) || operations.has(item.operation_id)) return false;
    seen.add(sessionClearKey(item)); operations.add(item.operation_id);
  }
  if (!isDeepStrictEqual(plan.targets, [...plan.targets].sort(sessionClearOrder))) return false;
  const selected = new Set<string>();
  for (const group of plan.groups) {
    if (!group || !hasExactFields(group, ["scope", "owner", "operation_id", "memories", "candidates"]) || !isBoundedId(group.operation_id) || operations.has(group.operation_id)) return false;
    operations.add(group.operation_id);
    const targets = plan.targets.filter(item => item.scope === group.scope && item.owner === group.owner);
    if (!targets.length || selected.has(JSON.stringify([group.scope, group.owner]))
      || !isDeepStrictEqual(group.memories, targets.filter(item => item.kind === "memory").map(item => ({ memory_id: item.id, version: item.version })))
      || !isDeepStrictEqual(group.candidates, targets.filter(item => item.kind === "memory-candidate").map(item => ({ candidate_id: item.id, version: item.version })))) return false;
    selected.add(JSON.stringify([group.scope, group.owner]));
  }
  return plan.targets.every(item => selected.has(JSON.stringify([item.scope, item.owner])));
}
