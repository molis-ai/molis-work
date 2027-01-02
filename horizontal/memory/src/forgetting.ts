import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import type {
  AgentMemoryCaller, AgentMemoryEntry, AgentMemoryMeta, AgentMemoryPromotion,
  AgentMemoryPromotionRequest, AgentMemorySourceRef,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  MEMORY_EVERYWHERE, MEMORY_KINDS, type MemoryChangeRecord, type MemoryForgettingDecision, type MemoryForgettingFacts, type MemoryKind,
  type MemoryLedgerPort, type MemoryPrefs,
} from "@molis-ai/molis-work-contracts/services/memory";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { fromEntryMeta, isMergedAway, mergedInto } from "./facts.js";
import { createMemoryOperations, recordingBackend, type MemoryOperations } from "./operations.js";
import { personOriginals } from "./formation.js";
import { accountsOf, matterStands, noteEditedAccounts, toldElsewhere } from "./matters.js";
import { createPatternBasis, patternsOn } from "./pattern-basis.js";
import { automaticMemoryHold, isMatter, MEMORY_GATE_POLICY, MEMORY_GATE_VERSION, memoryGateRuleText, quotesOf } from "./policy.js";
import { formationAllowed, projectPrefsKey } from "./preferences.js";
import { cardMemorySpaces, sameSpaces, spaceOf, usedIn } from "./spaces.js";
import { isErrorCode, memoryErrors, optSignal, type MemoryBackendCandidate, type MemoryBackendEntry, type MemoryBackendPort, type MemoryCaller, type MemorySourceSession } from "./support.js";
import { isSpaceClearPlan, readTask, saveTask, type SpaceClearPlan } from "./tasks.js";

type Selection = readonly { memory_id: string; version: number }[];
type Fixed = Pick<MemoryForgettingDecision, "selection_mode" | "memories" | "candidates" | "source_event_ids">;

/* ---- Source links, session attribution & promotion gate ---- */

/**
 * A long-term memory or suggestion that was learned from what the person said in this business session (its sources name the
 * session), as opposed to one classified as the session's own (`session_ref`).
 */
export function learnedInSession(caller: Pick<MemoryCaller, "memory_session">, meta: AgentMemoryMeta, refs: readonly AgentMemorySourceRef[],
  sourceSession: MemorySourceSession | undefined): boolean {
  const session = caller.memory_session?.session.session_id;
  return !!session && !!sourceSession && !meta.session_ref && meta.classification?.lifecycle !== "session"
    && refs.some(ref => sourceSession(ref) === session);
}

export interface MemoryPromotionApi {
  readonly capability: AgentMemoryPromotion;
  sourceAllowed(actor: string, refs: readonly AgentMemorySourceRef[]): boolean;
  /** What the memories the person forgot rest on, by the events' ids. */
  forgottenSources(actor: string): string[];
  linked(actor: string, memory: string): readonly AgentMemorySourceRef[];
  link(actor: string, memory: string, refs: readonly AgentMemorySourceRef[]): void;
  recordPromoted(caller: Pick<AgentMemoryCaller, "actor_id"> & { session_id?: string }, input: {
    operation_id: string; candidate_id: string;
    entry: Omit<AgentMemoryEntry, "scope" | "owner">; before_version?: number; policy: { policy: string; version: number }; at: string;
  }): MemoryChangeRecord;
}

/**
 * App approval policy for automatic memories. The SDK commits a promotion in one step once `decide` says so; the memory
 * service then records the change and its undo here, after that call returns.
 */
