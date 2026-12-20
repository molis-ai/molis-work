import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { createHash } from "node:crypto";
import type { AgentMemoryMeta } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MEMORY_FORMAL_KINDS, isMemoryDisabledReason, type MemoryActor, type MemoryCandidate, type MemoryCandidateRecord, type MemoryChange, type MemoryChangeRecord, type MemoryExportPackage, type MemoryFormalKind, type MemoryRevision, type MemoryRevisionView } from "@molis-ai/molis-work-contracts/services/memory";
import { completeRevisionSnapshot } from "./classification.js";
import { memoryErrors } from "./errors.js";
import { fromAppliesWhen } from "./facts.js";
import { consumerLabel } from "./prefs.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { MemoryCaller } from "./service.js";

/** The longest memory text, in characters. */
/** The Molis memory package envelope version; the SDK export payload is versioned separately. */
export const MEMORY_PACKAGE_VERSION = 1 as const;

/** The Host signs action callers. Direct service entries carry their trusted consumer and plugin identity. */
export function memoryActor(caller: MemoryCaller): MemoryActor {
  if (caller.by !== undefined) return caller.by;
  if (caller.person) return "person";
  if (caller.consumer === "plugin" && isPluginUuid(caller.plugin_id)) return { kind: "plugin", plugin_uuid: caller.plugin_id };
  if (caller.consumer === "assistant" || caller.consumer === "agent") return caller.consumer;
  return "unknown";
}

/** What a work's memory use is called in 最近用于: the work, the caller's own label, or the consumer. */
export function useTitle(caller: MemoryCaller, usedFor?: string): string {
  const label = typeof usedFor === "string" ? usedFor.trim() : "";
  if (caller.work) return tryUiText("workbench.memory.use-title.work", { title: caller.work.title }) ?? `Work "${caller.work.title}"`;
  if (label) return label;
  return caller.consumer === "plugin" && caller.plugin_id
    ? tryUiText("workbench.memory.use-title.plugin", { plugin: caller.plugin_id }) ?? `Plugin ${caller.plugin_id}`
    : consumerLabel(caller.consumer);
}

export function candidateView(record: MemoryCandidateRecord): MemoryCandidate {
  const { actor_id: _actor, owner: _owner, formal_expires_at: _formalExpiry, source_refs: _sourceRefs, ...view } = record;
  return view;
}

export function changeView(record: MemoryChangeRecord): MemoryChange {
  const { actor_id: _actor, owner: _owner, undo: _undo, operation_id: _operation, applied_version: _version, ...view } = record;
  return view;
}

/** Restore's canonical snapshot stays in Prologue Memory; history joins SDK revision contents with ledger attribution. */
export function revisionView(sdkRev: { version: number; text: string; origin: string; meta: AgentMemoryMeta; created_at_ms: number; updated_at_ms: number }, ledgerRev?: MemoryRevision): MemoryRevisionView {
  const expiry = sdkRev.meta.expires_at_ms;
  return {
    version: sdkRev.version,
    text: sdkRev.text,
    kind: (sdkRev.meta.kind ?? "fact") as MemoryFormalKind,
    applies: fromAppliesWhen(sdkRev.meta.applies_when),
    change: ledgerRev?.change ?? (sdkRev.version <= 1 ? "created" : "edited"),
    by: ledgerRev?.by ?? "unknown",
    at: ledgerRev?.at ?? new Date(sdkRev.updated_at_ms || sdkRev.created_at_ms || 0).toISOString(),
    classification: sdkRev.meta.classification ?? null,
    expires_at: expiry === undefined || !Number.isFinite(new Date(expiry).getTime()) ? null : new Date(expiry).toISOString(),
    snapshot_available: completeRevisionSnapshot(sdkRev),
  };
}

