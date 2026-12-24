import type { MemoryCardsApi } from "./cards.js";
import { isDeepStrictEqual } from "node:util";
import type {
  AgentMemoryExtractionDraft, AgentMemoryExtractionRequest, AgentMemoryFormationResult,
  AgentMemorySourceRef, AgentMemorySourceSnapshot,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  MEMORY_KINDS, memoryUsedIn, type MemoryApplies, type MemoryCardPlace, type MemoryBasis, type MemoryCandidate, type MemoryCandidateRecord,
  type MemoryEvidenceInput, type MemoryKind, type MemoryLedgerPort, type MemoryMetaRecord,
  type MemoryWriteResult,
} from "@molis-ai/molis-work-contracts/services/memory";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { sameSuggestion } from "./candidates.js";
import type { MemoryConversationsApi } from "./conversations.js";
import { fromEntryMeta, suggestionFromMemory, suggestionWithWords } from "./facts.js";
import { automaticMemoryHold, CANDIDATE_TTL_MS, newMemoryClassification } from "./policy.js";
import type { MemoryPreferencesApi } from "./preferences.js";
import { bindableSpaces, pluginReadsKind, readableBy, sameSpaces, spaceOf, type MemoryReaderAccess } from "./spaces.js";
import { DO_NOT_REMEMBER, quotedFrom, theirWords } from "./spoken.js";
import { memoryErrors, optSignal, refusedAsNothing, type MemoryBackendCandidate, type MemoryBackendEntry, type MemoryBackendPort, type MemoryCaller, type MemoryFormationInput } from "./support.js";
import { looksLikeInstruction, sameText, sameWords } from "./text.js";

export interface LocatedMemory { entry: MemoryBackendEntry; meta: MemoryMetaRecord }
/** Where a round forms: the space it works in, never a wider one (decision 122 ③). */
export interface FormationPlace { space: string; auto: boolean; kinds: readonly MemoryKind[] }
export interface FormationSnapshot {
  place?: FormationPlace;
  existing: LocatedMemory[];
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
  const slots: FormationSlot[] = [], place = snapshot.place;
  if (!place) return slots;
  for (const kind of place.kinds) for (let index = 0; index < 3; index += 1) {
    slots.push({ id: `new:${kind}:${index}`, origin: "Suggestion · extraction",
      meta: { ...newMemoryClassification(caller, null), kind, source: "accepted", applies_when: { spaces: [place.space] }, expires_at_ms: Date.parse(at) + CANDIDATE_TTL_MS } });
  }
  for (const located of snapshot.existing) {
    // Unclassified memories remain readable, but are not silently assigned a new class by an automatic correction.
    if (!located.entry.meta.classification) continue;
    for (const kind of place.kinds) {
      const meta = located.entry.meta;
      slots.push({ id: `replace:${located.entry.memory_id}:${kind}`, origin: "Suggestion · extraction",
        meta: { kind, source: "accepted", classification: meta.classification,
          ...(meta.namespace ? { namespace: meta.namespace } : {}), ...(meta.session_ref ? { session_ref: meta.session_ref } : {}),
          ...(meta.applies_when ? { applies_when: meta.applies_when } : {}),
          expires_at_ms: Math.min(meta.expires_at_ms ?? Infinity, Date.parse(at) + CANDIDATE_TTL_MS) },
        replacement: { memory_id: located.entry.memory_id, expected_version: located.entry.version } });
    }
  }
  return slots;
}