export function createMemoryPromotion(ports: {
  ledger: MemoryLedgerPort; now(): Date;
  prefsIn(actor: string, space: string): MemoryPrefs;
  /** Whether the person had what is filed on that card used everywhere. */
  cardEverywhere(actor: string, cardId: string): boolean;
}): MemoryPromotionApi {
  /** A message whose memory the person forgot forms nothing again, wherever that memory was used: the decision itself says so, for good. */
  const forgottenSources = (actor: string) => {
    const { decisions, leaving } = ports.ledger.forgetting.read();
    return [...decisions.flatMap(one => one.actor_id === actor ? one.source_event_ids : []), ...leaving.flatMap(id => ports.ledger.sources(actor, id).map(source => source.event_id))];
  };
  const sourceAllowed = (actor: string, refs: readonly AgentMemorySourceRef[]) => {
    const forgotten = forgottenSources(actor);
    return !refs.some(ref => forgotten.includes(ref.event_id));
  };
  const link = (actor: string, memory: string, refs: readonly AgentMemorySourceRef[]) => {
    if (ports.ledger.forgetting.read().decisions.some(one => one.memories.some(item => item.memory_id === memory)))
      throw memoryErrors.conflict("Cannot attach sources to a forgotten memory", { key: "workbench.memory.error.forgotten" });
    if (refs.length) ports.ledger.addSources(actor, memory, refs, ports.now().toISOString());
  };
  const decide = (caller: AgentMemoryCaller, request: AgentMemoryPromotionRequest): "promote" | "hold" => {
    request.signal?.throwIfAborted();
    const entry = request.proposed, meta = request.desired.change.meta, here = spaceOf(caller), prefs = ports.prefsIn(caller.actor_id, here);
    // What an AI keeps by itself is used only where it was said, or everywhere on a card the person has set so: anything else waits for them (decision 122 ③).
    const notes = ports.ledger.candidates(caller.actor_id), note = notes.find(one => one.candidate_id === entry.candidate_id), card = note?.card_id;
    const spaces = request.desired.target ? [here] : cardMemorySpaces(caller, meta?.kind, here, Boolean(card && ports.cardEverywhere(caller.actor_id, card)));
    if (caller.source_use !== "learning" || request.policy !== MEMORY_GATE_POLICY || request.version !== MEMORY_GATE_VERSION || !prefs.enabled
      || !formationAllowed(ports.prefsIn(caller.actor_id, MEMORY_EVERYWHERE), prefs) || !prefs.learn_from_work
      || !meta || !MEMORY_KINDS.includes(meta.kind as MemoryKind) || meta.source !== "auto" || !isDeepStrictEqual(meta.approved_by, { by: "policy", policy: MEMORY_GATE_POLICY, version: MEMORY_GATE_VERSION })
      || !sameSpaces(meta.applies_when?.spaces ?? [], spaces) || !sourceAllowed(caller.actor_id, request.sources)) return "hold";
    const target = request.desired.target?.memory_id;
    if (target && (ports.ledger.removed(target)
      || ports.ledger.forgetting.read().decisions.some(one => one.memories.some(item => item.memory_id === target)))) return "hold";
    // The account of a matter rests on more than one round, and each of its messages on no other account that is still kept.
    if (isMatter(entry.meta) && (!note || !matterStands(note) || !isDeepStrictEqual(note.source_refs!.map(one => one.event_id), request.sources.map(one => one.event_id))
      || toldElsewhere(notes, ports.ledger, request.sources, target))) return "hold";
    const text = request.desired.change.text ?? entry.text;
    if (text !== entry.text || !isDeepStrictEqual(meta.classification?.scenes, entry.meta.classification?.scenes)
      || meta.namespace !== entry.meta.namespace || !isDeepStrictEqual({ ...meta.applies_when, spaces: undefined }, { ...entry.meta.applies_when, spaces: undefined })) return "hold";
    const originals = personOriginals(caller.actor_id, request.sources);
    return originals.length === request.sources.length && !automaticMemoryHold({ text, quotes: quotesOf(entry.meta), originals: originals.map(source => source.text), enabled: prefs.auto }) ? "promote" : "hold";
  };
  return {
    capability: { policy: MEMORY_GATE_POLICY, version: MEMORY_GATE_VERSION, decide },
    sourceAllowed, forgottenSources,
    linked: ports.ledger.sources,
    link,
    recordPromoted: (caller, input) => {
      const change_id = `change-promotion:${input.operation_id}`, existing = ports.ledger.change(change_id);
      if (existing) return existing;
      const note = ports.ledger.candidates(caller.actor_id).find(item => item.candidate_id === input.candidate_id);
      if (!note) throw memoryErrors.not_found("Automatic promotion lacks a current suggestion record", { key: "common.error.not-found" });
      const sources = note.source_refs ?? [], entry = input.entry;
      if (ports.ledger.removed(entry.memory_id) || !sourceAllowed(caller.actor_id, sources))
        throw memoryErrors.conflict("Automatically saved memory was forgotten", { key: "workbench.memory.error.forgotten" });
      const facts = fromEntryMeta(entry);
      if (!facts) throw memoryErrors.conflict("Automatic commit lacks verifiable memory facts", { key: "common.error.conflict" });
      link(caller.actor_id, entry.memory_id, sources);
      const before = input.before_version;
      ports.ledger.addRevision(entry.memory_id, { version: entry.version, change: before !== undefined ? "replaced" : "created", by: "policy", at: input.at });
      const trigger_evidence = facts.evidence.length ? facts.evidence
        : sources.map(source => ({ kind: "said" as const, ref: { kind: "memory-source", id: source.event_id, revision: source.version }, at: input.at }));
      const change: MemoryChangeRecord = { change_id, operation_id: input.operation_id, applied_version: entry.version, actor_id: caller.actor_id, ...(caller.session_id ? { session_id: caller.session_id } : {}),
        spaces: facts.spaces, character_id: facts.character_id, memory_kind: facts.kind, memory_id: entry.memory_id,
        kind: before !== undefined ? "auto_replaced" : "auto_kept", text: entry.text, by: "policy", rule: memoryGateRuleText(),
        policy: { policy: input.policy.policy, version: input.policy.version }, ...(trigger_evidence.length ? { trigger_evidence } : {}),
        ...(note.matter ? { account: true as const } : {}),
        reason: note.matter ? tryUiText("workbench.memory.change.accounted") ?? "Summarized from your messages across several turns, each paragraph verified against your original words"
          : tryUiText("workbench.memory.change.promoted") ?? "Noted from what you said, checked against your own words", work: note.work ?? null, at: input.at, undoable: true, state: "active",
        undo: before !== undefined ? { action: "restore", version: before } : { action: "remove" },
        content: facts.evidence.length ? { evidence: true } : {} };
      ports.ledger.saveChange(change);
      ports.ledger.savePrefsNote(caller.actor_id, "memory-expiry", entry.memory_id, { expires_at: facts.expires_at });
      return change;
    },
  };
}

