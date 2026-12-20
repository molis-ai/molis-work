import type { AgentMemorySourceRef, AgentMemorySourceSnapshot } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MEMORY_KINDS, type MemoryCandidateRecord, type MemoryKind, type MemoryScope } from "@molis-ai/molis-work-contracts/services/memory";
import type { MemoryBackendCandidate, MemoryFormationInput } from "./backend.js";
import type { MemoryCaller } from "./service.js";
import type { Located } from "./scope-commands.js";
import { newMemoryClassification } from "./classification.js";
import { fromEntryMeta } from "./facts.js";
import { automaticMemoryHold, CANDIDATE_TTL_MS } from "./policy.js";
import { quotedFrom, theirWords } from "./spoken.js";
import { looksLikeInstruction, sameWords } from "./text.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { memoryErrors } from "./errors.js";

export interface FormationPlace { scope: MemoryScope; owner: string; project: string | null; auto: boolean; kinds: readonly MemoryKind[] }
export interface FormationSnapshot {
  places: FormationPlace[];
  existing: Located[];
  pending: Array<{ note: MemoryCandidateRecord; entry: MemoryBackendCandidate }>;
}
export type FormationSlot = NonNullable<MemoryFormationInput["slots"]>[number];

/** Pending review context is not formal recall: apply the App's current scene and private namespace boundary. */
export function formationPending(caller: MemoryCaller, entry: MemoryBackendCandidate, nowMs = Date.now()): boolean {
  const scene = newMemoryClassification(caller, null).classification!.scenes[0]!;
  return !!entry.meta.classification?.scenes.some(value => value === scene || value === "common")
    && (!entry.meta.namespace || entry.meta.namespace === caller.plugin_id)
    && (!entry.meta.session_ref || entry.meta.session_ref.id === caller.session_id)
    && (entry.meta.expires_at_ms === undefined || entry.meta.expires_at_ms > nowMs);
}

/** Product destinations and canonical context are frozen together before the one SDK extraction. */
export function formationSlots(caller: MemoryCaller, snapshot: FormationSnapshot, at: string): FormationSlot[] {
  const slots: FormationSlot[] = [];
  for (const place of snapshot.places) for (const kind of place.kinds) for (let index = 0; index < 3; index += 1) {
    slots.push({ id: `new:${place.scope}:${kind}:${index}`, scope: place.scope, owner: place.owner, origin: "Suggestion · extraction",
      meta: { ...newMemoryClassification(caller, null), kind, source: "accepted", expires_at_ms: Date.parse(at) + CANDIDATE_TTL_MS } });
  }
  for (const located of snapshot.existing) {
    // Unclassified memories remain readable, but are not silently assigned a new class by an automatic correction.
    if (!located.entry.meta.classification) continue;
    const place = snapshot.places.find(where => where.scope === located.scope && where.owner === located.owner)!;
    for (const kind of place.kinds) {
      const meta = located.entry.meta;
      slots.push({ id: `replace:${located.entry.memory_id}:${kind}`, scope: located.scope, owner: located.owner, origin: "Suggestion · extraction",
        meta: { kind, source: "accepted", classification: meta.classification,
          ...(meta.namespace ? { namespace: meta.namespace } : {}), ...(meta.session_ref ? { session_ref: meta.session_ref } : {}),
          ...(meta.applies_when ? { applies_when: meta.applies_when } : {}),
          expires_at_ms: Math.min(meta.expires_at_ms ?? Infinity, Date.parse(at) + CANDIDATE_TTL_MS) },
        replacement: { memory_id: located.entry.memory_id, expected_version: located.entry.version } });
    }
  }
  return slots;
}

export function formationContext(caller: MemoryCaller, snapshot: FormationSnapshot, replaying = false): NonNullable<MemoryFormationInput["context"]> {
  return { replaying, ...(caller.work ? { work_title: caller.work.title } : {}),
    existing: snapshot.existing.map(({ entry, scope, meta }) => ({ memory_id: entry.memory_id, version: entry.version, scope, kind: meta.kind, text: entry.text })),
    pending: snapshot.pending.map(({ note, entry }) => ({ candidate_id: entry.candidate_id, version: entry.version,
      scope: note.scope, kind: note.kind, text: entry.text, work_title: note.work?.title ?? null,
      ...(note.basis === "explicit" && note.from === "extraction" && entry.suggested_basis !== "inferred" ? {
        sources: entry.sources?.map(({ event_id, version }) => ({ event_id, version })), applies: entry.meta.applies_when ?? {} } : {}) })) };
}

