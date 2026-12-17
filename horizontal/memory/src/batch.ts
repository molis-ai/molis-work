import { isDeepStrictEqual } from "node:util";
import type { AgentMemoryBatchPreview, AgentMemoryClearResult } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { MemoryBatchRequest, MemoryBatchResult, MemoryLedgerPort, MemoryScope } from "@molis-ai/molis-work-contracts/services/memory";
import type { MemoryBackendPort } from "./backend.js";
import type { MemoryCaller } from "./service.js";
import { MemoryOperations } from "./operations.js";
import { MemoryScopeCommands } from "./scope-commands.js";
import { MemoryForgetting } from "./forgetting.js";
import { assertManagedMemorySession } from "./classification.js";
import { memoryErrors } from "./errors.js";
import { personOnly, placeOf } from "./places.js";

type Group = { scope: MemoryScope; owner: string; preview: AgentMemoryBatchPreview; active: string[]; results: MemoryBatchResult["items"] };
type Plan = { scope: MemoryScope; owner: string; action: MemoryBatchRequest["action"]; operation_id: string;
  binding: string; selection: MemoryBatchRequest["items"]; groups: Group[]; started: boolean; complete: boolean };
const prefix = "memory-batch:";
const binding = (caller: MemoryCaller) => JSON.stringify([caller.actor_id, caller.project_id, caller.consumer, caller.current_scene ?? "common",
  ...(caller.memory_session ? [caller.memory_session] : [])]);
const finished = (outcome: string) => outcome === "completed" || outcome === "already-absent";

/** Selected-version preview, original SDK operations and their ledger closure; no second mutation engine. */
export class MemoryBatch {
  constructor(private readonly ports: { backend: MemoryBackendPort; ledger: MemoryLedgerPort; operations: MemoryOperations;
    scopes: MemoryScopeCommands; forgetting: MemoryForgetting; newId(): string; now(): Date; beforeEffect?(): void | Promise<void>; assertCurrent?(): void; bindEditTargets?(ids: readonly string[]): void;
    record(caller: MemoryCaller, item: { scope: MemoryScope; owner: string; memory_id: string; action: "disable" | "remove"; text: string; version?: number; undoable: boolean }): string | undefined }) {}

  private async prepare(caller: MemoryCaller, request: MemoryBatchRequest): Promise<Plan> {
    if (!["disable", "remove"].includes(request.action) || !Array.isArray(request.items) || !request.items.length)
      throw memoryErrors.invalid("Batch needs a memory selection and a disable or remove action", { key: "workbench.memory.error.batch-selection" });
    const where = placeOf(caller, request.scope), scopes = this.ports.scopes.scopesFor(caller, request.scope === "project" ? ["project", "character"] : [request.scope]);
    const groups: Group[] = [], seen = new Set<string>();
    const backend = this.ports.backend.withCaller(caller);
    for (const item of request.items) {
      if (typeof item.memory_id !== "string" || (item.expected_version !== undefined && (!Number.isSafeInteger(item.expected_version) || item.expected_version < 1)) || seen.has(item.memory_id))
        throw memoryErrors.invalid("Batch requires distinct original memory IDs", { key: "common.error.invalid" });
      seen.add(item.memory_id);
      const located = await this.ports.scopes.find(caller, item.memory_id);
      if (request.action === "disable") assertManagedMemorySession(caller, located.entry.meta);
      if (!scopes.some(one => one.scope === located.scope && one.owner === located.owner)) throw memoryErrors.scope("Selected memory is outside the management scope", { key: "workbench.memory.error.outside-scope" });
      let group = groups.find(one => one.scope === located.scope && one.owner === located.owner);
      if (!group) {
        group = { scope: located.scope, owner: located.owner, preview: { operation_id: this.ports.newId(), items: [],
          decision: { version: 1, binding: "", scope: located.scope === "personal" ? "user" : located.scope, owner: located.owner, items: [] } }, active: [], results: [] };
        groups.push(group);
      }
      if (!located.entry.disabled) group.active.push(item.memory_id);
      // Single-user local batch applies against the live entry version (Decision 88 / P1-06); crash-recovery replay still checks `verify()`.
      group.preview.items.push({ memory_id: item.memory_id, version: located.entry.version });
    }
    for (const group of groups) group.preview = await backend.previewBatch({ ...group, items: group.preview.items,
      action: request.action, operation_id: group.preview.operation_id, ...(caller.signal ? { signal: caller.signal } : {}) });
    return { scope: where.scope, owner: where.owner, action: request.action, operation_id: caller.operation_id!,
      binding: binding(caller), selection: request.items, groups, started: true, complete: false };
  }