/* ---- Independent forgetting barrier ---- */

/**
 * One synchronous read of the forgetting facts for one memory operation's decision, however many entries it names.
 * Never hold it across a wait: the decision's own recheck (the SDK's `revoked`) takes a new one.
 */
export interface MemoryForgettingPhase {
  isForgotten(kind: "memory" | "memory-candidate", id: string): boolean;
  /**
   * The memories accepted for forgetting that are neither tombstoned nor removed yet: until then a read could still meet them, so every
   * read leaves out exactly these and goes on for the others. Once tombstoned or removed, no read returns one any more.
   */
  cleanupPending(id: string): boolean;
}

export interface MemoryForgettingApi {
  hidden(kind: "memory" | "memory-candidate", id: string): boolean;
  /** `leaving`: forgotten just now and not decided for good. */
  readPhase(): { hidden(kind: "memory" | "memory-candidate", id: string): boolean; leaving(id: string): boolean; pending(id: string): boolean; assertCurrent(): void };
  failed(caller: MemoryCaller, error: unknown, knownAccepted?: boolean): never;
  prepare(caller: MemoryCaller, memories: Selection): Promise<void>;
  accept(caller: MemoryCaller, memories: Selection): Promise<MemoryForgettingDecision | undefined>;
  /**
   * Everything a plan of its own names (`candidates`: suggestions beside those about these memories). The plan is what a retry keeps to, so
   * what is gone by itself since is left out here and nothing else has to be the same as at the first attempt. `there` sees what is in the
   * store on the last read before the decision, and may refuse it.
   */
  acceptPlanned(caller: MemoryCaller, memories: Selection, candidates: Fixed["candidates"],
    there?: (memories: readonly MemoryBackendEntry[], candidates: readonly MemoryBackendCandidate[]) => void): Promise<MemoryForgettingDecision | undefined>;
  acceptExact(caller: MemoryCaller, selected: Pick<Fixed, "memories" | "candidates">): Promise<MemoryForgettingDecision | undefined>;
  /**
   * Removes everything one accepted decision names, without the request it came from: the rest of that may never have been accepted,
   * and its project or session may be gone. `ask` is the identity Prologue was first asked under; `line` is committed with each memory.
   * Whether anything was still there.
   */
  finish(caller: MemoryCaller, decision: MemoryForgettingDecision, ask: (id: string) => string, line: (memoryId: string) => void): Promise<boolean>;
}

