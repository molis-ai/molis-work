import type { AgentMemoryFormationResult, AgentMemorySourceRef, AgentMemorySourceSnapshot } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MEMORY_KINDS, type MemoryEvidenceInput, type MemoryKind, type MemoryLedgerPort, type MemoryScope, type MemoryWriteResult } from "@molis-ai/molis-work-contracts/services/memory";
import { refusedAsNothing, type MemoryBackendPort } from "./backend.js";
import type { MemoryCaller, MemoryService } from "./service.js";
import type { MemoryOperations } from "./operations.js";
import type { MemoryScopeCommands } from "./scope-commands.js";
import { formationContext, formationPending, formationSlots, formationSources, formedRecord, type FormationSnapshot } from "./formation.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { memoryErrors } from "./errors.js";
import { callerClassAllowed, callerClassReadPossible } from "./class-restrictions.js";
import { newMemoryClassification } from "./classification.js";
import { consumerAccess, formationAllowed } from "./prefs.js";
import { looksLikeInstruction, sameText } from "./text.js";
import { DO_NOT_REMEMBER } from "./spoken.js";
import { CANDIDATE_TTL_MS } from "./policy.js";

export interface MemoryProposal {
  text: string;
  kind: MemoryKind;
  scope: MemoryScope;
  applies_when?: string | null;
  basis: "explicit" | "inferred";
  quote: string;
  /** A model pointer never proves equivalence or independent evidence. */
  same_as?: string | null;
  supersedes?: string | null;
}
export interface MemoryLearned {
  text: string;
  outcome: MemoryWriteResult["outcome"] | "skipped";
  reason: string;
  candidate_id: string | null;
  memory_id: string | null;
}
export interface MemoryLearningResult { learned: MemoryLearned[]; formation: AgentMemoryFormationResult; recording_error?: { code: string } }
interface LearningPorts {
  backend: MemoryBackendPort;
  ledger: MemoryLedgerPort;
  scopes: MemoryScopeCommands;
  operations: MemoryOperations;
  offer: MemoryService["offer"];
  beforeEffect?(): void | Promise<void>;
  bindFormationSources?(refs: readonly AgentMemorySourceRef[]): void | Promise<void>;
  isForgotten: MemoryService["isForgotten"];
  now?: () => Date;
}
const twinWaitingText = () => tryUiText("workbench.memory.learning.twin-waiting") ?? "A matching suggestion is already waiting for your approval";
const contextChangedText = () => tryUiText("workbench.memory.learning.context-changed") ?? "Memories or suggestions here changed during extraction; please review before approving";
const changedMeanwhileText = () => tryUiText("workbench.memory.learning.changed-meanwhile") ?? "This suggestion changed before it was recorded; the current version stands";
const placeKey = (where: { scope: string; owner: string }) => JSON.stringify([where.scope, where.owner]);

/** Product admission and promotion surround the SDK's sole automatic formation owner. */
export class MemoryLearning {
  constructor(private readonly ports: LearningPorts) {}

  private nowMs(): number {
    return (this.ports.now?.() ?? new Date()).getTime();
  }

  /**
   * Only structural conditions decide whether the formation model is asked: the person said something, and there is somewhere they
   * allow learning into. Whether what they said is worth keeping is the model's judgment, in any language. The one word check left is
   * a veto: an explicit "don't remember" stops this round and never starts one; the model is told the same in its instructions.
   */
  worthLearning(caller: MemoryCaller, said: readonly string[]): boolean {
    if (!(said.at(-1) ?? "").trim() || said.some(text => DO_NOT_REMEMBER.test(text))) return false;
    return this.places(caller).length > 0;
  }

