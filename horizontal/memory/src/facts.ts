import type { AgentMemoryMeta } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isDeepStrictEqual } from "node:util";
import { isMemoryDisabledReason, type MemoryApplies, type MemoryDisabledReason, type MemoryEvidence, type MemoryFormalKind, type MemoryMetaRecord, type MemoryScope, type MemorySource, type MemoryState } from "@molis-ai/molis-work-contracts/services/memory";
import { memoryErrors } from "./errors.js";

/**
 * The platform's facts about an entry, kept on the Prologue entry itself (spec §8.2 S3): kind, source, basis,
 * evidence, when it applies, expiry, who approved it and a plugin's namespace in `meta`; switched off as the
 * entry's own state with one reason from `MEMORY_DISABLED_REASONS`. Nothing here is a second copy of the text.
 */
const iso = (ms: number | undefined): string | null => ms !== undefined && Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : null;

/** Unknown evidence retains its stored kind and reference instead of acquiring a new meaning. */
function evidenceOf(item: NonNullable<AgentMemoryMeta["evidence"]>[number]): MemoryEvidence {
  let ref: MemoryEvidence["ref"] = item.ref;
  if (item.ref) {
    try {
      const value: unknown = JSON.parse(item.ref);
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const record = value as Record<string, unknown>;
        if (typeof record.kind === "string" && typeof record.id === "string"
          && Object.keys(record).every(key => ["kind", "id", "revision", "project_id"].includes(key))
          && [record.revision, record.project_id].every(value => value === undefined || value === null || typeof value === "string")) ref = record as Exclude<MemoryEvidence["ref"], string>;
      }
    } catch { /* Keep the opaque reference, without inventing an object identity. */ }
  }
  return { kind: item.kind, ...(item.text ? { text: item.text } : {}), ...(ref ? { ref } : {}), at: iso(item.at_ms) };
}

function provenance(meta: AgentMemoryMeta): Pick<MemoryMetaRecord, "basis" | "evidence" | "approved_by"> {
  return { basis: meta.basis ?? null, evidence: (meta.evidence ?? []).map(evidenceOf), approved_by: meta.approved_by ?? null };
}

/** Undo reconstructs only the classified, authorized snapshot; absent provenance remains absent. */
export function restoredEntryFacts(snapshot: { origin: string; meta: AgentMemoryMeta } | undefined) {
  if (!snapshot?.meta.classification) throw memoryErrors.invalid("Missing classification snapshot for restoration", { key: "workbench.memory.error.restore-classification" });
  if (typeof snapshot.meta.source !== "string" || typeof snapshot.meta.kind !== "string")
    throw memoryErrors.invalid("Missing memory facts for restoration", { key: "workbench.memory.error.restore-incomplete" });
  return { ...provenance(snapshot.meta), retainedMeta: snapshot.meta, origin: snapshot.origin,
    expires_at: snapshot.meta.expires_at_ms === undefined ? null : new Date(snapshot.meta.expires_at_ms).toISOString() };
}

/** A reason outside the closed set (one the runtime carried without Work writing it) reads as switched off with no reason, so it never resumes by itself. */
function stateOf(disabled: { reason?: string } | undefined): { state: MemoryState; state_reason: MemoryDisabledReason | null } {
  if (disabled) return { state: "disabled", state_reason: isMemoryDisabledReason(disabled.reason) ? disabled.reason : null };
  return { state: "active", state_reason: null };
}

export function toEntryMeta(record: Pick<MemoryMetaRecord, "kind" | "source" | "basis" | "evidence" | "applies" | "expires_at" | "approved_by" | "plugin_id">, previous: AgentMemoryMeta = {}): AgentMemoryMeta {
  const time = (iso: string | null | undefined) => { const at = iso ? Date.parse(iso) : NaN; return Number.isFinite(at) ? at : undefined; };
  const applies = record.applies ?? {};
  const when = {
    ...(applies.plugin_ids?.length ? { plugins: applies.plugin_ids } : {}),
    ...(applies.object_kinds?.length ? { object_kinds: applies.object_kinds } : {}),
    ...(applies.objects?.length ? { objects: applies.objects.map(obj => ({ plugin_id: obj.plugin_id, kind: obj.kind, id: obj.id })) } : {}),
    ...(applies.task ? { task: applies.task } : {}),
    ...(time(applies.from) !== undefined ? { from_ms: time(applies.from)! } : {}),
    ...(time(applies.until) !== undefined ? { until_ms: time(applies.until)! } : {}),
  };
  const { kind: _kind, source: _source, basis: _basis, evidence: _evidence, applies_when: _when,
    expires_at_ms: _expires, approved_by: _approved, namespace: _namespace, ...retained } = previous;
  return {
    ...retained,
    kind: record.kind, source: record.source, ...(record.basis === null ? {} : { basis: record.basis }),
    ...(Object.keys(when).length ? { applies_when: when } : {}),
    ...(record.evidence.length ? { evidence: record.evidence.slice(-6).map(item => previous.evidence?.find(raw => isDeepStrictEqual(evidenceOf(raw), item))
      ?? ({ kind: item.kind, ...(item.text ? { text: item.text } : {}),
        ...(item.ref ? { ref: typeof item.ref === "string" ? item.ref : JSON.stringify(item.ref) } : {}), ...(time(item.at) !== undefined ? { at_ms: time(item.at)! } : {}) })) } : {}),
    ...(time(record.expires_at) !== undefined ? { expires_at_ms: time(record.expires_at)! } : {}),
    ...(record.approved_by === null ? {} : { approved_by: record.approved_by }),
    ...(record.plugin_id ? { namespace: record.plugin_id } : {}),
  };
}

export function fromAppliesWhen(when: AgentMemoryMeta["applies_when"] = {}): MemoryApplies {
  return {
    ...(when.plugins?.length ? { plugin_ids: [...when.plugins] } : {}),
    ...(when.object_kinds?.length ? { object_kinds: [...when.object_kinds] } : {}),
    ...(when.objects?.length ? { objects: when.objects.map(obj => ({ plugin_id: obj.plugin_id, kind: obj.kind, id: obj.id })) } : {}),
    ...(when.task ? { task: when.task } : {}),
    ...(when.from_ms !== undefined ? { from: iso(when.from_ms)! } : {}),
    ...(when.until_ms !== undefined ? { until: iso(when.until_ms)! } : {}),
  };
}

/** The facts an entry carries, when the platform wrote them (`source` is always there then); null for older entries. */
export function fromEntryMeta(input: { memory_id: string; scope: MemoryScope; owner: string; meta: AgentMemoryMeta; disabled?: { reason?: string }; created_at_ms: number; updated_at_ms: number }): MemoryMetaRecord | null {
  const meta = input.meta;
  if (!meta || typeof meta.source !== "string" || typeof meta.kind !== "string") return null;
  const applies = fromAppliesWhen(meta.applies_when);
  const { state, state_reason } = stateOf(input.disabled);
  return {
    memory_id: input.memory_id, scope: input.scope, owner: input.owner, kind: meta.kind as MemoryFormalKind, source: meta.source as MemorySource,
    ...provenance(meta), applies, state, state_reason, expires_at: iso(meta.expires_at_ms), plugin_id: meta.namespace ?? null,
    created_at: input.created_at_ms > 0 ? iso(input.created_at_ms) : null,
    updated_at: input.updated_at_ms > 0 ? iso(input.updated_at_ms) : null,
  };
}
