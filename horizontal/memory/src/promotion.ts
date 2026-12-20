import { isDeepStrictEqual } from "node:util";
import type { AgentMemoryCaller, AgentMemoryEntry, AgentMemoryPromotion, AgentMemoryPromotionRequest, AgentMemorySourceRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MEMORY_KINDS, type MemoryChangeRecord, type MemoryKind, type MemoryLedgerPort, type MemoryPrefs, type MemoryScope } from "@molis-ai/molis-work-contracts/services/memory";
import { fromEntryMeta } from "./facts.js";
import { memoryErrors } from "./errors.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { MEMORY_GATE_POLICY, MEMORY_GATE_VERSION, automaticMemoryHold, memoryGateRuleText } from "./policy.js";
import { theirWords } from "./spoken.js";
import { formationAllowed } from "./prefs.js";
import { callerClassAllowed } from "./class-restrictions.js";

interface PromotionPorts {
  ledger: MemoryLedgerPort;
  now(): Date;
  newId(): string;
  prefs(actor: string, scope: MemoryScope, project: string | null): MemoryPrefs;
}
const scopeOf = (entry: Pick<AgentMemoryEntry, "scope">): MemoryScope => entry.scope === "user" ? "personal" : entry.scope;
const sourcesKey = (memory: string) => `memory-source-links:${memory}`;
const forgottenKey = (scope: MemoryScope, owner: string, event: string) => `memory-source-forgotten:${JSON.stringify([scope, owner, event])}`;

/** The same source projection is shared by ordinary forgetting and the project-deletion owner. */
export function memoryPromotionSources(ledger: MemoryLedgerPort, now: () => Date): Pick<MemoryPromotion, "linked" | "retainSuppression"> {
  return {
    linked: (actor, memory) => (ledger.marker(actor, sourcesKey(memory))?.body as { sources?: AgentMemorySourceRef[] } | undefined)?.sources ?? [],
    retainSuppression: (actor, scope, owner, events) => ledger.transaction(() => {
      for (const event_id of events) ledger.setMarker(actor, forgottenKey(scope, owner, event_id), { event_id }, now().toISOString());
    }),
  };
}

/**
 * App approval policy for automatic memories. The SDK commits a promotion in one step once `decide` says so; the memory
 * service then records the change and its undo here, after that call returns. A retry of the same operation confirms the
 * SDK side and fills the record in.
 */
export class MemoryPromotion {
  readonly capability: AgentMemoryPromotion = {
    policy: MEMORY_GATE_POLICY, version: MEMORY_GATE_VERSION,
    decide: (caller, request) => this.decide(caller, request),
  };
  constructor(private readonly ports: PromotionPorts) {}

  sourceAllowed(actor: string, scope: MemoryScope, owner: string, refs: readonly AgentMemorySourceRef[]): boolean {
    return !this.ports.ledger.forgetting.read().decisions.some(one => one.actor_id === actor && one.scope === scope && one.owner === owner
      && refs.some(ref => one.source_event_ids.includes(ref.event_id)))
      && refs.every(ref => !this.ports.ledger.marker(actor, forgottenKey(scope, owner, ref.event_id)));
  }

  linked(actor: string, memory: string): readonly AgentMemorySourceRef[] {
    return memoryPromotionSources(this.ports.ledger, this.ports.now).linked(actor, memory);
  }

  /** Retain every source that ever contributed to this canonical memory, including replaced versions. */
  link(actor: string, memory: string, refs: readonly AgentMemorySourceRef[]): void {
    if (this.ports.ledger.forgetting.read().decisions.some(one => one.memories.some(item => item.memory_id === memory)))
      throw memoryErrors.conflict("Cannot attach sources to a forgotten memory", { key: "workbench.memory.error.forgotten" });
    if (!refs.length) return;
    const existing = this.linked(actor, memory);
    const sources = [...new Map([...existing, ...refs].map(ref => [JSON.stringify([ref.event_id, ref.version]), { event_id: ref.event_id, version: ref.version }])).values()];
    this.ports.ledger.setMarker(actor, sourcesKey(memory), { sources }, this.ports.now().toISOString());
  }

  /** Suppression survives a failed delete and applies to later versions of the same original event. */
  suppress(actor: string, scope: MemoryScope, owner: string, memories: readonly string[], extra: readonly AgentMemorySourceRef[] = []): void {
    this.ports.ledger.transaction(() => {
      const refs = [...extra, ...memories.flatMap(id => this.linked(actor, id))];
      for (const ref of refs) this.ports.ledger.setMarker(actor, forgottenKey(scope, owner, ref.event_id), { event_id: ref.event_id }, this.ports.now().toISOString());
    });
  }

  retainSuppression(actor: string, scope: MemoryScope, owner: string, events: readonly string[]): void {
    memoryPromotionSources(this.ports.ledger, this.ports.now).retainSuppression(actor, scope, owner, events);
  }