  private places(caller: MemoryCaller) {
    return this.ports.scopes.scopesFor(caller, ["personal", "project"], true).flatMap(where => {
      const prefs = this.ports.scopes.prefsAt(caller.actor_id, where);
      const access = consumerAccess(prefs, caller.consumer, caller.plugin_id, "explicit");
      const plugin = caller.plugin_id ? consumerAccess(prefs, "plugin", caller.plugin_id, "explicit") : undefined;
      const kinds = MEMORY_KINDS.filter(kind => (!access.kinds || access.kinds.includes(kind)) && (!plugin?.kinds || plugin.kinds.includes(kind))
        && callerClassAllowed(prefs, caller, where.scope, { kind, classification: newMemoryClassification(caller, null).classification }, "formation"));
      return prefs.enabled && formationAllowed(this.ports.scopes.prefsAt(caller.actor_id, { scope: "personal", owner: caller.actor_id }), prefs) && prefs.learn_from_work && access.allowed && (!plugin || plugin.allowed) && kinds.length
        ? [{ ...where, auto: prefs.auto, kinds }] : [];
    });
  }

  private async snapshot(caller: MemoryCaller): Promise<FormationSnapshot> {
    const snapshot: FormationSnapshot = { places: this.places(caller), existing: [], pending: [] };
    for (const where of snapshot.places) {
      // Extraction is a task read, even when its later candidate decision needs a management binding.
      const prefs = this.ports.scopes.prefsAt(caller.actor_id, where);
      if (consumerAccess(prefs, caller.consumer, caller.plugin_id, "task").allowed
        && callerClassReadPossible(prefs, caller, where.scope, "task"))
        snapshot.existing.push(...await refusedAsNothing(this.ports.scopes.located({ ...caller, purpose: "task" }, where.scope, where.owner)));
      const canonical = consumerAccess(prefs, caller.consumer, caller.plugin_id, "task").allowed
        && callerClassReadPossible(prefs, caller, where.scope, "task")
        ? await refusedAsNothing(this.ports.backend.withCaller({ ...caller, purpose: "management", source_use: undefined }).candidates.list(where.scope, where.owner)) : [];
      for (const note of this.ports.ledger.candidates(caller.actor_id).filter(item => item.scope === where.scope && item.owner === where.owner)) {
        const entry = canonical.find(item => item.candidate_id === note.candidate_id);
        if (entry && entry.version === note.version && formationPending(caller, entry, this.nowMs())
          && callerClassAllowed(this.ports.scopes.prefsAt(caller.actor_id, where), caller, where.scope, entry.meta, "formation")
          && callerClassAllowed(this.ports.scopes.prefsAt(caller.actor_id, where), caller, where.scope, entry.meta, "task")) snapshot.pending.push({ note, entry });
      }
    }
    snapshot.existing = snapshot.existing.filter(row => !this.ports.isForgotten(row.scope, row.owner, "memory", row.entry.memory_id) && callerClassAllowed(this.ports.scopes.prefsAt(caller.actor_id, row), caller, row.scope, row.entry.meta, "task"));
    snapshot.pending = snapshot.pending.filter(row => !this.ports.isForgotten(row.note.scope, row.note.owner, "memory-candidate", row.entry.candidate_id) && formationPending(caller, row.entry, this.nowMs()) && callerClassAllowed(this.ports.scopes.prefsAt(caller.actor_id, row.note), caller, row.note.scope, row.entry.meta, "formation")
      && callerClassAllowed(this.ports.scopes.prefsAt(caller.actor_id, row.note), caller, row.note.scope, row.entry.meta, "task"));
    return snapshot;
  }

  async context(caller: MemoryCaller) { return formationContext(caller, await this.snapshot(caller)); }

