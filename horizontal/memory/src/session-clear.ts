import { isDeepStrictEqual } from "node:util";
import { ActionError, platformErrorKind } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  isMemorySessionTarget,
  type MemoryBatchRequest, type MemoryBatchResult, type MemoryForgettingDecision,
  type MemoryLedgerPort, type MemoryScope, type MemorySessionBinding,
  type MemorySessionClearItem, type MemorySessionClearResult, type MemorySessionPurgeSelection,
} from "@molis-ai/molis-work-contracts/services/memory";
import type { AgentMemoryClearResult } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isMergedAway, mergedInto } from "./facts.js";
import { learnedInSession, type MemoryForgettingApi } from "./forgetting.js";
import type { MemoryOperations } from "./operations.js";
import { assertManagedMemorySession } from "./policy.js";
import type { MemoryScopeCommandsApi } from "./scope-commands.js";
import { freezeCaller, memoryErrors, optSignal, personOnly, placeOf, sdkScope, type MemoryBackendPort, type MemoryCaller, type MemorySourceSession } from "./support.js";
import {
  isBoundedId, isMemorySessionClearPlan, saveTask, sessionClearKey, sessionClearOrder,
  type BatchGroup, type BatchPlan, type MemorySessionClearPlan, type SessionClearGroup, type SessionClearTarget,
} from "./tasks.js";

const selectionFor = (binding: MemorySessionBinding, operation_id: string): MemorySessionPurgeSelection => ({
  session_ref: { kind: "session", id: binding.session.session_id, revision: 1 }, operation_id,
});

export interface MemorySessionClearApi {
  acceptedBinding(actor: string, operationId: string, binding: MemorySessionBinding): boolean;
  authorizePurge(caller: Pick<MemoryCaller, "actor_id" | "memory_session">, request: {
    selection: MemorySessionPurgeSelection; ids: readonly string[]; scopes: readonly { scope: MemoryScope; owner: string }[];
  }): boolean;
  clear(caller: MemoryCaller): Promise<MemorySessionClearResult>;
}

