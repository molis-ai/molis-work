import { errorCode } from "@molis-ai/molis-work-contracts/platform/action-errors-and-client";
import type { MemoryCardsApi } from "./cards.js";
import { formatLocalDate, parseLocalDayBoundary } from "@molis-ai/molis-work-contracts/platform/local-date";
import type {
  AgentMemoryDraftNote, AgentMemoryExtractionDraft, AgentMemoryExtractionRequest, AgentMemoryFormationResult,
  AgentMemorySourceRef, AgentMemorySourceSnapshot,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  MEMORY_KINDS, memoryUsedIn, type MemoryApplies, type MemoryCardPlace, type MemoryBasis, type MemoryCandidate, type MemoryCandidateRecord,
  type MemoryEvidenceInput, type MemoryKind, type MemoryLedgerPort, type MemoryMetaRecord,
  type MemoryWriteResult,
} from "@molis-ai/molis-work-contracts/services/memory";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { type MemoryCandidatesApi, sameSuggestion } from "./candidates.js";
import type { OperationMark } from "./operations.js";
import type { MemoryConversationsApi } from "./conversations.js";
import { fromEntryMeta, saidInWork, suggestionFromMemory, suggestionWithWords, workOf } from "./facts.js";
import { automaticMemoryHold, CANDIDATE_TTL_MS, isMatter, isPattern, newMemoryClassification, quotesOf } from "./policy.js";
import { lookedId, matterMaterial, matterMessages, matterSlots, withinOneRequest, worthAccounting, type MatterMaterial, type MatterRound } from "./matters.js";
import type { MemoryNightlyApi } from "./nightly.js";
import type { MemoryPreferencesApi } from "./preferences.js";
import { bindableSpaces, pluginReadsKind, reachesPlugin, sameSpaces, spaceOf, type MemoryReaderAccess } from "./spaces.js";
import { DO_NOT_REMEMBER } from "./spoken.js";
import { memoryErrors, optSignal, refusedAsNothing, withoutKeys, type MemoryBackendCandidate, type MemoryBackendEntry, type MemoryBackendPort, type MemoryCaller, type MemoryFormationInput } from "./support.js";
import { readTask, saveTask } from "./tasks.js";
import { sameWords } from "./text.js";

export interface LocatedMemory { entry: MemoryBackendEntry; meta: MemoryMetaRecord }
/** Where a round forms: the space it works in, never a wider one (decision 122 ③). */
export interface FormationPlace { space: string; auto: boolean; kinds: readonly MemoryKind[] }
export interface FormationSnapshot {
  place?: FormationPlace;
  existing: LocatedMemory[];
}
export type FormationSlot = NonNullable<MemoryFormationInput["slots"]>[number];

/** The destinations the runtime takes in one extraction (`maxSlots`, `memory-runtime-policy.ts`): with one more nothing is drawn out at all. */
const MOST_DESTINATIONS = 144;
/** How much of what is kept here one round is shown, the latest changed first, so that a person who has kept many still has new ones noted. */
const MOST_SHOWN = 100, MOST_SHOWN_CHARS = 24_000;
function shownTo(existing: readonly LocatedMemory[]): LocatedMemory[] {
  let left = MOST_SHOWN_CHARS;
  return [...existing].sort((a, b) => b.entry.updated_at_ms - a.entry.updated_at_ms).slice(0, MOST_SHOWN).filter(({ entry }) => (left -= entry.text.length) >= 0);
}