/** A person's fixed deletion is durable before cleanup; the original SDK operations still own physical removal. */
export function createMemoryForgetting(ports: {
  ledger: MemoryLedgerPort; backend: MemoryBackendPort; operations: MemoryOperations;
  beforeEffect?(): void | Promise<void>; assertCurrent?(): void;
  bindEditTargets?(ids: readonly string[], effect?: "local_write" | "destructive"): void;
}): MemoryForgettingApi {
  const basis = createPatternBasis(ports.ledger);
  const settled = (decision: MemoryForgettingDecision, id: string): boolean =>
    ports.ledger.removed(id) || ports.operations.tombstoned(decision.actor_id, decision.operation_id, id);
  const accepted = (caller: MemoryCaller): MemoryForgettingDecision | undefined =>
    ports.ledger.forgetting.read().decisions.find(one => one.actor_id === caller.actor_id && one.operation_id === caller.operation_id);
  const related = (caller: MemoryCaller, memories: Selection, current: readonly MemoryBackendCandidate[], named: Fixed["candidates"]): Fixed => {
    const notes = ports.ledger.candidates(caller.actor_id);
    const ids = new Set(memories.map(one => one.memory_id)), chosen = new Map(named.map(one => [one.candidate_id, one.version]));
    const sources = new Set([...ids].flatMap(id => ports.ledger.sources(caller.actor_id, id)).map(one => one.event_id));
    const selected: Array<{ candidate_id: string; version: number }> = [], associated: string[] = [];
    const sdk = new Map(current.map(one => [one.candidate_id, one])), projected = new Map(notes.map(one => [one.candidate_id, one]));
    for (const candidate_id of new Set([...chosen.keys(), ...sdk.keys(), ...projected.keys()])) {
      const entry = sdk.get(candidate_id), note = projected.get(candidate_id);
      const refs = [...entry?.sources ?? [], ...note?.source_refs ?? []];
      const about = ids.has(candidate_id) || !!note?.memory_id && ids.has(note.memory_id) || !!note?.supersedes && ids.has(note.supersedes);
      // One the person turned down only shares a message with it: its words are gone already, and that they said no stays known.
      const turnedDown = !entry && note?.state === "discarded";
      const itself = chosen.has(candidate_id) || about;
      if (!itself && (turnedDown || !refs.some(one => sources.has(one.event_id)))) continue;
      selected.push({ candidate_id, version: entry?.version ?? note?.version ?? chosen.get(candidate_id)! });
      // One that only shares a message goes; what else it rests on the person said about something they did not forget.
      if (itself) associated.push(...refs.map(one => one.event_id));
    }
    return { selection_mode: "related", memories, candidates: selected.sort((a, b) => compareCodeUnits(a.candidate_id, b.candidate_id)),
      source_event_ids: [...new Set([...sources, ...associated])].sort() };
  };
  const failed = (caller: MemoryCaller, error: unknown, knownAccepted = false): never => {
    if (error instanceof ActionError && error.details?.operation_id === caller.operation_id
      && ["accepted", "unknown", "conflict", "not-accepted"].includes(String(error.details?.forgetting))) throw error;
    if (knownAccepted) throw memoryErrors.unavailable("Forgetting accepted but cleanup incomplete", { key: "workbench.memory.error.forget-incomplete" }, {
      operation_id: caller.operation_id, forgetting: "accepted", cleanup: "pending" });
    let prior: MemoryForgettingDecision | undefined;
    try { prior = accepted(caller); }
    catch { throw memoryErrors.unavailable("Forgetting outcome unknown, memory use suspended", { key: "workbench.memory.error.forget-unconfirmed" }, {
      operation_id: caller.operation_id, forgetting: "unknown", cleanup: "pending" }); }
    if (prior) throw memoryErrors.unavailable("Forgetting accepted but cleanup incomplete", { key: "workbench.memory.error.forget-incomplete" }, {
      operation_id: prior.operation_id, forgetting: "accepted", cleanup: "pending" });
    throw error;
  };
  /** What goes with these memories and the selection does not name yet: the duplicates merged into them, the account of a matter that tells the same message, and what was summed up from them. */
  const alongWith = async (caller: MemoryCaller, memories: Selection, current: () => Promise<readonly MemoryBackendEntry[]>): Promise<Selection> => {
    const ids = memories.map(one => one.memory_id), twins = mergedInto(ports.ledger, caller.actor_id, ids);
    if (!twins.size && !ids.some(id => ports.ledger.sources(caller.actor_id, id).length) && !basis.restingOn(caller.actor_id, ids).length) return [];
    // An erase deletes the one it names; what tells it too went out of use before (`MemoryService.change`).
    const entries = await current(), along = caller.erase_target ? [] : accountsOf(ports.ledger, caller.actor_id, ids, entries).accounts;
    const going = new Set([...along, ...caller.erase_target ? [] : patternsOn(basis, caller.actor_id, [...ids, ...along], entries).patterns]);
    return entries.filter(entry => (isMergedAway(entry) && twins.has(entry.memory_id) || going.has(entry.memory_id)) && !ids.includes(entry.memory_id));
  };
  const prepareSelection = async (caller: MemoryCaller, memories: Selection,
    { cleanup = true, exact, planned, there }: { cleanup?: boolean; exact?: Fixed; planned?: Fixed["candidates"]; there?: Parameters<MemoryForgettingApi["acceptPlanned"]>[3] } = {}): Promise<MemoryForgettingDecision | undefined> => {
    const inOrder = (items: Selection) => items.map(one => ({ memory_id: one.memory_id, version: one.version })).sort((a, b) => compareCodeUnits(a.memory_id, b.memory_id));
    const asked = inOrder(memories), backend = ports.backend.withCaller(caller), previous = accepted(caller);
    const earlier = planned ? undefined : ports.operations.find(caller, "forget-selection");
    memories = asked;
    if (!exact) {
      // A forgotten memory takes with it what `alongWith` finds. A retry keeps the ones it first took.
      const fixedBefore = previous?.memories ?? earlier?.forgetting?.memories;
      if (planned && previous) memories = previous.memories;
      else if (fixedBefore) { if (isDeepStrictEqual(earlier?.asked ?? fixedBefore, asked)) memories = fixedBefore; }
      else memories = inOrder([...asked, ...await alongWith(caller, asked, () => backend.list())]);
    }
    const twins = memories.filter(one => !asked.some(item => item.memory_id === one.memory_id));
    // Re-bind edit authority for duplicates merged in after initial target binding before any erase_target is minted (UPS asset:edit:memory:* TOCTOU).
    if (caller.erase_target && twins.length) {
      ports.bindEditTargets?.(memories.map(one => one.memory_id), caller.person ? "local_write" : "destructive");
      await ports.beforeEffect?.();
      caller.signal?.throwIfAborted();
    }
    // An erase may delete only the memory it names, so each merged duplicate it takes along is named in turn.
    const deleting = (id: string) => caller.erase_target && twins.some(one => one.memory_id === id) ? ports.backend.withCaller({ ...caller, erase_target: id }) : backend;
    const selection = (candidates: readonly MemoryBackendCandidate[]): Fixed => exact ? { ...exact, memories } : related(caller, memories, candidates, planned ?? []);
    let fixed: Fixed, retried = false, edited: ReturnType<typeof accountsOf>["edited"] = [];
    if (previous) {
      if (previous.selection_mode !== (exact?.selection_mode ?? "related") || !isDeepStrictEqual(previous.memories, memories)
        || exact && !isDeepStrictEqual({ selection_mode: previous.selection_mode, memories: previous.memories, candidates: previous.candidates, source_event_ids: previous.source_event_ids }, selection([])))
        throw memoryErrors.conflict("Forgetting operation cannot change its selection", { key: "workbench.memory.error.selection-changed" }, { operation_id: caller.operation_id, forgetting: "conflict" });
      fixed = { selection_mode: previous.selection_mode, memories: previous.memories, candidates: previous.candidates, source_event_ids: previous.source_event_ids };
    } else {
      retried = !!earlier;
      if (earlier && !earlier.forgetting) throw memoryErrors.conflict("Original forgetting selection is incomplete", { key: "workbench.memory.error.check-result" });
      fixed = earlier?.forgetting ?? selection(await backend.candidates.list());
      if (fixed.selection_mode !== (exact?.selection_mode ?? "related") || exact && !isDeepStrictEqual(fixed, selection([])))
        throw memoryErrors.conflict("Forgetting operation cannot change its selection", { key: "workbench.memory.error.selection-changed" });
      if (!planned) ports.operations.begin(caller, "forget-selection", { kind: "forget-selection", forgetting: fixed, ...(twins.length ? { asked } : {}) });
      // What this request takes is settled now: sent again after something related changed, it is refused.
      ports.operations.flush();
    }
    const { candidates, source_event_ids } = fixed;
    await ports.beforeEffect?.();
    caller.signal?.throwIfAborted();
    const unchanged = previous ? undefined : await backend.observeWrites();
    if (!previous) {
      for (const one of memories) await deleting(one.memory_id).previewMutation({ memory_id: one.memory_id,
        expected_version: one.version, operation_id: `${caller.operation_id}:forget-preview:${one.memory_id}`,
        mutation: { kind: "remove" }, ...optSignal(caller.signal) });
      const currentCandidates = await backend.candidates.list(), current = await backend.list();
      there?.(current, currentCandidates);
      const ids = memories.map(one => one.memory_id), event_ids = ids.flatMap(id => ports.ledger.sources(caller.actor_id, id).map(one => one.event_id));
      edited = [...accountsOf(ports.ledger, caller.actor_id, ids, current).edited, ...patternsOn(basis, caller.actor_id, ids, current).edited.map(memory_id => ({ memory_id, event_ids: [...event_ids, ...ids] }))];
      if (memories.some(one => !current.some(item => item.memory_id === one.memory_id && item.version === one.version)))
        throw memoryErrors.conflict("Memory changed before forgetting was accepted", { key: "workbench.memory.error.delete-changed" });
      // Upkeep finished merging one in, or an account was kept, since the selection was made: accepted as it is, the decision would leave a duplicate hidden for good,
      // unless an earlier decision already names it.
      const decided = new Set(ports.ledger.forgetting.read().decisions.flatMap(one => one.memories.map(item => item.memory_id)));
      if ((await alongWith(caller, memories, async () => current)).some(twin => !decided.has(twin.memory_id)))
        throw memoryErrors.conflict("A duplicate was merged in before forgetting was accepted", { key: "workbench.memory.error.delete-changed" });
      if (planned?.some(one => currentCandidates.some(item => item.candidate_id === one.candidate_id && item.version !== one.version)))
        throw memoryErrors.conflict("Suggestion changed before forgetting was accepted", { key: "workbench.memory.error.delete-changed" });
      if (exact && exact.candidates.some(one => !currentCandidates.some(item => item.candidate_id === one.candidate_id && item.version === one.version)))
        throw memoryErrors.conflict("Suggestion changed before forgetting was accepted", { key: "workbench.memory.error.delete-changed" });
      if (!isDeepStrictEqual(selection(currentCandidates), fixed))
        throw memoryErrors.conflict("Related suggestions or sources changed before forgetting", { key: "workbench.memory.error.delete-changed" });
      if (retried || planned) {
        const waiting = new Map(currentCandidates.map(one => [one.candidate_id, one.version]));
        const notes = new Map(ports.ledger.candidates(caller.actor_id).map(one => [one.candidate_id, one]));
        if (fixed.candidates.some(one => notes.get(one.candidate_id)?.state === "pending" && waiting.get(one.candidate_id) !== one.version
          && !ports.operations.find(caller, `tombstone:${one.candidate_id}`)))
          throw memoryErrors.conflict("Related suggestions or sources changed before forgetting", { key: "workbench.memory.error.delete-changed" });
      }
    }
    caller.signal?.throwIfAborted();
    unchanged?.();
    ports.assertCurrent?.();
    if (!fixed.memories.length && !candidates.length && !source_event_ids.length) return;
    let decision: MemoryForgettingDecision;
    try {
      // Before it, so that a stop in between loses nothing: it is seen to only once the messages are forgotten.
      noteEditedAccounts(ports.ledger, caller.actor_id, edited, new Date().toISOString());
      decision = ports.ledger.forgetting.accept({ operation_id: caller.operation_id!, actor_id: caller.actor_id,
        selection_mode: fixed.selection_mode, memories: fixed.memories, candidates, source_event_ids });
    } catch (error) {
      if (isErrorCode(error, "memory.conflict"))
        throw memoryErrors.conflict("Forgetting operation cannot change its selection", { key: "workbench.memory.error.selection-changed" }, { operation_id: caller.operation_id, forgetting: "conflict" });
      let absent = false;
      try { absent = accepted(caller) === undefined; } catch { /* Unknown facts remain a closed read gate. */ }
      if (absent) throw memoryErrors.unavailable("Forgetting not accepted, cleanup not started", { key: "workbench.memory.error.forget-not-started" }, {
        operation_id: caller.operation_id, forgetting: "not-accepted", cleanup: "not-started" });
      throw memoryErrors.unavailable("Forgetting outcome unknown, cleanup paused", { key: "workbench.memory.error.forget-unknown" }, {
        operation_id: caller.operation_id, forgetting: "unknown", cleanup: "pending" });
    }
    try {
      caller.signal?.throwIfAborted();
      if (!cleanup) return decision;
      const purge = async (memory_id: string, condition: { expected_version: number; operation_id: string; signal?: AbortSignal }) => {
        const removal = await ports.operations.tombstoneFirst(caller, memory_id, condition, at => deleting(memory_id).tombstone({ memory_id, ...at }));
        await deleting(memory_id).remove({ ...removal, memory_id });
        await ports.beforeEffect?.();
        caller.signal?.throwIfAborted();
      };
      for (const twin of twins) {
        if (ports.ledger.removed(twin.memory_id)) continue;
        await purge(twin.memory_id, ports.operations.formal(caller, { entry: twin }, "purge", twin.version));
        ports.ledger.forget(twin.memory_id, "related");
      }
      const waiting = new Set((await backend.candidates.list()).map(one => one.candidate_id));
      for (const { candidate_id, ...condition } of ports.operations.candidatePurges(caller, decision.candidates)) {
        if (waiting.has(candidate_id) || ports.operations.find(caller, `tombstone:${candidate_id}`)) await purge(candidate_id, condition);
        ports.ledger.dropCandidate(candidate_id);
      }
    } catch (error) { failed(caller, error, true); }
    return decision;
  };
  const named = (decisions: readonly MemoryForgettingDecision[], kind: "memory" | "memory-candidate", id: string): boolean => decisions.some(one =>
    kind === "memory" ? one.memories.some(item => item.memory_id === id) : one.candidates.some(item => item.candidate_id === id));
  /** Decided, or forgotten just now: neither is anyone's to read. */
  const hiding = (facts: MemoryForgettingFacts, kind: "memory" | "memory-candidate", id: string): boolean =>
    named(facts.decisions, kind, id) || kind === "memory" && facts.leaving.includes(id);
  return {
    hidden: (kind, id) => hiding(ports.ledger.forgetting.read(), kind, id),
    readPhase: () => {
      const facts = ports.ledger.forgetting.read();
      return {
        hidden: (kind, id) => hiding(facts, kind, id),
        leaving: id => facts.leaving.includes(id) && !named(facts.decisions, "memory", id),
        pending: id => facts.leaving.includes(id) || facts.decisions.some(one => one.memories.some(item => item.memory_id === id) && !settled(one, id)),
        assertCurrent: () => {
          if (!isDeepStrictEqual(facts, ports.ledger.forgetting.read()))
            throw memoryErrors.conflict("Forgetting facts changed during a synchronous read", { key: "workbench.memory.error.forgotten-during-read" });
        },
      };
    },
    failed,
    prepare: async (caller, memories) => { await prepareSelection(caller, memories); },
    accept: (caller, memories) => prepareSelection(caller, memories, { cleanup: false }),
    acceptPlanned: (caller, memories, candidates, there) =>
      prepareSelection(caller, memories.filter(one => !ports.ledger.removed(one.memory_id)), { cleanup: false, planned: candidates, ...(there ? { there } : {}) }),
    acceptExact: (caller, selected) => prepareSelection(caller, selected.memories, { cleanup: false, exact: {
      selection_mode: "exact-identities", memories: selected.memories,
      candidates: [...selected.candidates].sort((a, b) => compareCodeUnits(a.candidate_id, b.candidate_id)), source_event_ids: [],
    } }),
    finish: async (caller, decision, ask, line) => {
      const backend = ports.backend.withCaller(caller);
      // The suggestions that go with it.
      if (decision.selection_mode === "related") await prepareSelection(caller, decision.memories);
      const there = new Set((await backend.list()).map(entry => entry.memory_id));
      let found = false;
      const remove = async (id: string, version: number, close: () => void) => {
        const own = ports.operations.find(caller, `purge:${id}`);
        // A deletion of its own goes in two steps, and may have stopped between them.
        if (own) await backend.remove({ memory_id: id, ...await ports.operations.tombstoneFirst(caller, id, { expected_version: own.expected_version!, operation_id: own.operation_id, ...optSignal(caller.signal) },
          at => backend.tombstone({ memory_id: id, ...at })) });
        else if (there.has(id)) await backend.remove({ memory_id: id, expected_version: version, operation_id: ask(id), ...optSignal(caller.signal) });
        found ||= !!own || there.has(id);
        await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
        ports.ledger.transaction(close);
      };
      for (const { memory_id, version } of decision.memories) if (!ports.ledger.removed(memory_id))
        await remove(memory_id, version, () => { ports.ledger.forget(memory_id, decision.selection_mode); line(memory_id); });
      if (decision.selection_mode !== "exact-identities") return found;
      for (const one of await backend.candidates.list()) there.add(one.candidate_id);
      for (const { candidate_id, version } of decision.candidates) if (there.has(candidate_id) || ports.ledger.candidates(caller.actor_id).some(note => note.candidate_id === candidate_id))
        await remove(candidate_id, version, () => ports.ledger.dropCandidate(candidate_id));
      return found;
    },
  };
}