/** One fixed Session cleanup: complete scans, all durable acceptances, original SDK tuples, then ledger closure. */
export function createMemorySessionClear(ports: {
  ledger: MemoryLedgerPort; backend: MemoryBackendPort; scopes: MemoryScopeCommandsApi; forgetting: MemoryForgettingApi;
  newId(): string; now(): Date; beforeEffect?(): void | Promise<void>; assertCurrent?(): void; sourceSession?: MemorySourceSession;
  recordRemoval?(caller: MemoryCaller, target: SessionClearTarget): void;
}): MemorySessionClearApi {
  /** What was learned in the session beside the entries of its own (`own`), and every duplicate merged into either. */
  const learned = async (caller: MemoryCaller, scopes: readonly { scope: MemoryScope; owner: string }[], own: readonly string[]): Promise<SessionClearTarget[]> => {
    const out: SessionClearTarget[] = [], plain: MemoryCaller = { ...caller, memory_session: undefined, session_id: undefined };
    if (!ports.sourceSession && !mergedInto(ports.ledger, caller.actor_id, own).size) return out;
    for (const where of scopes) {
      const kept = await ports.scopes.located(plain, where.scope, where.owner, { merged: true });
      const here = kept.filter(one => learnedInSession(caller, one.entry.meta, ports.ledger.sources(caller.actor_id, one.entry.memory_id), ports.sourceSession));
      const twins = mergedInto(ports.ledger, caller.actor_id, [...own, ...here.map(one => one.entry.memory_id)]);
      for (const one of kept) if (!own.includes(one.entry.memory_id) && (here.includes(one) || isMergedAway(one.entry) && twins.has(one.entry.memory_id)))
        out.push({ ...where, kind: "memory", id: one.entry.memory_id, version: one.entry.version, operation_id: ports.newId(), learned: true });
      const notes = new Set(ports.ledger.candidates(caller.actor_id).filter(note => note.scope === where.scope && note.owner === where.owner).map(note => note.candidate_id));
      for (const one of await ports.backend.withCaller(plain).candidates.list(where.scope, where.owner))
        if (notes.has(one.candidate_id) && !ports.forgetting.hidden(where, "memory-candidate", one.candidate_id)
          && learnedInSession(caller, one.meta, one.sources ?? [], ports.sourceSession))
          out.push({ ...where, kind: "memory-candidate", id: one.candidate_id, version: one.version, operation_id: ports.newId(), learned: true });
    }
    return out;
  };
  const checkBinding = (caller: MemoryCaller): MemorySessionBinding => {
    personOnly(caller, "Only the person can clear session memories");
    if (!caller.memory_session || caller.memory_session.session.session_id !== caller.session_id
      || caller.memory_session.target.project_id !== caller.project_id
      || caller.memory_session.target.kind !== caller.memory_session.current_scene
      || !isMemorySessionTarget(caller.memory_session.target))
      throw memoryErrors.forbidden("Session cleanup requires the original binding", { key: "workbench.memory.error.session-only" });
    return caller.memory_session;
  };
  const load = (actor: string, operationId: string, binding: MemorySessionBinding): MemorySessionClearPlan => {
    const value = ports.ledger.task("session-clear", actor, operationId)?.body;
    if (!isBoundedId(operationId) || !isMemorySessionClearPlan(value) || value.actor_id !== actor || value.operation_id !== operationId)
      throw memoryErrors.conflict("Cannot verify the original session cleanup plan", { key: "workbench.settings-memory.original-operation-needs-reconciliation-cleanup-unfinished" }, { cleanup: "needs-reconcile" });
    if (!isDeepStrictEqual(value.binding, binding)) throw memoryErrors.forbidden("Cleanup belongs to another session", { key: "workbench.memory.error.session-only" });
    return value;
  };
  const matches = (group: SessionClearGroup, decision: MemoryForgettingDecision) =>
    decision.selection_mode === "exact-identities" && decision.scope === group.scope && decision.owner === group.owner
    && isDeepStrictEqual(decision.memories, group.memories) && isDeepStrictEqual(decision.candidates, group.candidates) && decision.source_event_ids.length === 0;
  const accepted = (plan: MemorySessionClearPlan): Map<string, boolean> => {
    const facts = ports.ledger.forgetting.read().decisions;
    return new Map(plan.groups.map(group => {
      const decision = facts.find(one => one.actor_id === plan.actor_id && one.operation_id === group.operation_id);
      if (decision && !matches(group, decision)) throw memoryErrors.conflict("Session cleanup decision differs from the plan", { key: "workbench.settings-memory.original-operation-needs-reconciliation-cleanup-unfinished" }, { cleanup: "needs-reconcile" });
      return [group.operation_id, !!decision];
    }));
  };
  const twinsOf = (plan: MemorySessionClearPlan) =>
    mergedInto(ports.ledger, plan.actor_id, plan.targets.filter(target => target.kind === "memory").map(target => target.id));
  const formatResult = (plan: MemorySessionClearPlan, state: Map<string, boolean>, failed?: number, conflict = false, twins = twinsOf(plan)): MemorySessionClearResult => ({
    complete: plan.complete,
    // The person never saw a merged duplicate: it is named only while its own removal is unfinished.
    items: plan.targets.flatMap((target, index): MemorySessionClearItem[] => {
      if (index < plan.done && twins.has(target.id)) return [];
      const group = plan.groups.find(one => one.scope === target.scope && one.owner === target.owner)!;
      return [{ ...(target.kind === "memory" ? { kind: "memory" as const, memory_id: target.id } : { kind: "memory-candidate" as const, candidate_id: target.id }),
        outcome: index < plan.done ? "completed" : index === failed ? conflict ? "conflict" : "unknown" : "not-executed",
        forgetting: state.get(group.operation_id) ? "accepted" : "not-accepted", cleanup: index < plan.done ? "complete" : "pending" }];
    }),
  });
  const select = async (caller: MemoryCaller, operationId: string): Promise<MemorySessionClearPlan> => {
    const binding = checkBinding(caller), backend = ports.backend.withCaller(caller);
    if (!backend.previewSessionPurge || !backend.purgeSessionTarget) throw memoryErrors.unavailable("Runtime does not support full session cleanup", { key: "common.error.unavailable" });
    await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
    const unchanged = await backend.observeWrites();
    const selection = selectionFor(binding, operationId), scopes = ports.scopes.scopesFor(caller, undefined, true);
    const targets: SessionClearTarget[] = [], seen = new Set<string>();
    const addTarget = (target: SessionClearTarget) => {
      const key = sessionClearKey(target);
      if (seen.has(key)) throw memoryErrors.conflict("Duplicate identities in session cleanup scan", { key: "common.error.conflict" });
      seen.add(key); targets.push(target);
    };
    let cursor: string | undefined;
    const cursors = new Set<string>();
    do {
      const page = await backend.previewSessionPurge({ selection, ...(cursor ? { cursor } : {}), ...optSignal(caller.signal) });
      if (page.outcome !== "completed" || page.issues.length) throw memoryErrors.unavailable("Session scan incomplete, no cleanup plan saved", { key: "workbench.memory.error.session-scan-incomplete" });
      for (const item of page.items) {
        if (item.kind !== "memory" && item.kind !== "memory-candidate" || !isBoundedId(item.id) || !Number.isSafeInteger(item.version) || item.version < 1
          || !scopes.some(where => where.scope === item.scope && where.owner === item.owner) || !isDeepStrictEqual(item.session_ref, selection.session_ref))
          throw memoryErrors.forbidden("Session scan contains an unverifiable identity", { key: "common.error.forbidden" });
        addTarget({ kind: item.kind, id: item.id, scope: item.scope as MemoryScope, owner: item.owner, version: item.version, learned: false, operation_id: ports.newId() });
      }
      if (page.exhausted) break;
      if (!page.cursor || cursors.has(page.cursor)) throw memoryErrors.unavailable("Session scan incomplete, no cleanup plan saved", { key: "workbench.memory.error.session-scan-incomplete" });
      cursor = page.cursor; cursors.add(cursor);
    } while (true);
    const own = targets.filter(target => target.kind === "memory").map(target => target.id);
    for (const target of await learned(caller, scopes.map(({ scope, owner }) => ({ scope, owner })), own)) addTarget(target);
    await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); unchanged(); ports.assertCurrent?.();
    targets.sort(sessionClearOrder);
    const groups: SessionClearGroup[] = [];
    for (const item of targets) {
      let group = groups.find(one => one.scope === item.scope && one.owner === item.owner);
      if (!group) { group = { scope: item.scope, owner: item.owner, operation_id: ports.newId(), memories: [], candidates: [] }; groups.push(group); }
      if (item.kind === "memory") group.memories.push({ memory_id: item.id, version: item.version });
      else group.candidates.push({ candidate_id: item.id, version: item.version });
    }
    return { version: 1, actor_id: caller.actor_id, operation_id: operationId, binding: structuredClone(binding), groups, targets, started: true, complete: !targets.length, done: 0 };
  };

  return {
    acceptedBinding: (actor, operationId, binding) => {
      if (!ports.ledger.task("session-clear", actor, operationId)) return false;
      const plan = load(actor, operationId, binding);
      return plan.targets.length > 0 && plan.started && [...accepted(plan).values()].every(Boolean);
    },
    authorizePurge: (caller, request) => {
      if (!caller.memory_session || !request.ids.length) return false;
      const plan = load(caller.actor_id, request.selection.operation_id, caller.memory_session);
      return plan.started && isDeepStrictEqual(request.selection, selectionFor(plan.binding, plan.operation_id))
        && request.ids.every(id => plan.targets.some(item => !item.learned && item.id === id
          && request.scopes.some(place => place.scope === item.scope && place.owner === item.owner)))
        && [...accepted(plan).values()].every(Boolean);
    },
    clear: async caller => {
      const binding = checkBinding(caller), operationId = caller.operation_id ?? ports.newId();
      const known = () => ports.ledger.task("session-clear", caller.actor_id, operationId) !== null;
      const save = (value: MemorySessionClearPlan) => saveTask(ports.ledger, "session-clear", caller.actor_id, operationId, value, ports.now().toISOString());
      if (!known()) {
        const selected = await select(caller, operationId);
        await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
        ports.ledger.transaction(() => { if (!known()) save(selected); });
      }
      const plan = load(caller.actor_id, operationId, binding), backend = ports.backend.withCaller(caller);
      if (plan.complete) return formatResult(plan, accepted(plan));
      if (!backend.purgeSessionTarget) throw memoryErrors.unavailable("Runtime cannot resume session cleanup", { key: "common.error.unavailable" });
      const scopes = ports.scopes.scopesFor(caller, undefined, true);
      if (plan.groups.some(group => !scopes.some(where => where.scope === group.scope && where.owner === group.owner)))
        throw memoryErrors.forbidden("Session cleanup plan exceeds current permissions", { key: "workbench.memory.error.cleanup-forbidden" });
      const ordinary = ports.backend.withCaller({ ...caller, memory_session: undefined, session_id: undefined });
      await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
      let currentGroup: SessionClearGroup | undefined;
      try {
        for (const group of plan.groups) { currentGroup = group; await ports.forgetting.acceptExact({ ...caller, operation_id: group.operation_id }, { scope: group.scope, owner: group.owner }, group); }
      } catch (error) {
        if (caller.signal?.aborted || error instanceof ActionError && ((error.kind ?? platformErrorKind(error.code)) === "forbidden" || error.details?.cleanup === "needs-reconcile" || error.details?.forgetting === "unknown")) throw error;
        let state: Map<string, boolean>;
        try { state = accepted(plan); }
        catch (readError) {
          if (readError instanceof ActionError && readError.details?.cleanup === "needs-reconcile") throw readError;
          throw memoryErrors.unavailable("Cannot verify session cleanup acceptance", { key: "workbench.settings-memory.original-operation-needs-reconciliation-cleanup-unfinished" }, { operation_id: operationId, forgetting: "unknown", cleanup: "pending" });
        }
        const failed = plan.targets.findIndex(target => target.scope === currentGroup?.scope && target.owner === currentGroup.owner);
        return formatResult(plan, state, failed, error instanceof ActionError && error.kind === "conflict");
      }
      const state = accepted(plan);
      // Nor is the removal of a merged duplicate a change of its own.
      const twins = twinsOf(plan);
      for (let index = plan.done; index < plan.targets.length; index++) {
        const target = plan.targets[index]!;
        try {
          await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
          const { learned: isLearned, ...identity } = target, signal = optSignal(caller.signal);
          if (!isLearned) await backend.purgeSessionTarget({ ...identity, selection: selectionFor(plan.binding, operationId), ...signal });
          else await ordinary.remove({ scope: identity.scope, owner: identity.owner, operation_id: identity.operation_id, expected_version: identity.version, memory_id: identity.id, ...signal });
          await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
          ports.ledger.transaction(() => {
            if (target.kind === "memory") { ports.ledger.forget(target.id, "exact-identities"); if (isLearned && !twins.has(target.id)) ports.recordRemoval?.({ ...caller, operation_id: operationId }, target); }
            else ports.ledger.dropCandidate(target.id);
            save({ ...plan, done: index + 1, complete: index + 1 === plan.targets.length });
          });
          plan.done = index + 1; plan.complete = plan.done === plan.targets.length;
        } catch (error) {
          if (caller.signal?.aborted || error instanceof ActionError && (error.kind ?? platformErrorKind(error.code)) === "forbidden") throw error;
          return formatResult(plan, state, index, error instanceof ActionError && error.kind === "conflict");
        }
      }
      return formatResult(plan, state);
    },
  };
}

