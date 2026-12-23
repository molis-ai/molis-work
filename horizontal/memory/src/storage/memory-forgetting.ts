import { isDeepStrictEqual } from "node:util";
import type { MemoryForgettingDecision, MemoryForgettingSelection, MemoryScope } from "@molis-ai/molis-work-contracts/services/memory";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { memoryErrors } from "../support.js";

const invalid = () => memoryErrors.forgetting_invalid("Missing or malformed memory forgetting data", { key: "common.error.invalid" });
function object(value: unknown, fields: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== fields.length || fields.some(field => !Object.hasOwn(record, field))) throw invalid();
  return record;
}
function text(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw invalid();
  return value;
}
function list<T>(value: unknown, decode: (item: unknown) => T, key: (item: T) => string): T[] {
  if (!Array.isArray(value)) throw invalid();
  const decoded = value.map(decode), keys = decoded.map(key);
  if (new Set(keys).size !== keys.length) throw invalid();
  return decoded.sort((left, right) => compareCodeUnits(key(left), key(right)));
}
function target(value: unknown, kind: "memory_id" | "candidate_id") {
  const item = object(value, [kind, "version"]), id = text(item[kind]), version = item.version;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) throw invalid();
  return { id, version };
}

/** The sole decoder of a stored decision. Missing or partial data is never read as "nothing was forgotten". */
export function decodeMemoryForgetting(value: unknown): MemoryForgettingDecision {
  const record = object(value, ["selection_mode", "operation_id", "actor_id", "scope", "owner", "accepted_at", "memories", "candidates", "source_event_ids"]);
  const selection_mode = record.selection_mode;
  if (selection_mode !== "related" && selection_mode !== "exact-identities") throw invalid();
  const operation_id = text(record.operation_id), actor_id = text(record.actor_id), owner = text(record.owner), scope = record.scope;
  if (scope !== "personal" && scope !== "project" && scope !== "character" || scope === "personal" && owner !== actor_id) throw invalid();
  const accepted_at = text(record.accepted_at), time = Date.parse(accepted_at);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== accepted_at) throw invalid();
  const memories = list(record.memories, item => { const decoded = target(item, "memory_id"); return { memory_id: decoded.id, version: decoded.version }; }, item => item.memory_id);
  const candidates = list(record.candidates, item => { const decoded = target(item, "candidate_id"); return { candidate_id: decoded.id, version: decoded.version }; }, item => item.candidate_id);
  const source_event_ids = list(record.source_event_ids, text, item => item);
  if (!memories.length && !candidates.length && !source_event_ids.length) throw invalid();
  if (selection_mode === "exact-identities" && (source_event_ids.length || !memories.length && !candidates.length)) throw invalid();
  return freeze({ selection_mode, operation_id, actor_id, scope: scope as MemoryScope, owner, accepted_at, memories, candidates, source_event_ids });
}

function freeze(item: MemoryForgettingDecision): MemoryForgettingDecision {
  item.memories.forEach(Object.freeze); item.candidates.forEach(Object.freeze);
  Object.freeze(item.memories); Object.freeze(item.candidates); Object.freeze(item.source_event_ids);
  return Object.freeze(item);
}

/** The same operation answers with the decision it made; another selection under it is refused. */
export function decideMemoryForgetting(selection: MemoryForgettingSelection, earlier: MemoryForgettingDecision | undefined, at: string): MemoryForgettingDecision {
  const next = decodeMemoryForgetting({ ...selection, accepted_at: earlier?.accepted_at ?? at });
  if (earlier && !isDeepStrictEqual(earlier, next))
    throw memoryErrors.conflict("Forgetting operation cannot change its selection", { key: "workbench.memory.error.selection-changed" });
  return earlier ?? next;
}
