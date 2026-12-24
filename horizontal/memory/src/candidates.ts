import { isDeepStrictEqual } from "node:util";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import type { AgentMemoryMeta, AgentMemorySourceRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type {
  MemoryApplies, MemoryApproval, MemoryBasis, MemoryCandidate, MemoryCandidateRecord,
  MemoryChangeKind, MemoryChangeRecord, MemoryEvidence, MemoryEvidenceInput, MemoryItem,
  MemoryKind, MemoryLedgerPort, MemoryMetaRecord, MemoryRevision, MemoryScope, MemorySource,
} from "@molis-ai/molis-work-contracts/services/memory";
import { basisReason } from "./change-content.js";
import { candidateView, disableEarlierContentUndo, formatOrigin, fromAppliesWhen, fromEntryMeta, suggestionFromMemory, suggestionWithWords, toEntryMeta } from "./facts.js";
import type { MemoryPromotionApi } from "./forgetting.js";
import type { MemoryOperations } from "./operations.js";
import { assertFormationFacts, assertManagedMemorySession, belongsToMemorySession, CANDIDATE_TTL_MS, candidateExpired, callerClassAllowed, newMemoryClassification } from "./policy.js";
import { consumerAccess, type MemoryPreferencesApi } from "./preferences.js";
import type { Located, MemoryScopeCommandsApi } from "./scope-commands.js";
import { learnedInSession } from "./forgetting.js";
import { isErrorCode, memoryErrors, optSignal, personOnly, placeOf, refusedAsNothing, sdkScope, vendorKeyRefused, type MemoryBackendCandidate, type MemoryBackendEntry, type MemoryBackendPort, type MemoryCaller, type MemorySourceSession } from "./support.js";
import { suggestionFingerprint } from "./storage/memory-ledger.js";
import { looksLikeInstruction, sameText, sameWords } from "./text.js";

const PENDING_PER_WORK = 3;
/** The same words already suggested; a correction only counts against another correction of the same memory. */
export const sameSuggestion = (note: MemoryCandidateRecord, text: string, supersedes: string | null | undefined): boolean =>
  note.fingerprint === suggestionFingerprint(text) && (!supersedes || note.supersedes === supersedes);
const expiryOperation = (scope: MemoryScope, owner: string, candidate: string) => `candidate-expiry:${scope}:${owner}:${candidate}`;

export interface ProposalInput {
  scope: MemoryScope; text: string; kind: MemoryKind; applies?: MemoryApplies; basis: MemoryBasis; why: string;
  from: MemoryCandidate["from"]; hold_reason?: string | null; supersedes?: string | null; evidence?: MemoryEvidenceInput[];
}
export interface ProposalOptions {
  gate?: boolean; classificationMeta?: Pick<AgentMemoryMeta, "classification" | "session_ref" | "namespace">;
  formal_expires_at?: string | null; sources?: readonly AgentMemorySourceRef[]; combines?: string;
}

export interface MemoryCandidatesApi {
  records(caller: MemoryCaller, scope: MemoryScope, owner: string, canonical?: Map<string, MemoryBackendCandidate>, listed?: readonly MemoryBackendCandidate[]): Promise<MemoryCandidateRecord[]>;
  settle(caller: MemoryCaller, record: MemoryCandidateRecord, state: "discarded" | "expired"): Promise<MemoryCandidateRecord>;
  expire(caller: MemoryCaller, scope: MemoryScope, owner: string): Promise<void>;
  list(caller: MemoryCaller, filter?: { scope?: MemoryScope | "all"; work_id?: string; anywhere?: boolean }): Promise<MemoryCandidate[]>;
  propose(caller: MemoryCaller, input: ProposalInput, options?: ProposalOptions): Promise<MemoryCandidate>;
  accept(caller: MemoryCaller, candidateId: string, input?: { text?: string; expected_version?: number }): Promise<{ candidate: MemoryCandidate; memory: MemoryItem | null }>;
  discard(caller: MemoryCaller, candidateId: string, expectedVersion?: number): Promise<{ candidate: MemoryCandidate }>;
  markKept(actorId: string, candidateId: string, memoryId: string): void;
}

/** SDK candidate facts, conditional proposal/accept/discard/expiry decisions and ledger projections. */
export function createMemoryCandidates(ports: {
  backend: MemoryBackendPort; ledger: MemoryLedgerPort; operations: MemoryOperations;
  scopes: MemoryScopeCommandsApi; preferences: MemoryPreferencesApi; promotions: MemoryPromotionApi;
  sourceSession?: MemorySourceSession; beforeEffect?(): void | Promise<void>;
  bindEditTargets?(ids: readonly string[], effect?: "local_write" | "destructive"): void;
  now(): Date; date(at?: string): string;
  isForgotten(scope: MemoryScope, owner: string, kind: "memory" | "memory-candidate", id: string): boolean;
  recordChange(caller: MemoryCaller, input: { kind: MemoryChangeKind; scope: MemoryScope; owner: string; project_id?: string | null; memory_id: string | null; text: string;
    by: "person"; rule: string | null; policy?: undefined; trigger_evidence?: MemoryEvidence[]; reason: string | null; undo: null; applied_version?: number;
    content?: MemoryChangeRecord["content"] }): MemoryChangeRecord;
}): MemoryCandidatesApi {
  const records = async (caller: MemoryCaller, scope: MemoryScope, owner: string, canonical?: Map<string, MemoryBackendCandidate>,
    listed?: readonly MemoryBackendCandidate[]): Promise<MemoryCandidateRecord[]> => {
    const backend = ports.backend.withCaller(caller);
    const read = <T>(rows: Promise<readonly T[]>) => caller.person ? rows : refusedAsNothing(rows);
    const held = new Map((listed ?? await read(backend.candidates.list(scope, owner))).map(item => [item.candidate_id, item]));
    let formal: Map<string, MemoryBackendEntry> | undefined;
    const out: MemoryCandidateRecord[] = [];
    for (const note of ports.ledger.candidates(caller.actor_id).filter(item => item.scope === scope && item.owner === owner)) {
      if (ports.isForgotten(scope, owner, "memory-candidate", note.candidate_id)) continue;
      let found = held.get(note.candidate_id);
      if (!found && note.state === "pending" && (!caller.person || caller.memory_session)) {
        try { found = await backend.candidates.get({ scope, owner, candidate_id: note.candidate_id, ...optSignal(caller.signal) }); }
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
      formal ??= new Map((await read(backend.list(scope, owner))).map(entry => [entry.memory_id, entry]));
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

  const settle = async (caller: MemoryCaller, record: MemoryCandidateRecord, state: "discarded" | "expired"): Promise<MemoryCandidateRecord> => {
    caller = ports.operations.caller(caller.person && caller.project_id === null ? { ...caller, project_id: record.project_id } : caller);
    const where = { scope: record.scope, owner: record.owner, candidate_id: record.candidate_id, ...ports.operations.candidate(caller, record, state) };
    await ports.backend.withCaller(caller).candidates.close(where);
    const next: MemoryCandidateRecord = { ...record, state, version: where.expected_version + 1 };
    ports.ledger.saveCandidate(next);
    return next;
  };

  const ownCandidate = async (caller: MemoryCaller, candidateId: string, canonical = new Map<string, MemoryBackendCandidate>()): Promise<MemoryCandidateRecord> => {
    const note = ports.ledger.candidates(caller.actor_id).find(item => item.candidate_id === candidateId);
    if (!note) throw memoryErrors.not_found("Suggestion not found", { key: "workbench.memory.error.suggestion-missing" });
    const holder = caller.person && caller.project_id === null ? { ...caller, project_id: note.project_id } : caller;
    const record = (await records(holder, note.scope, note.owner, canonical)).find(item => item.candidate_id === candidateId);
    if (!record) throw memoryErrors.not_found("Suggestion not found", { key: "workbench.memory.error.suggestion-missing" });
    const held = canonical.get(candidateId);
    if (held) assertManagedMemorySession(caller, held.meta);
    return record;
  };

  const duplicateSuggestions = (caller: MemoryCaller, record: MemoryCandidateRecord, original: Pick<MemoryBackendCandidate, "meta"> & { replacement?: MemoryBackendCandidate["replacement"] },
    candidates: ReadonlyMap<string, MemoryBackendCandidate>, text: string, resume: boolean): MemoryCandidateRecord[] => {
    const pending: MemoryCandidateRecord[] = [];
    for (const note of ports.ledger.candidates(caller.actor_id)) {
      if (note.candidate_id === record.candidate_id || note.state !== "pending" || note.scope !== record.scope || note.owner !== record.owner
        || note.kind !== record.kind || note.formal_expires_at !== record.formal_expires_at || note.supersedes !== record.supersedes
      ) continue;
      if (ports.isForgotten(note.scope, note.owner, "memory-candidate", note.candidate_id)) continue;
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

  const admitProposal = async (caller: MemoryCaller, where: ReturnType<typeof placeOf>, input: ProposalInput, options: ProposalOptions): Promise<MemoryCandidate> => {
    caller.signal?.throwIfAborted();
    ports.preferences.assertFormation(caller.actor_id, where, input.from, options.gate === true);
    const text = input.text.trim();
    if (!text) throw memoryErrors.invalid("Memory text is empty", { key: "workbench.memory.error.text-required" });
    const candidateCaller: MemoryCaller = { ...caller, purpose: "management", source_use: caller.source_use ?? "explicit",
      candidate_access: { purpose: "proposal-check", operation_id: caller.operation_id!, scope: sdkScope(input.scope), owner: where.owner } };
    const canonical = new Map<string, MemoryBackendCandidate>();
    let earlier = (await records(candidateCaller, input.scope, where.owner, canonical)).filter(note => {
      const live = canonical.get(note.candidate_id);
      return !live || !candidateExpired(live, ports.now().getTime());
    });
    const work = caller.work ?? null;
    if (options.sources && !ports.promotions.sourceAllowed(caller.actor_id, input.scope, where.owner, options.sources))
      throw memoryErrors.forbidden("Forgotten source cannot form a new memory", { key: "workbench.memory.error.source-forgotten" });
    const replay = ports.operations.find(caller, "propose");
    const prior = options.combines ? (await ports.backend.withCaller(candidateCaller).candidates.list(input.scope, where.owner)).find(item => item.candidate_id === options.combines) : undefined;
    const combines = prior?.sources?.length && options.sources
      && prior.sources.every(old => options.sources!.some(ref => ref.event_id === old.event_id && ref.version === old.version))
      && options.sources.some(ref => !prior.sources!.some(old => old.event_id === ref.event_id))
      && earlier.some(note => note.candidate_id === prior.candidate_id && sameText(note.text, text) && note.kind === input.kind && isDeepStrictEqual(note.applies, input.applies ?? {}));
    if (options.combines && !combines && !replay) throw memoryErrors.conflict("Combining sources requires a current suggestion and an independent original", { key: "common.error.conflict" });
    const kept = ports.scopes.located(caller, input.scope, where.owner);
    const formal = caller.person ? await kept : await refusedAsNothing(kept);
    const prefs = ports.scopes.prefsAt(caller.actor_id, where), keptMeta = new Map(formal.map(located => [located.entry.memory_id, located.entry.meta]));
    earlier = earlier.filter(note => caller.person || callerClassAllowed(prefs, caller, input.scope,
      canonical.get(note.candidate_id)?.meta ?? (note.memory_id ? keptMeta.get(note.memory_id) : undefined) ?? { kind: note.kind, classification: null }, "formation"));
    // Clearing what a session learned does not say no to it: an accepted one, or its twin, may be suggested again. One turned down names no memory.
    const cleared = (item: MemoryCandidateRecord) => !!item.memory_id && ports.ledger.removed(item.memory_id);
    const alreadySuggested = (item: MemoryCandidateRecord) => item.state !== "expired" && !cleared(item) && !(combines && item.candidate_id === options.combines) && sameSuggestion(item, text, input.supersedes);
    if (!replay && earlier.some(alreadySuggested)) throw memoryErrors.invalid("Memory already suggested", { key: "workbench.memory.error.already-suggested" }, { reason: "already-suggested" });
    if (!replay && formal.some(located => sameText(located.entry.text, text))) throw memoryErrors.invalid("Memory already kept", { key: "workbench.memory.error.already-kept" }, { reason: "already-kept" });
    if (!replay && work && earlier.filter(item => item.work?.work_id === work.work_id && item.state === "pending").length >= PENDING_PER_WORK)
      throw memoryErrors.limit("Pending suggestion limit reached for this work", { key: "workbench.memory.error.suggestion-limit", args: { count: PENDING_PER_WORK } }, { reason: "pending-full" });
    const target = input.supersedes ? formal.find(item => item.entry.memory_id === input.supersedes) : undefined;
    const formalExpiry = options.formal_expires_at === undefined ? target?.meta.expires_at ?? null : options.formal_expires_at;
    if (formalExpiry !== null && !Number.isFinite(Date.parse(formalExpiry))) throw memoryErrors.invalid("Invalid expiry for the proposed memory", { key: "workbench.settings-memory.choose-valid-expiry-time" });
    const retained: AgentMemoryMeta = options.classificationMeta ?? target?.entry.meta ?? newMemoryClassification(caller, formalExpiry);
    const mark = ports.operations.begin(caller, "propose", { kind: "propose", scope: input.scope, owner: where.owner, expected_version: 0,
      ...(input.supersedes ? { memory_id: input.supersedes } : {}), formal_expires_at: formalExpiry });
    const at = mark.at;
    const evidence = input.evidence ?? [{ kind: "work" as const, text: input.why.trim().slice(0, 200), ...(work ? { ref: { kind: "work", id: work.work_id } } : {}), at }];
    const facts = { kind: input.kind, source: "accepted" as MemorySource, basis: input.basis, evidence, applies: input.applies ?? {}, expires_at: null, approved_by: { by: "person" } as MemoryApproval,
      plugin_id: caller.consumer === "plugin" ? caller.plugin_id ?? null : null };
    ports.preferences.assertFormation(caller.actor_id, where, input.from, options.gate === true);
    const classified = toEntryMeta({ ...facts, plugin_id: retained.namespace ?? facts.plugin_id }, retained);
    if (!caller.person && !callerClassAllowed(ports.scopes.prefsAt(caller.actor_id, where), caller, input.scope, classified, "formation"))
      throw memoryErrors.forbidden("Suggestions disabled for this memory class", { key: "workbench.memory.error.class-off" });
    const why = input.why.trim().slice(0, 300);
    const held = await ports.backend.withCaller(candidateCaller).candidates.propose({ scope: input.scope, owner: where.owner, text, origin: why || `Suggestion · ${input.from}`, tags: [input.from, input.kind],
      meta: { ...classified, expires_at_ms: Math.min(formalExpiry ? Date.parse(formalExpiry) : Infinity, Date.parse(at) + CANDIDATE_TTL_MS) },
      ...(options.sources?.length ? { sources: [...options.sources] } : {}), expected_version: 0, operation_id: mark.operation_id, ...optSignal(caller.signal) });
    const record: MemoryCandidateRecord = { candidate_id: held.candidate_id, version: held.version,
      ...(held.sources?.length ? { source_refs: held.sources.map(({ event_id, version }) => ({ event_id, version })) } : {}), actor_id: caller.actor_id, owner: where.owner, scope: input.scope,
      project_id: where.project, formal_expires_at: formalExpiry, kind: input.kind, text, applies: input.applies ?? {}, basis: input.basis, why, ...(why ? { why_in_origin: true as const } : {}),
      from: input.from, work, hold_reason: input.hold_reason ?? looksLikeInstruction(text), supersedes: input.supersedes ?? null, state: "pending", created_at: at, memory_id: null };
    ports.ledger.transaction(() => {
      if (ports.operations.find(caller, "propose")?.phase === "committed") return;
      ports.ledger.saveCandidate(record);
      ports.operations.committed(caller, mark, { candidate_id: held.candidate_id, version: held.version });
    });
    return candidateView(record);
  };

  return {
    records,
    settle,
    expire: async (caller, scope, owner) => {
      const canonical = new Map<string, MemoryBackendCandidate>(), listed = await ports.backend.withCaller(caller).candidates.list(scope, owner);
      const noted = new Set(ports.ledger.candidates(caller.actor_id).map(note => note.candidate_id));
      for (const record of await records(caller, scope, owner, canonical, listed)) {
        const waiting = canonical.get(record.candidate_id), expiring = ports.operations.child({ ...caller, operation_id: expiryOperation(scope, owner, record.candidate_id) }, "expire");
        const due = record.state === "pending" && (waiting ? candidateExpired(waiting, ports.now().getTime())
          : ports.operations.find(expiring, `expired:${record.candidate_id}`) !== undefined);
        if (!due) continue;
        await ports.beforeEffect?.(); caller.signal?.throwIfAborted();
        if (ports.isForgotten(scope, owner, "memory-candidate", record.candidate_id)) continue;
        await settle(expiring, record, "expired");
      }
      // One formed again after the person turned it down, or beside its twin, was never noted: it lapses all the same.
      for (const entry of listed) if (!noted.has(entry.candidate_id) && candidateExpired(entry, ports.now().getTime()) && !ports.isForgotten(scope, owner, "memory-candidate", entry.candidate_id)) {
        await ports.beforeEffect?.(); caller.signal?.throwIfAborted();
        await ports.backend.withCaller(caller).candidates.close({ scope, owner, candidate_id: entry.candidate_id, expected_version: entry.version,
          operation_id: `${expiryOperation(scope, owner, entry.candidate_id)}:unnoted`, ...optSignal(caller.signal) });
      }
    },
    list: async (caller, filter = {}) => {
      if (!caller.person && caller.purpose === "task") caller = { ...caller, purpose: "management", source_use: undefined };
      const anywhere = filter.anywhere === true && caller.person === true;
      const owners = new Map(ports.scopes.scopesFor(caller, filter.scope && filter.scope !== "all" ? [filter.scope] : undefined, true).map(where => [`${where.scope}:${where.owner}`, where]));
      if (anywhere) for (const note of ports.ledger.candidates(caller.actor_id)) owners.set(`${note.scope}:${note.owner}`, { scope: note.scope, owner: note.owner, project: note.project_id });
      const out: MemoryCandidate[] = [], targets: Array<{ scope: MemoryScope; owner: string; project: string | null; entry: MemoryBackendCandidate }> = [];
      for (const where of owners.values()) {
        if (!caller.person && !consumerAccess(ports.scopes.prefsAt(caller.actor_id, where), caller.consumer, caller.plugin_id).allowed) continue;
        const holder = anywhere ? { ...caller, project_id: where.project } : caller, canonical = new Map<string, MemoryBackendCandidate>();
        for (const record of await records(holder, where.scope, where.owner, canonical)) {
          if (record.state !== "pending" || filter.work_id && record.work?.work_id !== filter.work_id) continue;
          const live = canonical.get(record.candidate_id);
          if (!live || candidateExpired(live, ports.now().getTime())) continue;
          targets.push({ scope: where.scope, owner: where.owner, project: where.project ?? null, entry: live });
          out.push(candidateView(record));
        }
      }
      caller.signal?.throwIfAborted();
      if (!caller.person && targets.some(row => {
        const prefs = ports.scopes.prefsAt(caller.actor_id, row);
        return !consumerAccess(prefs, caller.consumer, caller.plugin_id).allowed || !callerClassAllowed(prefs, caller, row.scope, row.entry.meta, caller.source_use ? "formation" : "task");
      })) throw memoryErrors.forbidden("Memory class permissions changed during read", { key: "workbench.memory.error.access-changed" });
      return out.filter(item => ![...owners.values()].some(where => ports.isForgotten(where.scope, where.owner, "memory-candidate", item.candidate_id)))
        .sort((a, b) => compareCodeUnits(a.created_at, b.created_at));
    },
    propose: async (caller, input, options = {}) => {
      assertFormationFacts(input.basis, input.evidence);
      const who = ports.operations.caller({ ...caller }), where = placeOf(who, input.scope);
      const request = structuredClone(input), conditions = structuredClone(options);
      return ports.ledger.withProposalIntake(where.scope, where.owner, () => admitProposal(who, where, request, conditions));
    },
    accept: async (caller, candidateId, input = {}) => {
      caller = ports.operations.caller(caller);
      personOnly(caller, "Only the person can accept a memory suggestion");
      const candidateScope = new Map<string, MemoryBackendCandidate>();
      let record = await ownCandidate(caller, candidateId, candidateScope);
      ports.preferences.assertEnabled(caller.actor_id, { ...record, project: record.project_id });
      const original = ports.operations.find(caller, `accept:${candidateId}`);
      if (record.state !== "pending" && !original) throw memoryErrors.invalid("Suggestion is no longer pending",
        { key: record.state === "accepted" ? "workbench.memory.error.already-kept" : "workbench.memory.error.suggestion-missing" });
      const holder: MemoryCaller = { ...caller, project_id: record.project_id ?? caller.project_id, work: record.work };
      const candidate = candidateScope.get(candidateId);
      if (!candidate && !original) throw memoryErrors.conflict("Suggestion no longer available", { key: "workbench.memory.error.suggestion-missing" });
      const backend = ports.backend.withCaller(holder), entries = await ports.scopes.located(holder, record.scope, record.owner);
      // An earlier attempt settled it, on its own or into the memory it replaces: the suggestion's words are that memory's now.
      const settled = candidate ? undefined : entries.find(located => located.entry.memory_id === (original?.memory_id ?? record.memory_id));
      if (settled) record = suggestionFromMemory(record, settled.entry);
      const text = typeof input.text === "string" && input.text.trim() ? input.text.trim() : record.text;
      ports.preferences.assertEnabled(caller.actor_id, { ...record, project: record.project_id });
      if (original?.phase === "committed") {
        const current = entries.find(one => one.entry.memory_id === original.result?.memory_id);
        if (!current || current.entry.version !== original.result?.memory_version || current.entry.text !== text
          || record.state !== "accepted" || record.memory_id !== current.entry.memory_id || record.version !== original.result?.version
          || input.expected_version !== undefined && input.expected_version !== original.expected_version)
          throw memoryErrors.conflict("Accepted suggestion result changed", { key: "workbench.memory.error.check-result" });
        ports.bindEditTargets?.([current.entry.memory_id]);
        for (const twin of duplicateSuggestions(holder, record, candidate ?? current.entry, candidateScope, text, true))
          await settle(holder, { ...twin, memory_id: current.entry.memory_id }, "discarded");
        if (ports.isForgotten(record.scope, record.owner, "memory", current.entry.memory_id)) throw memoryErrors.conflict("Accepted memory was deleted", { key: "workbench.memory.error.forgotten" });
        return { candidate: candidateView(record), memory: ports.scopes.item(current) };
      }
      // Only the words the person changed: the suggestion itself was checked when it was made.
      if (text !== record.text && (await backend.screen?.(text))?.vendor_key) throw vendorKeyRefused("Accepted words carry a provider key");
      const target = candidate?.replacement ? entries.find(located => located.entry.memory_id === candidate.replacement!.memory_id) : original
        ? (original.memory_id ? entries.find(located => located.entry.memory_id === original.memory_id) : undefined)
        : (record.supersedes ? entries.find(located => located.entry.memory_id === record.supersedes) : undefined)
          ?? entries.find(located => located.meta.kind === record.kind && located.meta.expires_at === record.formal_expires_at
            && isDeepStrictEqual(located.meta.applies, record.applies) && sameWords(located.entry.text, text));
      if ((original?.memory_id || candidate?.replacement) && !target) throw memoryErrors.conflict("Original suggestion target is unreadable", { key: "workbench.memory.error.check-result" });
      if (target) ports.bindEditTargets?.([target.entry.memory_id]);
      const decision = ports.operations.begin(caller, `accept:${candidateId}`, { kind: "accept", asks: true, scope: record.scope, owner: record.owner,
        candidate_id: candidateId, ...(target ? { memory_id: target.entry.memory_id } : {}), expected_version: input.expected_version ?? record.version });
      if (input.expected_version !== undefined && input.expected_version !== decision.expected_version) throw memoryErrors.conflict("Retry changed the original suggestion version", { key: "workbench.memory.error.suggestion-changed" });
      const at = decision.at, origin = formatOrigin(holder, record.scope, "accepted", ports.date(at), { why: record.why });
      if (!target && record.formal_expires_at === undefined) throw memoryErrors.invalid("Suggestion lacks a retention decision", { key: "workbench.memory.error.suggestion-retention" });
      const formalExpiry = record.formal_expires_at === undefined ? target?.meta.expires_at ?? null : record.formal_expires_at;
      const held = candidate?.meta ?? (original ? entries.find(one => one.entry.memory_id === candidateId)?.entry.meta : undefined);
      const facts = { kind: record.kind, source: "accepted" as MemorySource, basis: record.basis,
        evidence: [{ kind: "work" as const, text: record.why.slice(0, 200), ...(record.work ? { ref: { kind: "work", id: record.work.work_id } } : {}), at }],
        applies: record.applies, expires_at: formalExpiry, approved_by: { by: "person" } as MemoryApproval, plugin_id: target?.meta.plugin_id ?? held?.namespace ?? null };
      let located: Located, change: MemoryChangeKind, revision: MemoryRevision;
      if (target) {
        const meta: MemoryMetaRecord = { ...target.meta, ...facts,
          evidence: [...new Map([...target.meta.evidence, ...facts.evidence].map(item => [JSON.stringify(item), item])).values()].slice(-6), updated_at: at };
        const targetCondition = ports.operations.formal(caller, target, `accept-target:${candidateId}`, candidate?.replacement?.expected_version);
        const entry = await backend.candidates.settleInto({ scope: record.scope, owner: record.owner, candidate_id: candidateId,
          candidate_expected_version: decision.expected_version!, operation_id: decision.operation_id, ...optSignal(caller.signal),
          target: { memory_id: target.entry.memory_id, expected_version: targetCondition.expected_version, change: { text, meta: toEntryMeta(meta, target.entry.meta) } }, by: { by: "person" } });
        revision = { version: entry.version, change: "replaced", by: "person", at };
        located = { scope: record.scope, owner: record.owner, project: record.project_id, entry, meta: fromEntryMeta({ ...entry, scope: record.scope, owner: record.owner })! };
        change = "replaced";
      } else {
        const entry = await backend.candidates.accept({ scope: record.scope, owner: record.owner, candidate_id: candidateId,
          expected_version: decision.expected_version!, operation_id: decision.operation_id, ...optSignal(caller.signal), text, origin, meta: toEntryMeta(facts, held) });
        if (entry.version !== decision.expected_version! + 1) throw memoryErrors.conflict("A later revision superseded the accepted suggestion", { key: "workbench.memory.error.memory-changed" });
        revision = { version: entry.version, change: "created", by: "person", at };
        located = { scope: record.scope, owner: record.owner, project: record.project_id, entry, meta: fromEntryMeta({ ...entry, scope: record.scope, owner: record.owner })! };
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
        ports.recordChange(holder, { kind: change, scope: record.scope, owner: record.owner, project_id: record.project_id, memory_id: located.entry.memory_id, text: located.entry.text,
          applied_version: located.entry.version, by: "person", rule: null,
          reason: basisReason(record.why), content: { reason: "basis" }, undo: null });
        ports.ledger.saveCandidate(kept);
      });
      // Not turned down: the same words became this memory, and are forgotten with it.
      for (const twin of duplicates) await settle(holder, { ...twin, memory_id: located.entry.memory_id }, "discarded");
      if (ports.isForgotten(record.scope, record.owner, "memory", located.entry.memory_id)) throw memoryErrors.conflict("Accepted memory was deleted", { key: "workbench.memory.error.forgotten" });
      return { candidate: candidateView(kept), memory: ports.scopes.item(located) };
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