/** Product destinations and canonical context are frozen together before the one SDK extraction. */
export function formationSlots(caller: MemoryCaller, snapshot: FormationSnapshot, at: string, accounts = false): FormationSlot[] {
  const slots: FormationSlot[] = [], place = snapshot.place;
  if (!place) return slots;
  for (const kind of place.kinds) for (let index = 0; index < 3; index += 1) {
    slots.push({ id: `new:${kind}:${index}`, origin: "Suggestion · extraction",
      meta: { ...newMemoryClassification(caller, null), kind, source: "accepted", applies_when: { spaces: [place.space] }, expires_at_ms: Date.parse(at) + CANDIDATE_TTL_MS } });
  }
  let room = MOST_DESTINATIONS - slots.length - snapshot.existing.length;
  for (const located of snapshot.existing) {
    // Unclassified memories remain readable, but are not silently assigned a new class by an automatic correction. The account of a matter is
    // written anew from the person's messages, at night (`matterSlots`), and a pattern from what it rests on: neither by what one round says.
    const { meta } = located.entry;
    if (!meta.classification || isPattern(meta) || !accounts && isMatter(meta)) continue;
    // Each may be corrected as the kind it is; into another kind, the latest ones, as far as there is room.
    const others = place.kinds.filter(kind => kind !== meta.kind), turns = others.length <= room;
    if (turns) room -= others.length;
    for (const kind of place.kinds.filter(one => one === meta.kind || turns)) {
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

/**
 * What the model sees beside the person's own words, new and before: the memories kept here and the cards, both the person's to read and change. Not the
 * title of the work nor what waits for them: either may come of what a page or a mail said, and what is drawn out here takes effect by itself.
 */
export function formationContext(caller: MemoryCaller, snapshot: FormationSnapshot, cards: readonly MemoryCardPlace[] = [], earlier: readonly AgentMemorySourceSnapshot[] = [], replaying = false): NonNullable<MemoryFormationInput["context"]> {
  return { replaying, ...(cards.length ? { cards: [...cards] } : {}), ...(earlier.length ? { earlier: earlier.map(({ text, occurred_at_ms }) => ({ text, occurred_at_ms })) } : {}),
    existing: snapshot.existing.map(({ entry, meta }) => ({ memory_id: entry.memory_id, version: entry.version, used_in: memoryUsedIn(meta.spaces, spaceOf(caller)), kind: meta.kind, text: entry.text })) };
}

/** Only what the person themselves wrote counts as their words. */
export const personOriginals = <Source extends Pick<AgentMemorySourceSnapshot, "speaker" | "derivation" | "occurred_at_ms">>(actorId: string, sources: readonly Source[]): Source[] =>
  sources.filter(({ speaker, derivation, occurred_at_ms }) => speaker.kind === "person" && speaker.id === actorId && derivation === "original" && Number.isFinite(occurred_at_ms));

/** A product note is only a projection of the SDK-confirmed candidate, never a second proposal. */
export function formedRecord(caller: MemoryCaller, slot: FormationSlot, entry: MemoryBackendCandidate, snapshot: FormationSnapshot,
  originals: readonly AgentMemorySourceSnapshot[], note: AgentMemoryDraftNote = {}, rounds?: Readonly<Record<string, string>>): MemoryCandidateRecord {
  if (!MEMORY_KINDS.includes(entry.meta.kind as MemoryKind)) throw memoryErrors.invalid("Invalid kind on a generated memory suggestion", { key: "common.error.invalid" });
  const facts = fromEntryMeta({ memory_id: entry.candidate_id, meta: entry.meta,
    created_at_ms: entry.created_at_ms, updated_at_ms: entry.created_at_ms });
  if (!facts) throw memoryErrors.invalid("Generated suggestion has no recordable facts", { key: "common.error.invalid" });
  const refs = entry.sources ?? [], theirs = refs.length > 0 && refs.every(ref => originals.some(source => source.event_id === ref.event_id && source.version === ref.version));
  const target = slot.replacement ? snapshot.existing.find(one => one.entry.memory_id === slot.replacement!.memory_id) : undefined;
  const basis = entry.suggested_basis === "explicit" ? "explicit" : "inferred";
  // The model named its quotes; the note names the messages they are from, as the runtime found them.
  const source = (quote: number) => Number(entry.meta.evidence?.[quote]?.ref?.slice("source:".length)), round = (id: string) => rounds?.[id] ?? "";
  const matter = note.matter && { rounds: refs.map(one => round(one.event_id)), paragraphs: note.matter.paragraphs.map(rests => [...new Set(rests.map(source))]), ended: source(note.matter.ended) };
  const fromPlugin = !caller.person && (reachesPlugin(caller) || caller.consumer === "plugin");
  return { candidate_id: entry.candidate_id, version: entry.version, source_refs: refs.map(({ event_id, version }) => ({ event_id, version })),
    actor_id: caller.actor_id, spaces: facts.spaces, character_id: facts.character_id, formal_expires_at: note.until ?? target?.meta.expires_at ?? null, ...(note.check_first ? { check_first: true as const } : {}), ...(fromPlugin ? { from_plugin: true as const } : {}), ...(matter ? { matter } : {}),
    kind: entry.meta.kind as MemoryKind, text: entry.text, applies: facts.applies, basis,
    why: basis === "explicit" ? tryUiText("workbench.memory.formation.why-explicit") ?? "Said by you in this work" : tryUiText("workbench.memory.formation.why-inferred") ?? "Inferred from what you said in this work",
    from: "extraction", work: workOf(caller),
    hold_reason: automaticMemoryHold({ text: entry.text, quotes: theirs ? quotesOf(entry.meta) : [], originals: originals.map(source => source.text), enabled: snapshot.place!.auto }),
    supersedes: entry.replacement?.memory_id ?? null, card_id: note.card_id ?? null, new_card: null, state: "pending",
    created_at: new Date(entry.created_at_ms).toISOString(), memory_id: null };
}

/* ---- Learning orchestration ---- */

/** How much of what the person said goes into one request to the model, in characters. */
const PORTION_CHARS = 32_768;
interface LearningPortion { own: AgentMemorySourceSnapshot[]; earlier: AgentMemorySourceSnapshot[] }

/**
 * All the person said in a round, however much: whole messages in order, as many at a time as one request takes, and one longer than that
 * alone. Beside each go the messages before it that there is still room for, the nearest first.
 */
export function learningPortions(own: readonly AgentMemorySourceSnapshot[], earlier: readonly AgentMemorySourceSnapshot[] = []): LearningPortion[] {
  const portions: LearningPortion[] = [{ own: [], earlier: [] }];
  let left = PORTION_CHARS;
  for (const one of own) {
    if (one.text.length > left && portions.at(-1)!.own.length) { portions.push({ own: [], earlier: [] }); left = PORTION_CHARS; }
    portions.at(-1)!.own.push(one); left -= one.text.length;
  }
  const before = [...earlier];
  for (const portion of portions) {
    let room = PORTION_CHARS - portion.own.reduce((sum, one) => sum + one.text.length, 0);
    portion.earlier = [...before].reverse().filter(one => { const fits = one.text.length <= room; if (fits) room -= one.text.length; return fits; }).reverse();
    before.push(...portion.own);
  }
  return portions;
}

/** What several requests of one round came to: it is complete only when each of them is. */
function together(results: readonly MemoryLearningResult[]): MemoryLearningResult {
  if (results.length === 1) return results[0]!;
  const short = results.find(({ formation }) => formation.outcome !== "completed" && formation.outcome !== "skipped");
  const { formation } = short ?? results.find(one => one.formation.outcome === "completed") ?? results[0]!, failed = results.find(one => one.recording_error);
  return { learned: results.flatMap(one => one.learned), formation: { ...formation, items: results.flatMap(one => one.formation.items),
    extraction: { calls: results.reduce((sum, one) => sum + one.formation.extraction.calls, 0) } }, ...(failed ? { recording_error: failed.recording_error! } : {}) };
}

export interface MemoryProposal {
  text: string; kind: MemoryKind; applies_when?: string | null;
  basis: "explicit" | "inferred"; quote: string;
  supersedes?: string | null;
}
export interface MemoryLearned {
  text: string; outcome: MemoryWriteResult["outcome"] | "skipped"; reason: string;
  candidate_id: string | null; memory_id: string | null;
}
/** `put_off`: the person allows no more questions tonight, and this one waits for the next. */
export interface MemoryLearningResult { learned: MemoryLearned[]; formation: AgentMemoryFormationResult; recording_error?: { code: string }; put_off?: true }

interface LearningPorts {
  backend: MemoryBackendPort;
  ledger: MemoryLedgerPort;
  scopes: { located(caller: MemoryCaller, also?: { deciding?: boolean }): Promise<LocatedMemory[]> };
  cards: MemoryCardsApi;
  preferences: MemoryPreferencesApi;
  conversations: MemoryConversationsApi;
  nightly: MemoryNightlyApi;
  access: MemoryReaderAccess;
  operations: {
    caller(caller: MemoryCaller): MemoryCaller;
    child(caller: MemoryCaller, step: string): MemoryCaller;
    find(caller: MemoryCaller, key: string): OperationMark | undefined;
    begin(caller: MemoryCaller, key: string, identity: { kind: string }): OperationMark;
    committed(caller: MemoryCaller, mark: OperationMark, result: undefined): void;
  };
  offer(caller: MemoryCaller, input: { text: string; kind: MemoryKind; applies?: MemoryApplies; basis: MemoryBasis; why: string;
    evidence?: MemoryEvidenceInput[]; from: MemoryCandidate["from"]; supersedes?: string | null; candidate_id?: string; candidate_version?: number }): Promise<MemoryWriteResult>;
  waiting: Pick<MemoryCandidatesApi, "saidByThem" | "waitsAlready">;
  beforeEffect?(): void | Promise<void>;
  bindFormationSources?(refs: readonly AgentMemorySourceRef[]): void | Promise<void>;
  sourceAllowed(actorId: string, refs: readonly AgentMemorySourceRef[]): boolean;
  isForgotten(kind: "memory" | "memory-candidate", id: string): boolean;
  now?: () => Date;
}

const twinWaitingText = () => tryUiText("workbench.memory.learning.twin-waiting") ?? "A matching suggestion is already waiting for your approval";
const contextChangedText = () => tryUiText("workbench.memory.learning.context-changed") ?? "Memories or suggestions here changed during extraction; please review before approving";
const changedMeanwhileText = () => tryUiText("workbench.memory.learning.changed-meanwhile") ?? "This suggestion changed before it was recorded; the current version stands";

/** What the person said, as the memory keeps it: the words quoted, and the message each is from. */
const quotedEvidence = ({ meta, sources = [] }: MemoryBackendCandidate): MemoryEvidenceInput[] => (meta.evidence ?? []).flatMap(one => {
  const source = one.kind === "source-quote" && one.text ? sources[Number(one.ref?.slice("source:".length))] : undefined;
  return source ? [{ kind: "said" as const, text: one.text!, ref: { kind: "memory-source", id: source.event_id, revision: source.version }, at: new Date(source.occurred_at_ms).toISOString() }] : [];
});

/** The model gave its answer, whatever was taken of it. A call that never came back counts as one asked and says nothing. */
export const answered = ({ outcome, items }: AgentMemoryFormationResult): boolean => outcome === "completed" || items.length > 0;
/** A memory keeps six pieces of evidence, the work among them: of an account with more quotes, how it began and how it ended. */
const mostTelling = (quotes: readonly MemoryEvidenceInput[], matter: MemoryCandidateRecord["matter"]): readonly MemoryEvidenceInput[] =>
  !matter || quotes.length <= 5 ? quotes : [...quotes.slice(0, 2), ...quotes.slice(-3)];

/** Product admission and promotion surround the SDK's sole automatic formation owner. */
export function createMemoryLearning(ports: LearningPorts) {
  const nowMs = () => (ports.now?.() ?? new Date()).getTime();
  /** Whether this round may form anything, and what: where it works, while the person allows learning there and this reader may use it. */
  const placeFor = (caller: MemoryCaller): FormationPlace | undefined => {
    const space = spaceOf(caller), prefs = ports.preferences.prefsIn(caller.actor_id, space);
    if (!prefs.enabled || !prefs.learn_from_work || !ports.preferences.formAllowed(caller.actor_id, space)
      || !ports.conversations.keeps(caller) || ports.conversations.clearedSince({ ...caller, space })
      || !bindableSpaces(caller, { prefsFor: ports.preferences.prefsFor, access: ports.access, gives: ports.conversations.gives }).includes(space)) return undefined;
    const kinds = MEMORY_KINDS.filter(kind => !caller.plugin_id || pluginReadsKind(kind, [space], space));
    return kinds.length ? { space, auto: prefs.auto, kinds } : undefined;
  };
  /** Which cards what is drawn out may go on. */
  const places = (caller: MemoryCaller, snap: FormationSnapshot) => { const of = ports.cards.of(caller); return ports.cards.places(caller, snap.existing.map(one => ({ cards: of(one.entry.memory_id) }))); };

  const snapshot = async (caller: MemoryCaller): Promise<FormationSnapshot> => {
    const place = placeFor(caller);
    return !place ? { existing: [] } : { place, existing: shownTo([...await refusedAsNothing(ports.scopes.located(caller))].filter(row => !ports.isForgotten("memory", row.entry.memory_id))) };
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
    caller.signal?.throwIfAborted();
    if (snap.existing.some(one => ports.isForgotten("memory", one.entry.memory_id)))
      throw memoryErrors.conflict("Source memory or suggestion was forgotten", { key: "workbench.memory.error.source-forgotten" });
    if (!placeFor(caller)) throw memoryErrors.off("Memory formation disabled before model dispatch", { key: "workbench.memory.error.formation-off" });
  };

  /**
   * Only structural conditions decide whether the formation model is asked: the person said something, and there is somewhere they
   * allow learning into. The one word check left is a veto: an explicit "don't remember" stops this round and never starts one.
   */
  const worthLearning = (caller: MemoryCaller, said: readonly string[]): boolean =>
    !!(said.at(-1) ?? "").trim() && !said.some(text => DO_NOT_REMEMBER.test(text)) && placeFor(caller) !== undefined;

  /** What was said in 无痕, or made a memory the person forgot, or was said before they cleared what was learned, is not shown to the model again. */
  const mayDrawOn = (caller: MemoryCaller) => (source: AgentMemorySourceSnapshot): boolean => {
    const speaker = { ...caller, said_at: new Date(source.occurred_at_ms).toISOString() };
    return ports.conversations.keeps(speaker) && ports.sourceAllowed(caller.actor_id, [source]) && !ports.conversations.clearedSince({ ...speaker, space: spaceOf(caller) });
  };
  const earlierWords = (caller: MemoryCaller, earlier: readonly AgentMemorySourceSnapshot[]) => personOriginals(caller.actor_id, earlier).filter(source => mayDrawOn(caller)(source) && !DO_NOT_REMEMBER.test(source.text));

  /** Nothing, where the person has the nightly tidying off. */
  const againFrom = (caller: MemoryCaller, rounds: readonly MatterRound[]) => ports.preferences.tidiesIn(caller.actor_id, [spaceOf(caller)]) ? matterMessages(caller, rounds, mayDrawOn(caller)) : [];
  const skipped = async (caller: MemoryCaller): Promise<MemoryLearningResult> => ({ learned: [], formation: await ports.backend.withCaller(caller).candidates.form({
    operation_id: caller.operation_id!, trigger: "none", ...optSignal(caller.signal) }) });

  /**
   * One request to the model. `key` names it within the task, so that a retry finds what it already formed. `oneOf`: one of several, not asked
   * again once it is done. `overtaken`: what the person said after it is learned already, so what comes of it now waits for them.
   */
  const learnPortion = async (caller: MemoryCaller, portion: LearningPortion, key: string, { oneOf, overtaken, matters }: { oneOf: boolean; overtaken: boolean; matters?: MatterMaterial }): Promise<MemoryLearningResult> => {
    const known = ports.operations.find(caller, key);
    if (known?.phase === "committed") return { learned: [], formation: { operation_id: known.operation_id, outcome: "completed", items: [], extraction: { calls: 0 } } };
    const backend = ports.backend.withCaller(caller), originals = portion.own, refs = originals.map(({ event_id, version }) => ({ event_id, version }));
    const all = await snapshot(caller), mark = ports.operations.begin(caller, key, { kind: "form" });
    // What was noted from one of its rounds may turn out to be of the same matter, and is then told with it.
    const noted = !matters ? [] : all.existing.filter(({ entry, meta }) => meta.kind === "experience" && !isMatter(entry.meta) && !isPattern(entry.meta)
      && ports.ledger.sources(caller.actor_id, entry.memory_id).some(ref => refs.some(one => one.event_id === ref.event_id)));
    const snap = matters ? { ...all, existing: [...matters.accounts.map(one => one.memory), ...noted] } : all;
    const slots = matters ? matterSlots(caller, all, matters, noted, mark.at) : formationSlots(caller, snap, mark.at);
    if (!slots.length) return skipped(caller);
    const rounds = matters && Object.fromEntries([...matters.fresh, ...matters.accounts.flatMap(one => one.messages)].map(one => [one.event_id, one.run_id]));
    const context: NonNullable<MemoryFormationInput["context"]> = { ...formationContext(caller, snap, places(caller, snap), earlierWords(caller, portion.earlier), !!known),
      ...(matters && rounds ? { matters: { rounds, accounts: matters.accounts.map(({ memory, messages }) => ({ memory_id: memory.entry.memory_id, event_ids: messages.map(one => one.event_id) })) } } : {}) };
    const changed = { context: overtaken }, notes = new Map<string, AgentMemoryDraftNote>();
    const formation = await backend.candidates.form({ operation_id: mark.operation_id, trigger: matters ? "app-scheduled" : "run-end", sources: refs,
      slots, context, noted: (slot, note) => { notes.set(slot, note); }, validate_context: answered => validateContext(caller, snap, changed, answered === true),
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
        const formed = ports.operations.child(receiptCaller, `formed:${lookup.candidate_id}`), saidStep = (id: string) => ports.operations.child(receiptCaller, `said:${id}`);
        // Decided or promoted already: its words are in the memory it became, or in the one it corrected.
        const becomes = entry || !saved ? undefined : await refusedAsNothing(ports.backend.withCaller({ ...caller, purpose: "management", screened: true }).list()).then(rows =>
          rows.find(row => row.memory_id === (saved.memory_id ?? saved.candidate_id)) ?? rows.find(row => row.memory_id === saved.supersedes));
        // A stop between the two leaves what the memory answers waiting: it is closed when this is learned again.
        const closeAgain = async (memory_id: string) => { if (becomes && !isMatter(becomes.meta)) await ports.waiting.saidByThem(saidStep(lookup.candidate_id), { memory_id, text: becomes.text, quotes: (becomes.meta.evidence ?? []).flatMap(one => one.kind === "said" && one.text ? [one.text] : []) }); };
        if (!entry && saved?.state === "pending" && !saved.memory_id && ports.operations.find(formed, `promote:${saved.candidate_id}`)) {
          const promoted = becomes ? suggestionFromMemory(saved, becomes) : saved;
          const result = await ports.offer(formed, { text: promoted.text, kind: saved.kind, applies: promoted.applies, basis: saved.basis,
            why: saved.why, evidence: [], from: "extraction", supersedes: saved.supersedes, candidate_id: saved.candidate_id, candidate_version: saved.version });
          learned.push({ text: promoted.text, outcome: result.outcome, reason: result.reason, candidate_id: saved.candidate_id, memory_id: result.memory?.memory_id ?? null });
          if (result.memory) await closeAgain(result.memory.memory_id);
          continue;
        }
        if (!entry && saved) {
          if (saved.memory_id) await closeAgain(saved.memory_id);
          learned.push({ text: saved.memory_id ? becomes?.text ?? "" : "", outcome: saved.memory_id ? "duplicate" : "skipped",
            reason: tryUiText("workbench.memory.learning.already-decided") ?? "This suggestion has already been decided",
            candidate_id: saved.candidate_id, memory_id: saved.memory_id ?? null });
          continue;
        }
        if (entry?.sources?.some(source => !refs.some(ref => ref.event_id === source.event_id && ref.version === source.version)))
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
        // Formed before a stop, and what the model said beside its words is gone with it: until when, which card, whether to check first.
        const note = notes.get(slot.id), stale = overtaken || !saved && (changed.context || !note);
        const planned = saved ? suggestionWithWords(saved, entry) : formedRecord(caller, slot, entry, snap, originals, { ...note, card_id: ports.cards.chosen(caller, note?.card_id)?.card_id }, rounds);
        const record = stale ? { ...planned, hold_reason: planned.hold_reason ?? contextChangedText() } : planned;
        const twin = saved ? undefined : ports.ledger.candidates(caller.actor_id).find(one => sameSpaces(one.spaces, record.spaces)
          && one.state === "pending" && one.kind === record.kind && sameSuggestion(one, entry.text, null) && Date.parse(one.created_at) > nowMs() - CANDIDATE_TTL_MS
          && !ports.isForgotten("memory-candidate", one.candidate_id));
        // What the person turned down does not come back by being drawn out of another conversation; saying it themselves still saves it.
        const refused = !saved && ports.ledger.candidates(caller.actor_id).find(note => note.state === "discarded" && !note.memory_id && sameSuggestion(note, entry.text, record.supersedes));
        if (refused) {
          // It has no note, so nothing shows it; upkeep clears it with the other lapsed ones.
          learned.push({ text: entry.text, outcome: "skipped", reason: tryUiText("workbench.memory.learning.already-decided") ?? "This suggestion has already been decided", candidate_id: refused.candidate_id, memory_id: null });
          continue;
        }
        // By itself it takes effect whoever suggested the same before: the person has said it now.
        const waits = formation.outcome !== "completed" && formation.outcome !== "partial" || !!record.hold_reason;
        if (twin && waits) {
          learned.push({ text: entry.text, outcome: "skipped", reason: twinWaitingText(), candidate_id: twin.candidate_id, memory_id: null });
          continue;
        }
        if (!saved || stale) ports.ledger.saveCandidate(record);
        if (waits) {
          learned.push({ text: entry.text, outcome: "candidate", reason: record.hold_reason ?? tryUiText("workbench.memory.hold.pending") ?? "Waiting for your approval", candidate_id: entry.candidate_id, memory_id: null });
          continue;
        }
        const result = await ports.offer(formed, {
          text: entry.text, kind: record.kind, applies: record.applies, basis: record.basis, why: record.why,
          evidence: [...mostTelling(quotedEvidence(entry), record.matter), ...(formed.work ? [{ kind: "work" as const, ...saidInWork(formed), at: record.created_at }] : [])], from: "extraction", supersedes: record.supersedes, candidate_id: entry.candidate_id, candidate_version: record.version });
        learned.push({ text: entry.text, outcome: result.outcome, reason: result.reason, candidate_id: entry.candidate_id, memory_id: result.memory?.memory_id ?? null });
        // The account of a matter tells how something went. A rule said on the way is not in it.
        if ((result.outcome === "written" || result.outcome === "replaced") && result.memory && !record.matter) await ports.waiting.saidByThem(saidStep(entry.candidate_id), { memory_id: result.memory.memory_id, text: entry.text, quotes: quotesOf(entry.meta) });
        else if (twin && result.outcome === "candidate") await ports.waiting.waitsAlready(saidStep(entry.candidate_id), entry.candidate_id);
      }
    } catch (error) {
      const value = errorCode(error);
      const code = typeof value === "string" && /^(?:(?:memory|agent)\.[a-z_]+|[A-Z][A-Z0-9_]{0,79})$/.test(value) ? value : "memory.conflict";
      return { learned, formation, recording_error: { code } };
    }
    if (oneOf && formation.outcome === "completed") ports.operations.committed(caller, mark, undefined);
    return { learned, formation };
  };

  return {
    worthLearning,
    context: async (caller: MemoryCaller) => { const snap = await snapshot(caller); return formationContext(caller, snap, places(caller, snap)); },
    learn: async (caller: MemoryCaller, input: { said: readonly string[]; sources?: readonly AgentMemorySourceSnapshot[]; earlier?: readonly AgentMemorySourceSnapshot[] }): Promise<MemoryLearningResult> => {
      caller = ports.operations.caller({ ...caller, source_use: "learning" });
      if (!worthLearning(caller, input.said)) return skipped(caller);
      const given = personOriginals(caller.actor_id, input.sources ?? []), originals = await withoutKeys(ports.backend, caller, given);
      if (given.length && !originals.length) return skipped(caller);
      await ports.bindFormationSources?.(originals.map(({ event_id, version }) => ({ event_id, version })));
      // In turn: what one request kept is there for the next, which may correct it. One that fails does not cost the others.
      const results: MemoryLearningResult[] = [], portions = learningPortions(originals, await withoutKeys(ports.backend, caller, earlierWords(caller, input.earlier ?? []))), keys = portions.map((_, nth) => nth ? `form-${nth}` : "form");
      for (const [nth, portion] of portions.entries()) {
        caller.signal?.throwIfAborted();
        results.push(await learnPortion(caller, portion, keys[nth]!, { oneOf: portions.length > 1, overtaken: keys.slice(nth + 1).some(key => ports.operations.find(caller, key)?.phase === "committed") }));
      }
      return together(results);
    },
    /** What may be drawn on once more of what the person said in this conversation (`matterMessages`). */
    matterMessages: againFrom,
    /** Home-level eligibility check (wakes no project/plugin): whether nightly accounting may proceed for this conversation. */
    accountEligibility: (caller: MemoryCaller, rounds: readonly MatterRound[]): "run" | "skip" | "put_off" => {
      const messages = againFrom(caller, rounds), last = messages.at(-1);
      if (!last || !caller.session_id) return "skip";
      const dated: MemoryCaller = { ...caller, said_at: new Date(messages[0]!.occurred_at_ms).toISOString() };
      if (!worthLearning(dated, messages.map(one => one.text))) return "skip";
      if (new Set(messages.map(one => one.run_id)).size < 2) return "skip";
      const looked = readTask(ports.ledger, "tidy", caller.actor_id, lookedId(spaceOf(caller), caller.session_id))?.fingerprint;
      if (looked !== undefined && !messages.some(one => one.occurred_at_ms > Number(looked))) return "skip";
      if (!ports.nightly.checkRoom(caller.actor_id, "account")) return "put_off";
      return "run";
    },
    /** One look at one conversation: at most one request to the model, and none while there is nothing new in it (`matters.ts`). */
    account: async (caller: MemoryCaller, rounds: readonly MatterRound[]): Promise<MemoryLearningResult> => {
      caller = ports.operations.caller({ ...caller, source_use: "learning" });
      const messages = await withoutKeys(ports.backend, caller, againFrom(caller, rounds));
      const id = lookedId(spaceOf(caller), caller.session_id ?? ""), looked = readTask(ports.ledger, "tidy", caller.actor_id, id)?.fingerprint, last = messages.at(-1);
      if (!last || !caller.session_id) return skipped(caller);
      caller = { ...caller, said_at: new Date(messages[0]!.occurred_at_ms).toISOString() };
      if (!worthLearning(caller, messages.map(one => one.text))) return skipped(caller);
      // With those the person put away: what they rest on is not told again.
      const located = [...await refusedAsNothing(ports.scopes.located(caller, { deciding: true }))].filter(row => !ports.isForgotten("memory", row.entry.memory_id));
      const material = withinOneRequest(matterMaterial(caller, messages, located, ports.ledger), PORTION_CHARS);
      if (!worthAccounting(material, looked)) return skipped(caller);
      const own = [...material.fresh, ...material.accounts.flatMap(one => one.messages)].sort((a, b) => a.occurred_at_ms - b.occurred_at_ms).map(({ run_id: _run, ...source }) => source);
      await ports.bindFormationSources?.(own.map(({ event_id, version }) => ({ event_id, version })));
      if (!ports.nightly.take(caller.actor_id, "account")) return { ...await skipped(caller), put_off: true };
      const result = await learnPortion(caller, { own, earlier: [] }, "form", { oneOf: false, overtaken: false, matters: material });
      if (!answered(result.formation) && result.formation.outcome !== "skipped") ports.nightly.failed(caller.actor_id, result.formation);
      // Answered, it is not asked again about the same words, whatever became of the answer.
      if (answered(result.formation) && !result.recording_error) saveTask(ports.ledger, "tidy", caller.actor_id, id, { fingerprint: String(last.occurred_at_ms) }, new Date(nowMs()).toISOString());
      return result;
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
  /** The last day it holds, `YYYY-MM-DD`. */
  until?: string;
  check_first?: boolean;
}

/** Compact model-facing extraction payload alongside the destination-alias-to-SDK-slot queue. */
export interface PreparedMemoryExtraction {
  slots: Map<string, AgentMemoryExtractionRequest["slots"][number][]>;
  payload: {
    sources: Array<{ id: string; said_on: string; text: string }>;
    earlier?: Array<{ said_on: string; text: string }>;
    existing?: Array<Omit<NonNullable<AgentMemoryExtractionRequest["context"]>["existing"][number], "memory_id" | "version"> & { id: string }>;
    destinations: Array<{ replacement?: string; task?: string; slots: Record<string, string> }>;
  };
}

/** The day something was said, with its weekday: what "by Thursday" is counted from. */
export const saidOn = (at: number): string => `${formatLocalDate(new Date(at))} ${WEEKDAYS[new Date(at).getDay()]}`;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/**
 * Compresses SDK formation slots into one short ID per `(replacement, task)` destination and kind
 * (BL-1073), alongside short `s*`/`m*`/`c*` aliases for sources, existing memories and cards.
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
    // Named for which memory and which kind it is, not by a number counted out of a long list.
    const id = group.slots[slot.meta.kind!] ??= `${group.replacement ?? "new"}:${slot.meta.kind!}${task === undefined ? "" : `:${slots.size}`}`;
    slots.set(id, [...slots.get(id) ?? [], slot]);
    destinations.set(key, group);
  }
  const existing = input.context?.existing ?? [];
  return {
    slots,
    payload: {
      sources: input.sources.map((source, index) => ({ id: `s${index}`, said_on: saidOn(source.occurred_at_ms), text: source.text })),
      ...(input.context?.earlier?.length ? { earlier: input.context.earlier.map(({ text, occurred_at_ms }) => ({ said_on: saidOn(occurred_at_ms), text })) } : {}),
      ...(input.context?.cards?.length ? { cards: input.context.cards.map(({ card_id: _id, ...card }, index) => ({ id: `c${index}`, ...card })) } : {}),
      ...(existing.length ? { existing: existing.map(({ memory_id, version: _version, ...entry }) => ({ id: memories.get(memory_id)!, ...entry })) } : {}),
      destinations: [...destinations.values()],
    },
  };
}

/**
 * Projects validated model extraction drafts back onto SDK slots and source references, leaves out what is kept already and what held only
 * until a day now past, and places replacements last (D-18) so a refused replacement never aborts earlier new suggestions.
 */
export function projectMemoryExtractionDrafts(
  input: Pick<AgentMemoryExtractionRequest, "slots" | "sources" | "context">,
  slots: ReadonlyMap<string, readonly AgentMemoryExtractionRequest["slots"][number][]>,
  drafts: readonly MemoryExtractionModelDraft[], now = Date.now(),
): AgentMemoryExtractionDraft[] {
  const sources = new Map(input.sources.map((source, index) => [`s${index}`, source]));
  const taken = new Map<string, number>();
  /** What holds only for a while stands beside what holds for good, and never takes its place. */
  const lasting = (id: string) => { const named = slots.get(id)?.[0]; return named?.replacement ? [...slots].find(([, [one]]) => !one!.replacement && one!.meta.kind === named.meta.kind)?.[0] ?? "" : id; };
  const slotFor = (id: string): string | undefined => {
    const index = taken.get(id) ?? 0, slot = slots.get(id)?.[index];
    if (!slot) return undefined;
    taken.set(id, index + 1);
    return slot.id;
  };
  const projected: AgentMemoryExtractionDraft[] = drafts.flatMap(draft => {
    if (!draft.evidence.every(evidence => sources.has(evidence.source_id))) return [];
    const until = draft.until ? parseLocalDayBoundary(draft.until, true) : null;
    if (draft.until && (!until || Date.parse(until) <= now)) return [];
    const slot_id = slotFor(until ? lasting(draft.slot_id) : draft.slot_id), card = input.context?.cards?.find((_, index) => `c${index}` === draft.card);
    return slot_id ? [{
      slot_id,
      ...(card ? { card_id: card.card_id } : {}), ...(until ? { until } : {}), ...(draft.check_first ? { check_first: true as const } : {}),
      text: draft.text,
      ...(draft.applies_when?.task.trim() ? { applies_when: { task: draft.applies_when.task } } : {}),
      suggested_basis: draft.suggested_basis,
      evidence: draft.evidence.map(evidence => {
        const source = sources.get(evidence.source_id)!;
        return { source: { event_id: source.event_id, version: source.version }, quote: evidence.quote };
      }),
    }] : [];
  });
  const slotOf = (draft: AgentMemoryExtractionDraft) => input.slots.find(slot => slot.id === draft.slot_id)!;
  // Said again in the same words it is nothing new, also when the model would put it in place of the one that says so.
  return projected.filter(draft => input.context?.replaying || !input.context?.existing.some(entry => sameWords(entry.text, draft.text)))
    .sort((a, b) => Number(!!slotOf(a).replacement) - Number(!!slotOf(b).replacement));
}
