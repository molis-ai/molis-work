import { isDeepStrictEqual } from "node:util";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { isPluginSceneName } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { AgentMemoryMeta, AgentMemorySourceRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MEMORY_EVERYWHERE } from "@molis-ai/molis-work-contracts/services/memory";
import type {
  MemoryApplies, MemoryApproval, MemoryBasis, MemoryCandidate, MemoryCandidateDecision, MemoryCandidateRecord,
  MemoryChangeKind, MemoryChangeRecord, MemoryEvidence, MemoryEvidenceInput, MemoryItem,
  MemoryKind, MemoryLedgerPort, MemoryMetaRecord, MemoryRevision, MemorySource, MemorySpaces,
} from "@molis-ai/molis-work-contracts/services/memory";
import { basisReason } from "./change-content.js";
import { candidateView, disableEarlierContentUndo, evidenceAfter, formatOrigin, fromAppliesWhen, fromEntryMeta, isExpired, suggestionFromMemory, suggestionWithWords, toEntryMeta, workOf } from "./facts.js";
import type { MemoryPromotionApi } from "./forgetting.js";
import type { MemoryOperations } from "./operations.js";
import { matterStands, toldElsewhere } from "./matters.js";
import { assertFormationFacts, assertManagedMemorySession, belongsToMemorySession, CANDIDATE_TTL_MS, candidateExpired, drawnMeta, newMemoryClassification } from "./policy.js";
import type { MemoryPreferencesApi } from "./preferences.js";
import type { MemoryCardsApi } from "./cards.js";
import { viewedSpaces, type Located, type MemoryScopeCommandsApi } from "./scope-commands.js";
import { learnedInSession } from "./forgetting.js";
import { cardMemorySpaces, reachesPlugin, readableBy, sameSpaces, spaceOf, usedIn } from "./spaces.js";
import { carriesVendorKey, isErrorCode, memoryErrors, optSignal, personOnly, refusedAsNothing, vendorKeyRefused, withoutKeyedTitle, type MemoryBackendCandidate, type MemoryBackendEntry, type MemoryBackendPort, type MemoryCaller, type MemorySourceSession } from "./support.js";
import { suggestionFingerprint } from "./storage/memory-ledger.js";
import { quotedFrom, unitsOf } from "./spoken.js";
import { looksLikeInstruction, sameText, sameWords } from "./text.js";

const PENDING_PER_WORK = 3;
/** The same words already suggested; a correction only counts against another correction of the same memory. */
export const sameSuggestion = (note: MemoryCandidateRecord, text: string, supersedes: string | null | undefined): boolean =>
  note.fingerprint === suggestionFingerprint(text) && (!supersedes || note.supersedes === supersedes);
/** Whoever learned something may not see what waits. The platform closes that in the person's place, as it does one that has lapsed. */
const keeperOf = ({ actor_id, project_id, operation_id, signal }: MemoryCaller): MemoryCaller => ({ actor_id, project_id, consumer: "ui", person: true, ...(operation_id ? { operation_id } : {}), ...optSignal(signal) });
/** All that the one says stands in the other, in the same order, whatever stands between. */
const inOrder = (part: string, whole: string): boolean => { let at = 0; const units = unitsOf(whole); return unitsOf(part).every(unit => { at = units.indexOf(unit, at) + 1; return at > 0; }); };
/** It says one thing: what was drawn from all of it is that. */
const oneClause = (text: string): boolean => !/[，。；、,;\n]|[.!?！？]\s*\S/u.test(text.trim().replace(/[。.;；!?！？]+$/u, ""));
const expiryOperation = (candidate: string) => `candidate-expiry:${candidate}`;

export interface ProposalInput {
  /** The one Character it is for; only the space it is suggested from otherwise. */
  character_id?: string | null; text: string; kind: MemoryKind; applies?: MemoryApplies; basis: MemoryBasis; why: string;
  from: MemoryCandidate["from"]; hold_reason?: string | null; supersedes?: string | null; evidence?: MemoryEvidenceInput[];
  /** The card it goes on once accepted. */
  card_id?: string | null;
  /** The card to make for it once accepted, beside one that is there. Not with `card_id`. */
  new_card?: { beside: string; name: string; keeps: string; open_when: string };
}
export interface ProposalOptions {
  gate?: boolean; classificationMeta?: Pick<AgentMemoryMeta, "classification" | "session_ref" | "namespace">;
  formal_expires_at?: string | null; sources?: readonly AgentMemorySourceRef[];
}