  /**
   * The context this formation was planned under, read again before the model is asked, once it has answered, and at each proposal.
   * A memory or suggestion the person changed or decided on before the model is asked refuses the dispatch, which costs nothing. Once
   * the answer has arrived it is not thrown away for that (decision 70): its place is noted in `changed`, and the suggestions formed
   * there wait for the person with a note to check them. What was withdrawn from this caller (a memory no longer
   * readable here, a suggestion reclassified out of reach, a class or forming switch closed, something forgotten) still refuses (C-09).
   */
  private async validateContext(caller: MemoryCaller, snapshot: FormationSnapshot, changed: Set<string>, answered: boolean): Promise<void> {
    caller.signal?.throwIfAborted();
    for (const where of snapshot.places) {
      const expected = snapshot.existing.filter(row => row.scope === where.scope && row.owner === where.owner);
      if (expected.length) {
        const current = await this.ports.scopes.located({ ...caller, purpose: "task" }, where.scope, where.owner);
        // `located` leaves out what this caller may no longer read, so a memory missing here cannot be told from a withdrawn one.
        if (expected.some(row => !current.some(next => next.entry.memory_id === row.entry.memory_id))) throw memoryErrors.conflict("Source memory deleted or no longer readable", { key: "workbench.memory.error.source-unavailable" });
        if (expected.some(row => current.some(next => next.entry.memory_id === row.entry.memory_id && next.entry.version !== row.entry.version))) {
          if (!answered) throw memoryErrors.conflict("Source memory changed before model dispatch", { key: "workbench.memory.error.learning-context-changed" });
          changed.add(placeKey(where));
        }
      }
      const pending = snapshot.pending.filter(row => row.note.scope === where.scope && row.note.owner === where.owner);
      if (pending.length) {
        const prefs = this.ports.scopes.prefsAt(caller.actor_id, where);
        const current = await this.ports.backend.withCaller({ ...caller, purpose: "management", source_use: undefined }).candidates.list(where.scope, where.owner);
        for (const row of pending) {
          const next = current.find(one => one.candidate_id === row.entry.candidate_id);
          // A suggestion the person decided on is no longer listed: that is their change, not a withdrawal.
          if (next && (!callerClassAllowed(prefs, caller, where.scope, next.meta, "formation") || !callerClassAllowed(prefs, caller, where.scope, next.meta, "task")
            || !formationPending(caller, { ...next, meta: { ...next.meta, expires_at_ms: undefined } }, this.nowMs()))) throw memoryErrors.off("Source suggestion is no longer readable", { key: "workbench.memory.error.source-unavailable" });
          if (!next || next.version !== row.entry.version || !formationPending(caller, next, this.nowMs())) {
            if (!answered) throw memoryErrors.conflict("Source suggestion changed before model dispatch", { key: "workbench.memory.error.learning-context-changed" });
            changed.add(placeKey(where));
          }
        }
      }
    }
    caller.signal?.throwIfAborted();
    if (snapshot.existing.some(row => {
      const prefs = this.ports.scopes.prefsAt(caller.actor_id, row);
      return !consumerAccess(prefs, caller.consumer, caller.plugin_id, "task").allowed
        || !callerClassAllowed(prefs, caller, row.scope, row.entry.meta, "task");
    }) || snapshot.pending.some(row => !callerClassAllowed(this.ports.scopes.prefsAt(caller.actor_id, row.note), caller, row.note.scope, row.entry.meta, "formation")
      || !callerClassAllowed(this.ports.scopes.prefsAt(caller.actor_id, row.note), caller, row.note.scope, row.entry.meta, "task")
      || !consumerAccess(this.ports.scopes.prefsAt(caller.actor_id, row.note), caller.consumer, caller.plugin_id, "task").allowed
      || !formationPending(caller, row.entry, this.nowMs())))
      throw memoryErrors.off("Memory class permissions changed before model dispatch", { key: "workbench.memory.error.learning-changed" });
    if (snapshot.existing.some(one => this.ports.isForgotten(one.scope, one.owner, "memory", one.entry.memory_id))
      || snapshot.pending.some(one => this.ports.isForgotten(one.note.scope, one.note.owner, "memory-candidate", one.entry.candidate_id)))
      throw memoryErrors.conflict("Source memory or suggestion was forgotten", { key: "workbench.memory.error.source-forgotten" });
    const places = this.places(caller);
    if (snapshot.places.some(where => !places.some(current => current.scope === where.scope && current.owner === where.owner
      && where.kinds.every(kind => current.kinds.includes(kind))))) {
      throw memoryErrors.off("Memory formation disabled before model dispatch", { key: "workbench.memory.error.formation-off" });
    }
  }