export function formationContext(caller: MemoryCaller, snapshot: FormationSnapshot, cards: readonly MemoryCardPlace[] = [], replaying = false): NonNullable<MemoryFormationInput["context"]> {
  return { replaying, ...(caller.work ? { work_title: caller.work.title } : {}), ...(cards.length ? { cards: [...cards] } : {}),
    existing: snapshot.existing.map(({ entry, meta }) => ({ memory_id: entry.memory_id, version: entry.version, used_in: memoryUsedIn(meta.spaces, spaceOf(caller)), kind: meta.kind, text: entry.text })),
    pending: snapshot.pending.map(({ note, entry }) => ({ candidate_id: entry.candidate_id, version: entry.version,
      kind: note.kind, text: entry.text, work_title: note.work?.title ?? null,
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
  sources: ReturnType<typeof formationSources>, said: readonly string[], card_id: string | null = null): MemoryCandidateRecord {
  if (!MEMORY_KINDS.includes(entry.meta.kind as MemoryKind)) throw memoryErrors.invalid("Invalid kind on a generated memory suggestion", { key: "common.error.invalid" });
  const facts = fromEntryMeta({ memory_id: entry.candidate_id, meta: entry.meta,
    created_at_ms: entry.created_at_ms, updated_at_ms: entry.created_at_ms });
  if (!facts) throw memoryErrors.invalid("Generated suggestion has no recordable facts", { key: "common.error.invalid" });
  const refs = entry.sources ?? [];
  const explicit = entry.suggested_basis === "explicit" && theirWords(entry.text, said) !== null
    && refs.length > 0 && refs.every(ref => sources.originals.some(source => source.event_id === ref.event_id && source.version === ref.version
      && theirWords(entry.text, [source.text]) !== null) || sources.matching.some(({ entry: prior }) => sameWords(prior.text, entry.text)
        && prior.sources!.some(old => old.event_id === ref.event_id && old.version === ref.version)));
  const basis = explicit ? new Set(refs.map(ref => ref.event_id)).size >= 2 ? "repeated" : "explicit" : "inferred";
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
    actor_id: caller.actor_id, spaces: facts.spaces, character_id: facts.character_id, formal_expires_at: target?.meta.expires_at ?? null,
    kind: entry.meta.kind as MemoryKind, text: entry.text, applies: facts.applies, basis, why, from: "extraction", work: caller.work ?? null,
    hold_reason: looksLikeInstruction(entry.text) ?? (basis === "inferred"
      ? quoted
        ? tryUiText("workbench.memory.formation.hold-quoted") ?? "Quoted from what you said, so it needs your approval before taking effect"
        : tryUiText("workbench.memory.formation.hold-inferred") ?? "Inferred or lacking a verifiable original message, so it needs your approval before taking effect"
      : basis === "explicit"
        ? tryUiText("workbench.memory.formation.hold-single", { item: single }) ?? `${single} appeared in only one message, so it needs your approval before taking effect`
        : automaticMemoryHold(entry.meta.kind as MemoryKind, basis, snapshot.place!.auto)),
    supersedes: entry.replacement?.memory_id ?? null, card_id, new_card: null, state: "pending",
    created_at: new Date(entry.created_at_ms).toISOString(), memory_id: null };
}

/* ---- Learning orchestration ---- */

export interface MemoryProposal {
  text: string; kind: MemoryKind; applies_when?: string | null;
  basis: "explicit" | "inferred"; quote: string;
  /** A model pointer never proves equivalence or independent evidence. */
  same_as?: string | null; supersedes?: string | null;
}
export interface MemoryLearned {
  text: string; outcome: MemoryWriteResult["outcome"] | "skipped"; reason: string;
  candidate_id: string | null; memory_id: string | null;
}
export interface MemoryLearningResult { learned: MemoryLearned[]; formation: AgentMemoryFormationResult; recording_error?: { code: string } }

interface LearningPorts {
  backend: MemoryBackendPort;
  ledger: MemoryLedgerPort;
  scopes: { located(caller: MemoryCaller): Promise<LocatedMemory[]> };
  cards: MemoryCardsApi;
  preferences: MemoryPreferencesApi;
  conversations: MemoryConversationsApi;
  access: MemoryReaderAccess;
  operations: {
    caller(caller: MemoryCaller): MemoryCaller;
    child(caller: MemoryCaller, step: string): MemoryCaller;
    find(caller: MemoryCaller, key: string): unknown;
    begin(caller: MemoryCaller, key: string, identity: { kind: string }): { operation_id: string; at: string };
  };
  offer(caller: MemoryCaller, input: { text: string; kind: MemoryKind; applies?: MemoryApplies; basis: MemoryBasis; why: string;
    evidence?: MemoryEvidenceInput[]; from: MemoryCandidate["from"]; supersedes?: string | null; candidate_id?: string; candidate_version?: number }): Promise<MemoryWriteResult>;
  beforeEffect?(): void | Promise<void>;
  bindFormationSources?(refs: readonly AgentMemorySourceRef[]): void | Promise<void>;
  isForgotten(kind: "memory" | "memory-candidate", id: string): boolean;
  now?: () => Date;
}

const twinWaitingText = () => tryUiText("workbench.memory.learning.twin-waiting") ?? "A matching suggestion is already waiting for your approval";
const contextChangedText = () => tryUiText("workbench.memory.learning.context-changed") ?? "Memories or suggestions here changed during extraction; please review before approving";
const changedMeanwhileText = () => tryUiText("workbench.memory.learning.changed-meanwhile") ?? "This suggestion changed before it was recorded; the current version stands";

/** Product admission and promotion surround the SDK's sole automatic formation owner. */
export function createMemoryLearning(ports: LearningPorts) {
  const nowMs = () => (ports.now?.() ?? new Date()).getTime();
  /** Whether this round may form anything, and what: where it works, while the person allows learning there and this reader may use it. */
  const placeFor = (caller: MemoryCaller): FormationPlace | undefined => {
    const space = spaceOf(caller), prefs = ports.preferences.prefsIn(caller.actor_id, space);
    if (!prefs.enabled || !prefs.learn_from_work || !ports.preferences.formAllowed(caller.actor_id, space)
      || !ports.conversations.keeps(caller)
      || !bindableSpaces(caller, { prefsFor: ports.preferences.prefsFor, access: ports.access, gives: ports.conversations.gives }).includes(space)) return undefined;
    const kinds = MEMORY_KINDS.filter(kind => !caller.plugin_id || pluginReadsKind(kind, [space], space));
    return kinds.length ? { space, auto: prefs.auto, kinds } : undefined;
  };
  /** Which cards what is drawn out may go on. */
  const places = (caller: MemoryCaller, snap: FormationSnapshot) => { const of = ports.cards.of(caller); return ports.cards.places(caller, snap.existing.map(one => ({ cards: of(one.entry.memory_id) }))); };
  const waiting = (caller: MemoryCaller) => ports.backend.withCaller({ ...caller, purpose: "management", source_use: undefined, screened: true }).candidates.list();
  /** A waiting suggestion of this very space the round may see. The store narrows these reads by nothing, so it is done here. */
  const mine = (caller: MemoryCaller, entry: MemoryBackendCandidate): boolean => {
    const facts = fromEntryMeta({ memory_id: entry.candidate_id, meta: entry.meta, created_at_ms: entry.created_at_ms, updated_at_ms: entry.created_at_ms });
    return !!facts && sameSpaces(facts.spaces, [spaceOf(caller)]) && readableBy(caller, facts) && (!facts.character_id || facts.character_id === caller.character?.id);
  };

  const snapshot = async (caller: MemoryCaller): Promise<FormationSnapshot> => {
    const place = placeFor(caller), snap: FormationSnapshot = { ...(place ? { place } : {}), existing: [], pending: [] };
    if (!place) return snap;
    snap.existing = [...await refusedAsNothing(ports.scopes.located(caller))].filter(row => !ports.isForgotten("memory", row.entry.memory_id));
    const canonical = await refusedAsNothing(waiting(caller));
    for (const note of ports.ledger.candidates(caller.actor_id)) {
      const entry = canonical.find(item => item.candidate_id === note.candidate_id);
      if (entry && entry.version === note.version && mine(caller, entry) && formationPending(caller, entry, nowMs())
        && !ports.isForgotten("memory-candidate", entry.candidate_id)) snap.pending.push({ note, entry });
    }
    return snap;
  };

  /** `changed.context`: something the round was shown has changed since; what it proposes is then checked by the person. */
  const validateContext = async (caller: MemoryCaller, snap: FormationSnapshot, changed: { context: boolean }, answered: boolean): Promise<void> => {
    caller.signal?.throwIfAborted();
    if (snap.existing.length) {
      const current = await ports.scopes.located(caller);
      if (snap.existing.some(row => !current.some(next => next.entry.memory_id === row.entry.memory_id)))
        throw memoryErrors.conflict("Source memory deleted or no longer readable", { key: "workbench.memory.error.source-unavailable" });
      if (snap.existing.some(row => current.some(next => next.entry.memory_id === row.entry.memory_id && next.entry.version !== row.entry.version))) {
        if (!answered) throw memoryErrors.conflict("Source memory changed before model dispatch", { key: "workbench.memory.error.learning-context-changed" });
        changed.context = true;
      }
    }
    if (snap.pending.length) {
      const current = await waiting(caller);
      for (const row of snap.pending) {
        const next = current.find(one => one.candidate_id === row.entry.candidate_id);
        if (next && (!mine(caller, next) || !formationPending(caller, { ...next, meta: { ...next.meta, expires_at_ms: undefined } }, nowMs())))
          throw memoryErrors.off("Source suggestion is no longer readable", { key: "workbench.memory.error.source-unavailable" });
        if (!next || next.version !== row.entry.version || !formationPending(caller, next, nowMs())) {
          if (!answered) throw memoryErrors.conflict("Source suggestion changed before model dispatch", { key: "workbench.memory.error.learning-context-changed" });
          changed.context = true;
        }
      }
    }
    caller.signal?.throwIfAborted();
    if (snap.existing.some(one => ports.isForgotten("memory", one.entry.memory_id))
      || snap.pending.some(one => ports.isForgotten("memory-candidate", one.entry.candidate_id)))
      throw memoryErrors.conflict("Source memory or suggestion was forgotten", { key: "workbench.memory.error.source-forgotten" });
    if (!placeFor(caller)) throw memoryErrors.off("Memory formation disabled before model dispatch", { key: "workbench.memory.error.formation-off" });
  };

  /**
   * Only structural conditions decide whether the formation model is asked: the person said something, and there is somewhere they
   * allow learning into. The one word check left is a veto: an explicit "don't remember" stops this round and never starts one.
   */
  const worthLearning = (caller: MemoryCaller, said: readonly string[]): boolean =>
    !!(said.at(-1) ?? "").trim() && !said.some(text => DO_NOT_REMEMBER.test(text)) && placeFor(caller) !== undefined;

  return {
    worthLearning,
    context: async (caller: MemoryCaller) => { const snap = await snapshot(caller); return formationContext(caller, snap, places(caller, snap)); },
    learn: async (caller: MemoryCaller, input: { said: readonly string[]; sources?: readonly AgentMemorySourceSnapshot[] }): Promise<MemoryLearningResult> => {
      caller = ports.operations.caller({ ...caller, source_use: "learning" });
      const backend = ports.backend.withCaller(caller);
      const skipped = async (): Promise<MemoryLearningResult> => ({ learned: [], formation: await backend.candidates.form({
        operation_id: caller.operation_id!, trigger: "none", ...optSignal(caller.signal) }) });
      if (!worthLearning(caller, input.said)) return skipped();
      const snap = await snapshot(caller), sources = formationSources(caller, snap, input.sources ?? []);
      await ports.bindFormationSources?.(sources.refs);
      const retrying = ports.operations.find(caller, "form");
      const mark = ports.operations.begin(caller, "form", { kind: "form" });
      const slots = formationSlots(caller, snap, mark.at);
      if (!slots.length) return skipped();
      const changed = { context: false }, cards = new Map<string, string>();
      const formation = await backend.candidates.form({ operation_id: mark.operation_id, trigger: "run-end", sources: sources.refs,
        slots, context: formationContext(caller, snap, places(caller, snap), !!retrying), file: (slot, card) => { cards.set(slot, card); }, validate_context: answered => validateContext(caller, snap, changed, answered === true),
        ...optSignal(caller.signal) });
      const learned: MemoryLearned[] = [];
      try {
        caller.signal?.throwIfAborted();
        for (const item of formation.items) {
          if (!item.candidate || (item.outcome !== "created" && item.outcome !== "replayed")) continue;
          const slot = slots.find(one => one.id === item.slot_id);
          if (!slot) throw memoryErrors.conflict("Formation receipt target is outside the authorized scope", { key: "common.error.conflict" });
          const receiptCaller: MemoryCaller = { ...caller, purpose: "management", candidate_access: { purpose: "formation-receipt", ...item.candidate } };
          const receiptBackend = ports.backend.withCaller(receiptCaller);
          const lookup = { candidate_id: item.candidate.candidate_id, ...optSignal(caller.signal) };
          const entry = await receiptBackend.candidates.get(lookup);
          const saved = ports.ledger.candidates(caller.actor_id).find(note => note.candidate_id === lookup.candidate_id);
          const formed = ports.operations.child(receiptCaller, `formed:${lookup.candidate_id}`);
          // Decided or promoted already: its words are in the memory it became, or in the one it corrected.
          const becomes = entry || !saved ? undefined : await refusedAsNothing(ports.backend.withCaller({ ...caller, purpose: "management", screened: true }).list()).then(rows =>
            rows.find(row => row.memory_id === (saved.memory_id ?? saved.candidate_id)) ?? rows.find(row => row.memory_id === saved.supersedes));
          if (!entry && saved?.state === "pending" && !saved.memory_id && ports.operations.find(formed, `promote:${saved.candidate_id}`)) {
            const promoted = becomes ? suggestionFromMemory(saved, becomes) : saved;
            const result = await ports.offer(formed, { text: promoted.text, kind: saved.kind, applies: promoted.applies, basis: saved.basis,
              why: saved.why, evidence: [], from: "extraction", supersedes: saved.supersedes, candidate_id: saved.candidate_id, candidate_version: saved.version });
            learned.push({ text: promoted.text, outcome: result.outcome, reason: result.reason, candidate_id: saved.candidate_id, memory_id: result.memory?.memory_id ?? null });
            continue;
          }
          if (!entry && saved) {
            learned.push({ text: saved.memory_id ? becomes?.text ?? "" : "", outcome: saved.memory_id ? "duplicate" : "skipped",
              reason: tryUiText("workbench.memory.learning.already-decided") ?? "This suggestion has already been decided",
              candidate_id: saved.candidate_id, memory_id: saved.memory_id ?? null });
            continue;
          }
          if (entry?.sources?.some(source => !sources.refs.some(ref => ref.event_id === source.event_id && ref.version === source.version)))
            throw memoryErrors.conflict("Formation receipt references an unrelated source", { key: "common.error.conflict" });
          const changedMeanwhile = () => learned.push({ text: entry?.text ?? "", outcome: "skipped", reason: changedMeanwhileText(),
            candidate_id: lookup.candidate_id, memory_id: saved?.memory_id ?? null });
          if (!entry || entry.version !== item.candidate.version) { changedMeanwhile(); continue; }
          if (ports.beforeEffect) {
            await ports.beforeEffect();
            const current = await receiptBackend.candidates.get(lookup);
            if (!current || current.version !== entry.version) { changedMeanwhile(); continue; }
          }
          caller.signal?.throwIfAborted();
          if (!placeFor(caller)) throw memoryErrors.off("Memory formation disabled during recording", { key: "workbench.memory.error.formation-off" });
          if (saved && saved.version !== entry.version) { changedMeanwhile(); continue; }
          const stale = !saved && changed.context;
          const planned = saved ? suggestionWithWords(saved, entry) : formedRecord(caller, slot, entry, snap, sources, input.said, ports.cards.chosen(caller, cards.get(slot.id))?.card_id ?? null);
          const record = stale ? { ...planned, hold_reason: looksLikeInstruction(entry.text) ?? contextChangedText() } : planned;
          const twin = !saved && record.basis !== "repeated" ? ports.ledger.candidates(caller.actor_id).find(note => sameSpaces(note.spaces, record.spaces)
            && note.state === "pending" && note.kind === record.kind && sameSuggestion(note, entry.text, null) && Date.parse(note.created_at) > nowMs() - CANDIDATE_TTL_MS
            && !ports.isForgotten("memory-candidate", note.candidate_id)) : undefined;
          // What the person turned down does not come back by being drawn out of another conversation; saying it themselves still saves it.
          const refused = !saved && ports.ledger.candidates(caller.actor_id).find(note => note.state === "discarded" && !note.memory_id && sameSuggestion(note, entry.text, record.supersedes));
          if (refused) {
            // It has no note, so nothing shows it; upkeep clears it with the other lapsed ones.
            learned.push({ text: entry.text, outcome: "skipped", reason: tryUiText("workbench.memory.learning.already-decided") ?? "This suggestion has already been decided", candidate_id: refused.candidate_id, memory_id: null });
            continue;
          }
          if (twin) {
            learned.push({ text: entry.text, outcome: "skipped", reason: twinWaitingText(), candidate_id: twin.candidate_id, memory_id: null });
            continue;
          }
          if (!saved) ports.ledger.saveCandidate(record);
          if (formation.outcome !== "completed" || record.basis !== "repeated" || stale) {
            learned.push({ text: entry.text, outcome: "candidate", reason: record.hold_reason ?? tryUiText("workbench.memory.hold.pending") ?? "Waiting for your approval", candidate_id: entry.candidate_id, memory_id: null });
            continue;
          }
          const evidence: MemoryEvidenceInput[] = (entry.sources ?? []).map(source => ({ kind: "said", ref: { kind: "memory-source", id: source.event_id, revision: source.version },
            at: new Date(source.occurred_at_ms).toISOString() }));
          const result = await ports.offer(formed, {
            text: entry.text, kind: record.kind, applies: record.applies, basis: record.basis, why: record.why,
            evidence, from: "extraction", supersedes: record.supersedes, candidate_id: entry.candidate_id, candidate_version: record.version });
          learned.push({ text: entry.text, outcome: result.outcome, reason: result.reason, candidate_id: entry.candidate_id, memory_id: result.memory?.memory_id ?? null });
        }
      } catch (error) {
        const value = error && typeof error === "object" && "code" in error ? error.code : undefined;
        const code = typeof value === "string" && /^(?:(?:memory|agent)\.[a-z_]+|[A-Z][A-Z0-9_]{0,79})$/.test(value) ? value : "memory.conflict";
        return { learned, formation, recording_error: { code } };
      }
      return { learned, formation };
    },
  };
}

/* ---- Pure extraction target preparation & draft projection ---- */

/** One structured extraction draft returned by a model before mapping back to SDK slots and canonical sources. */
export interface MemoryExtractionModelDraft {
  slot_id: string;
  text: string;
  applies_when?: { task: string };
  suggested_basis: "explicit" | "inferred";
  evidence: Array<{ source_id: string; quote: string }>;
  /** A card's short ID in the payload. One that is not there leaves the draft unfiled. */
  card?: string;
}

/** Compact model-facing extraction payload alongside the destination-alias-to-SDK-slot queue. */
export interface PreparedMemoryExtraction {
  slots: Map<string, AgentMemoryExtractionRequest["slots"][number][]>;
  payload: {
    work_title: string | null;
    sources: Array<{ id: string; text: string }>;
    existing?: Array<Omit<NonNullable<AgentMemoryExtractionRequest["context"]>["existing"][number], "memory_id" | "version"> & { id: string }>;
    pending?: Array<{ id: string; kind: string; text: string; work_title?: string | null }>;
    destinations: Array<{ replacement?: string; task?: string; slots: Record<string, string> }>;
  };
}

/**
 * Compresses SDK formation slots into one short ID per `(replacement, task)` destination and kind
 * (BL-1073), alongside short `s*`/`m*`/`p*` aliases for sources, existing memories and pending suggestions.
 */
export function prepareMemoryExtraction(
  input: Pick<AgentMemoryExtractionRequest, "slots" | "sources" | "context">,
): PreparedMemoryExtraction {
  const slots = new Map<string, AgentMemoryExtractionRequest["slots"][number][]>();
  const memories = new Map(input.context?.existing.map((entry, index) => [entry.memory_id, `m${index}`]));
  const destinations = new Map<string, { replacement?: string; task?: string; slots: Record<string, string> }>();
  for (const slot of input.slots) {
    const target = slot.replacement?.memory_id, task = slot.meta.applies_when?.task;
    if (target && !memories.has(target)) memories.set(target, `m${memories.size}`);
    const key = JSON.stringify([target ?? null, task ?? null]);
    const group = destinations.get(key) ?? {
      ...(target ? { replacement: memories.get(target)! } : {}),
      ...(task === undefined ? {} : { task }),
      slots: {},
    };
    const id = group.slots[slot.meta.kind!] ??= `d${slots.size}`;
    slots.set(id, [...slots.get(id) ?? [], slot]);
    destinations.set(key, group);
  }
  const existing = input.context?.existing ?? [], pending = input.context?.pending ?? [];
  return {
    slots,
    payload: {
      work_title: input.context?.work_title ?? null,
      sources: input.sources.map((source, index) => ({ id: `s${index}`, text: source.text })),
      ...(input.context?.cards?.length ? { cards: input.context.cards.map(({ card_id: _id, ...card }, index) => ({ id: `c${index}`, ...card })) } : {}),
      ...(existing.length ? { existing: existing.map(({ memory_id, version: _version, ...entry }) => ({ id: memories.get(memory_id)!, ...entry })) } : {}),
      ...(pending.length ? { pending: pending.map(({ kind, text, work_title }, index) =>
        ({ id: `p${index}`, kind, text, ...(work_title === undefined ? {} : { work_title }) })) } : {}),
      destinations: [...destinations.values()],
    },
  };
}

/**
 * Projects validated model extraction drafts back onto SDK slots and source references, deduplicates non-replay
 * new drafts against existing memories and matching pending suggestions, and places replacements last (D-18) so a
 * refused replacement never aborts earlier new suggestions.
 */
export function projectMemoryExtractionDrafts(
  input: Pick<AgentMemoryExtractionRequest, "slots" | "sources" | "context">,
  slots: ReadonlyMap<string, readonly AgentMemoryExtractionRequest["slots"][number][]>,
  drafts: readonly MemoryExtractionModelDraft[],
): AgentMemoryExtractionDraft[] {
  const sources = new Map(input.sources.map((source, index) => [`s${index}`, source]));
  const taken = new Map<string, number>();
  const slotFor = (id: string): string | undefined => {
    const index = taken.get(id) ?? 0, slot = slots.get(id)?.[index];
    if (!slot) return undefined;
    taken.set(id, index + 1);
    return slot.id;
  };
  const projected: AgentMemoryExtractionDraft[] = drafts.flatMap(draft => {
    if (!draft.evidence.every(evidence => sources.has(evidence.source_id))) return [];
    const slot_id = slotFor(draft.slot_id), card = input.context?.cards?.find((_, index) => `c${index}` === draft.card);
    return slot_id ? [{
      slot_id,
      ...(card ? { card_id: card.card_id } : {}),
      text: draft.text,
      ...(draft.applies_when?.task.trim() ? { applies_when: { task: draft.applies_when.task } } : {}),
      suggested_basis: draft.suggested_basis,
      evidence: draft.evidence.map(evidence => {
        const source = sources.get(evidence.source_id)!;
        return { source: { event_id: source.event_id, version: source.version }, quote: evidence.quote };
      }),
    }] : [];
  }).filter(draft => {
    const slot = input.slots.find(entry => entry.id === draft.slot_id)!;
    if (input.context?.replaying || slot.replacement) return true;
    if (input.context?.existing.some(entry => sameWords(entry.text, draft.text))) return false;
    const applies = { ...slot.meta.applies_when, ...draft.applies_when };
    return !input.context?.pending.some(entry => entry.kind === slot.meta.kind
      && sameText(entry.text, draft.text) && isDeepStrictEqual(entry.applies ?? {}, applies)
      && entry.sources?.length && draft.evidence.every(evidence => entry.sources!.some(source =>
        source.event_id === evidence.source.event_id && source.version === evidence.source.version)));
  });
  const replaces = (draft: AgentMemoryExtractionDraft) => input.slots.find(slot => slot.id === draft.slot_id)!.replacement ? 1 : 0;
  projected.sort((a, b) => replaces(a) - replaces(b));
  return projected;
}
