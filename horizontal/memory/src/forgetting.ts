import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import type {
  AgentMemoryCaller, AgentMemoryEntry, AgentMemoryMeta, AgentMemoryPromotion,
  AgentMemoryPromotionRequest, AgentMemorySourceRef,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  MEMORY_KINDS, type MemoryChangeRecord, type MemoryForgettingDecision, type MemoryKind,
  type MemoryLedgerPort, type MemoryPrefs, type MemoryScope,
} from "@molis-ai/molis-work-contracts/services/memory";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { fromEntryMeta, isMergedAway, mergedInto } from "./facts.js";
import { createMemoryOperations, recordingBackend, type MemoryOperations } from "./operations.js";
import { automaticMemoryHold, callerClassAllowed, MEMORY_GATE_POLICY, MEMORY_GATE_VERSION, memoryGateRuleText } from "./policy.js";
import { formationAllowed, projectPrefsKey } from "./preferences.js";
import { theirWords } from "./spoken.js";
import { isErrorCode, memoryErrors, optSignal, projectOf, type MemoryBackendCandidate, type MemoryBackendEntry, type MemoryBackendPort, type MemoryCaller, type MemorySourceSession } from "./support.js";
import { placeTaskId, readTask, saveTask, type ProjectClearSelection } from "./tasks.js";

type Place = { scope: MemoryScope; owner: string };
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
  sourceAllowed(actor: string, scope: MemoryScope, owner: string, refs: readonly AgentMemorySourceRef[]): boolean;
  linked(actor: string, memory: string): readonly AgentMemorySourceRef[];
  link(actor: string, memory: string, refs: readonly AgentMemorySourceRef[]): void;
  recordPromoted(caller: Pick<AgentMemoryCaller, "actor_id">, input: {
    operation_id: string; candidate_id: string; scope: MemoryScope; owner: string;
    entry: Omit<AgentMemoryEntry, "scope" | "owner">; before_version?: number; policy: { policy: string; version: number }; at: string;
  }): MemoryChangeRecord;
}

/**
 * App approval policy for automatic memories. The SDK commits a promotion in one step once `decide` says so; the memory
 * service then records the change and its undo here, after that call returns.
 */
