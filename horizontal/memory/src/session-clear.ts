import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { isDeepStrictEqual } from "node:util";
import { ActionError, platformErrorKind } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MemoryForgettingDecision, MemoryLedgerPort, MemoryScope, MemorySessionBinding, MemorySessionClearItem,
  MemorySessionClearResult, MemorySessionPurgeSelection, MemorySessionPurgeTarget } from "@molis-ai/molis-work-contracts/services/memory";
import type { MemoryBackendPort } from "./backend.js";
import type { MemoryCaller } from "./service.js";
import type { MemoryScopeCommands } from "./scope-commands.js";
import type { MemoryForgetting } from "./forgetting.js";
import { personOnly } from "./places.js";
import { memoryErrors } from "./errors.js";
import { isMemorySessionScene, isMemorySessionTarget } from "@molis-ai/molis-work-contracts/services/memory";
import { learnedInSession, memorySources, type MemorySourceSession } from "./session-links.js";

export const MEMORY_SESSION_CLEAR_PREFIX = "memory-session-clear:";
type ClearTarget = Omit<MemorySessionPurgeTarget, "selection"> & { learned: boolean };
interface Group { scope: MemoryScope; owner: string; operation_id: string;
  memories: Array<{ memory_id: string; version: number }>; candidates: Array<{ candidate_id: string; version: number }> }
export interface MemorySessionClearPlan {
  version: 1; actor_id: string; operation_id: string; binding: MemorySessionBinding;
  groups: Group[]; targets: ClearTarget[]; started: boolean; complete: boolean; done: number;
}
const key = (item: Pick<MemorySessionPurgeTarget, "scope" | "owner" | "kind" | "id">) => JSON.stringify([item.scope, item.owner, item.kind, item.id]);
const order = (a: ClearTarget, b: ClearTarget) => compareCodeUnits(a.scope, b.scope) || compareCodeUnits(a.owner, b.owner)
  || Number(a.kind !== "memory") - Number(b.kind !== "memory") || compareCodeUnits(a.id, b.id);
const id = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= 200;
const fields = (value: object, allowed: readonly string[]) => Object.keys(value).length === allowed.length && Object.keys(value).every(field => allowed.includes(field));
const selectionFor = (binding: MemorySessionBinding, operation_id: string): MemorySessionPurgeSelection => ({
  session_ref: { kind: "session", id: binding.session.session_id, revision: 1 }, operation_id,
});

/** Strict original plans only. Missing or altered selection is reconciliation, never permission to scan again. */
export function isMemorySessionClearPlan(value: unknown): value is MemorySessionClearPlan {
  if (!value || typeof value !== "object") return false;
  const plan = value as MemorySessionClearPlan, binding = plan.binding;
  if (!fields(plan, ["version", "actor_id", "operation_id", "binding", "groups", "targets", "started", "complete", "done"]) || plan.version !== 1
    || !id(plan.actor_id) || !id(plan.operation_id) || !binding || !isMemorySessionScene(binding.current_scene)
    || !binding.session || !id(binding.session.session_id) || binding.session.runtime_id !== "prologue"
    || !isMemorySessionTarget(binding.target) || binding.target.kind !== binding.current_scene
    || !Array.isArray(plan.targets) || !Array.isArray(plan.groups)
    || typeof plan.started !== "boolean" || typeof plan.complete !== "boolean" || !Number.isSafeInteger(plan.done) || plan.done < 0 || plan.done > plan.targets.length
    || plan.complete && plan.done !== plan.targets.length) return false;
  const seen = new Set<string>(), operations = new Set<string>();
  for (const item of plan.targets) {
    if (!item || !fields(item, ["kind", "id", "scope", "owner", "version", "operation_id", "learned"]) || !["memory", "memory-candidate"].includes(item.kind)
      || !["personal", "project", "character"].includes(item.scope) || !id(item.id) || !id(item.owner) || !id(item.operation_id)
      || !Number.isSafeInteger(item.version) || item.version < 1 || typeof item.learned !== "boolean"
      || seen.has(key(item)) || operations.has(item.operation_id)) return false;
    seen.add(key(item)); operations.add(item.operation_id);
  }
  if (!isDeepStrictEqual(plan.targets, [...plan.targets].sort(order))) return false;
  const selected = new Set<string>();
  for (const group of plan.groups) {
    if (!group || !fields(group, ["scope", "owner", "operation_id", "memories", "candidates"]) || !id(group.operation_id) || operations.has(group.operation_id)) return false;
    operations.add(group.operation_id);
    const targets = plan.targets.filter(item => item.scope === group.scope && item.owner === group.owner);
    if (!targets.length || selected.has(JSON.stringify([group.scope, group.owner]))
      || !isDeepStrictEqual(group.memories, targets.filter(item => item.kind === "memory").map(item => ({ memory_id: item.id, version: item.version })))
      || !isDeepStrictEqual(group.candidates, targets.filter(item => item.kind === "memory-candidate").map(item => ({ candidate_id: item.id, version: item.version })))) return false;
    selected.add(JSON.stringify([group.scope, group.owner]));
  }
  return plan.targets.every(item => selected.has(JSON.stringify([item.scope, item.owner])));
}