  private decide(caller: AgentMemoryCaller, request: AgentMemoryPromotionRequest): "promote" | "hold" {
    request.signal?.throwIfAborted();
    const entry = request.proposed, scope = scopeOf(entry), meta = request.desired.change.meta;
    const prefs = this.ports.prefs(caller.actor_id, scope, scope === "project" ? entry.owner : caller.project_id);
    if (caller.source_use !== "learning" || request.policy !== MEMORY_GATE_POLICY || request.version !== MEMORY_GATE_VERSION || !prefs.enabled || !formationAllowed(this.ports.prefs(caller.actor_id, "personal", null), prefs) || !prefs.learn_from_work
      || !meta || !MEMORY_KINDS.includes(meta.kind as MemoryKind) || automaticMemoryHold(meta.kind as MemoryKind, meta.basis ?? null, prefs.auto)
      || meta.source !== "auto" || !isDeepStrictEqual(meta.approved_by, { by: "policy", policy: MEMORY_GATE_POLICY, version: MEMORY_GATE_VERSION })
      || !this.sourceAllowed(caller.actor_id, scope, entry.owner, request.sources)
      // The SDK's authorization sees no classes; this class's forming switch is checked here, on the suggestion itself.
      || !callerClassAllowed(prefs, caller, scope, entry.meta as { kind?: string; classification?: { scenes: readonly string[]; lifecycle: string } | null }, "formation")) return "hold";
    // A replacement never brings back a memory the person already chose to forget.
    const target = request.desired.target?.memory_id;
    if (target && (this.ports.ledger.marker("", `memory-forgotten:${target}`)
      || this.ports.ledger.forgetting.read().decisions.some(one => one.memories.some(item => item.memory_id === target)))) return "hold";
    const text = request.desired.change.text ?? entry.text;
    if (text !== entry.text || !isDeepStrictEqual(meta.classification, entry.meta.classification)
      || meta.namespace !== entry.meta.namespace || !isDeepStrictEqual(meta.applies_when, entry.meta.applies_when)) return "hold";
    const originals = request.sources.filter(source => source.speaker.kind === "person" && source.speaker.id === caller.actor_id
      && source.derivation === "original" && Number.isFinite(source.occurred_at_ms) && theirWords(text, [source.text]) !== null);
    return new Set(originals.map(source => source.event_id)).size >= 2 ? "promote" : "hold";
  }

  /**
   * Records one committed automatic promotion: its revision, its change with undo, and its sources. Idempotent per
   * operation; call it inside the ledger transaction that commits the service's own operation marks.
   */
  recordPromoted(caller: Pick<AgentMemoryCaller, "actor_id">, input: { operation_id: string; candidate_id: string; scope: MemoryScope; owner: string;
    entry: Omit<AgentMemoryEntry, "scope" | "owner">; before_version?: number; policy: { policy: string; version: number }; at: string }): MemoryChangeRecord {
    const change_id = `change-promotion:${input.operation_id}`, existing = this.ports.ledger.change(change_id);
    if (existing) return existing;
    const note = this.ports.ledger.candidates(caller.actor_id).find(item => item.candidate_id === input.candidate_id && item.scope === input.scope && item.owner === input.owner);
    if (!note) throw memoryErrors.not_found("Automatic promotion lacks a current suggestion record", { key: "common.error.not-found" });
    const sources = note.source_refs ?? [], entry = input.entry;
    if (this.ports.ledger.marker("", `memory-forgotten:${entry.memory_id}`) || !this.sourceAllowed(caller.actor_id, input.scope, input.owner, sources))
      throw memoryErrors.conflict("Automatically saved memory was forgotten", { key: "workbench.memory.error.forgotten" });
    const facts = fromEntryMeta({ ...entry, scope: input.scope, owner: input.owner });
    if (!facts) throw memoryErrors.conflict("Automatic commit lacks verifiable memory facts", { key: "common.error.conflict" });
    this.link(caller.actor_id, entry.memory_id, sources);
    const before = input.before_version;
    this.ports.ledger.addRevision(entry.memory_id, { version: entry.version, change: before !== undefined ? "replaced" : "created", by: "policy", at: input.at });
    const trigger_evidence = facts.evidence.length ? facts.evidence
      : sources.map(source => ({ kind: "said" as const, ref: { kind: "memory-source", id: source.event_id, revision: source.version }, at: input.at }));
    const change: MemoryChangeRecord = { change_id, operation_id: input.operation_id, applied_version: entry.version, actor_id: caller.actor_id,
      scope: input.scope, owner: input.owner, project_id: input.scope === "personal" ? null : note.project_id, memory_id: entry.memory_id,
      kind: before !== undefined ? "auto_replaced" : "auto_kept", text: entry.text, by: "policy", rule: memoryGateRuleText(),
      policy: { policy: input.policy.policy, version: input.policy.version }, ...(trigger_evidence.length ? { trigger_evidence } : {}),
      reason: tryUiText("workbench.memory.change.promoted") ?? "Two independent statements from you, verified under the current rule", work: note.work ?? null, at: input.at, undoable: true, state: "active",
      undo: before !== undefined ? { action: "restore", version: before } : { action: "remove" } };
    this.ports.ledger.saveChange(change);
    return change;
  }
}