  private verify(caller: MemoryCaller, request: MemoryBatchRequest, plan: Plan): void {
    if (plan.binding !== binding(caller) || plan.scope !== request.scope || plan.action !== request.action
      || !isDeepStrictEqual(plan.selection, request.items) || !Array.isArray(plan.groups) || !plan.groups.length)
      throw memoryErrors.conflict("Batch operation ID already used for a different selection", { key: "workbench.memory.error.selection-changed" });
    const scopes = this.ports.scopes.scopesFor(caller, plan.scope === "project" ? ["project", "character"] : [plan.scope]);
    const ids = new Set<string>();
    for (const group of plan.groups) {
      if (!scopes.some(one => one.scope === group.scope && one.owner === group.owner)) throw memoryErrors.scope("Original batch is outside the current scope", { key: "workbench.memory.error.operation-scope" });
      const preview = group.preview;
      if (!Array.isArray(group.results) || !preview || !Array.isArray(preview.items) || !Array.isArray(preview.decision?.items) || preview.items.length !== preview.decision.items.length
        || preview.decision.owner !== group.owner || preview.decision.scope !== (group.scope === "personal" ? "user" : group.scope))
        throw memoryErrors.conflict("Batch preview lacks the full fixed selection", { key: "common.error.conflict" });
      for (const [index, item] of preview.items.entries()) {
        const decision = preview.decision.items[index];
        if (!item || !Number.isSafeInteger(item.version) || item.version < 1 || ids.has(item.memory_id)
          || decision?.ref.id !== item.memory_id || decision.ref.kind !== "memory" || decision.ref.revision !== 1
          || decision.expectedVersion !== item.version || decision.operationId !== `${preview.operation_id}:${item.memory_id}`
          || decision.mutation.kind !== (plan.action === "remove" ? "purge" : "disable")) throw memoryErrors.conflict("Batch target or operation no longer matches the plan", { key: "workbench.memory.error.selection-changed" });
        ids.add(item.memory_id);
      }
    }
    if (plan.selection.length !== ids.size || plan.selection.some(item => !ids.has(item.memory_id)))
      throw memoryErrors.conflict("Batch selection order is missing or inconsistent", { key: "common.error.conflict" });
  }

  private result(caller: MemoryCaller, plan: Plan): MemoryBatchResult {
    const accepted = this.ports.ledger.forgetting.read().decisions;
    const items = plan.groups.flatMap(group => group.preview.items.map(item => group.results.find(one => one.memory_id === item.memory_id)
      ?? { memory_id: item.memory_id, outcome: "not-executed" as const,
        forgetting: accepted.some(one => one.actor_id === caller.actor_id && one.operation_id === group.preview.operation_id) ? "accepted" as const : "not-accepted" as const,
        cleanup: "pending" as const }));
    const positions = new Map(plan.selection.map((item, index) => [item.memory_id, index]));
    items.sort((left, right) => positions.get(left.memory_id)! - positions.get(right.memory_id)!);
    return { complete: items.every(item => finished(item.outcome) && item.cleanup === "complete"), items };
  }

