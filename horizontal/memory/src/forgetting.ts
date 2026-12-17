import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDeepStrictEqual } from "node:util";
import type { MemoryForgettingDecision, MemoryLedgerPort, MemoryScope } from "@molis-ai/molis-work-contracts/services/memory";
import type { MemoryBackendCandidate, MemoryBackendPort } from "./backend.js";
import type { MemoryCaller } from "./service.js";
import { MemoryOperations } from "./operations.js";
import { MemoryPromotion } from "./promotion.js";
import { memoryErrors } from "./errors.js";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";

type Place = { scope: MemoryScope; owner: string };
type Selection = readonly { memory_id: string; version: number }[];
type Fixed = Pick<MemoryForgettingDecision, "selection_mode" | "memories" | "candidates" | "source_event_ids">;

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

/** A person's fixed deletion is durable before cleanup; the original SDK operations still own physical removal. */
export class MemoryForgetting {
  /** Entries whose removal is recorded; the marker is never taken back, so this only grows. */
  private readonly removed = new Set<string>();
  constructor(private readonly ports: { ledger: MemoryLedgerPort; backend: MemoryBackendPort | null; operations: MemoryOperations;
    promotions: Pick<MemoryPromotion, "linked" | "retainSuppression">; beforeEffect?(): void | Promise<void>; assertCurrent?(): void }) {}

  hidden(where: Place, kind: "memory" | "memory-candidate", id: string): boolean {
    return this.ports.ledger.forgetting.read().decisions.some(one => one.scope === where.scope && one.owner === where.owner
      && (kind === "memory" ? one.memories.some(item => item.memory_id === id) : one.candidates.some(item => item.candidate_id === id)));
  }

  /** Internal synchronous phase only: never retain this across a wait or an external callback. */
  readPhase() {
    const facts = this.ports.ledger.forgetting.read();
    return {
      hidden: (where: Place, kind: "memory" | "memory-candidate", id: string): boolean => facts.decisions.some(one => one.scope === where.scope && one.owner === where.owner
        && (kind === "memory" ? one.memories.some(item => item.memory_id === id) : one.candidates.some(item => item.candidate_id === id))),
      // Reads return formal memories only (a waiting suggestion is read by name, under the write gate's \`hidden\`), so only
      // a decision's memories can still be met by a read until they are tombstoned or removed.
      pending: (where: Place, id?: string): boolean => facts.decisions.some(one => one.scope === where.scope && one.owner === where.owner
        && one.memories.some(item => (id === undefined || item.memory_id === id) && !this.settled(one, item.memory_id))),
      assertCurrent: (): void => {
        if (!isDeepStrictEqual(facts, this.ports.ledger.forgetting.read()))
          throw memoryErrors.conflict("Forgetting facts changed during a synchronous read", { key: "workbench.memory.error.forgotten-during-read" });
      },
    };
  }

  /** Removed for good, or tombstoned by the forgetting's own removal so that no unnamed read meets it any more. */
  private settled(decision: MemoryForgettingDecision, id: string): boolean {
    if (this.removed.has(id)) return true;
    if (this.ports.ledger.marker("", `memory-forgotten:${id}`)) {
      this.removed.add(id);
      return true;
    }
    return this.ports.operations.tombstoned(decision.actor_id, decision.operation_id, id);
  }

  private accepted(caller: MemoryCaller): MemoryForgettingDecision | undefined {
    return this.ports.ledger.forgetting.read().decisions.find(one => one.actor_id === caller.actor_id && one.operation_id === caller.operation_id);
  }

  /** Ledger-only projections participate too; no SDK list can prove their text was physically removed. */
  private related(caller: MemoryCaller, where: Place, memories: Selection, current: readonly MemoryBackendCandidate[], entireScope = false): Fixed {
    const notes = this.ports.ledger.candidates(caller.actor_id).filter(one => one.scope === where.scope && one.owner === where.owner);
    const ids = new Set(memories.map(one => one.memory_id));
    const sources = new Set([...ids].flatMap(id => this.ports.promotions.linked(caller.actor_id, id)).map(one => one.event_id));
    const selected: Array<{ candidate_id: string; version: number }> = [], associated: string[] = [];
    const sdk = new Map(current.map(one => [one.candidate_id, one])), projected = new Map(notes.map(one => [one.candidate_id, one]));
    for (const candidate_id of new Set([...sdk.keys(), ...projected.keys()])) {
      const entry = sdk.get(candidate_id), note = projected.get(candidate_id);
      const refs = [...entry?.sources ?? [], ...note?.source_refs ?? []];
      if (!entireScope && !(ids.has(candidate_id) || note?.memory_id && ids.has(note.memory_id)
        || note?.supersedes && ids.has(note.supersedes) || refs.some(one => sources.has(one.event_id)))) continue;
      selected.push({ candidate_id, version: entry?.version ?? note!.version });
      associated.push(...refs.map(one => one.event_id));
    }
    return { selection_mode: "related", memories, candidates: selected.sort((a, b) => compareCodeUnits(a.candidate_id, b.candidate_id)),
      source_event_ids: [...new Set([...sources, ...associated])].sort() };
  }

