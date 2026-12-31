import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { AgentMemoryMeta, AgentMemoryUseReceipt } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  MEMORY_CONSUMERS, MEMORY_FORMAL_KINDS, MEMORY_MERGED_REASON, isMemoryDisabledReason,
  type MemoryActor, type MemoryApplies, type MemoryCandidate, type MemoryCandidateRecord,
  type MemoryChange, type MemoryChangeRecord, type MemoryDisabledReason, type MemoryEvidence, type MemoryEvidenceInput,
  type MemoryExportPackage, type MemoryPackedCategory, type MemoryFormalKind, type MemoryLedgerPort, type MemoryMetaRecord,
  type MemoryRevision, type MemoryRevisionView, type MemorySituation,
  type MemorySource, type MemoryState, type MemoryUseRecord,
} from "@molis-ai/molis-work-contracts/services/memory";
import { isIsoTimestamp, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { completeRevisionSnapshot, memoryGateRuleText } from "./policy.js";
import { consumerLabel } from "./preferences.js";
import { sameSpaces, spaceOf } from "./spaces.js";
import { memoryErrors, type MemoryBackendCandidate, type MemoryCaller } from "./support.js";
import { pendingUpkeepSteps } from "./tasks.js";

/** The Molis memory package envelope version; the SDK export payload is versioned separately. */
export const MEMORY_PACKAGE_VERSION = 1 as const;
export const EXPLICIT_SOURCES: readonly MemorySource[] = ["said", "manual", "accepted", "imported"];

const iso = (ms: number | undefined): string | null =>
  ms !== undefined && Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : null;

/* ---- Entry meta mapping ---- */

/** Unknown evidence retains its stored kind and reference instead of acquiring a new meaning. */
function evidenceOf(item: NonNullable<AgentMemoryMeta["evidence"]>[number]): MemoryEvidence {
  let ref: MemoryEvidence["ref"] = item.ref;
  if (item.ref) {
    try {
      const value: unknown = JSON.parse(item.ref);
      if (isRecord(value)) {
        const record = value as Record<string, unknown>;
        if (typeof record.kind === "string" && typeof record.id === "string"
          && Object.keys(record).every(key => ["kind", "id", "revision", "project_id"].includes(key))
          && [record.revision, record.project_id].every(entry => entry === undefined || entry === null || typeof entry === "string"))
          ref = record as Exclude<MemoryEvidence["ref"], string>;
      }
    } catch { /* Keep the opaque reference, without inventing an object identity. */ }
  }
  return { kind: item.kind, ...(item.text ? { text: item.text } : {}), ...(ref ? { ref } : {}), at: iso(item.at_ms) };
}

function provenance(meta: AgentMemoryMeta): Pick<MemoryMetaRecord, "basis" | "evidence" | "approved_by"> {
  return { basis: meta.basis ?? null, evidence: (meta.evidence ?? []).map(evidenceOf), approved_by: meta.approved_by ?? null };
}

/** A reason outside the closed set (one the runtime carried without Work writing it) reads as switched off with no reason, so it never resumes by itself. */
const stateOf = (disabled: { reason?: string } | undefined): { state: MemoryState; state_reason: MemoryDisabledReason | null } =>
  disabled ? { state: "disabled", state_reason: isMemoryDisabledReason(disabled.reason) ? disabled.reason : null }
    : { state: "active", state_reason: null };

export function toEntryMeta(record: Pick<MemoryMetaRecord, "kind" | "source" | "basis" | "evidence" | "applies" | "expires_at" | "approved_by" | "plugin_id" | "spaces" | "character_id">, previous: AgentMemoryMeta = {}): AgentMemoryMeta {
  const time = (value: string | null | undefined) => { const at = value ? Date.parse(value) : NaN; return Number.isFinite(at) ? at : undefined; };
  const applies = record.applies ?? {};
  const when = {
    spaces: [...record.spaces], ...(record.character_id ? { characters: [record.character_id] } : {}),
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
    applies_when: when,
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

/**
 * The facts an entry carries, when the platform wrote them (`source` and where it is used are always there then); null for an entry
 * something else wrote.
 */
export function fromEntryMeta(input: { memory_id: string; meta: AgentMemoryMeta; disabled?: { reason?: string }; created_at_ms: number; updated_at_ms: number }): MemoryMetaRecord | null {
  const meta = input.meta, spaces = meta?.applies_when?.spaces;
  if (!meta || typeof meta.source !== "string" || typeof meta.kind !== "string" || !spaces?.length) return null;
  return {
    memory_id: input.memory_id, spaces: [...spaces], character_id: meta.applies_when?.characters?.[0] ?? null, kind: meta.kind as MemoryFormalKind, source: meta.source as MemorySource,
    ...provenance(meta), applies: fromAppliesWhen(meta.applies_when), ...stateOf(input.disabled), expires_at: iso(meta.expires_at_ms), plugin_id: meta.namespace ?? null,
    created_at: input.created_at_ms > 0 ? iso(input.created_at_ms) : null,
    updated_at: input.updated_at_ms > 0 ? iso(input.updated_at_ms) : null,
  };
}

/* ---- Visibility, expiry, applicability & undo invalidation ---- */

export const isExpired = (meta: Pick<MemoryMetaRecord, "expires_at">, now: Date): boolean =>
  !!meta.expires_at && Date.parse(meta.expires_at) <= now.getTime();

/** Where a memory is used and whether it is in use, as its log and the expiry beside it have it: for what is decided at once, with no read of the store. `switched`: what last put it out of use or back. `placed`: since which change it is used where it is. */
export function lastKnownOf(ledger: Pick<MemoryLedgerPort, "changesOf" | "prefsNote">, actorId: string, id: string, now: Date) {
  const changes = ledger.changesOf(id), expires_at = (ledger.prefsNote(actorId, "memory-expiry", id) as { expires_at?: string | null } | null)?.expires_at ?? null;
  const switched = changes.find(one => one.kind === "disabled" || one.kind === "auto_disabled" || one.kind === "enabled" || one.kind === "resumed"), there = changes[0]?.kind !== "removed" && !isExpired({ expires_at }, now);
  const moved = changes.findIndex(one => !sameSpaces(one.spaces, changes[0]!.spaces)), placed = changes.at(moved < 0 ? -1 : moved - 1)?.change_id;
  return { there, placed, in_use: there && switched?.kind !== "disabled" && switched?.kind !== "auto_disabled", switched, spaces: changes[0]?.spaces ?? [],
    kind: changes.find(one => one.memory_kind)?.memory_kind, character_id: changes.find(one => one.character_id !== undefined)?.character_id ?? null };
}

/** Whether a memory applies in a situation: every limit it has must be met (spec §4.1 适用). */
export function applies(limit: MemoryApplies, situation: MemorySituation | undefined, now: Date): boolean {
  if (limit.from && Date.parse(limit.from) > now.getTime()) return false;
  if (limit.until && Date.parse(limit.until) < now.getTime()) return false;
  if (limit.plugin_ids?.length && !(situation?.plugin_id && limit.plugin_ids.includes(situation.plugin_id))) return false;
  if (limit.object_kinds?.length && !(situation?.object_kind && limit.object_kinds.includes(situation.object_kind))) return false;
  if (limit.objects?.length && !situation?.objects?.some(candidate => limit.objects!.some(target =>
    target.plugin_id === candidate.plugin_id && target.kind === candidate.kind && target.id === candidate.id))) return false;
  return true;
}

/** Whether a memory is kept for some plugin, kind of object or object alone: where it applies at all, it is about the very thing at hand. */
export const limited = ({ plugin_ids, object_kinds, objects }: MemoryApplies): boolean => !!(plugin_ids?.length || object_kinds?.length || objects?.length);

/**
 * Once new content is saved or adopted, undoing an earlier write could remove or overwrite it.
 * Compare the committed versions so replaying a write preserves its own Undo and any later one.
 */
export function disableEarlierContentUndo(ledger: MemoryLedgerPort, memoryId: string, appliedVersion: number): void {
  for (const record of ledger.changesOf(memoryId)) {
    if (record.applied_version !== undefined && record.applied_version >= appliedVersion) continue;
    if (record.state === "active" && record.undoable && (record.undo?.action === "remove" || record.undo?.action === "restore"))
      ledger.saveChange({ ...record, undoable: false, undo: null } satisfies MemoryChangeRecord);
  }
}

/* ---- Merged duplicates ---- */

/** A duplicate upkeep merged into another memory: kept, but out of every view until the merge is undone. */
export const isMergedAway = (entry: { disabled?: { reason?: string } }): boolean => entry.disabled?.reason === MEMORY_MERGED_REASON;

/**
 * The duplicates these memories took in, and the ones those had taken in before, from the log and from a merge upkeep has
 * not finished recording. Identities only: whether each is still merged away is its own entry's state.
 */
export function mergedInto(ledger: MemoryLedgerPort, actorId: string, memoryIds: Iterable<string>): Set<string> {
  const unfinished = pendingUpkeepSteps(ledger, actorId);
  const found = new Set<string>(), open = [...memoryIds];
  for (let id = open.pop(); id !== undefined; id = open.pop()) {
    const twins = [...ledger.changesOf(id).flatMap(change => change.merged && change.state === "active" ? [change.merged.memory_id] : []),
      ...unfinished.flatMap(step => step.memory_id === id && step.drop ? [step.drop.memory_id] : [])];
    for (const twin of twins) if (!found.has(twin)) { found.add(twin); open.push(twin); }
  }
  return found;
}

/* ---- Views, actors, provenance & usage ---- */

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

/** The work it was said in, by its identity only: the person's way back to that conversation. */
export function saidInWork(caller: Pick<MemoryCaller, "work" | "project_id">): Pick<MemoryEvidenceInput, "ref"> {
  const here = spaceOf(caller);
  return caller.work ? { ref: { kind: "work", id: caller.work.work_id, project_id: here === PERSONAL_SPACE_PROJECT_ID ? null : here } } : {};
}

/** Provenance in words. A memory used beyond the project it was said in names no work of it, only the person's own words. */
export function formatOrigin(caller: MemoryCaller, spaces: readonly string[], source: MemorySource, date: string, input: { said?: string; why?: string }): string {
  const workTitle = caller.work && sameSpaces(spaces, [spaceOf(caller)]) ? caller.work.title : null;
  const whyShort = (input.why ?? "").slice(0, 120);
  switch (source) {
    case "said":
      return workTitle
        ? tryUiText("workbench.memory.origin.said-work", { title: workTitle, date, said: input.said ?? "" }) ?? `Work "${workTitle}" · ${date} · You said: "${input.said ?? ""}"`
        : tryUiText("workbench.memory.origin.said", { date, said: input.said ?? "" }) ?? `${date} · You said: "${input.said ?? ""}"`;
    case "manual": return tryUiText("workbench.memory.origin.manual", { date }) ?? `${date} · Added in settings`;
    case "imported": return tryUiText("workbench.memory.origin.imported", { date }) ?? `${date} · Imported`;
    case "auto":
      return workTitle
        ? tryUiText("workbench.memory.origin.auto-work", { rule: memoryGateRuleText(), title: workTitle, date, why: whyShort }) ?? `${memoryGateRuleText()} · Work "${workTitle}" · ${date} · Basis: ${whyShort}`
        : tryUiText("workbench.memory.origin.auto", { rule: memoryGateRuleText(), date, why: whyShort }) ?? `${memoryGateRuleText()} · ${date} · Basis: ${whyShort}`;
    case "accepted":
      return workTitle
        ? tryUiText("workbench.memory.origin.accepted-work", { title: workTitle, date, why: whyShort }) ?? `Approved suggestion · Work "${workTitle}" · ${date} · Basis: ${whyShort}`
        : tryUiText("workbench.memory.origin.accepted", { date, why: whyShort }) ?? `Approved suggestion · ${date} · Basis: ${whyShort}`;
    case "plugin":
      return tryUiText("workbench.memory.origin.plugin", { plugin: caller.plugin_id ?? "?", date }) ?? `Saved by plugin "${caller.plugin_id ?? "?"}" · ${date}`;
  }
}

export function candidateView(record: MemoryCandidateRecord): MemoryCandidate {
  const { actor_id: _actor, formal_expires_at: _formalExpiry, source_refs: _sourceRefs, fingerprint: _fingerprint, check_first: _checkFirst, why_in_origin: _whyInOrigin, matter: _matter, ...view } = record;
  return view;
}

/** A stored note with the words of the suggestion it is about, as Prologue holds it now. */
export const suggestionWithWords = (note: MemoryCandidateRecord, entry: { text: string; origin: string; meta: AgentMemoryMeta }): MemoryCandidateRecord =>
  ({ ...note, text: entry.text, applies: fromAppliesWhen(entry.meta.applies_when), ...(note.why_in_origin ? { why: entry.origin } : {}) });

/** The same, once the suggestion has become (part of) a memory: its basis is the last work evidence that memory took from it. */
export function suggestionFromMemory(note: MemoryCandidateRecord, entry: { text: string; meta: AgentMemoryMeta }): MemoryCandidateRecord {
  const why = note.why_in_origin ? entry.meta.evidence?.filter(item => item.kind === "work").at(-1)?.text ?? "" : note.why;
  return { ...note, text: entry.text, applies: fromAppliesWhen(entry.meta.applies_when), why };
}

export function changeView(record: MemoryChangeRecord): MemoryChange {
  const { actor_id: _actor, undo: _undo, operation_id: _operation, session_id: _session, applied_version: _version, merged: _merged, content: _content, steps: _steps, memory_kind: _kind, character_id: _character, ...view } = record;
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

/** What the person moved back to the list counts as looked at then, and as used in nothing. */
export const LOOKED_BY_PERSON = "person";
/** Only an answer that came back counts as use. The Run remains the owner of every individual model call. */
/** How the uses of a conversation that is no work of its own are kept. */
export const sessionWork = (session: { session_id: string }) => `session:${session.session_id}`;
export function memoryUses(receipt: AgentMemoryUseReceipt): MemoryUseRecord[] {
  const consumer = MEMORY_CONSUMERS.find(value => value === receipt.consumer);
  if (!consumer) throw new Error("Invalid consumer on memory usage receipt");
  const work_id = receipt.usage?.work_id ?? null, title = (receipt.usage?.title ?? tryUiText("workbench.memory.usage.model-run") ?? "Model run").slice(0, 160);
  // What a look-up answered with itself was asked for by the model, in an answer that came back: it counts from the look-up.
  const observed = receipt.contexts.filter(context => context.status === "response-observed");
  return [...observed.flatMap(context => context.references), ...observed.length ? receipt.answered ?? [] : []]
    .map(reference => ({ memory_id: reference.memory_id, memory_version: reference.version, work: work_id ?? sessionWork(receipt.run), work_id, at: receipt.started_at, consumer, title }));
}

/* ---- Export package reading ---- */

function normalizeImportState(raw: unknown, position: number): MemoryExportPackage["entries"][number]["state"] {
  if (!isRecord(raw) || Object.keys(raw).some(key => key !== "disabled"))
    throw memoryErrors.invalid("Invalid memory import state", { key: "workbench.memory.error.import-state", args: { position } });
  const mark = (raw as { disabled?: unknown }).disabled;
  if (mark === undefined) return {};
  if (!isRecord(mark) || Object.keys(mark).some(key => key !== "reason" && key !== "at"))
    throw memoryErrors.invalid("Invalid memory import state", { key: "workbench.memory.error.import-state", args: { position } });
  const record = mark as { reason?: unknown; at?: unknown };
  if (!isMemoryDisabledReason(record.reason))
    throw memoryErrors.invalid("Unknown memory disable reason", { key: "workbench.memory.error.import-disable-reason", args: { position } });
  const markAt = record.at ?? null;
  if (markAt !== null && !isIsoTimestamp(markAt))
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
      if (!isRecord(item.applies)
        || Object.keys(item.applies).some(key => key !== "plugin_ids" && key.endsWith("_ids")))
        throw memoryErrors.invalid("Invalid memory applicability", { key: "workbench.memory.error.import-applies", args: { position } });
      if (item.applies.objects !== undefined && (!Array.isArray(item.applies.objects)
        || item.applies.objects.some(obj => !isRecord(obj)
          || typeof obj.plugin_id !== "string" || !obj.plugin_id.trim()
          || typeof obj.kind !== "string" || !obj.kind.trim()
          || typeof obj.id !== "string" || !obj.id.trim())))
        throw memoryErrors.invalid("Invalid memory applicability", { key: "workbench.memory.error.import-applies", args: { position } });
    }
    if (item.expires_at !== null && item.expires_at !== undefined && !isIsoTimestamp(item.expires_at))
      throw memoryErrors.invalid("Invalid memory import expiry", { key: "workbench.memory.error.import-expiry", args: { position } });
    const classification = item.classification;
    if (!isRecord(classification)
      || !Array.isArray(classification.scenes) || !classification.scenes.length || !classification.scenes.every(scene => typeof scene === "string" && scene.trim())
      || typeof classification.lifecycle !== "string" || !classification.lifecycle.trim())
      throw memoryErrors.invalid("Missing memory import classification", { key: "workbench.memory.error.import-classification", args: { position } });
    if (classification.extra !== undefined && (!isRecord(classification.extra)
      || Object.values(classification.extra).some(values => !Array.isArray(values) || !values.length || values.some(entry => typeof entry !== "string" || !entry.trim()))))
      throw memoryErrors.invalid("Invalid memory classification extension", { key: "workbench.memory.error.import-classification", args: { position } });
    const session = item.session_ref;
    if (session !== undefined && (!session || session.kind !== "session" || typeof session.id !== "string" || !session.id.trim()
      || !Number.isSafeInteger(session.revision) || session.revision < 1))
      throw memoryErrors.invalid("Invalid memory session reference", { key: "workbench.memory.error.import-session", args: { position } });
    const character = item.character;
    if (character !== undefined && (!isRecord(character) || typeof character.id !== "string" || !character.id.trim() || character.title !== null && typeof character.title !== "string"))
      throw memoryErrors.invalid("Invalid memory character", { key: "workbench.memory.error.import-entry", args: { position } });
    if (item.cards !== undefined && (!Array.isArray(item.cards) || item.cards.some(id => typeof id !== "string" || !id.trim() || id.length > 300)))
      throw memoryErrors.invalid("Invalid memory cards", { key: "workbench.memory.error.import-entry", args: { position } });
    if (item.namespace !== undefined && (typeof item.namespace !== "string" || !item.namespace.trim()))
      throw memoryErrors.invalid("Invalid memory namespace", { key: "workbench.memory.error.import-entry", args: { position } });
    if (item.basis !== null && !["explicit", "repeated", "inferred"].includes(item.basis))
      throw memoryErrors.invalid("Invalid memory basis", { key: "workbench.memory.error.import-basis", args: { position } });
    const normalizedState = item.state === undefined ? undefined : normalizeImportState(item.state, position);
    return {
      text: item.text.trim(), kind: item.kind, source: item.source === "auto" ? "auto" : "imported", basis: item.basis, applies: structuredClone(item.applies ?? {}), origin: item.origin, expires_at: item.expires_at ?? null,
      classification: structuredClone(classification), ...(session ? { session_ref: { ...session } } : {}), ...(item.namespace ? { namespace: item.namespace } : {}),
      ...(character ? { character: { id: character.id, title: character.title } } : {}), ...(normalizedState?.disabled ? { state: normalizedState } : {}),
      ...(item.cards?.length ? { cards: [...new Set(item.cards)] } : {}),
    };
  });
}

/** The categories a package names. One that is not whole is left out: what was on it is imported all the same, unfiled. */
export function readPackageCategories(pack: unknown): MemoryPackedCategory[] {
  const line = (value: unknown): value is string => typeof value === "string" && !/[\r\n]/u.test(value);
  const whole = (one: Partial<MemoryPackedCategory> | null | undefined, id: unknown): boolean => line(id) && id.length <= 300 && !!id.trim() && line(one?.name) && !!one.name.trim() && line(one.keeps) && line(one.open_when);
  const { categories } = pack as Partial<MemoryExportPackage>;
  return !Array.isArray(categories) ? [] : categories.filter(one => whole(one, one?.category_id) && Array.isArray(one.cards)).map(({ category_id, name, keeps, open_when, cards }) =>
    ({ category_id, name, keeps, open_when, cards: cards.filter(card => whole(card as Partial<MemoryPackedCategory>, card?.card_id)).map(card => ({ card_id: card.card_id, name: card.name, keeps: card.keeps, open_when: card.open_when })) }));
}

/**
 * Business retry identity of the normalized package; no body copy is persisted. Array order remains meaningful.
 * Not `canonicalJsonText`: this digest is stored, and `applies` and `classification.extra` take any key, so integer-shaped keys would hash differently.
 */
export function packageFingerprint(entries: MemoryExportPackage["entries"]): string {
  const encoded = JSON.stringify(entries, (_key, value) => isRecord(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  return createHash("sha256").update(encoded).digest("hex");
}

export const pairKey = (a: string, b: string, kind: string): string => [kind, ...[a, b].sort()].join("|");

/** A name that went by a habit is told of for ninety days. */
export const memoryNamesSince = (now: Date): string => new Date(now.getTime() - 90 * 86_400_000).toISOString();

/** What a memory rests on, six pieces at most. What came last is first: it is what the memory says now, and what the person is shown; what was said before may say the opposite. */
export const withEvidence = <T>(added: readonly T[], before: readonly T[]): T[] => [...new Map([...added, ...before].map(item => [JSON.stringify(item), item])).values()].slice(0, 6);
/** What the person said, as the memory keeps it: the words quoted, and the message each is from. */
export const quotedEvidence = ({ meta, sources = [] }: MemoryBackendCandidate): MemoryEvidenceInput[] => (meta.evidence ?? []).flatMap(one => {
  const source = one.kind === "source-quote" && one.text ? sources[Number(one.ref?.slice("source:".length))] : undefined;
  return source ? [{ kind: "said" as const, text: one.text!, ref: { kind: "memory-source", id: source.event_id, revision: source.version }, at: new Date(source.occurred_at_ms).toISOString() }] : [];
});