/* ---- Clearing spaces, and a deleted project ---- */

/** What a clear did: what it forgot, and what it only stopped using there. */
export interface SpaceClearResult { forgotten: string[]; kept: string[] }

/**
 * Clears some spaces: a memory or suggestion used nowhere else is forgotten, one also used elsewhere stays there and stops naming
 * them. The selection is fixed before anything changes, so the same operation sent again, or resumed after a stop, takes the same ones.
 */
export function createSpaceClear(ports: {
  ledger: MemoryLedgerPort; backend: MemoryBackendPort; operations: MemoryOperations; forgetting: MemoryForgettingApi;
  now(): Date; beforeEffect?(): void | Promise<void>; assertCurrent?(): void;
  /** One also used elsewhere stays, and the log says where it is used from now on. A deleted project's own log goes with it (`forgetSpace`). */
  recordKept?(caller: MemoryCaller, kept: { memory_id: string; spaces: string[]; version: number }): void;
}) {
  /** `whole`: the project itself goes, and with it what the person forgot a moment ago and could still take back. */
  const select = async (caller: MemoryCaller, spaces: readonly string[], whole: boolean): Promise<SpaceClearPlan> => {
    const backend = ports.backend.withCaller(caller), plan: SpaceClearPlan = { spaces: [...spaces], memories: [], candidates: [], kept: [] };
    const merged = new Set<string>(), { leaving } = ports.ledger.forgetting.read();
    for (const entry of await backend.list()) {
      const used = entry.meta.applies_when?.spaces ?? [], left = used.filter(space => !spaces.includes(space));
      if (left.length === used.length || ports.forgetting.hidden("memory", entry.memory_id) && !(whole && leaving.includes(entry.memory_id))) continue;
      if (left.length) plan.kept.push({ memory_id: entry.memory_id, version: entry.version, spaces: left });
      // A merged duplicate goes with the memory it was merged into.
      else if (isMergedAway(entry)) merged.add(entry.memory_id);
      else plan.memories.push({ memory_id: entry.memory_id, version: entry.version });
    }
    for (const entry of await backend.candidates.list())
      if ((entry.meta.applies_when?.spaces ?? []).every(space => spaces.includes(space))) plan.candidates.push({ candidate_id: entry.candidate_id, version: entry.version });
    return plan;
  };
  return async (caller: MemoryCaller, kind: "scope-clear" | "project-clear", spaces: readonly string[]): Promise<SpaceClearResult> => {
    const { ledger, operations } = ports, actor = caller.actor_id, id = caller.operation_id!;
    let row = ledger.task(kind, actor, id);
    if (!row) {
      const plan = await select(caller, spaces, kind === "project-clear");
      await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
      row = ledger.transaction(() => {
        const existing = ledger.task(kind, actor, id);
        if (existing) return existing;
        const at = ports.now().toISOString();
        saveTask(ledger, kind, actor, id, plan, at);
        return { id, at, body: plan };
      });
    }
    const plan = row.body, { at } = row;
    if (!isSpaceClearPlan(plan) || !sameSpaces(plan.spaces, spaces))
      throw memoryErrors.conflict("Clear request does not match the original one", { key: "workbench.memory.error.operation-scope" });
    const result: SpaceClearResult = { forgotten: plan.memories.map(one => one.memory_id), kept: plan.kept.map(one => one.memory_id) };
    if (plan.complete) return result;
    /** Saved there after the deletion named what goes: nothing is decided on the old selection, and the next attempt selects anew. */
    const nothingNew: Parameters<MemoryForgettingApi["acceptPlanned"]>[3] = (memories, candidates) => {
      const planned = new Set([...plan.memories, ...plan.kept].map(one => one.memory_id)), waiting = new Set(plan.candidates.map(one => one.candidate_id));
      const here = (meta: AgentMemoryMeta) => usedIn(meta.applies_when?.spaces ?? [], spaces);
      if (!memories.some(one => here(one.meta) && !planned.has(one.memory_id) && !isMergedAway(one) && !ports.forgetting.hidden("memory", one.memory_id))
        && !candidates.some(one => here(one.meta) && !waiting.has(one.candidate_id))) return;
      ledger.dropTask(kind, actor, id);
      throw memoryErrors.conflict("New project memories appeared after they were selected", { key: "workbench.memory.error.project-cleanup-changed" });
    };
    try {
      const decision = await ports.forgetting.acceptPlanned(caller, plan.memories, plan.candidates, kind === "project-clear" ? nothingNew : undefined);
      if (decision) await ports.forgetting.finish(caller, decision, memory_id => `${id}:${memory_id}`, () => undefined);
    } catch (error) { ports.forgetting.failed(caller, error); }
    const backend = ports.backend.withCaller(caller), current = new Map((await backend.list()).map(entry => [entry.memory_id, entry]));
    for (const { memory_id, version, spaces: left } of plan.kept) {
      const entry = current.get(memory_id), used = entry?.meta.applies_when?.spaces ?? [];
      // Forgotten or changed by the person meanwhile: what they chose since stands, without the cleared spaces.
      const next = entry?.version === version ? left : used.filter(space => !spaces.includes(space));
      if (!entry || sameSpaces(next, used) || !next.length) continue;
      const updated = await backend.setMeta({ memory_id, ...operations.formal(caller, { entry }, "spaces"), meta: { ...entry.meta, applies_when: { ...entry.meta.applies_when, spaces: next } } });
      await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
      ledger.transaction(() => {
        ledger.addRevision(memory_id, { version: updated.version, change: "edited", by: "person", at: ports.now().toISOString() });
        ports.recordKept?.(caller, { memory_id, spaces: next, version: updated.version });
      });
    }
    await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
    // A deleted project's is complete only with its ledger rows (`purgeProjectMemories`).
    if (kind === "scope-clear") saveTask(ledger, kind, actor, id, { ...plan, complete: true }, at);
    return result;
  };
}