  /** A missing SDK body does not erase an existing ledger projection's recorded identity/version. */
  private projectMemories(caller: MemoryCaller, where: Place, current: Selection): Selection {
    const found = new Map(current.map(one => [one.memory_id, one]));
    const changes = this.ports.ledger.changes(caller.actor_id, -1).filter(one => one.scope === where.scope && one.owner === where.owner && one.memory_id);
    for (const memory_id of new Set(changes.map(one => one.memory_id!))) {
      if (found.has(memory_id)) continue;
      const versions = [...changes.filter(one => one.memory_id === memory_id).map(one => one.applied_version),
        ...this.ports.ledger.revisions(memory_id).map(one => one.version)].filter((one): one is number => Number.isSafeInteger(one) && one! > 0);
      if (!versions.length) {
        // An already accepted decision is sufficient even if the only projection left is its body-free removal row.
        const accepted = this.ports.ledger.forgetting.read().decisions.flatMap(one => one.scope === where.scope && one.owner === where.owner ? one.memories : [])
          .find(one => one.memory_id === memory_id);
        if (!accepted) throw memoryErrors.conflict("Project memory has no verifiable version for cleanup", { key: "common.error.conflict" });
        found.set(memory_id, accepted);
      } else found.set(memory_id, { memory_id, version: Math.max(...versions) });
    }
    return [...found.values()].sort((a, b) => compareCodeUnits(a.memory_id, b.memory_id));
  }

  /** Read failure means acceptance is unknown, never proof of a rollback. */
  failed(caller: MemoryCaller, error: unknown, knownAccepted = false): never {
    if (error instanceof ActionError && error.details?.operation_id === caller.operation_id
      && ["accepted", "unknown", "conflict", "not-accepted"].includes(String(error.details?.forgetting))) throw error;
    if (knownAccepted) throw memoryErrors.unavailable("Forgetting accepted but cleanup incomplete", { key: "workbench.memory.error.forget-incomplete" }, {
      operation_id: caller.operation_id, forgetting: "accepted", cleanup: "pending" });
    let accepted: MemoryForgettingDecision | undefined;
    try { accepted = this.accepted(caller); }
    catch { throw memoryErrors.unavailable("Forgetting outcome unknown, memory use suspended", { key: "workbench.memory.error.forget-unconfirmed" }, {
      operation_id: caller.operation_id, forgetting: "unknown", cleanup: "pending" }); }
    if (accepted) throw memoryErrors.unavailable("Forgetting accepted but cleanup incomplete", { key: "workbench.memory.error.forget-incomplete" }, {
      operation_id: accepted.operation_id, forgetting: "accepted", cleanup: "pending" });
    throw error;
  }

  async prepare(caller: MemoryCaller, where: Place, memories: Selection): Promise<void> {
    if (!this.ports.backend) throw memoryErrors.unavailable("Forgetting requires a memory backend", { key: "common.error.unavailable" });
    await this.prepareSelection(caller, where, memories, false);
  }

  /** The same fixed subset acceptance, with no candidate or formal physical cleanup. */
  accept(caller: MemoryCaller, where: Place, memories: Selection): Promise<MemoryForgettingDecision | undefined> {
    return this.prepareSelection(caller, where, memories, false, undefined, false);
  }

  /** Internal fixed-identity collaborator; Session selection and its authorization stay with the caller. */
  acceptExact(caller: MemoryCaller, where: Place, selected: Pick<Fixed, "memories" | "candidates">): Promise<MemoryForgettingDecision | undefined> {
    return this.prepareSelection(caller, where, selected.memories, false, undefined, false, {
      selection_mode: "exact-identities", memories: selected.memories, candidates: [...selected.candidates]
        .sort((a, b) => compareCodeUnits(a.candidate_id, b.candidate_id)), source_event_ids: [],
    });
  }