export interface MemoryCandidatesApi {
  records(caller: MemoryCaller, canonical?: Map<string, MemoryBackendCandidate>, listed?: readonly MemoryBackendCandidate[]): Promise<MemoryCandidateRecord[]>;
  settle(caller: MemoryCaller, record: MemoryCandidateRecord, state: "discarded" | "expired"): Promise<MemoryCandidateRecord>;
  expire(caller: MemoryCaller): Promise<void>;
  /** `spaces`: only those used in one of them. The space the caller works in when absent; the person's own calls see all. */
  list(caller: MemoryCaller, filter?: { spaces?: MemorySpaces; work_id?: string }): Promise<MemoryCandidate[]>;
  propose(caller: MemoryCaller, input: ProposalInput, options?: ProposalOptions): Promise<MemoryCandidate>;
  accept(caller: MemoryCaller, candidateId: string, input?: Omit<MemoryCandidateDecision, "candidate_id">): Promise<{ candidate: MemoryCandidate; memory: MemoryItem | null }>;
  discard(caller: MemoryCaller, candidateId: string, expectedVersion?: number): Promise<{ candidate: MemoryCandidate }>;
  markKept(actorId: string, candidateId: string, memoryId: string): void;
  /**
   * What the person said became this memory, with these words of theirs behind it. A suggestion made of the same words of theirs has nothing left to ask
   * once the memory says what it says: an AI may have made it of the same message while it worked. One that says something else of that message goes on waiting.
   */
  saidByThem(caller: MemoryCaller, memoryId: string, said: { text: string; quotes: readonly string[] }): Promise<void>;
  /** The same words wait already: this one goes, and is not taken for turned down. */
  waitsAlready(caller: MemoryCaller, candidateId: string): Promise<void>;
}