/** Only full current statements can select old canonical sources; model aliases and fragments do not count. */
export function formationSources(caller: MemoryCaller, snapshot: FormationSnapshot, supplied: readonly AgentMemorySourceSnapshot[]) {
  const originals = supplied.filter(source => source.speaker.kind === "person" && source.speaker.id === caller.actor_id
    && source.derivation === "original" && Number.isFinite(source.occurred_at_ms));
  const matching = snapshot.pending.filter(({ note, entry }) => note.basis === "explicit" && note.from === "extraction"
    && entry.suggested_basis !== "inferred" && entry.sources?.length
    && originals.some(source => theirWords(entry.text, [source.text]) !== null));
  const refs: AgentMemorySourceRef[] = [...new Map([...matching.flatMap(({ entry }) => entry.sources ?? []), ...originals]
    .map(source => [source.event_id, { event_id: source.event_id, version: source.version }])).values()];
  return { originals, matching, refs };
}

/** A product note is only a projection of the SDK-confirmed candidate, never a second proposal. */
export function formedRecord(caller: MemoryCaller, slot: FormationSlot, entry: MemoryBackendCandidate, snapshot: FormationSnapshot,
  sources: ReturnType<typeof formationSources>, said: readonly string[]): MemoryCandidateRecord {
  if (!MEMORY_KINDS.includes(entry.meta.kind as MemoryKind)) throw memoryErrors.invalid("Invalid kind on a generated memory suggestion", { key: "common.error.invalid" });
  const facts = fromEntryMeta({ memory_id: entry.candidate_id, scope: slot.scope, owner: slot.owner, meta: entry.meta,
    created_at_ms: entry.created_at_ms, updated_at_ms: entry.created_at_ms });
  if (!facts) throw memoryErrors.invalid("Generated suggestion has no recordable facts", { key: "common.error.invalid" });
  const refs = entry.sources ?? [];
  const explicit = entry.suggested_basis === "explicit" && theirWords(entry.text, said) !== null
    && refs.length > 0 && refs.every(ref => sources.originals.some(source => source.event_id === ref.event_id && source.version === ref.version
      && theirWords(entry.text, [source.text]) !== null) || sources.matching.some(({ entry: prior }) => sameWords(prior.text, entry.text)
        && prior.sources!.some(old => old.event_id === ref.event_id && old.version === ref.version)));
  const basis = explicit ? new Set(refs.map(ref => ref.event_id)).size >= 2 ? "repeated" : "explicit" : "inferred";
  const place = snapshot.places.find(where => where.scope === slot.scope && where.owner === slot.owner)!;
  const target = slot.replacement ? snapshot.existing.find(one => one.entry.memory_id === slot.replacement!.memory_id) : undefined;
  const single = entry.meta.kind === "fact"
    ? tryUiText("workbench.memory.formation.kind-fact") ?? "This background fact"
    : entry.meta.kind === "experience"
      ? tryUiText("workbench.memory.formation.kind-experience") ?? "This experience"
      : tryUiText("workbench.memory.formation.kind-requirement") ?? "This requirement";
  // Quoted out of a longer message of theirs: still not their whole words (so only a suggestion), but no guess either.
  const quoted = basis === "inferred" && quotedFrom(entry.text, said);
  const why = basis === "repeated"
    ? tryUiText("workbench.memory.formation.why-repeated") ?? "Requested in two independent messages"
    : basis === "explicit"
      ? tryUiText("workbench.memory.formation.why-explicit") ?? "Stated completely in this message"
      : quoted
        ? tryUiText("workbench.memory.formation.why-quoted") ?? "Quoted from what you said in this work"
        : tryUiText("workbench.memory.formation.why-inferred") ?? "Inferred from this work";
  return { candidate_id: entry.candidate_id, version: entry.version, source_refs: refs.map(({ event_id, version }) => ({ event_id, version })),
    actor_id: caller.actor_id, owner: slot.owner, scope: slot.scope, project_id: place.project, formal_expires_at: target?.meta.expires_at ?? null,
    kind: entry.meta.kind as MemoryKind, text: entry.text, applies: facts.applies, basis, why, from: "extraction", work: caller.work ?? null,
    hold_reason: looksLikeInstruction(entry.text) ?? (basis === "inferred"
      ? quoted
        ? tryUiText("workbench.memory.formation.hold-quoted") ?? "Quoted from what you said, so it needs your approval before taking effect"
        : tryUiText("workbench.memory.formation.hold-inferred") ?? "Inferred or lacking a verifiable original message, so it needs your approval before taking effect"
      : basis === "explicit"
        ? tryUiText("workbench.memory.formation.hold-single", { item: single }) ?? `${single} appeared in only one message, so it needs your approval before taking effect`
        : automaticMemoryHold(entry.meta.kind as MemoryKind, basis, place.auto)),
    supersedes: entry.replacement?.memory_id ?? null, state: "pending",
    created_at: new Date(entry.created_at_ms).toISOString(), memory_id: null };
}