  /** The original project receipt owns SDK cleanup; acceptance includes every candidate in its fixed scope. */
  prepareProjectScope(caller: MemoryCaller, where: Place, memories: Selection,
    candidates: readonly { candidate_id: string; version: number }[] = []): Promise<MemoryForgettingDecision | undefined> {
    return this.prepareSelection(caller, where, memories, true, candidates);
  }

  private async prepareSelection(caller: MemoryCaller, where: Place, memories: Selection, entireScope: boolean,
    expectedCandidates?: readonly { candidate_id: string; version: number }[], cleanup = true, exact?: Fixed): Promise<MemoryForgettingDecision | undefined> {
    memories = memories.map(one => ({ memory_id: one.memory_id, version: one.version })).sort((a, b) => compareCodeUnits(a.memory_id, b.memory_id));
    const backend = this.ports.backend?.withCaller(caller), previous = this.accepted(caller);
    const selection = (candidates: readonly MemoryBackendCandidate[]): Fixed => exact ? { ...exact, memories } : this.related(caller, where,
      entireScope ? this.projectMemories(caller, where, memories) : memories, candidates, entireScope);
    let fixed: Fixed, retried = false;
    if (previous) {
      if (previous.selection_mode !== (exact?.selection_mode ?? "related") || previous.scope !== where.scope || previous.owner !== where.owner
        || exact && !isDeepStrictEqual({ selection_mode: previous.selection_mode, memories: previous.memories, candidates: previous.candidates, source_event_ids: previous.source_event_ids }, selection([])) || (entireScope
        ? memories.some(one => !previous.memories.some(prior => prior.memory_id === one.memory_id && prior.version === one.version))
        : !isDeepStrictEqual(previous.memories, memories)))
        throw memoryErrors.conflict("Forgetting operation cannot change its selection", { key: "workbench.memory.error.selection-changed" }, { operation_id: caller.operation_id, forgetting: "conflict" });
      fixed = { selection_mode: previous.selection_mode, memories: previous.memories, candidates: previous.candidates, source_event_ids: previous.source_event_ids };
    } else {
      const earlier = this.ports.operations.find(caller, "forget-selection");
      retried = !!earlier;
      if (earlier && !earlier.forgetting) throw memoryErrors.conflict("Original forgetting selection is incomplete", { key: "workbench.memory.error.check-result" });
      fixed = earlier?.forgetting ?? selection(backend ? await backend.candidates.list(where.scope, where.owner) : []);
      if (fixed.selection_mode !== (exact?.selection_mode ?? "related") || exact && !isDeepStrictEqual(fixed, selection([])))
        throw memoryErrors.conflict("Forgetting operation cannot change its selection", { key: "workbench.memory.error.selection-changed" });
      this.ports.operations.begin(caller, "forget-selection", { kind: "forget-selection", ...where, forgetting: fixed });
    }
    const { candidates, source_event_ids } = fixed;
    await this.ports.beforeEffect?.();
    caller.signal?.throwIfAborted();
    const unchanged = previous || !backend ? undefined : await backend.observeWrites();
    if (!previous) {
      // All waits, including source discovery and beforeEffect, precede the current canonical/CAS check.
      // No await separates the final canonical comparison from Storage's original-owner synchronous accept.
      for (const one of memories) await backend!.previewMutation({ ...where, memory_id: one.memory_id,
        expected_version: one.version, operation_id: `${caller.operation_id}:forget-preview:${one.memory_id}`,
        mutation: { kind: "remove" }, ...(caller.signal ? { signal: caller.signal } : {}) });
      const currentCandidates = backend ? await backend.candidates.list(where.scope, where.owner) : [];
      const current = backend ? await backend.list(where.scope, where.owner) : [];
      if (memories.some(one => !current.some(item => item.memory_id === one.memory_id && item.version === one.version)))
        throw memoryErrors.conflict("Memory changed before forgetting was accepted", { key: "workbench.memory.error.delete-changed" });
      if (entireScope && current.some(one => !memories.some(item => item.memory_id === one.memory_id && item.version === one.version)))
        throw memoryErrors.conflict("Project memories changed after the purge preview", { key: "workbench.memory.error.delete-changed" });
      if (exact && exact.candidates.some(one => !currentCandidates.some(item => item.candidate_id === one.candidate_id && item.version === one.version)))
        throw memoryErrors.conflict("Suggestion changed before forgetting was accepted", { key: "workbench.memory.error.delete-changed" });
      if (expectedCandidates && !isDeepStrictEqual([...expectedCandidates].sort((a, b) => compareCodeUnits(a.candidate_id, b.candidate_id)),
        currentCandidates.map(one => ({ candidate_id: one.candidate_id, version: one.version })).sort((a, b) => compareCodeUnits(a.candidate_id, b.candidate_id))))
        throw memoryErrors.conflict("Project suggestions changed after the purge preview", { key: "workbench.memory.error.delete-changed" });
      if (!isDeepStrictEqual(selection(currentCandidates), fixed))
        throw memoryErrors.conflict("Related suggestions or sources changed before forgetting", { key: "workbench.memory.error.delete-changed" });
      // One table: a suggestion decided elsewhere leaves the waiting list instead of showing a newer version. A retry may not
      // fall back to the note's old version for a suggestion the App still has as waiting, unless this operation tombstoned it.
      if (retried) {
        const waiting = new Map(currentCandidates.map(one => [one.candidate_id, one.version]));
        const notes = new Map(this.ports.ledger.candidates(caller.actor_id).map(one => [one.candidate_id, one]));
        if (fixed.candidates.some(one => notes.get(one.candidate_id)?.state === "pending" && waiting.get(one.candidate_id) !== one.version
          && !this.ports.operations.find(caller, `tombstone:${one.candidate_id}`)))
          throw memoryErrors.conflict("Related suggestions or sources changed before forgetting", { key: "workbench.memory.error.delete-changed" });
      }
    }
    caller.signal?.throwIfAborted();
    unchanged?.();
    this.ports.assertCurrent?.();
    if (!fixed.memories.length && !candidates.length && !source_event_ids.length) return;
    let decision: MemoryForgettingDecision;
    try { decision = this.ports.ledger.forgetting.accept({ operation_id: caller.operation_id!, actor_id: caller.actor_id,
      ...where, selection_mode: fixed.selection_mode, memories: fixed.memories, candidates, source_event_ids }); }
    catch (error) {
      if (error instanceof Error && "code" in error && error.code === "memory.conflict")
        throw memoryErrors.conflict("Forgetting operation cannot change its selection", { key: "workbench.memory.error.selection-changed" }, { operation_id: caller.operation_id, forgetting: "conflict" });
      let absent = false;
      try { absent = this.accepted(caller) === undefined; } catch { /* Unknown facts remain a closed read gate. */ }
      if (absent) throw memoryErrors.unavailable("Forgetting not accepted, cleanup not started", { key: "workbench.memory.error.forget-not-started" }, {
        operation_id: caller.operation_id, forgetting: "not-accepted", cleanup: "not-started" });
      throw memoryErrors.unavailable("Forgetting outcome unknown, cleanup paused", { key: "workbench.memory.error.forget-unknown" }, {
        operation_id: caller.operation_id, forgetting: "unknown", cleanup: "pending" });
    }
    try {
    caller.signal?.throwIfAborted();
    // Ledger markers are projections. Retrying uses the accepted event identities even if source links were already cleared.
    this.ports.promotions.retainSuppression(caller.actor_id, where.scope, where.owner, decision.source_event_ids);
    if (entireScope || !cleanup) return decision;
    // One table: only a suggestion still waiting has a body. An accepted or promoted one is that memory under the same id (the
    // memory's own removal deletes it), and one settled into another memory or closed is a tombstone with no body.
    const waiting = new Set((await backend!.candidates.list(where.scope, where.owner)).map(one => one.candidate_id));
    for (const selected of this.ports.operations.candidatePurges(caller, where, decision.candidates, [])) {
      // A suggestion is deleted for good by the same permanent removal as a memory, under its own id; a retry finishes what it began.
      const { candidate_id, ...condition } = selected;
      if (waiting.has(candidate_id) || this.ports.operations.find(caller, `tombstone:${candidate_id}`)) {
        const removal = await this.ports.operations.tombstoneFirst(caller, where, candidate_id, condition,
          at => backend!.tombstone({ ...where, memory_id: candidate_id, ...at }));
        await backend!.remove({ ...where, ...removal, memory_id: candidate_id });
        await this.ports.beforeEffect?.();
        caller.signal?.throwIfAborted();
      }
      this.ports.ledger.dropCandidate(selected.candidate_id);
    }
    } catch (error) { this.failed(caller, error, true); }
    return decision;
  }
}