export function createMemoryPromotion(ports: {
  ledger: MemoryLedgerPort; now(): Date;
  prefs(actor: string, scope: MemoryScope, project: string | null): MemoryPrefs;
}): MemoryPromotionApi {
  /** A message whose memory the person forgot forms nothing here again: the decision itself says so, for good. */
  const sourceAllowed = (actor: string, scope: MemoryScope, owner: string, refs: readonly AgentMemorySourceRef[]) =>
    !ports.ledger.forgetting.read().decisions.some(one => one.actor_id === actor && one.scope === scope && one.owner === owner
      && refs.some(ref => one.source_event_ids.includes(ref.event_id)));
  const link = (actor: string, memory: string, refs: readonly AgentMemorySourceRef[]) => {
    if (ports.ledger.forgetting.read().decisions.some(one => one.memories.some(item => item.memory_id === memory)))
      throw memoryErrors.conflict("Cannot attach sources to a forgotten memory", { key: "workbench.memory.error.forgotten" });
    if (refs.length) ports.ledger.addSources(actor, memory, refs, ports.now().toISOString());
  };
  const decide = (caller: AgentMemoryCaller, request: AgentMemoryPromotionRequest): "promote" | "hold" => {
    request.signal?.throwIfAborted();
    const entry = request.proposed, scope: MemoryScope = entry.scope === "user" ? "personal" : entry.scope, meta = request.desired.change.meta;
    const prefs = ports.prefs(caller.actor_id, scope, projectOf(scope, entry.owner, caller.project_id));
    if (caller.source_use !== "learning" || request.policy !== MEMORY_GATE_POLICY || request.version !== MEMORY_GATE_VERSION || !prefs.enabled
      || !formationAllowed(ports.prefs(caller.actor_id, "personal", null), prefs) || !prefs.learn_from_work
      || !meta || !MEMORY_KINDS.includes(meta.kind as MemoryKind) || automaticMemoryHold(meta.kind as MemoryKind, meta.basis ?? null, prefs.auto)
      || meta.source !== "auto" || !isDeepStrictEqual(meta.approved_by, { by: "policy", policy: MEMORY_GATE_POLICY, version: MEMORY_GATE_VERSION })
      || !sourceAllowed(caller.actor_id, scope, entry.owner, request.sources)
      || !callerClassAllowed(prefs, caller, scope, entry.meta as { kind?: string; classification?: { scenes: readonly string[]; lifecycle: string } | null }, "formation")) return "hold";
    const target = request.desired.target?.memory_id;
    if (target && (ports.ledger.removed(target)
      || ports.ledger.forgetting.read().decisions.some(one => one.memories.some(item => item.memory_id === target)))) return "hold";
    const text = request.desired.change.text ?? entry.text;
    if (text !== entry.text || !isDeepStrictEqual(meta.classification, entry.meta.classification)
      || meta.namespace !== entry.meta.namespace || !isDeepStrictEqual(meta.applies_when, entry.meta.applies_when)) return "hold";
    const originals = request.sources.filter(source => source.speaker.kind === "person" && source.speaker.id === caller.actor_id
      && source.derivation === "original" && Number.isFinite(source.occurred_at_ms) && theirWords(text, [source.text]) !== null);
    return new Set(originals.map(source => source.event_id)).size >= 2 ? "promote" : "hold";
  };
  return {
    capability: { policy: MEMORY_GATE_POLICY, version: MEMORY_GATE_VERSION, decide },
    sourceAllowed,
    linked: ports.ledger.sources,
    link,
    recordPromoted: (caller, input) => {
      const change_id = `change-promotion:${input.operation_id}`, existing = ports.ledger.change(change_id);
      if (existing) return existing;
      const note = ports.ledger.candidates(caller.actor_id).find(item => item.candidate_id === input.candidate_id && item.scope === input.scope && item.owner === input.owner);
      if (!note) throw memoryErrors.not_found("Automatic promotion lacks a current suggestion record", { key: "common.error.not-found" });
      const sources = note.source_refs ?? [], entry = input.entry;
      if (ports.ledger.removed(entry.memory_id) || !sourceAllowed(caller.actor_id, input.scope, input.owner, sources))
        throw memoryErrors.conflict("Automatically saved memory was forgotten", { key: "workbench.memory.error.forgotten" });
      const facts = fromEntryMeta({ ...entry, scope: input.scope, owner: input.owner });
      if (!facts) throw memoryErrors.conflict("Automatic commit lacks verifiable memory facts", { key: "common.error.conflict" });
      link(caller.actor_id, entry.memory_id, sources);
      const before = input.before_version;
      ports.ledger.addRevision(entry.memory_id, { version: entry.version, change: before !== undefined ? "replaced" : "created", by: "policy", at: input.at });
      const trigger_evidence = facts.evidence.length ? facts.evidence
        : sources.map(source => ({ kind: "said" as const, ref: { kind: "memory-source", id: source.event_id, revision: source.version }, at: input.at }));
      const change: MemoryChangeRecord = { change_id, operation_id: input.operation_id, applied_version: entry.version, actor_id: caller.actor_id,
        scope: input.scope, owner: input.owner, project_id: input.scope === "personal" ? null : note.project_id, memory_id: entry.memory_id,
        kind: before !== undefined ? "auto_replaced" : "auto_kept", text: entry.text, by: "policy", rule: memoryGateRuleText(),
        policy: { policy: input.policy.policy, version: input.policy.version }, ...(trigger_evidence.length ? { trigger_evidence } : {}),
        reason: tryUiText("workbench.memory.change.promoted") ?? "Two independent statements from you, verified under the current rule", work: note.work ?? null, at: input.at, undoable: true, state: "active",
        undo: before !== undefined ? { action: "restore", version: before } : { action: "remove" },
        content: facts.evidence.length ? { evidence: true } : {} };
      ports.ledger.saveChange(change);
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
  isForgotten(scope: MemoryScope, owner: string, kind: "memory" | "memory-candidate", id: string): boolean;
  /**
   * Whether a forgetting accepted in this space still has an entry neither tombstoned nor removed (with `id`: that entry):
   * until then a read could still meet it. Once tombstoned or removed, no read returns it any more.
   */
  cleanupPending(scope: MemoryScope, owner: string, id?: string): boolean;
}

export interface MemoryForgettingApi {
  hidden(where: Place, kind: "memory" | "memory-candidate", id: string): boolean;
  readPhase(): {
    hidden(where: Place, kind: "memory" | "memory-candidate", id: string): boolean;
    pending(where: Place, id?: string): boolean;
    assertCurrent(): void;
  };
  failed(caller: MemoryCaller, error: unknown, knownAccepted?: boolean): never;
  prepare(caller: MemoryCaller, where: Place, memories: Selection): Promise<void>;
  accept(caller: MemoryCaller, where: Place, memories: Selection): Promise<MemoryForgettingDecision | undefined>;
  acceptExact(caller: MemoryCaller, where: Place, selected: Pick<Fixed, "memories" | "candidates">): Promise<MemoryForgettingDecision | undefined>;
  prepareProjectScope(caller: MemoryCaller, where: Place, memories: Selection, candidates?: readonly { candidate_id: string; version: number }[]): Promise<MemoryForgettingDecision | undefined>;
  /**
   * Removes everything one accepted decision names, without the request it came from: the rest of that may never have been accepted,
   * and its project or session may be gone. `ask` is the identity Prologue was first asked under; `line` is committed with each memory.
   * Whether anything was still there.
   */
  finish(caller: MemoryCaller, decision: MemoryForgettingDecision, ask: (id: string) => string, line: (memoryId: string) => void): Promise<boolean>;
}

/** A person's fixed deletion is durable before cleanup; the original SDK operations still own physical removal. */
export function createMemoryForgetting(ports: {
  ledger: MemoryLedgerPort; backend: MemoryBackendPort | null; operations: MemoryOperations;
  beforeEffect?(): void | Promise<void>; assertCurrent?(): void;
  bindEditTargets?(ids: readonly string[], effect?: "local_write" | "destructive"): void;
}): MemoryForgettingApi {
  const settled = (decision: MemoryForgettingDecision, id: string): boolean =>
    ports.ledger.removed(id) || ports.operations.tombstoned(decision.actor_id, decision.operation_id, id);
  const accepted = (caller: MemoryCaller): MemoryForgettingDecision | undefined =>
    ports.ledger.forgetting.read().decisions.find(one => one.actor_id === caller.actor_id && one.operation_id === caller.operation_id);
  const related = (caller: MemoryCaller, where: Place, memories: Selection, current: readonly MemoryBackendCandidate[], entireScope = false): Fixed => {
    const notes = ports.ledger.candidates(caller.actor_id).filter(one => one.scope === where.scope && one.owner === where.owner);
    const ids = new Set(memories.map(one => one.memory_id));
    const sources = new Set([...ids].flatMap(id => ports.ledger.sources(caller.actor_id, id)).map(one => one.event_id));
    const selected: Array<{ candidate_id: string; version: number }> = [], associated: string[] = [];
    const sdk = new Map(current.map(one => [one.candidate_id, one])), projected = new Map(notes.map(one => [one.candidate_id, one]));
    for (const candidate_id of new Set([...sdk.keys(), ...projected.keys()])) {
      const entry = sdk.get(candidate_id), note = projected.get(candidate_id);
      const refs = [...entry?.sources ?? [], ...note?.source_refs ?? []];
      const about = ids.has(candidate_id) || !!note?.memory_id && ids.has(note.memory_id) || !!note?.supersedes && ids.has(note.supersedes);
      // One the person turned down only shares a message with it: its words are gone already, and that they said no stays known.
      const turnedDown = !entry && note?.state === "discarded";
      if (!entireScope && !about && (turnedDown || !refs.some(one => sources.has(one.event_id)))) continue;
      selected.push({ candidate_id, version: entry?.version ?? note!.version });
      associated.push(...refs.map(one => one.event_id));
    }
    return { selection_mode: "related", memories, candidates: selected.sort((a, b) => compareCodeUnits(a.candidate_id, b.candidate_id)),
      source_event_ids: [...new Set([...sources, ...associated])].sort() };
  };
  const projectMemories = (caller: MemoryCaller, where: Place, current: Selection): Selection => {
    const found = new Map(current.map(one => [one.memory_id, one]));
    const changes = ports.ledger.changes(caller.actor_id, -1).filter(one => one.scope === where.scope && one.owner === where.owner && one.memory_id);
    for (const memory_id of new Set(changes.map(one => one.memory_id!))) {
      if (found.has(memory_id)) continue;
      const versions = [...changes.filter(one => one.memory_id === memory_id).map(one => one.applied_version),
        ...ports.ledger.revisions(memory_id).map(one => one.version)].filter((one): one is number => Number.isSafeInteger(one) && one! > 0);
      if (!versions.length) {
        const prior = ports.ledger.forgetting.read().decisions.flatMap(one => one.scope === where.scope && one.owner === where.owner ? one.memories : [])
          .find(one => one.memory_id === memory_id);
        if (!prior) throw memoryErrors.conflict("Project memory has no verifiable version for cleanup", { key: "common.error.conflict" });
        found.set(memory_id, prior);
      } else found.set(memory_id, { memory_id, version: Math.max(...versions) });
    }
    return [...found.values()].sort((a, b) => compareCodeUnits(a.memory_id, b.memory_id));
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
  /** The duplicates merged into these memories that the selection does not name yet. */
  const mergedTwins = async (caller: MemoryCaller, memories: Selection, current: () => Promise<readonly MemoryBackendEntry[]>): Promise<Selection> => {
    const twins = mergedInto(ports.ledger, caller.actor_id, memories.map(one => one.memory_id));
    return !twins.size ? [] : (await current()).filter(entry => isMergedAway(entry) && twins.has(entry.memory_id) && !memories.some(one => one.memory_id === entry.memory_id));
  };
  const prepareSelection = async (caller: MemoryCaller, where: Place, memories: Selection, entireScope: boolean,
    expectedCandidates?: readonly { candidate_id: string; version: number }[], cleanup = true, exact?: Fixed): Promise<MemoryForgettingDecision | undefined> => {
    where = { scope: where.scope, owner: where.owner };
    const inOrder = (items: Selection) => items.map(one => ({ memory_id: one.memory_id, version: one.version })).sort((a, b) => compareCodeUnits(a.memory_id, b.memory_id));
    const asked = inOrder(memories), backend = ports.backend?.withCaller(caller), previous = accepted(caller);
    const earlier = ports.operations.find(caller, "forget-selection");
    memories = asked;
    if (!exact && !entireScope) {
      // A forgotten memory takes with it the duplicates merged into it. A retry keeps the ones it first took.
      const fixedBefore = previous?.memories ?? earlier?.forgetting?.memories;
      if (fixedBefore) { if (isDeepStrictEqual(earlier?.asked ?? fixedBefore, asked)) memories = fixedBefore; }
      else if (backend) memories = inOrder([...asked, ...await mergedTwins(caller, asked, () => backend.list(where.scope, where.owner))]);
    }
    const twins = memories.filter(one => !asked.some(named => named.memory_id === one.memory_id));
    // Re-bind edit authority for duplicates merged in after initial target binding before any erase_target is minted (UPS asset:edit:memory:* TOCTOU).
    if (caller.erase_target && twins.length) {
      ports.bindEditTargets?.(memories.map(one => one.memory_id), caller.person ? "local_write" : "destructive");
      await ports.beforeEffect?.();
      caller.signal?.throwIfAborted();
    }
    // An erase may delete only the memory it names, so each merged duplicate it takes along is named in turn.
    const deleting = (id: string) => caller.erase_target && twins.some(one => one.memory_id === id) ? backend!.withCaller({ ...caller, erase_target: id }) : backend!;
    const selection = (candidates: readonly MemoryBackendCandidate[]): Fixed => exact ? { ...exact, memories } : related(caller, where,
      entireScope ? projectMemories(caller, where, memories) : memories, candidates, entireScope);
    let fixed: Fixed, retried = false;
    if (previous) {
      if (previous.selection_mode !== (exact?.selection_mode ?? "related") || previous.scope !== where.scope || previous.owner !== where.owner
        || exact && !isDeepStrictEqual({ selection_mode: previous.selection_mode, memories: previous.memories, candidates: previous.candidates, source_event_ids: previous.source_event_ids }, selection([]))
        || (entireScope ? memories.some(one => !previous.memories.some(prior => prior.memory_id === one.memory_id && prior.version === one.version))
          : !isDeepStrictEqual(previous.memories, memories)))
        throw memoryErrors.conflict("Forgetting operation cannot change its selection", { key: "workbench.memory.error.selection-changed" }, { operation_id: caller.operation_id, forgetting: "conflict" });
      fixed = { selection_mode: previous.selection_mode, memories: previous.memories, candidates: previous.candidates, source_event_ids: previous.source_event_ids };
    } else {
      retried = !!earlier;
      if (earlier && !earlier.forgetting) throw memoryErrors.conflict("Original forgetting selection is incomplete", { key: "workbench.memory.error.check-result" });
      fixed = earlier?.forgetting ?? selection(backend ? await backend.candidates.list(where.scope, where.owner) : []);
      if (fixed.selection_mode !== (exact?.selection_mode ?? "related") || exact && !isDeepStrictEqual(fixed, selection([])))
        throw memoryErrors.conflict("Forgetting operation cannot change its selection", { key: "workbench.memory.error.selection-changed" });
      ports.operations.begin(caller, "forget-selection", { kind: "forget-selection", ...where, forgetting: fixed, ...(twins.length ? { asked } : {}) });
      // What this request takes is settled now: sent again after something related changed, it is refused.
      ports.operations.flush();
    }
    const { candidates, source_event_ids } = fixed;
    await ports.beforeEffect?.();
    caller.signal?.throwIfAborted();
    const unchanged = previous || !backend ? undefined : await backend.observeWrites();
    if (!previous) {
      for (const one of memories) await deleting(one.memory_id).previewMutation({ ...where, memory_id: one.memory_id,
        expected_version: one.version, operation_id: `${caller.operation_id}:forget-preview:${one.memory_id}`,
        mutation: { kind: "remove" }, ...optSignal(caller.signal) });
      const currentCandidates = backend ? await backend.candidates.list(where.scope, where.owner) : [];
      const current = backend ? await backend.list(where.scope, where.owner) : [];
      if (memories.some(one => !current.some(item => item.memory_id === one.memory_id && item.version === one.version)))
        throw memoryErrors.conflict("Memory changed before forgetting was accepted", { key: "workbench.memory.error.delete-changed" });
      // Upkeep finished merging one in since the selection was made: accepted as it is, the decision would leave that duplicate hidden for good,
      // unless an earlier decision already names it.
      const decided = new Set(ports.ledger.forgetting.read().decisions.flatMap(one => one.memories.map(item => item.memory_id)));
      if ((await mergedTwins(caller, memories, async () => current)).some(twin => !decided.has(twin.memory_id)))
        throw memoryErrors.conflict("A duplicate was merged in before forgetting was accepted", { key: "workbench.memory.error.delete-changed" });
      if (entireScope && current.some(one => !memories.some(item => item.memory_id === one.memory_id && item.version === one.version)))
        throw memoryErrors.conflict("Project memories changed after the purge preview", { key: "workbench.memory.error.delete-changed" });
      if (exact && exact.candidates.some(one => !currentCandidates.some(item => item.candidate_id === one.candidate_id && item.version === one.version)))
        throw memoryErrors.conflict("Suggestion changed before forgetting was accepted", { key: "workbench.memory.error.delete-changed" });
      // Of a whole space, what is gone by itself since is no conflict; anything it did not name is.
      if (expectedCandidates && currentCandidates.some(one => !expectedCandidates.some(item => item.candidate_id === one.candidate_id && item.version === one.version)))
        throw memoryErrors.conflict("Project suggestions changed after the purge preview", { key: "workbench.memory.error.delete-changed" });
      const now = selection(currentCandidates), named = (found: readonly unknown[], all: readonly unknown[]) => found.every(one => all.some(item => isDeepStrictEqual(one, item)));
      // The memories themselves were compared above, each at the version it has now.
      if (entireScope ? !named(now.candidates, fixed.candidates) || !named(now.source_event_ids, fixed.source_event_ids) : !isDeepStrictEqual(now, fixed))
        throw memoryErrors.conflict("Related suggestions or sources changed before forgetting", { key: "workbench.memory.error.delete-changed" });
      if (retried) {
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
      decision = ports.ledger.forgetting.accept({ operation_id: caller.operation_id!, actor_id: caller.actor_id,
        ...where, selection_mode: fixed.selection_mode, memories: fixed.memories, candidates, source_event_ids });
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
      if (entireScope || !cleanup) return decision;
      const purge = async (memory_id: string, condition: { expected_version: number; operation_id: string; signal?: AbortSignal }) => {
        const removal = await ports.operations.tombstoneFirst(caller, where, memory_id, condition, at => deleting(memory_id).tombstone({ ...where, memory_id, ...at }));
        await deleting(memory_id).remove({ ...where, ...removal, memory_id });
        await ports.beforeEffect?.();
        caller.signal?.throwIfAborted();
      };
      for (const twin of twins) {
        if (ports.ledger.removed(twin.memory_id)) continue;
        await purge(twin.memory_id, ports.operations.formal(caller, { ...where, entry: twin }, "purge", twin.version));
        ports.ledger.forget(twin.memory_id, "related");
      }
      const waiting = new Set((await backend!.candidates.list(where.scope, where.owner)).map(one => one.candidate_id));
      for (const { candidate_id, ...condition } of ports.operations.candidatePurges(caller, where, decision.candidates, [])) {
        if (waiting.has(candidate_id) || ports.operations.find(caller, `tombstone:${candidate_id}`)) await purge(candidate_id, condition);
        ports.ledger.dropCandidate(candidate_id);
      }
    } catch (error) { failed(caller, error, true); }
    return decision;
  };
  return {
    hidden: (where, kind, id) => ports.ledger.forgetting.read().decisions.some(one => one.scope === where.scope && one.owner === where.owner
      && (kind === "memory" ? one.memories.some(item => item.memory_id === id) : one.candidates.some(item => item.candidate_id === id))),
    readPhase: () => {
      const facts = ports.ledger.forgetting.read();
      return {
        hidden: (where, kind, id) => facts.decisions.some(one => one.scope === where.scope && one.owner === where.owner
          && (kind === "memory" ? one.memories.some(item => item.memory_id === id) : one.candidates.some(item => item.candidate_id === id))),
        pending: (where, id) => facts.decisions.some(one => one.scope === where.scope && one.owner === where.owner
          && one.memories.some(item => (id === undefined || item.memory_id === id) && !settled(one, item.memory_id))),
        assertCurrent: () => {
          if (!isDeepStrictEqual(facts, ports.ledger.forgetting.read()))
            throw memoryErrors.conflict("Forgetting facts changed during a synchronous read", { key: "workbench.memory.error.forgotten-during-read" });
        },
      };
    },
    failed,
    prepare: async (caller, where, memories) => {
      if (!ports.backend) throw memoryErrors.unavailable("Forgetting requires a memory backend", { key: "common.error.unavailable" });
      await prepareSelection(caller, where, memories, false);
    },
    accept: (caller, where, memories) => prepareSelection(caller, where, memories, false, undefined, false),
    acceptExact: (caller, where, selected) => prepareSelection(caller, where, selected.memories, false, undefined, false, {
      selection_mode: "exact-identities", memories: selected.memories,
      candidates: [...selected.candidates].sort((a, b) => compareCodeUnits(a.candidate_id, b.candidate_id)), source_event_ids: [],
    }),
    prepareProjectScope: (caller, where, memories, candidates = []) => prepareSelection(caller, where, memories, true, candidates),
    finish: async (caller, decision, ask, line) => {
      const where = { scope: decision.scope, owner: decision.owner }, backend = ports.backend!.withCaller(caller);
      // The suggestions that go with it.
      if (decision.selection_mode === "related") await prepareSelection(caller, where, decision.memories, false);
      const there = new Set((await backend.list(where.scope, where.owner)).map(entry => entry.memory_id));
      let found = false;
      const remove = async (id: string, version: number, close: () => void) => {
        const own = ports.operations.find(caller, `purge:${id}`);
        // A deletion of its own goes in two steps, and may have stopped between them.
        if (own) await backend.remove({ ...where, memory_id: id, ...await ports.operations.tombstoneFirst(caller, where, id, { expected_version: own.expected_version!, operation_id: own.operation_id, ...optSignal(caller.signal) },
          at => backend.tombstone({ ...where, memory_id: id, ...at })) });
        else if (there.has(id)) await backend.remove({ ...where, memory_id: id, expected_version: version, operation_id: ask(id), ...optSignal(caller.signal) });
        found ||= !!own || there.has(id);
        await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
        ports.ledger.transaction(close);
      };
      for (const { memory_id, version } of decision.memories) if (!ports.ledger.removed(memory_id))
        await remove(memory_id, version, () => { ports.ledger.forget(memory_id, decision.selection_mode); line(memory_id); });
      if (decision.selection_mode !== "exact-identities") return found;
      for (const one of await backend.candidates.list(where.scope, where.owner)) there.add(one.candidate_id);
      for (const { candidate_id, version } of decision.candidates) if (there.has(candidate_id) || ports.ledger.candidates(caller.actor_id).some(note => note.candidate_id === candidate_id))
        await remove(candidate_id, version, () => ports.ledger.dropCandidate(candidate_id));
      return found;
    },
  };
}

/* ---- Project deletion purge ---- */

function projectScopes(ledger: MemoryLedgerPort, projectId: string): Place[] {
  const scopes: Place[] = [{ scope: "project", owner: projectId }];
  for (const found of [...ledger.owners(projectId), ...ledger.candidateOwners(projectId)]) {
    if (found.scope === "character" && !scopes.some(target => target.scope === "character" && target.owner === found.owner))
      scopes.push({ scope: "character", owner: found.owner });
  }
  return [scopes[0]!, ...scopes.slice(1).sort((a, b) => compareCodeUnits(a.owner, b.owner))];
}

async function scopePlanFor(backend: MemoryBackendPort, ledger: MemoryLedgerPort, caller: MemoryCaller, target: Place) {
  const id = `${caller.operation_id}:${placeTaskId(target)}`;
  let plan = readTask(ledger, "project-clear", caller.actor_id, id) as ProjectClearSelection | undefined;
  if (!plan) {
    plan = { preview: await backend.previewScope(target.scope, target.owner),
      candidates: (await backend.candidates.list(target.scope, target.owner)).map(item => ({ candidate_id: item.candidate_id, version: item.version })) };
    saveTask(ledger, "project-clear", caller.actor_id, id, plan, new Date().toISOString());
  }
  return plan;
}

async function purgeScope(backend: MemoryBackendPort, ledger: MemoryLedgerPort, caller: MemoryCaller,
  target: Place, forgotten: Set<string>, accepted: readonly { memory_id: string }[]): Promise<void> {
  const plan = await scopePlanFor(backend, ledger, caller, target);
  for (const candidate of plan.candidates) await backend.remove({ ...target, memory_id: candidate.candidate_id,
    expected_version: candidate.version, operation_id: `${plan.preview.operation_id}:candidate:${candidate.candidate_id}`, ...optSignal(caller.signal) });
  const result = await backend.clearScope({ ...target, preview: plan.preview, operation_id: plan.preview.operation_id, ...optSignal(caller.signal) });
  for (const item of result.items) if (item.outcome === "completed" || item.outcome === "already-absent") forgotten.add(item.memory_id);
  ledger.transaction(() => { for (const id of forgotten) ledger.forget(id, "related"); });
  if (result.items.some(item => item.outcome !== "completed" && item.outcome !== "already-absent"))
    throw memoryErrors.conflict("Project memory cleanup only partially completed", { key: "workbench.memory.error.project-cleanup-incomplete" });
  for (const one of accepted) forgotten.add(one.memory_id);
}

/** Delete all memories, waiting candidates and ledger rows belonging to a deleted project and its Characters. */
export async function purgeProjectMemories(ports: { backend: MemoryBackendPort | null; ledger: MemoryLedgerPort; caller?: MemoryCaller }, projectId: string): Promise<{ removed: number }> {
  const { ledger } = ports;
  if (!ports.caller?.operation_id) throw memoryErrors.forbidden("Project memory deletion requires owner authority and an operation ID", { key: "common.error.forbidden" });
  const caller = ports.caller, now = () => new Date(), operations = createMemoryOperations(ledger, randomUUID, now);
  const backend = ports.backend && recordingBackend(ports.backend, operations.flush);
  const scopePlan = readTask(ledger, "project-clear", caller.actor_id, caller.operation_id!) as { scopes: Place[]; complete?: boolean } | undefined;
  if (scopePlan?.complete) return { removed: 0 };
  let scopes = scopePlan?.scopes;
  if (!scopes) {
    scopes = projectScopes(ledger, projectId);
    saveTask(ledger, "project-clear", caller.actor_id, caller.operation_id!, { scopes }, now().toISOString());
  }
  const assertCurrent = () => {
    if (projectScopes(ledger, projectId).some(one => !scopes!.some(old => isDeepStrictEqual(old, one))))
      throw memoryErrors.conflict("Project memory scope changed after selection", { key: "workbench.memory.error.project-cleanup-changed" });
  };
  const forgetting = createMemoryForgetting({ backend, ledger, operations, assertCurrent });
  const forgotten = new Set<string>(), accepted = new Map<string, readonly { memory_id: string }[]>();
  if (backend) for (const target of scopes) await scopePlanFor(backend.withCaller(caller), ledger, caller, target);
  for (const target of scopes) {
    const scopeCaller = operations.child(caller, `project-delete:${target.scope}:${target.owner}`);
    try {
      const plan = backend ? await scopePlanFor(backend.withCaller(scopeCaller), ledger, caller, target) : undefined;
      const waiting = new Set(plan?.candidates.map(one => one.candidate_id));
      // Something else may have finished removing one of them since the deletion named it.
      const decision = await forgetting.prepareProjectScope(scopeCaller, target,
        (plan?.preview.items ?? []).filter(one => !waiting.has(one.memory_id) && !ledger.removed(one.memory_id)), plan?.candidates ?? []);
      accepted.set(scopeCaller.operation_id!, decision?.memories ?? []);
    } catch (error) { forgetting.failed(scopeCaller, error); }
  }
  for (const target of scopes) {
    const scopeCaller = operations.child(caller, `project-delete:${target.scope}:${target.owner}`);
    try {
      const memories = accepted.get(scopeCaller.operation_id!)!;
      if (backend) await purgeScope(backend.withCaller(scopeCaller), ledger, caller, target, forgotten, memories);
      else for (const one of memories) forgotten.add(one.memory_id);
    } catch (error) { forgetting.failed(scopeCaller, error); }
  }
  let unchanged: (() => void) | undefined;
  if (backend) {
    const bound = backend.withCaller(caller);
    unchanged = await bound.observeWrites();
    for (const target of scopes) {
      if ((await bound.list(target.scope, target.owner)).length || (await bound.candidates.list(target.scope, target.owner)).length)
        throw memoryErrors.conflict("New project memories appeared after cleanup", { key: "workbench.memory.error.project-cleanup-changed" });
    }
  }
  caller.signal?.throwIfAborted();
  unchanged?.();
  assertCurrent();
  ledger.transaction(() => {
    const clearedAt = now().toISOString();
    for (const id of forgotten) ledger.forget(id, "related");
    ledger.forgetScopes({ scopes, project_id: projectId, prefs_keys: [projectPrefsKey(projectId)],
      signal_prefixes: scopes.map(target => `${target.scope}|${target.owner}|`) });
    saveTask(ledger, "project-clear", caller.actor_id, caller.operation_id!, { scopes, complete: true }, clearedAt);
  });
  return { removed: forgotten.size };
}