/** One fixed Session cleanup: complete scans, all durable acceptances, original SDK tuples, then ledger closure. */
export class MemorySessionClear {
  constructor(private readonly ports: { ledger: MemoryLedgerPort; backend: MemoryBackendPort; scopes: MemoryScopeCommands; forgetting: MemoryForgetting;
    newId(): string; now(): Date; beforeEffect?(): void | Promise<void>; assertCurrent?(): void; sourceSession?: MemorySourceSession;
    recordRemoval?(caller: MemoryCaller, target: ClearTarget): void }) {}

  /** What was learned from this session but kept long-term (or still waiting): it is the session's to clear too. */
  private async learned(caller: MemoryCaller, scopes: readonly { scope: MemoryScope; owner: string }[]): Promise<ClearTarget[]> {
    if (!this.ports.sourceSession) return [];
    const out: ClearTarget[] = [];
    const plain: MemoryCaller = { ...caller, memory_session: undefined, session_id: undefined };
    for (const where of scopes) {
      for (const one of await this.ports.scopes.located(plain, where.scope, where.owner))
        if (learnedInSession(caller, one.entry.meta, memorySources(this.ports.ledger, caller.actor_id, one.entry.memory_id), this.ports.sourceSession))
          out.push({ ...where, kind: "memory", id: one.entry.memory_id, version: one.entry.version, operation_id: this.ports.newId(), learned: true });
      const notes = new Set(this.ports.ledger.candidates(caller.actor_id).filter(note => note.scope === where.scope && note.owner === where.owner).map(note => note.candidate_id));
      for (const one of await this.ports.backend.withCaller(plain).candidates.list(where.scope, where.owner))
        if (notes.has(one.candidate_id) && !this.ports.forgetting.hidden(where, "memory-candidate", one.candidate_id)
          && learnedInSession(caller, one.meta, one.sources ?? [], this.ports.sourceSession))
          out.push({ ...where, kind: "memory-candidate", id: one.candidate_id, version: one.version, operation_id: this.ports.newId(), learned: true });
    }
    return out;
  }