  async learn(caller: MemoryCaller, input: { said: readonly string[]; sources?: readonly AgentMemorySourceSnapshot[] }): Promise<MemoryLearningResult> {
    caller = this.ports.operations.caller({ ...caller, source_use: "learning" });
    const backend = this.ports.backend.withCaller(caller);
    const skipped = async (): Promise<MemoryLearningResult> => ({ learned: [], formation: await backend.candidates.form({
      operation_id: caller.operation_id!, trigger: "none", ...(caller.signal ? { signal: caller.signal } : {}) }) });
    if (!this.worthLearning(caller, input.said)) return skipped();
    const snapshot = await this.snapshot(caller), sources = formationSources(caller, snapshot, input.sources ?? []);
    await this.ports.bindFormationSources?.(sources.refs);
    const retrying = this.ports.operations.find(caller, "form");
    const mark = this.ports.operations.begin(caller, "form", { kind: "form", scope: "personal", owner: caller.actor_id });
    const slots = formationSlots(caller, snapshot, mark.at).filter(slot => {
      const prefs = this.ports.scopes.prefsAt(caller.actor_id, { ...slot, project: caller.project_id });
      const before = slot.replacement && snapshot.existing.find(row => row.entry.memory_id === slot.replacement!.memory_id);
      return callerClassAllowed(prefs, caller, slot.scope, slot.meta, "formation")
        && (!before || callerClassAllowed(prefs, caller, before.scope, before.entry.meta, "formation"));
    });
    if (!slots.length) return skipped();
    const changed = new Set<string>();
    const formation = await backend.candidates.form({ operation_id: mark.operation_id, trigger: "run-end", sources: sources.refs,
      slots, context: formationContext(caller, snapshot, !!retrying), validate_context: answered => this.validateContext(caller, snapshot, changed, answered === true),
      ...(caller.signal ? { signal: caller.signal } : {}) });
    const learned: MemoryLearned[] = [];
    try {
      caller.signal?.throwIfAborted();
      for (const item of formation.items) {
        if (!item.candidate || (item.outcome !== "created" && item.outcome !== "replayed")) continue;
        const slot = slots.find(slot => slot.id === item.slot_id);
        if (!slot) throw memoryErrors.conflict("Formation receipt target is outside the authorized scope", { key: "common.error.conflict" });
        const receiptCaller: MemoryCaller = { ...caller, purpose: "management", candidate_access: { purpose: "formation-receipt",
          scope: slot.scope === "personal" ? "user" : slot.scope, owner: slot.owner, ...item.candidate } };
        const receiptBackend = this.ports.backend.withCaller(receiptCaller);
        const lookup = { scope: slot.scope, owner: slot.owner, candidate_id: item.candidate.candidate_id, ...(caller.signal ? { signal: caller.signal } : {}) };
        const entry = await receiptBackend.candidates.get(lookup);
        const saved = this.ports.ledger.candidates(caller.actor_id).find(note => note.candidate_id === lookup.candidate_id);
        const formed = this.ports.operations.child(receiptCaller, `formed:${lookup.candidate_id}`);
        if (!entry && saved?.state === "pending" && !saved.memory_id && this.ports.operations.find(formed, `promote:${saved.candidate_id}`)) {
          // One table, one step: this learning's own promotion already turned the suggestion into the memory and its record did
          // not complete. The original operation finishes that record; nothing is promoted again.
          const result = await this.ports.offer(formed, { scope: slot.scope, text: saved.text, kind: saved.kind, applies: saved.applies, basis: saved.basis,
            why: saved.why, evidence: [], from: "extraction", supersedes: saved.supersedes, candidate_id: saved.candidate_id, candidate_version: saved.version });
          learned.push({ text: saved.text, outcome: result.outcome, reason: result.reason, candidate_id: saved.candidate_id, memory_id: result.memory?.memory_id ?? null });
          continue;
        }
        if (!entry && saved) {
          // A replay after the decision: the SDK no longer lists it as a suggestion, the ledger says what happened.
          learned.push({ text: saved.text, outcome: saved.memory_id ? "duplicate" : "skipped",
            reason: tryUiText("workbench.memory.learning.already-decided") ?? "This suggestion has already been decided",
            candidate_id: saved.candidate_id, memory_id: saved.memory_id ?? null });
          continue;
        }
        if (entry?.sources?.some(source => !sources.refs.some(ref => ref.event_id === source.event_id && ref.version === source.version)))
          throw memoryErrors.conflict("Formation receipt references an unrelated source", { key: "common.error.conflict" });
        // A suggestion the person changed or decided on before it was registered stays as they left it; only that one is passed over.
        const changedMeanwhile = () => learned.push({ text: entry?.text ?? saved?.text ?? "", outcome: "skipped", reason: changedMeanwhileText(),
          candidate_id: lookup.candidate_id, memory_id: saved?.memory_id ?? null });
        if (!entry || entry.version !== item.candidate.version) { changedMeanwhile(); continue; }
        if (this.ports.beforeEffect) {
          await this.ports.beforeEffect();
          const current = await receiptBackend.candidates.get(lookup);
          if (!current || current.version !== entry.version) { changedMeanwhile(); continue; }
        }
        caller.signal?.throwIfAborted();
        if (!this.places(caller).some(place => place.scope === slot.scope && place.owner === slot.owner)
          || !callerClassAllowed(this.ports.scopes.prefsAt(caller.actor_id, { ...slot, project: caller.project_id }), caller, slot.scope, entry.meta, "formation")) throw memoryErrors.off("Memory formation disabled during recording", { key: "workbench.memory.error.formation-off" });
        if (saved && saved.version !== entry.version) { changedMeanwhile(); continue; }
        // What this formation read in the suggestion's place changed meanwhile: it is kept, and waits for the person with a note.
        const stale = !saved && changed.has(placeKey(slot));
        const planned = saved ?? formedRecord(caller, slot, entry, snapshot, sources, input.said);
        const record = stale ? { ...planned, hold_reason: looksLikeInstruction(entry.text) ?? contextChangedText() } : planned;
        // Another work already suggested the same thing and it is still waiting: unless this one adds an independent original (repeated), one suggestion is enough.
        const twin = !saved && record.basis !== "repeated" ? this.ports.ledger.candidates(caller.actor_id).find(note => note.scope === slot.scope && note.owner === slot.owner
          && note.state === "pending" && note.kind === record.kind && sameText(note.text, entry.text) && Date.parse(note.created_at) > this.nowMs() - CANDIDATE_TTL_MS
          && !this.ports.isForgotten(note.scope, note.owner, "memory-candidate", note.candidate_id)) : undefined;
        if (twin) {
          // The App does not register it (the SDK's own copy is left to its 14-day expiry: a learning caller may not decline a suggestion).
          learned.push({ text: entry.text, outcome: "skipped", reason: twinWaitingText(), candidate_id: twin.candidate_id, memory_id: null });
          continue;
        }
        if (!saved) this.ports.ledger.saveCandidate(record);
        // Preserve every confirmed candidate even when the same extraction later stopped; do not add a new write after cancellation/unknown.
        if (formation.outcome !== "completed" || record.basis !== "repeated" || stale) {
          learned.push({ text: entry.text, outcome: "candidate", reason: record.hold_reason ?? tryUiText("workbench.memory.hold.pending") ?? "Waiting for your approval", candidate_id: entry.candidate_id, memory_id: null });
          continue;
        }
        const evidence: MemoryEvidenceInput[] = (entry.sources ?? []).map(source => ({ kind: "said", ref: { kind: "memory-source", id: source.event_id, revision: source.version },
          at: new Date(source.occurred_at_ms).toISOString() }));
        const result = await this.ports.offer(formed, {
          scope: slot.scope, text: entry.text, kind: record.kind, applies: record.applies, basis: record.basis, why: record.why,
          evidence, from: "extraction", supersedes: record.supersedes, candidate_id: entry.candidate_id, candidate_version: record.version });
        learned.push({ text: entry.text, outcome: result.outcome, reason: result.reason, candidate_id: entry.candidate_id, memory_id: result.memory?.memory_id ?? null });
      }
    } catch (error) {
      const value = error && typeof error === "object" && "code" in error ? error.code : undefined;
      const code = typeof value === "string" && /^(?:(?:memory|agent)\.[a-z_]+|[A-Z][A-Z0-9_]{0,79})$/.test(value) ? value : "memory.conflict";
      return { learned, formation, recording_error: { code } };
    }
    return { learned, formation };
  }
}