/* ---- Fixed batch disable/remove ---- */

const batchBinding = (caller: MemoryCaller) => JSON.stringify([caller.actor_id, caller.project_id, caller.consumer, caller.current_scene ?? "common",
  ...(caller.memory_session ? [caller.memory_session] : [])]);
const batchFinished = (outcome: string) => outcome === "completed" || outcome === "already-absent";

/** Selected-version preview, original SDK operations and their ledger closure; no second mutation engine. */
export function createMemoryBatch(ports: {
  backend: MemoryBackendPort; ledger: MemoryLedgerPort; operations: MemoryOperations;
  scopes: MemoryScopeCommandsApi; forgetting: MemoryForgettingApi; newId(): string; now(): Date;
  beforeEffect?(): void | Promise<void>; assertCurrent?(): void; bindEditTargets?(ids: readonly string[]): void;
  record(caller: MemoryCaller, item: { scope: MemoryScope; owner: string; memory_id: string; action: "disable" | "remove"; text: string; version?: number; undoable: boolean }): string | undefined;
}) {
  const prepare = async (caller: MemoryCaller, request: MemoryBatchRequest): Promise<BatchPlan> => {
    if (!["disable", "remove"].includes(request.action) || !Array.isArray(request.items) || !request.items.length)
      throw memoryErrors.invalid("Batch needs a memory selection and a disable or remove action", { key: "workbench.memory.error.batch-selection" });
    const where = placeOf(caller, request.scope), scopes = ports.scopes.scopesFor(caller, request.scope === "project" ? ["project", "character"] : [request.scope]);
    const groups: BatchGroup[] = [], seen = new Set<string>(), backend = ports.backend.withCaller(caller);
    for (const item of request.items) {
      if (typeof item.memory_id !== "string" || (item.expected_version !== undefined && (!Number.isSafeInteger(item.expected_version) || item.expected_version < 1)) || seen.has(item.memory_id))
        throw memoryErrors.invalid("Batch requires distinct original memory IDs", { key: "common.error.invalid" });
      seen.add(item.memory_id);
      const found = await ports.scopes.find(caller, item.memory_id);
      if (request.action === "disable") assertManagedMemorySession(caller, found.entry.meta);
      if (!scopes.some(one => one.scope === found.scope && one.owner === found.owner))
        throw memoryErrors.scope("Selected memory is outside the management scope", { key: "workbench.memory.error.outside-scope" });
      let group = groups.find(one => one.scope === found.scope && one.owner === found.owner);
      if (!group) {
        group = { scope: found.scope, owner: found.owner, preview: { operation_id: ports.newId(), items: [],
          decision: { version: 1, binding: "", scope: sdkScope(found.scope), owner: found.owner, items: [] } }, active: [], results: [] };
        groups.push(group);
      }
      if (!found.entry.disabled) group.active.push(item.memory_id);
      group.preview.items.push({ memory_id: item.memory_id, version: found.entry.version });
    }
    for (const group of groups) group.preview = await backend.previewBatch({ ...group, items: group.preview.items,
      action: request.action, operation_id: group.preview.operation_id, ...optSignal(caller.signal) });
    return { scope: where.scope, owner: where.owner, action: request.action, operation_id: caller.operation_id!,
      binding: batchBinding(caller), selection: request.items, groups, started: true, complete: false };
  };
  const verify = (caller: MemoryCaller, request: MemoryBatchRequest, plan: BatchPlan): void => {
    if (plan.binding !== batchBinding(caller) || plan.scope !== request.scope || plan.action !== request.action
      || !isDeepStrictEqual(plan.selection, request.items) || !Array.isArray(plan.groups) || !plan.groups.length)
      throw memoryErrors.conflict("Batch operation ID already used for a different selection", { key: "workbench.memory.error.selection-changed" });
    const scopes = ports.scopes.scopesFor(caller, plan.scope === "project" ? ["project", "character"] : [plan.scope]), ids = new Set<string>();
    for (const group of plan.groups) {
      if (!scopes.some(one => one.scope === group.scope && one.owner === group.owner))
        throw memoryErrors.scope("Original batch is outside the current scope", { key: "workbench.memory.error.operation-scope" });
      const preview = group.preview;
      if (!Array.isArray(group.results) || !preview || !Array.isArray(preview.items) || !Array.isArray(preview.decision?.items) || preview.items.length !== preview.decision.items.length
        || preview.decision.owner !== group.owner || preview.decision.scope !== sdkScope(group.scope))
        throw memoryErrors.conflict("Batch preview lacks the full fixed selection", { key: "common.error.conflict" });
      for (const [index, item] of preview.items.entries()) {
        const decision = preview.decision.items[index];
        if (!item || !Number.isSafeInteger(item.version) || item.version < 1 || ids.has(item.memory_id)
          || decision?.ref.id !== item.memory_id || decision.ref.kind !== "memory" || decision.ref.revision !== 1
          || decision.expectedVersion !== item.version || decision.operationId !== `${preview.operation_id}:${item.memory_id}`
          || decision.mutation.kind !== (plan.action === "remove" ? "purge" : "disable"))
          throw memoryErrors.conflict("Batch target or operation no longer matches the plan", { key: "workbench.memory.error.selection-changed" });
        ids.add(item.memory_id);
      }
    }
    if (plan.selection.length !== ids.size || plan.selection.some(item => !ids.has(item.memory_id)))
      throw memoryErrors.conflict("Batch selection order is missing or inconsistent", { key: "common.error.conflict" });
  };
  const resultOf = (caller: MemoryCaller, plan: BatchPlan): MemoryBatchResult => {
    const accepted = ports.ledger.forgetting.read().decisions;
    const items = plan.groups.flatMap(group => group.preview.items.map(item => group.results.find(one => one.memory_id === item.memory_id)
      ?? { memory_id: item.memory_id, outcome: "not-executed" as const,
        forgetting: accepted.some(one => one.actor_id === caller.actor_id && one.operation_id === group.preview.operation_id) ? "accepted" as const : "not-accepted" as const,
        cleanup: "pending" as const }));
    const positions = new Map(plan.selection.map((item, index) => [item.memory_id, index]));
    items.sort((left, right) => positions.get(left.memory_id)! - positions.get(right.memory_id)!);
    return { complete: items.every(item => batchFinished(item.outcome) && item.cleanup === "complete"), items };
  };
  const closeGroup = async (caller: MemoryCaller, action: BatchPlan["action"], group: BatchGroup, result: AgentMemoryClearResult,
    backend: MemoryBackendPort, save: () => void): Promise<void> => {
    const entries = action === "disable" ? await backend.list(group.scope, group.owner) : [];
    const fallbackTexts = new Map<string, string>(), closed: MemoryBatchResult["items"] = [];
    for (const original of group.preview.items) {
      const item = result.items.find(one => one.memory_id === original.memory_id);
      if (!item) throw memoryErrors.conflict("Batch receipt does not cover the selection", { key: "workbench.memory.error.check-result" });
      let known = action === "remove";
      if (action === "disable" && item.outcome === "completed") {
        if (entries.find(one => one.memory_id === original.memory_id && one.version === item.version)) known = true;
        else {
          const history = await backend.history({ scope: group.scope, owner: group.owner, memory_id: original.memory_id, ...optSignal(caller.signal) }).catch(() => null);
          const canonical = history?.revisions.find(one => one.version === item.version) ?? history?.revisions.find(one => one.version === original.version);
          if (canonical && ports.ledger.revisions(original.memory_id).find(one => one.version === original.version)) {
            fallbackTexts.set(original.memory_id, canonical.text);
            known = true;
          }
        }
      }
      closed.push({ memory_id: item.memory_id, outcome: item.outcome, forgetting: action === "remove" ? "accepted" : "not-accepted",
        cleanup: batchFinished(item.outcome) ? known ? "complete" : "needs-reconcile" : "pending" });
    }
    await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
    ports.ledger.transaction(() => {
      for (const item of closed) if (batchFinished(item.outcome) && item.cleanup === "complete") {
        const actual = result.items.find(one => one.memory_id === item.memory_id)!;
        if (action === "remove") ports.ledger.forget(item.memory_id, "related");
        const entry = entries.find(one => one.memory_id === item.memory_id && one.version === actual.version);
        const changeId = ports.record(caller, { scope: group.scope, owner: group.owner, memory_id: item.memory_id, action, undoable: group.active.includes(item.memory_id),
          text: action === "remove" ? "" : entry?.text ?? fallbackTexts.get(item.memory_id) ?? "", ...(actual.version === undefined ? {} : { version: actual.version }) });
        if (changeId) item.change_id = changeId;
      }
      group.results = closed; save();
    });
  };
  return {
    /**
     * A pause that stopped halfway is not carried on without the person. What Prologue had paused by then gets its line, so that it is
     * known who paused it and each one can be taken back.
     */
    recordPaused: async (caller: MemoryCaller, operationId: string): Promise<MemoryBatchResult> => {
      const current = () => ports.ledger.task("batch", caller.actor_id, operationId)!, planNow = () => current().body as BatchPlan;
      const finished = (group: BatchGroup) => group.results.length === group.preview.items.length && group.results.every(item => batchFinished(item.outcome));
      for (const group of planNow().groups) {
        const child = { ...caller, operation_id: group.preview.operation_id }, backend = ports.backend.withCaller(child), entries = await backend.list(group.scope, group.owner);
        const items = group.preview.items.map(({ memory_id, version }, index) => {
          const asked = group.preview.decision.items[index]!.mutation;
          const paused = entries.find(entry => entry.memory_id === memory_id && entry.version === version + 1 && asked.kind === "disable" && entry.disabled?.reason === asked.reason);
          const known = group.results.find(item => item.memory_id === memory_id && batchFinished(item.outcome))
            ?? ports.ledger.revisions(memory_id).find(revision => revision.version === version + 1 && revision.by !== "unknown");
          return paused && !known ? { memory_id, outcome: "completed" as const, version: paused.version } : { memory_id, outcome: "not-executed" as const };
        });
        if (items.some(item => item.outcome === "completed"))
          await closeGroup(child, "disable", group, { items }, backend, () => {
            // The pause itself may still have been under way, and have finished by now.
            const plan = planNow(), same = plan.groups.find(one => one.preview.operation_id === group.preview.operation_id)!;
            if (finished(same)) return;
            same.results = group.results; plan.complete = resultOf(caller, plan).complete;
            saveTask(ports.ledger, "batch", caller.actor_id, operationId, plan, current().at);
          });
      }
      return resultOf(caller, planNow());
    },
    change: async (caller: MemoryCaller, request: MemoryBatchRequest): Promise<MemoryBatchResult> => {
      if (request.action !== "disable" || !ports.bindEditTargets) personOnly(caller, "Caller cannot manage the selected memories");
      caller = freezeCaller(ports.operations.caller(caller));
      request = structuredClone(request);
      ports.bindEditTargets?.(request.items.map(item => item.memory_id));
      const operationId = caller.operation_id!;
      let task = ports.ledger.task("batch", caller.actor_id, operationId);
      if (!task) {
        const prepared = await prepare(caller, request);
        await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
        task = ports.ledger.transaction(() => {
          const existing = ports.ledger.task("batch", caller.actor_id, operationId);
          if (existing) return existing;
          const at = ports.now().toISOString();
          saveTask(ports.ledger, "batch", caller.actor_id, operationId, prepared, at);
          return { id: operationId, at, body: prepared };
        });
      }
      const plan = task.body as BatchPlan, at = task.at;
      verify(caller, request, plan);
      if (plan.complete) return resultOf(caller, plan);
      if (plan.action === "disable") for (const group of plan.groups) {
        const current = await ports.backend.withCaller(caller).list(group.scope, group.owner);
        for (const target of group.preview.items) {
          const entry = current.find(one => one.memory_id === target.memory_id);
          if (entry) assertManagedMemorySession(caller, entry.meta);
        }
      }
      const save = () => saveTask(ports.ledger, "batch", caller.actor_id, operationId, plan, at);
      await ports.beforeEffect?.(); caller.signal?.throwIfAborted();
      if (plan.action === "remove") for (const group of plan.groups) {
        try { await ports.forgetting.accept({ ...caller, operation_id: group.preview.operation_id }, { scope: group.scope, owner: group.owner }, group.preview.items); }
        catch (error) { caller.signal?.throwIfAborted(); ports.forgetting.failed({ ...caller, operation_id: group.preview.operation_id }, error); }
      }
      for (const group of plan.groups) {
        if (group.results.length === group.preview.items.length && group.results.every(item => batchFinished(item.outcome) && item.cleanup === "complete")) continue;
        const child = { ...caller, operation_id: group.preview.operation_id }, backend = ports.backend.withCaller(child);
        try {
          if (plan.action === "remove") await ports.forgetting.prepare(child, { scope: group.scope, owner: group.owner }, group.preview.items);
          const result = await backend.applyBatch({ preview: group.preview, ...optSignal(caller.signal) });
          await closeGroup(child, plan.action, group, result, backend, () => { plan.complete = resultOf(caller, plan).complete; save(); });
          if (result.items.some(item => item.outcome === "unknown")) break;
        } catch (error) {
          caller.signal?.throwIfAborted();
          if (plan.action === "remove") ports.forgetting.failed(child, error);
          throw error;
        }
      }
      return resultOf(caller, plan);
    },
  };
}