  private binding(caller: MemoryCaller): MemorySessionBinding {
    personOnly(caller, "Only the person can clear session memories");
    if (!caller.memory_session || caller.memory_session.session.session_id !== caller.session_id
      || caller.memory_session.target.project_id !== caller.project_id
      || caller.memory_session.target.kind !== caller.memory_session.current_scene
      || !isMemorySessionTarget(caller.memory_session.target))
      throw memoryErrors.forbidden("Session cleanup requires the original binding", { key: "workbench.memory.error.session-only" });
    return caller.memory_session;
  }
  private load(actor: string, operationId: string, binding: MemorySessionBinding): MemorySessionClearPlan {
    const value = this.ports.ledger.marker(actor, MEMORY_SESSION_CLEAR_PREFIX + operationId)?.body;
    if (!id(operationId) || !isMemorySessionClearPlan(value) || value.actor_id !== actor || value.operation_id !== operationId)
      throw memoryErrors.conflict("Cannot verify the original session cleanup plan", { key: "workbench.settings-memory.original-operation-needs-reconciliation-cleanup-unfinished" }, { cleanup: "needs-reconcile" });
    if (!isDeepStrictEqual(value.binding, binding)) throw memoryErrors.forbidden("Cleanup belongs to another session", { key: "workbench.memory.error.session-only" });
    return value;
  }
  private accepted(plan: MemorySessionClearPlan): Map<string, boolean> {
    const facts = this.ports.ledger.forgetting.read().decisions;
    return new Map(plan.groups.map(group => {
      const decision = facts.find(one => one.actor_id === plan.actor_id && one.operation_id === group.operation_id);
      if (decision && !this.matches(group, decision)) throw memoryErrors.conflict("Session cleanup decision differs from the plan", { key: "workbench.settings-memory.original-operation-needs-reconciliation-cleanup-unfinished" }, { cleanup: "needs-reconcile" });
      return [group.operation_id, !!decision];
    }));
  }
  private matches(group: Group, decision: MemoryForgettingDecision): boolean {
    return decision.selection_mode === "exact-identities" && decision.scope === group.scope && decision.owner === group.owner
      && isDeepStrictEqual(decision.memories, group.memories) && isDeepStrictEqual(decision.candidates, group.candidates) && decision.source_event_ids.length === 0;
  }
  acceptedBinding(actor: string, operationId: string, binding: MemorySessionBinding): boolean {
    if (!this.ports.ledger.marker(actor, MEMORY_SESSION_CLEAR_PREFIX + operationId)) return false;
    const plan = this.load(actor, operationId, binding);
    return plan.targets.length > 0 && plan.started && [...this.accepted(plan).values()].every(Boolean);
  }
  /** Every named entry is one this started plan found for the Session (not one it learned), in one of the operation's scopes. */
  authorizePurge(caller: Pick<MemoryCaller, "actor_id" | "memory_session">, request: {
    selection: MemorySessionPurgeTarget["selection"]; ids: readonly string[]; scopes: readonly { scope: MemoryScope; owner: string }[] }): boolean {
    if (!caller.memory_session || !request.ids.length) return false;
    const plan = this.load(caller.actor_id, request.selection.operation_id, caller.memory_session);
    return plan.started && isDeepStrictEqual(request.selection, selectionFor(plan.binding, plan.operation_id))
      && request.ids.every(id => plan.targets.some(item => !item.learned && item.id === id
        && request.scopes.some(place => place.scope === item.scope && place.owner === item.owner)))
      && [...this.accepted(plan).values()].every(Boolean);
  }
  private async select(caller: MemoryCaller, operationId: string): Promise<MemorySessionClearPlan> {
    const binding = this.binding(caller), backend = this.ports.backend.withCaller(caller);
    if (!backend.previewSessionPurge || !backend.purgeSessionTarget) throw memoryErrors.unavailable("Runtime does not support full session cleanup", { key: "common.error.unavailable" });
    await this.ports.beforeEffect?.(); caller.signal?.throwIfAborted(); this.ports.assertCurrent?.();
    const unchanged = await backend.observeWrites();
    const selection = selectionFor(binding, operationId);
    const scopes = this.ports.scopes.scopesFor(caller, undefined, true), targets: ClearTarget[] = [], seen = new Set<string>();
    // One SDK scan covers memories and suggestions alike; each item says which it is.
    {
      let cursor: string | undefined; const cursors = new Set<string>();
      do {
        const page = await backend.previewSessionPurge({ selection, ...(cursor ? { cursor } : {}), ...(caller.signal ? { signal: caller.signal } : {}) });
        if (page.outcome !== "completed" || page.issues.length) throw memoryErrors.unavailable("Session scan incomplete, no cleanup plan saved", { key: "workbench.memory.error.session-scan-incomplete" });
        for (const item of page.items) {
          const kind = item.kind;
          if (kind !== "memory" && kind !== "memory-candidate" || !id(item.id) || !Number.isSafeInteger(item.version) || item.version < 1
            || !scopes.some(where => where.scope === item.scope && where.owner === item.owner) || !isDeepStrictEqual(item.session_ref, selection.session_ref))
            throw memoryErrors.forbidden("Session scan contains an unverifiable identity", { key: "common.error.forbidden" });
          const target: ClearTarget = { kind, id: item.id, scope: item.scope as MemoryScope, owner: item.owner, version: item.version,
            learned: false, operation_id: this.ports.newId() };
          if (seen.has(key(target))) throw memoryErrors.conflict("Duplicate identities in session cleanup scan", { key: "common.error.conflict" });
          seen.add(key(target)); targets.push(target);
        }
        if (page.exhausted) break;
        if (!page.cursor || cursors.has(page.cursor)) throw memoryErrors.unavailable("Session scan incomplete, no cleanup plan saved", { key: "workbench.memory.error.session-scan-incomplete" });
        cursor = page.cursor; cursors.add(cursor);
      } while (true);
    }
    for (const target of await this.learned(caller, scopes.map(({ scope, owner }) => ({ scope, owner })))) {
      if (seen.has(key(target))) throw memoryErrors.conflict("Duplicate identities in session cleanup scan", { key: "common.error.conflict" });
      seen.add(key(target)); targets.push(target);
    }
    await this.ports.beforeEffect?.(); caller.signal?.throwIfAborted(); unchanged(); this.ports.assertCurrent?.();
    targets.sort(order);
    const groups: Group[] = [];
    for (const item of targets) {
      let group = groups.find(one => one.scope === item.scope && one.owner === item.owner);
      if (!group) { group = { scope: item.scope, owner: item.owner, operation_id: this.ports.newId(), memories: [], candidates: [] }; groups.push(group); }
      if (item.kind === "memory") group.memories.push({ memory_id: item.id, version: item.version });
      else group.candidates.push({ candidate_id: item.id, version: item.version });
    }
    return { version: 1, actor_id: caller.actor_id, operation_id: operationId, binding: structuredClone(binding),
      groups, targets, started: true, complete: !targets.length, done: 0 };
  }
  private result(plan: MemorySessionClearPlan, accepted: Map<string, boolean>, failed?: number, conflict = false): MemorySessionClearResult {
    return { complete: plan.complete, items: plan.targets.map((target, index): MemorySessionClearItem => {
      const group = plan.groups.find(one => one.scope === target.scope && one.owner === target.owner)!;
      return { ...(target.kind === "memory" ? { kind: "memory" as const, memory_id: target.id } : { kind: "memory-candidate" as const, candidate_id: target.id }),
        outcome: index < plan.done ? "completed" : index === failed ? conflict ? "conflict" : "unknown" : "not-executed",
        forgetting: accepted.get(group.operation_id) ? "accepted" : "not-accepted", cleanup: index < plan.done ? "complete" : "pending" };
    }) };
  }
  async clear(caller: MemoryCaller): Promise<MemorySessionClearResult> {
    const binding = this.binding(caller), operationId = caller.operation_id ?? this.ports.newId();
    const key = MEMORY_SESSION_CLEAR_PREFIX + operationId;
    if (!this.ports.ledger.marker(caller.actor_id, key)) {
      const selected = await this.select(caller, operationId);
      await this.ports.beforeEffect?.(); caller.signal?.throwIfAborted(); this.ports.assertCurrent?.();
      this.ports.ledger.transaction(() => {
        if (!this.ports.ledger.marker(caller.actor_id, key)) this.ports.ledger.setMarker(caller.actor_id, key, selected, this.ports.now().toISOString());
      });
    }
    const plan = this.load(caller.actor_id, operationId, binding), backend = this.ports.backend.withCaller(caller);
    if (plan.complete) return this.result(plan, this.accepted(plan));

    if (!backend.purgeSessionTarget) throw memoryErrors.unavailable("Runtime cannot resume session cleanup", { key: "common.error.unavailable" });
    const scopes = this.ports.scopes.scopesFor(caller, undefined, true);
    if (plan.groups.some(group => !scopes.some(where => where.scope === group.scope && where.owner === group.owner)))
      throw memoryErrors.forbidden("Session cleanup plan exceeds current permissions", { key: "workbench.memory.error.cleanup-forbidden" });
    const ordinary = this.ports.backend.withCaller({ ...caller, memory_session: undefined, session_id: undefined });
    await this.ports.beforeEffect?.(); caller.signal?.throwIfAborted(); this.ports.assertCurrent?.();
    let currentGroup: Group | undefined;
    try {
      for (const group of plan.groups) {
        currentGroup = group;
        await this.ports.forgetting.acceptExact({ ...caller, operation_id: group.operation_id }, group, group);
      }
    } catch (error) {
      if (caller.signal?.aborted || error instanceof ActionError && ((error.kind ?? platformErrorKind(error.code)) === "forbidden" || error.details?.cleanup === "needs-reconcile" || error.details?.forgetting === "unknown")) throw error;
      let accepted: Map<string, boolean>;
      try { accepted = this.accepted(plan); }
      catch (readError) {
        if (readError instanceof ActionError && readError.details?.cleanup === "needs-reconcile") throw readError;
        throw memoryErrors.unavailable("Cannot verify session cleanup acceptance", { key: "workbench.settings-memory.original-operation-needs-reconciliation-cleanup-unfinished" }, { operation_id: operationId, forgetting: "unknown", cleanup: "pending" });
      }
      const failed = plan.targets.findIndex(target => target.scope === currentGroup?.scope && target.owner === currentGroup.owner);
      return this.result(plan, accepted, failed, error instanceof ActionError && error.kind === "conflict");
    }
    const accepted = this.accepted(plan);
    for (let index = plan.done; index < plan.targets.length; index++) {
      const target = plan.targets[index]!;
      try {
        await this.ports.beforeEffect?.(); caller.signal?.throwIfAborted(); this.ports.assertCurrent?.();
        const { learned, ...identity } = target;
        const { scope, owner, operation_id, version, id } = identity;
        const signal = caller.signal ? { signal: caller.signal } : {};
        if (!learned) await backend.purgeSessionTarget({ ...identity, selection: selectionFor(plan.binding, operationId), ...signal });
        else {
          const condition = { scope, owner, operation_id, expected_version: version, ...signal };
          // One table: a waiting suggestion is an entry too, removed the same way.
          await ordinary.remove({ ...condition, memory_id: id });
        }
        await this.ports.beforeEffect?.(); caller.signal?.throwIfAborted(); this.ports.assertCurrent?.();
        this.ports.ledger.transaction(() => {
          if (target.kind === "memory") {
            this.ports.ledger.forget(target.id, "exact-identities");
            if (learned) this.ports.recordRemoval?.({ ...caller, operation_id }, target);
          }
          else this.ports.ledger.dropCandidate(target.id);
          const next = { ...plan, done: index + 1, complete: index + 1 === plan.targets.length };
          this.ports.ledger.setMarker(caller.actor_id, MEMORY_SESSION_CLEAR_PREFIX + operationId, next, this.ports.now().toISOString());
        });
        plan.done = index + 1; plan.complete = plan.done === plan.targets.length;
      } catch (error) {
        if (caller.signal?.aborted || error instanceof ActionError && (error.kind ?? platformErrorKind(error.code)) === "forbidden") throw error;
        return this.result(plan, accepted, index, error instanceof ActionError && error.kind === "conflict");
      }
    }
    return this.result(plan, accepted);
  }
}