/** SDK candidate facts, conditional proposal/accept/discard/expiry decisions and ledger projections. */
export function createMemoryCandidates(ports: {
  backend: MemoryBackendPort; ledger: MemoryLedgerPort; operations: MemoryOperations;
  scopes: MemoryScopeCommandsApi; cards: MemoryCardsApi; preferences: MemoryPreferencesApi; promotions: MemoryPromotionApi;
  sourceSession?: MemorySourceSession; beforeEffect?(): void | Promise<void>;
  bindEditTargets?(ids: readonly string[], effect?: "local_write" | "destructive"): void;
  now(): Date; date(at?: string): string;
  isForgotten(kind: "memory" | "memory-candidate", id: string): boolean;
  recordChange(caller: MemoryCaller, input: { kind: MemoryChangeKind; spaces: MemorySpaces; memory_id: string | null; text: string;
    by: "person"; rule: string | null; policy?: undefined; trigger_evidence?: MemoryEvidence[]; reason: string | null; undo: null; applied_version?: number;
    content?: MemoryChangeRecord["content"]; memory_kind: MemoryChangeRecord["memory_kind"]; character_id: string | null; expires_at?: string | null }): MemoryChangeRecord;
}): MemoryCandidatesApi {
  const records = async (caller: MemoryCaller, canonical?: Map<string, MemoryBackendCandidate>,
    listed?: readonly MemoryBackendCandidate[]): Promise<MemoryCandidateRecord[]> => {
    // Read as management, which the store narrows by nothing: whoever asks takes only what its spaces allow.
    const backend = ports.backend.withCaller(caller.person ? caller : { ...caller, purpose: "management", screened: true });
    const read = <T>(rows: Promise<readonly T[]>) => caller.person ? rows : refusedAsNothing(rows);
    const held = new Map((listed ?? await read(backend.candidates.list())).map(item => [item.candidate_id, item]));
    let formal: Map<string, MemoryBackendEntry> | undefined;
    const out: MemoryCandidateRecord[] = [];
    for (const note of ports.ledger.candidates(caller.actor_id)) {
      if (ports.isForgotten("memory-candidate", note.candidate_id)) continue;
      let found = held.get(note.candidate_id);
      if (!found && note.state === "pending" && (!caller.person || caller.memory_session)) {
        try { found = await backend.candidates.get({ candidate_id: note.candidate_id, ...optSignal(caller.signal) }); }
        catch (error) {
          caller.signal?.throwIfAborted();
          if (isErrorCode(error, "MEMORY_SCOPE_DENIED")) continue;
          throw error;
        }
      }
      if (found) {
        if (!belongsToMemorySession(caller, found.meta) && !learnedInSession(caller, found.meta, found.sources ?? [], ports.sourceSession)) continue;
        canonical?.set(found.candidate_id, found);
        out.push({ ...suggestionWithWords(note, found), version: found.version, state: "pending" });
        continue;
      }
      if (note.state !== "pending") { if (!caller.memory_session) out.push(note); continue; }
      formal ??= new Map((await read(backend.list())).map(entry => [entry.memory_id, entry]));
      const kept = formal.get(note.candidate_id);
      if (kept) {
        if (!belongsToMemorySession(caller, kept.meta)) continue;
        out.push({ ...suggestionFromMemory(note, kept), version: kept.version, state: "accepted", memory_id: kept.memory_id });
        continue;
      }
      if (!caller.memory_session) out.push(note);
    }
    return out;
  };

  const cardOf = (caller: MemoryCaller, record: MemoryCandidateRecord) => record.new_card ? ports.cards.accepted(caller.actor_id, record.new_card, record.candidate_id) : ports.cards.chosen(caller, record.card_id);
  /** Where it is used once the person accepts it: its card says. */
  const acceptedIn = (caller: MemoryCaller, record: MemoryCandidateRecord, meta: AgentMemoryMeta | undefined, card: { everywhere: boolean } | undefined): MemorySpaces => {
    const pluginOrigin = Boolean(record.from_plugin || meta?.namespace || meta?.classification?.scenes?.some(isPluginSceneName));
    return record.spaces.length === 1 ? cardMemorySpaces(pluginOrigin ? { plugin_id: meta?.namespace ?? "plugin" } : caller, record.kind, record.spaces[0]!, card?.everywhere === true)
      : card?.everywhere ? [MEMORY_EVERYWHERE] : record.spaces;
  };
  /** `replaces`: where the memory it puts right is used, and stays used. */
  const waitingView = (actor_id: string, record: MemoryCandidateRecord, meta: AgentMemoryMeta, replaces?: MemorySpaces): MemoryCandidate => {
    const person: MemoryCaller = { actor_id, project_id: null, consumer: "ui", person: true };
    return { ...candidateView(record), ...(!record.spaces.includes(MEMORY_EVERYWHERE) && (record.supersedes ? replaces ?? [] : acceptedIn(person, record, meta, cardOf(person, record))).includes(MEMORY_EVERYWHERE) ? { everywhere: true as const } : {}) };
  };

  const settle = async (caller: MemoryCaller, record: MemoryCandidateRecord, state: "discarded" | "expired"): Promise<MemoryCandidateRecord> => {
    caller = ports.operations.caller(caller);
    const where = { candidate_id: record.candidate_id, ...ports.operations.candidate(caller, record, state) };
    await ports.backend.withCaller(caller).candidates.close(where);
    const next: MemoryCandidateRecord = { ...record, state, version: where.expected_version + 1 };
    ports.ledger.saveCandidate(next);
    return next;
  };

  const ownCandidate = async (caller: MemoryCaller, candidateId: string, canonical = new Map<string, MemoryBackendCandidate>()): Promise<MemoryCandidateRecord> => {
    const note = ports.ledger.candidates(caller.actor_id).find(item => item.candidate_id === candidateId);
    if (!note) throw memoryErrors.not_found("Suggestion not found", { key: "workbench.memory.error.suggestion-missing" });
    const record = (await records(caller, canonical)).find(item => item.candidate_id === candidateId);
    if (!record || caller.person && !usedIn(record.spaces, viewedSpaces(caller, undefined))) throw memoryErrors.not_found("Suggestion not found", { key: "workbench.memory.error.suggestion-missing" });
    const held = canonical.get(candidateId);
    if (held) assertManagedMemorySession(caller, held.meta);
    return record;
  };

  const duplicateSuggestions = (caller: MemoryCaller, record: MemoryCandidateRecord, original: Pick<MemoryBackendCandidate, "meta"> & { replacement?: MemoryBackendCandidate["replacement"] },
    candidates: ReadonlyMap<string, MemoryBackendCandidate>, text: string, resume: boolean): MemoryCandidateRecord[] => {
    const pending: MemoryCandidateRecord[] = [];
    for (const note of ports.ledger.candidates(caller.actor_id)) {
      if (note.candidate_id === record.candidate_id || note.state !== "pending" || !sameSpaces(note.spaces, record.spaces) || note.character_id !== record.character_id
        || note.kind !== record.kind || note.formal_expires_at !== record.formal_expires_at || note.supersedes !== record.supersedes
      ) continue;
      if (ports.isForgotten("memory-candidate", note.candidate_id)) continue;
      const twin = candidates.get(note.candidate_id), operation = ports.operations.find(caller, `discarded:${note.candidate_id}`);
      if (!twin) { if (resume && operation) pending.push(note); continue; }
      if (!sameWords(twin.text, text) || !isDeepStrictEqual(fromAppliesWhen(twin.meta.applies_when), record.applies) || !isDeepStrictEqual(twin.replacement, original.replacement)
        || twin.meta.namespace !== original.meta.namespace || !isDeepStrictEqual(twin.meta.classification, original.meta.classification)
        || !isDeepStrictEqual(twin.meta.session_ref, original.meta.session_ref)) continue;
      if (resume && !operation) continue;
      pending.push({ ...suggestionWithWords(note, twin), version: twin.version });
    }
    return pending;
  };

  const admitProposal = async (caller: MemoryCaller, here: string, input: ProposalInput, options: ProposalOptions): Promise<MemoryCandidate> => {
    caller.signal?.throwIfAborted();
    ports.preferences.assertFormation(caller.actor_id, here, input.from, options.gate === true);
    const text = input.text.trim(), new_card = input.new_card ? ports.cards.proposed(caller, input.new_card) : null;
    if (!text) throw memoryErrors.invalid("Memory text is empty", { key: "workbench.memory.error.text-required" });
    if (new_card && await carriesVendorKey(ports.backend, caller, [new_card.name, new_card.keeps, new_card.open_when]))
      throw vendorKeyRefused("Proposed card carries a provider key");
    const candidateCaller: MemoryCaller = { ...caller, purpose: "management", source_use: caller.source_use ?? "explicit",
      candidate_access: { purpose: "proposal-check", operation_id: caller.operation_id! } };
    const canonical = new Map<string, MemoryBackendCandidate>();
    // A suggestion made for another project is none of this one's business, and neither its limit nor its reminder.
    const earlier = (await records(candidateCaller, canonical)).filter(note => {
      const live = canonical.get(note.candidate_id);
      return sameSpaces(note.spaces, [here]) && (!live || !candidateExpired(live, ports.now().getTime()));
    });
    const work = workOf(caller);
    if (options.sources && !ports.promotions.sourceAllowed(caller.actor_id, options.sources))
      throw memoryErrors.forbidden("Forgotten source cannot form a new memory", { key: "workbench.memory.error.source-forgotten" });
    const replay = ports.operations.find(caller, "propose");
    const kept = ports.scopes.located(caller, { deciding: true });
    const formal = (caller.person ? await kept : await refusedAsNothing(kept)).filter(located => usedIn(located.meta.spaces, [here, MEMORY_EVERYWHERE]));
    // Clearing what a session learned does not say no to it: an accepted one, or its twin, may be suggested again. One turned down names no memory.
    const cleared = (item: MemoryCandidateRecord) => !!item.memory_id && ports.ledger.removed(item.memory_id);
    const alreadySuggested = (item: MemoryCandidateRecord) => item.state !== "expired" && !cleared(item) && sameSuggestion(item, text, input.supersedes);
    if (!replay && earlier.some(alreadySuggested)) throw memoryErrors.invalid("Memory already suggested", { key: "workbench.memory.error.already-suggested" }, { reason: "already-suggested" });
    if (!replay && formal.some(located => sameText(located.entry.text, text))) throw memoryErrors.invalid("Memory already kept", { key: "workbench.memory.error.already-kept" }, { reason: "already-kept" });
    if (!replay && work && earlier.filter(item => item.work?.work_id === work.work_id && item.state === "pending").length >= PENDING_PER_WORK)
      throw memoryErrors.limit("Pending suggestion limit reached for this work", { key: "workbench.memory.error.suggestion-limit", args: { count: PENDING_PER_WORK } }, { reason: "pending-full" });
    const target = input.supersedes ? formal.find(item => item.entry.memory_id === input.supersedes) : undefined;
    const formalExpiry = options.formal_expires_at === undefined ? target?.meta.expires_at ?? null : options.formal_expires_at;
    if (formalExpiry !== null && !Number.isFinite(Date.parse(formalExpiry))) throw memoryErrors.invalid("Invalid expiry for the proposed memory", { key: "workbench.settings-memory.choose-valid-expiry-time" });
    const retained: AgentMemoryMeta = options.classificationMeta ?? target?.entry.meta ?? newMemoryClassification(caller, formalExpiry);
    const mark = ports.operations.begin(caller, "propose", { kind: "propose", expected_version: 0,
      ...(input.supersedes ? { memory_id: input.supersedes } : {}), formal_expires_at: formalExpiry });
    const at = mark.at;
    const evidence = input.evidence ?? [{ kind: "work" as const, text: input.why.trim().slice(0, 200), ...(work ? { ref: { kind: "work", id: work.work_id } } : {}), at }];
    const facts = { kind: input.kind, source: "accepted" as MemorySource, basis: input.basis, evidence, applies: input.applies ?? {}, expires_at: null, approved_by: { by: "person" } as MemoryApproval,
      spaces: [here], character_id: input.character_id ?? null, plugin_id: caller.consumer === "plugin" ? caller.plugin_id ?? null : null };
    ports.preferences.assertFormation(caller.actor_id, here, input.from, options.gate === true);
    const classified = toEntryMeta({ ...facts, plugin_id: retained.namespace ?? facts.plugin_id }, retained);
    const why = input.why.trim().slice(0, 300);
    const held = await ports.backend.withCaller(candidateCaller).candidates.propose({ text, origin: why || `Suggestion · ${input.from}`, tags: [input.from, input.kind],
      meta: { ...classified, expires_at_ms: Math.min(formalExpiry ? Date.parse(formalExpiry) : Infinity, Date.parse(at) + CANDIDATE_TTL_MS) },
      ...(options.sources?.length ? { sources: [...options.sources] } : {}), expected_version: 0, operation_id: mark.operation_id, ...optSignal(caller.signal) });
    const fromPlugin = !caller.person && (reachesPlugin(caller) || caller.consumer === "plugin");
    const record: MemoryCandidateRecord = { candidate_id: held.candidate_id, version: held.version,
      ...(held.sources?.length ? { source_refs: held.sources.map(({ event_id, version }) => ({ event_id, version })) } : {}), actor_id: caller.actor_id, spaces: [here], character_id: input.character_id ?? null,
      formal_expires_at: formalExpiry, ...(fromPlugin ? { from_plugin: true as const } : {}), kind: input.kind, text, applies: input.applies ?? {}, basis: input.basis, why, ...(why ? { why_in_origin: true as const } : {}),
      from: input.from, work, hold_reason: input.hold_reason ?? looksLikeInstruction(text), supersedes: input.supersedes ?? null, card_id: new_card ? null : input.card_id ?? null, new_card, state: "pending", created_at: at, memory_id: null };
    ports.ledger.transaction(() => {
      if (ports.operations.find(caller, "propose")?.phase === "committed") return;
      ports.ledger.saveCandidate(record);
      ports.operations.committed(caller, mark, { candidate_id: held.candidate_id, version: held.version });
    });
    return waitingView(caller.actor_id, record, classified, target?.meta.spaces);
  };

  return {
    records,
    settle,
    waitsAlready: async (caller, candidateId) => {
      const keeper = keeperOf(caller), one = (await records(keeper)).find(item => item.candidate_id === candidateId && item.state === "pending");
      if (one) await settle({ ...keeper, work: one.work }, one, "expired");
    },
    saidByThem: async (caller, memory_id, { text, quotes }) => {
      const keeper = keeperOf(caller);
      const saysIt = (one: MemoryCandidateRecord) => sameSuggestion(one, text, null) || quotes.some(quote => sameWords(one.text, quote) && oneClause(quote)) || quotedFrom(one.text, quotes) && inOrder(one.text, text);
      for (const one of await records(keeper)) {
        if (one.state !== "pending" || one.candidate_id === memory_id || one.supersedes || !sameSpaces(one.spaces, [spaceOf(keeper)]) || !saysIt(one)) continue;
        await ports.beforeEffect?.();
        await settle({ ...keeper, work: one.work }, { ...one, memory_id }, "discarded");
      }
    },
    expire: async caller => {
      const canonical = new Map<string, MemoryBackendCandidate>(), listed = await ports.backend.withCaller(caller).candidates.list();
      const noted = new Set(ports.ledger.candidates(caller.actor_id).map(note => note.candidate_id));
      for (const record of await records(caller, canonical, listed)) {
        const waiting = canonical.get(record.candidate_id), expiring = ports.operations.child({ ...caller, operation_id: expiryOperation(record.candidate_id) }, "expire");
        const due = record.state === "pending" && (waiting ? candidateExpired(waiting, ports.now().getTime())
          : ports.operations.find(expiring, `expired:${record.candidate_id}`) !== undefined);
        if (!due) continue;
        await ports.beforeEffect?.(); caller.signal?.throwIfAborted();
        if (ports.isForgotten("memory-candidate", record.candidate_id)) continue;
        await settle(expiring, record, "expired");
      }
      // One formed again after the person turned it down, or beside its twin, was never noted: it lapses all the same.
      for (const entry of listed) if (!noted.has(entry.candidate_id) && candidateExpired(entry, ports.now().getTime()) && !ports.isForgotten("memory-candidate", entry.candidate_id)) {
        await ports.beforeEffect?.(); caller.signal?.throwIfAborted();
        await ports.backend.withCaller(caller).candidates.close({ candidate_id: entry.candidate_id, expected_version: entry.version,
          operation_id: `${expiryOperation(entry.candidate_id)}:unnoted`, ...optSignal(caller.signal) });
      }
    },
    list: async (caller, filter = {}) => {
      // A waiting suggestion is read as management by the store, which asks nothing about spaces, so what another space holds is left out here.
      if (!caller.person && caller.purpose === "task") caller = { ...caller, purpose: "management", source_use: undefined };
      const wanted = caller.person ? viewedSpaces(caller, filter.spaces) : [spaceOf(caller)];
      if (!caller.person && !ports.scopes.boundSpaces(caller).includes(spaceOf(caller))) return [];
      const out: MemoryCandidate[] = [], canonical = new Map<string, MemoryBackendCandidate>(), kept = ports.scopes.located, who = caller;
      let places: Map<string, MemorySpaces> | undefined;
      const placesOf = async (id: string) => (places ??= new Map((await (who.person ? kept(who) : refusedAsNothing(kept(who)))).map(({ entry, meta }) => [entry.memory_id, meta.spaces]))).get(id);
      for (const record of await records(caller, canonical)) {
        if (record.state !== "pending" || filter.work_id && record.work?.work_id !== filter.work_id || !usedIn(record.spaces, wanted)) continue;
        const live = canonical.get(record.candidate_id), facts = live && fromEntryMeta({ ...live, memory_id: live.candidate_id, updated_at_ms: live.created_at_ms });
        if (!live || !facts || candidateExpired(live, ports.now().getTime())) continue;
        if (!caller.person && (!sameSpaces(facts.spaces, [spaceOf(caller)]) || !readableBy(caller, facts))) continue;
        const view = waitingView(caller.actor_id, record, live.meta, record.supersedes ? await placesOf(record.supersedes) : undefined);
        if (caller.person && live.replacement) view.fixed_target_version = live.replacement.expected_version;
        out.push(view);
      }
      caller.signal?.throwIfAborted();
      if (!caller.person && !ports.scopes.boundSpaces(caller).includes(spaceOf(caller)))
        throw memoryErrors.forbidden("Memory access changed during read", { key: "workbench.memory.error.access-changed" });
      return out.filter(item => !ports.isForgotten("memory-candidate", item.candidate_id))
        .sort((a, b) => compareCodeUnits(a.created_at, b.created_at));
    },
    propose: async (caller, input, options = {}) => {
      assertFormationFacts(input.basis, input.evidence);
      const who = ports.operations.caller({ ...caller });
      const request = structuredClone(input), conditions = structuredClone(options);
      return ports.ledger.withProposalIntake(who.actor_id, () => admitProposal(who, spaceOf(who), request, conditions));
    },
    accept: async (caller, candidateId, input = {}) => {
      caller = ports.operations.caller(caller);
      personOnly(caller, "Only the person can accept a memory suggestion");
      const candidateScope = new Map<string, MemoryBackendCandidate>();
      let record = await ownCandidate(caller, candidateId, candidateScope);
      ports.preferences.assertEnabled(caller.actor_id, record.spaces);
      const original = ports.operations.find(caller, `accept:${candidateId}`);
      if (record.state !== "pending" && !original) throw memoryErrors.invalid("Suggestion is no longer pending",
        { key: record.state === "accepted" ? "workbench.memory.error.already-kept" : "workbench.memory.error.suggestion-missing" });
      const holder: MemoryCaller = { ...caller, work: record.work };
      const candidate = candidateScope.get(candidateId);
      if (!candidate && !original) throw memoryErrors.conflict("Suggestion no longer available", { key: "workbench.memory.error.suggestion-missing" });
      const backend = ports.backend.withCaller(holder), entries = (await ports.scopes.located(holder)).filter(one => sameSpaces(one.meta.spaces, record.spaces) && one.meta.character_id === record.character_id || one.entry.memory_id === record.supersedes || one.entry.memory_id === record.memory_id);
      // An earlier attempt settled it, on its own or into the memory it replaces: the suggestion's words are that memory's now.
      const settled = candidate ? undefined : entries.find(located => located.entry.memory_id === (original?.memory_id ?? record.memory_id));
      if (settled) record = suggestionFromMemory(record, settled.entry);
      const text = typeof input.text === "string" && input.text.trim() ? input.text.trim() : record.text;
      ports.preferences.assertEnabled(caller.actor_id, record.spaces);
      if (record.supersedes && (input.expected_version === undefined || input.expected_target_version === undefined))
        throw memoryErrors.conflict("Review the original before confirming this correction", { key: "workbench.memory.error.review-original" });
      if (original?.phase === "committed") {
        if (record.supersedes && ports.operations.find(caller, `accept-target:${candidateId}:${record.supersedes}`)?.expected_version !== input.expected_target_version)
          throw memoryErrors.conflict("Retry changed the original memory version", { key: "workbench.memory.error.retry-version" });
        const current = entries.find(one => one.entry.memory_id === original.result?.memory_id);
        if (!current || current.entry.version !== original.result?.memory_version || current.entry.text !== text
          || record.state !== "accepted" || record.memory_id !== current.entry.memory_id || record.version !== original.result?.version
          || input.expected_version !== undefined && input.expected_version !== original.expected_version)
          throw memoryErrors.conflict("Accepted suggestion result changed", { key: "workbench.memory.error.check-result" });
        ports.bindEditTargets?.([current.entry.memory_id]);
        for (const twin of duplicateSuggestions(holder, record, candidate ?? current.entry, candidateScope, text, true))
          await settle(holder, { ...twin, memory_id: current.entry.memory_id }, "discarded");
        if (ports.isForgotten("memory", current.entry.memory_id)) throw memoryErrors.conflict("Accepted memory was deleted", { key: "workbench.memory.error.forgotten" });
        return { candidate: candidateView(record), memory: ports.scopes.item(caller, current) };
      }
      // Only the words the person changed: the suggestion itself was checked when it was made.
      if (text !== record.text && (await backend.screen?.(text))?.vendor_key) throw vendorKeyRefused("Accepted words carry a provider key");
      const named = await withoutKeyedTitle(ports.backend, holder);
      const targetId = candidate?.replacement?.memory_id ?? original?.memory_id ?? record.supersedes;
      const target = targetId ? entries.find(one => one.entry.memory_id === targetId)
        : original ? undefined : entries.find(one => one.meta.kind === record.kind && one.meta.expires_at === record.formal_expires_at
          && isDeepStrictEqual(one.meta.applies, record.applies) && sameWords(one.entry.text, text));
      if (record.supersedes && target?.entry.memory_id !== record.supersedes)
        throw memoryErrors.conflict("Correction target is unavailable", { key: "workbench.memory.error.not-found" });
      if (targetId && !target) throw memoryErrors.conflict("Original suggestion target is unreadable", { key: "workbench.memory.error.check-result" });
      if (record.supersedes && target && candidate) {
        const now = ports.now();
        // A learned replacement stays bound to its original version even after another review.
        if (candidateExpired(candidate, now.getTime()) || isExpired(target.meta, now)
          || candidate.replacement && candidate.replacement.expected_version !== input.expected_target_version)
          throw memoryErrors.conflict("Correction expired", { key: "workbench.memory.error.correction-expired" });
        if (!candidate.replacement && target.entry.version !== input.expected_target_version)
          throw memoryErrors.conflict("Memory changed since review", { key: "workbench.memory.error.memory-changed" });
      }
      // The account of a matter still holds, and no other tells one of its messages by now.
      if (record.matter && !original && (!matterStands(record) || !ports.promotions.sourceAllowed(caller.actor_id, record.source_refs ?? []) || toldElsewhere(ports.ledger.candidates(caller.actor_id), ports.ledger, record.source_refs ?? [], target?.entry.memory_id)))
        throw memoryErrors.conflict("Another account tells the same message by now", { key: "workbench.memory.error.suggestion-changed" });
      if (target) ports.bindEditTargets?.([target.entry.memory_id]);
      const decision = ports.operations.begin(caller, `accept:${candidateId}`, { kind: "accept", asks: true,
        candidate_id: candidateId, ...(target ? { memory_id: target.entry.memory_id } : {}), expected_version: input.expected_version ?? record.version });
      if (input.expected_version !== undefined && input.expected_version !== decision.expected_version) throw memoryErrors.conflict("Retry changed the original suggestion version", { key: "workbench.memory.error.suggestion-changed" });
      const at = decision.at, origin = formatOrigin({ ...named, project_id: record.spaces[0]! }, record.spaces, "accepted", ports.date(at), { why: record.why });
      if (!target && record.formal_expires_at === undefined) throw memoryErrors.invalid("Suggestion lacks a retention decision", { key: "workbench.memory.error.suggestion-retention" });
      // An ordinary correction changes the words under the limits the person has chosen since.
      const limits = record.supersedes && !candidate?.replacement ? target?.meta : undefined;
      const formalExpiry = record.formal_expires_at === undefined || limits
        ? target?.meta.expires_at ?? null : record.formal_expires_at;
      const held = candidate?.meta ?? (original ? entries.find(one => one.entry.memory_id === candidateId)?.entry.meta : undefined);
      const added = record.new_card ? ports.cards.accepted(caller.actor_id, record.new_card, candidateId) : undefined, card = added ?? ports.cards.chosen(caller, record.card_id);
      const spaces = target?.meta.spaces ?? acceptedIn(caller, record, held, card);
      const facts = { kind: record.kind, source: "accepted" as MemorySource, basis: record.basis,
        evidence: [{ kind: "work" as const, text: record.why.slice(0, 200), ...(record.work ? { ref: { kind: "work", id: record.work.work_id } } : {}), at }],
        applies: limits?.applies ?? record.applies, expires_at: formalExpiry, approved_by: { by: "person" } as MemoryApproval,
        spaces, character_id: target ? target.meta.character_id : record.character_id, plugin_id: target?.meta.plugin_id ?? held?.namespace ?? null };
      let located: Located, change: MemoryChangeKind, revision: MemoryRevision;
      if (target) {
        const meta: MemoryMetaRecord = { ...target.meta, ...facts,
          evidence: evidenceAfter({ text: target.entry.text, evidence: target.meta.evidence }, text, facts.evidence), updated_at: at };
        const targetCondition = ports.operations.formal(caller, target, `accept-target:${candidateId}`, record.supersedes ? input.expected_target_version : candidate?.replacement?.expected_version);
        const entry = await backend.candidates.settleInto({ candidate_id: candidateId,
          candidate_expected_version: decision.expected_version!, operation_id: decision.operation_id, ...optSignal(caller.signal),
          target: { memory_id: target.entry.memory_id, expected_version: targetCondition.expected_version, change: { text, meta: toEntryMeta(meta, drawnMeta(target.entry.meta, { expires_at: formalExpiry, check_first: record.check_first, matter: !!record.matter })) } }, by: { by: "person" } });
        revision = { version: entry.version, change: "replaced", by: "person", at };
        located = { entry, meta: fromEntryMeta(entry)! };
        change = "replaced";
      } else {
        const entry = await backend.candidates.accept({ candidate_id: candidateId,
          expected_version: decision.expected_version!, operation_id: decision.operation_id, ...optSignal(caller.signal), text, origin, meta: toEntryMeta(facts, held && drawnMeta(held, { expires_at: formalExpiry, check_first: record.check_first })) });
        if (entry.version !== decision.expected_version! + 1) throw memoryErrors.conflict("A later revision superseded the accepted suggestion", { key: "workbench.memory.error.memory-changed" });
        revision = { version: entry.version, change: "created", by: "person", at };
        located = { entry, meta: fromEntryMeta(entry)! };
        change = "accepted";
      }
      if (change === "accepted" && located.entry.memory_id !== candidateId)
        throw memoryErrors.conflict("Cannot verify the committed suggestion link", { key: "workbench.memory.error.check-result" });
      const kept: MemoryCandidateRecord = { ...record, version: located.entry.version, text, state: "accepted", memory_id: located.entry.memory_id };
      const duplicates = duplicateSuggestions(holder, record, candidate ?? located.entry, candidateScope, text, false);
      ports.ledger.transaction(() => {
        ports.operations.committed(caller, decision, { memory_id: located.entry.memory_id, candidate_id: candidateId, version: kept.version, memory_version: located.entry.version });
        ports.promotions.link(caller.actor_id, located.entry.memory_id, candidate?.sources ?? record.source_refs ?? []);
        ports.ledger.addRevision(located.entry.memory_id, revision);
        if (change === "replaced") disableEarlierContentUndo(ports.ledger, located.entry.memory_id, located.entry.version);
        for (const twin of duplicates) ports.operations.candidate(holder, twin, "discarded");
        ports.recordChange(holder, { kind: change, spaces: located.meta.spaces, character_id: located.meta.character_id, memory_kind: located.meta.kind, expires_at: located.meta.expires_at, memory_id: located.entry.memory_id, text: located.entry.text,
          applied_version: located.entry.version, by: "person", rule: null,
          reason: basisReason(record.why), content: { reason: "basis" }, undo: null });
        ports.ledger.saveCandidate(kept);
        added?.make();
        if (card) ports.cards.file(caller.actor_id, card.card_id, [located.entry.memory_id]);
      });
      // Not turned down: the same words became this memory, and are forgotten with it.
      for (const twin of duplicates) await settle(holder, { ...twin, memory_id: located.entry.memory_id }, "discarded");
      if (ports.isForgotten("memory", located.entry.memory_id)) throw memoryErrors.conflict("Accepted memory was deleted", { key: "workbench.memory.error.forgotten" });
      return { candidate: candidateView(kept), memory: ports.scopes.item(caller, located) };
    },
    discard: async (caller, candidateId, expectedVersion) => {
      caller = ports.operations.caller(caller);
      personOnly(caller, "Only the person can discard a memory suggestion");
      const record = await ownCandidate(caller, candidateId), original = ports.operations.find(caller, `discarded:${candidateId}`);
      if (record.state !== "pending" && !original) throw memoryErrors.invalid("Suggestion no longer available", { key: "workbench.memory.error.suggestion-missing" });
      if (expectedVersion !== undefined && expectedVersion !== (original?.expected_version ?? record.version))
        throw memoryErrors.conflict("Suggestion changed since it was read", { key: "workbench.memory.error.suggestion-changed" });
      return { candidate: candidateView(await settle(caller, record, "discarded")) };
    },
    markKept: (actorId, candidateId, memoryId) => {
      const note = ports.ledger.candidates(actorId).find(item => item.candidate_id === candidateId);
      if (note) ports.ledger.saveCandidate({ ...note, state: "accepted", memory_id: memoryId });
    },
  };
}