/** Delete what only a deleted project used, take it out of the rest, and clear the ledger rows, switches and counts that were its own. */
export async function purgeProjectMemories(ports: { backend: MemoryBackendPort | null; ledger: MemoryLedgerPort; caller?: MemoryCaller }, projectId: string): Promise<{ removed: number }> {
  const { ledger, caller } = ports;
  if (!caller?.operation_id) throw memoryErrors.forbidden("Project memory deletion requires owner authority and an operation ID", { key: "common.error.forbidden" });
  if (readTask(ledger, "project-clear", caller.actor_id, caller.operation_id)?.complete) return { removed: 0 };
  const now = () => new Date(), only = (spaces: readonly string[]) => sameSpaces(spaces, [projectId]);
  /** Memories the log knows, each by where it was last used. */
  const logged = (used: (spaces: readonly string[]) => boolean): string[] => {
    const last = new Map<string, readonly string[]>();
    for (const one of ledger.changes(caller.actor_id, -1)) if (one.memory_id && !last.has(one.memory_id)) last.set(one.memory_id, one.spaces);
    // One already decided on by itself is finished by that decision, which still has its store entry to clear.
    const going = new Set(ledger.forgetting.read().decisions.filter(one => one.operation_id !== caller.operation_id).flatMap(one => one.memories.map(item => item.memory_id)));
    return [...last].filter(([id, spaces]) => used(spaces) && !going.has(id) && !ledger.removed(id)).map(([id]) => id);
  };
  let removed = 0, there: ReadonlySet<string> = new Set();
  if (ports.backend) {
    const operations = createMemoryOperations(ledger, randomUUID, now), backend = recordingBackend(ports.backend, operations.flush);
    const forgetting = createMemoryForgetting({ backend, ledger, operations });
    removed = (await createSpaceClear({ ledger, backend, operations, forgetting, now })(caller, "project-clear", [projectId])).forgotten.length;
    const bound = backend.withCaller(caller), unchanged = await bound.observeWrites(), left = await bound.list();
    if ([...left, ...await bound.candidates.list()].some(entry => entry.meta.applies_when?.spaces?.includes(projectId)))
      throw memoryErrors.conflict("New project memories appeared after cleanup", { key: "workbench.memory.error.project-cleanup-changed" });
    there = new Set(left.map(entry => entry.memory_id));
    caller.signal?.throwIfAborted();
    unchanged();
  } else if (logged(spaces => spaces.includes(projectId)).some(id => ledger.revisions(id).length)) {
    // Without the store what was saved in it cannot be deleted, so nothing of the project is given up either.
    throw memoryErrors.unavailable("Memory store is not available to delete the project's memories", { key: "workbench.memory.error.forget-not-started" },
      { operation_id: caller.operation_id, forgetting: "not-accepted", cleanup: "not-started" });
  }
  ledger.transaction(() => {
    // One only the log still knows of: whatever arrives for it late is refused.
    for (const id of logged(only)) if (!there.has(id)) { ledger.forget(id, "related"); removed += 1; }
    ledger.forgetSpace({ space: projectId, prefs_keys: [projectPrefsKey(projectId)] });
    saveTask(ledger, "project-clear", caller.actor_id, caller.operation_id!, { spaces: [projectId], memories: [], candidates: [], kept: [], complete: true }, now().toISOString());
  });
  return { removed };
}