  async change(caller: MemoryCaller, request: MemoryBatchRequest): Promise<MemoryBatchResult> {
    if (request.action !== "disable" || !this.ports.bindEditTargets) personOnly(caller, "Caller cannot manage the selected memories");
    const { signal, ...identity } = this.ports.operations.caller(caller);
    caller = Object.freeze({ ...structuredClone(identity), ...(signal ? { signal } : {}) });
    request = structuredClone(request);
    this.ports.bindEditTargets?.(request.items.map(item => item.memory_id));
    const key = prefix + caller.operation_id;
    let marker = this.ports.ledger.marker(caller.actor_id, key);
    if (!marker) {
      const prepared = await this.prepare(caller, request);
      await this.ports.beforeEffect?.(); caller.signal?.throwIfAborted(); this.ports.assertCurrent?.();
      marker = this.ports.ledger.transaction(() => {
        const existing = this.ports.ledger.marker(caller.actor_id, key);
        if (existing) return existing;
        const at = this.ports.now().toISOString();
        this.ports.ledger.setMarker(caller.actor_id, key, prepared, at);
        return { at, body: prepared };
      });
    }
    const plan = marker.body as Plan, at = marker.at;
    this.verify(caller, request, plan);
    if (plan.complete) return this.result(caller, plan);
    if (plan.action === "disable") for (const group of plan.groups) {
      const current = await this.ports.backend.withCaller(caller).list(group.scope, group.owner);
      for (const target of group.preview.items) {
        const entry = current.find(one => one.memory_id === target.memory_id);
        if (entry) assertManagedMemorySession(caller, entry.meta);
      }
    }
    const save = () => this.ports.ledger.setMarker(caller.actor_id, key, plan, at);
    await this.ports.beforeEffect?.(); caller.signal?.throwIfAborted();
    if (plan.action === "remove") for (const group of plan.groups) {
      try { await this.ports.forgetting.accept({ ...caller, operation_id: group.preview.operation_id }, { scope: group.scope, owner: group.owner }, group.preview.items); }
      catch (error) { caller.signal?.throwIfAborted(); this.ports.forgetting.failed({ ...caller, operation_id: group.preview.operation_id }, error); }
    }
    for (const group of plan.groups) {
      if (group.results.length === group.preview.items.length && group.results.every(item => finished(item.outcome) && item.cleanup === "complete")) continue;
      const child = { ...caller, operation_id: group.preview.operation_id }, backend = this.ports.backend.withCaller(child);
      try {
        if (plan.action === "remove") await this.ports.forgetting.prepare(child, { scope: group.scope, owner: group.owner }, group.preview.items);
        const result = await backend.applyBatch({ preview: group.preview, ...(caller.signal ? { signal: caller.signal } : {}) });
        await this.closeGroup(child, plan.action, group, result, backend, () => { plan.complete = this.result(caller, plan).complete; save(); });
        if (result.items.some(item => item.outcome === "unknown")) break;
      } catch (error) {
        caller.signal?.throwIfAborted();
        if (plan.action === "remove") this.ports.forgetting.failed(child, error);
        throw error;
      }
    }
    return this.result(caller, plan);
  }

  private async closeGroup(caller: MemoryCaller, action: Plan["action"], group: Group, result: AgentMemoryClearResult,
    backend: MemoryBackendPort, save: () => void): Promise<void> {
    const entries = action === "disable" ? await backend.list(group.scope, group.owner) : [];
    const fallbackTexts = new Map<string, string>();
    const closed: MemoryBatchResult["items"] = [];
    for (const original of group.preview.items) {
      const item = result.items.find(one => one.memory_id === original.memory_id);
      if (!item) throw memoryErrors.conflict("Batch receipt does not cover the selection", { key: "workbench.memory.error.check-result" });
      let known = action === "remove";
      if (action === "disable" && item.outcome === "completed") {
        const entry = entries.find(one => one.memory_id === original.memory_id && one.version === item.version);
        if (entry) {
          known = true;
        } else {
          const history = await backend.history({ scope: group.scope, owner: group.owner, memory_id: original.memory_id, ...(caller.signal ? { signal: caller.signal } : {}) }).catch(() => null);
          const canonical = history?.revisions.find(one => one.version === item.version) ?? history?.revisions.find(one => one.version === original.version);
          const revision = this.ports.ledger.revisions(original.memory_id).find(one => one.version === original.version);
          if (canonical && revision) {
            fallbackTexts.set(original.memory_id, canonical.text);
            known = true;
          }
        }
      }
      closed.push({ memory_id: item.memory_id, outcome: item.outcome, forgetting: action === "remove" ? "accepted" : "not-accepted",
        cleanup: finished(item.outcome) ? known ? "complete" : "needs-reconcile" : "pending" });
    }
    await this.ports.beforeEffect?.(); caller.signal?.throwIfAborted(); this.ports.assertCurrent?.();
    this.ports.ledger.transaction(() => {
      for (const item of closed) if (finished(item.outcome) && item.cleanup === "complete") {
        const actual = result.items.find(one => one.memory_id === item.memory_id)!;
        if (action === "remove") this.ports.ledger.forget(item.memory_id, "related");
        const entry = entries.find(one => one.memory_id === item.memory_id && one.version === actual.version);
        const changeId = this.ports.record(caller, { scope: group.scope, owner: group.owner, memory_id: item.memory_id, action, undoable: group.active.includes(item.memory_id),
          text: action === "remove" ? "" : entry?.text ?? fallbackTexts.get(item.memory_id) ?? "", ...(actual.version === undefined ? {} : { version: actual.version }) });
        if (changeId) item.change_id = changeId;
      }
      group.results = closed; save();
    });
  }
}