function normalizeImportState(
  raw: unknown,
  position: number,
): MemoryExportPackage["entries"][number]["state"] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some(key => key !== "disabled")) throw memoryErrors.invalid("Invalid memory import state", { key: "workbench.memory.error.import-state", args: { position } });
  const mark = (raw as { disabled?: unknown }).disabled;
  if (mark === undefined) return {};
  if (!mark || typeof mark !== "object" || Array.isArray(mark)
    || Object.keys(mark).some(key => key !== "reason" && key !== "at")) throw memoryErrors.invalid("Invalid memory import state", { key: "workbench.memory.error.import-state", args: { position } });
  const record = mark as { reason?: unknown; at?: unknown };
  if (!isMemoryDisabledReason(record.reason)) throw memoryErrors.invalid("Unknown memory disable reason", { key: "workbench.memory.error.import-disable-reason", args: { position } });
  const markAt = record.at ?? null;
  if (markAt !== null && (typeof markAt !== "string" || !Number.isFinite(Date.parse(markAt))))
    throw memoryErrors.invalid("Invalid memory state timestamp", { key: "workbench.memory.error.import-state", args: { position } });
  return { disabled: { reason: record.reason, at: markAt } };
}
/** A package is read whole before anything is written: one malformed entry and the whole import is refused. */
export function readPackage(pack: unknown): MemoryExportPackage["entries"] {
  if (!pack || typeof pack !== "object") throw memoryErrors.invalid("Invalid memory package format", { key: "workbench.settings-memory.file-not-memory-package" });
  const value = pack as Partial<MemoryExportPackage>;
  if (value.format !== "molis.memory") throw memoryErrors.invalid("Invalid memory package format", { key: "workbench.settings-memory.file-not-memory-package" });
  if (value.version !== MEMORY_PACKAGE_VERSION) throw memoryErrors.invalid("Unsupported memory package version", { key: "workbench.memory.error.import-version", args: { version: String(value.version) } });
  if (!Array.isArray(value.entries)) throw memoryErrors.invalid("Memory package has no entries array", { key: "workbench.memory.error.import-entries" });
  return value.entries.map((item, index) => {
    const position = index + 1;
    if (!item || typeof item !== "object") throw memoryErrors.invalid("Invalid memory package entry", { key: "workbench.memory.error.import-entry", args: { position } });
    if (typeof item.text !== "string" || !item.text.trim()) throw memoryErrors.invalid("Invalid memory import text", { key: "workbench.memory.error.import-text", args: { position } });
    if (!MEMORY_FORMAL_KINDS.includes(item.kind)) throw memoryErrors.invalid("Unknown memory import kind", { key: "workbench.memory.error.import-kind", args: { position } });
    if (typeof item.origin !== "string") throw memoryErrors.invalid("Missing memory import origin", { key: "workbench.memory.error.import-origin", args: { position } });
    if (item.applies !== undefined) {
      if (typeof item.applies !== "object" || item.applies === null || Array.isArray(item.applies)
        || Object.keys(item.applies).some(key => key !== "plugin_ids" && key.endsWith("_ids"))) throw memoryErrors.invalid("Invalid memory applicability", { key: "workbench.memory.error.import-applies", args: { position } });
      if (item.applies.objects !== undefined && (!Array.isArray(item.applies.objects)
        || item.applies.objects.some(obj => !obj || typeof obj !== "object" || Array.isArray(obj)
          || typeof obj.plugin_id !== "string" || !obj.plugin_id.trim()
          || typeof obj.kind !== "string" || !obj.kind.trim()
          || typeof obj.id !== "string" || !obj.id.trim()))) throw memoryErrors.invalid("Invalid memory applicability", { key: "workbench.memory.error.import-applies", args: { position } });
    }
    if (item.expires_at !== null && item.expires_at !== undefined && (typeof item.expires_at !== "string" || !Number.isFinite(Date.parse(item.expires_at)))) throw memoryErrors.invalid("Invalid memory import expiry", { key: "workbench.memory.error.import-expiry", args: { position } });
    const classification = item.classification;
    if (!classification || typeof classification !== "object" || Array.isArray(classification)
      || !Array.isArray(classification.scenes) || !classification.scenes.length || !classification.scenes.every(scene => typeof scene === "string" && scene.trim())
      || typeof classification.lifecycle !== "string" || !classification.lifecycle.trim()) throw memoryErrors.invalid("Missing memory import classification", { key: "workbench.memory.error.import-classification", args: { position } });
    if (classification.extra !== undefined && (!classification.extra || typeof classification.extra !== "object" || Array.isArray(classification.extra)
      || Object.values(classification.extra).some(values => !Array.isArray(values) || !values.length || values.some(value => typeof value !== "string" || !value.trim())))) throw memoryErrors.invalid("Invalid memory classification extension", { key: "workbench.memory.error.import-classification", args: { position } });
    const session = item.session_ref;
    if (session !== undefined && (!session || session.kind !== "session" || typeof session.id !== "string" || !session.id.trim()
      || !Number.isSafeInteger(session.revision) || session.revision < 1)) throw memoryErrors.invalid("Invalid memory session reference", { key: "workbench.memory.error.import-session", args: { position } });
    if (item.namespace !== undefined && (typeof item.namespace !== "string" || !item.namespace.trim())) throw memoryErrors.invalid("Invalid memory namespace", { key: "workbench.memory.error.import-entry", args: { position } });
    if (item.basis !== null && !["explicit", "repeated", "inferred"].includes(item.basis)) throw memoryErrors.invalid("Invalid memory basis", { key: "workbench.memory.error.import-basis", args: { position } });
    const normalizedState = item.state === undefined ? undefined : normalizeImportState(item.state, position);
    return { text: item.text.trim(), kind: item.kind, source: "imported", basis: item.basis, applies: structuredClone(item.applies ?? {}), origin: item.origin, expires_at: item.expires_at ?? null,
      classification: structuredClone(classification), ...(session ? { session_ref: { ...session } } : {}), ...(item.namespace ? { namespace: item.namespace } : {}),
      ...(normalizedState?.disabled ? { state: normalizedState } : {}) };
  });
}

/**
 * Business retry identity of the normalized package; no body copy is persisted. Array order remains meaningful.
 * Not `canonicalJsonText`: this digest is stored, and `applies` and `classification.extra` take any key, so integer-shaped keys would hash differently.
 */
export function packageFingerprint(entries: MemoryExportPackage["entries"]): string {
  const encoded = JSON.stringify(entries, (_key, value) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  return createHash("sha256").update(encoded).digest("hex");
}

export function pairKey(a: string, b: string, kind: string): string {
  return [kind, ...[a, b].sort()].join("|");
}
