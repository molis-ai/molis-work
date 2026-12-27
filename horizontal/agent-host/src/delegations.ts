import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { isAskedEachUse, type PermissionRevokedEvent, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { AgentDelegationMode, AgentDelegationScope, AgentDelegationSelection, AgentDelegationState, AgentDelegationSubject } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "./errors.js";
import type { ReviewDecisionControl } from "./review-decisions.js";
import {
  actionDelegationMatches,
  assertControl,
  assertStorageVersion,
  buildEndingNextState,
  buildGrantNextState,
  buildNarrowedSelection,
  buildResumeStoppedNextState,
  buildRevokedSelection,
  createDelegationCancellations,
  currentDelegation,
  DELEGATION_CAPABILITY_PREFIX,
  delegationCapability,
  delegationPermissionCaller,
  delegationPermissionSubject,
  delegationScopeOf,
  delegationScopesNarrow,
  delegationSnapshot,
  exactDelegationScopeMatches,
  matchingRevokedDelegationKeys,
  matchingSessionWorkStates,
  newDelegationState,
  ongoingDelegationSubject,
  prepareActionDelegation,
  readDelegationState,
  sameDelegationSubject,
  selectionForShrink,
  selectionKey,
  type StoredDelegationState,
  validDelegationMode,
  validDelegationScope,
  type WorkActionProposal,
  type WorkDelegationCancellation,
  type WorkDelegationChange,
  type WorkDelegationGrant,
  type WorkDelegationInvalidation,
  workDelegationKey,
  type WorkDelegationPermission,
  workDelegationPermission,
} from "./delegation-rules.js";

export {
  actionDelegationMatches,
  currentDelegation,
  DELEGATION_CAPABILITY_PREFIX,
  delegationCapability,
  delegationPermissionSubject,
  delegationScopeOf,
  delegationScopesNarrow,
  exactDelegationScopeMatches,
  readDelegationState,
  type StoredDelegationState,
  workDelegationKey,
  type WorkDelegationPermission,
};

export interface WorkDelegationStorage {
  read(id: string): Promise<unknown | undefined>;
  compareAndSet(id: string, expectedVersion: number, value: unknown, control: ReviewDecisionControl): Promise<void>;
  list(): Promise<readonly string[]>;
}

interface DelegationStoreBox {
  readonly storage: WorkDelegationStorage;
  readonly states: Map<string, StoredDelegationState | undefined>;
  readonly queues: Map<string, Promise<unknown>>;
  readonly blocked: Set<string>;
  readonly unreadable: Set<string>;
  readonly uncertain: Map<string, { next: StoredDelegationState; reopens: boolean; receipts: WorkDelegationCancellation[] }>;
  readonly changing: Set<string>;
  readonly invalid: Map<string, string>;
  readonly endAttempts: Map<string, number>;
  readonly fences: Map<string, number>;
  readonly listeners: Set<(change: WorkDelegationInvalidation) => WorkDelegationCancellation | void>;
  readonly cancellations: ReturnType<typeof createDelegationCancellations>;
  readonly lists: Set<Promise<readonly AgentDelegationState[]>>;
  closed: boolean;
}

function assertDelegationOpen(box: DelegationStoreBox, key: string, state: StoredDelegationState | undefined): void {
  if (box.closed || box.blocked.has(key) || box.unreadable.has(key) || state && state.lifecycle !== "open") {
    throw agentErrors.delegation_ended("Work authorization has ended or is unresolved", { key: "workbench.agent-host.error.grant-inactive" });
  }
}

function assertDelegationExecuting(box: DelegationStoreBox, key: string, state: StoredDelegationState | undefined): void {
  assertDelegationOpen(box, key, state);
  if (box.changing.has(key)) throw agentErrors.delegation_changed("Delegation change is still pending", { key: "workbench.agent-host.error.grant-pending" });
}

function serializeDelegation<T>(box: DelegationStoreBox, key: string, operation: () => Promise<T>): Promise<T> {
  if (box.closed) return Promise.reject(agentErrors.delegation_ended("Delegation service is closed", { key: "common.error.forbidden" }));
  const previous = box.queues.get(key) ?? Promise.resolve();
  const run = () => { if (box.closed) throw agentErrors.delegation_ended("Delegation service is closed", { key: "common.error.forbidden" }); return operation(); };
  const next = previous.then(run, run); box.queues.set(key, next);
  void next.finally(() => { if (box.queues.get(key) === next) box.queues.delete(key); }).catch(() => undefined);
  return next;
}

async function loadDelegation(box: DelegationStoreBox, key: string, subject?: AgentDelegationSubject, fresh = false): Promise<StoredDelegationState | undefined> {
  if (!fresh && !box.unreadable.has(key) && box.states.has(key)) return box.states.get(key);
  try {
    const value = await box.storage.read(key), state = value === undefined ? undefined : readDelegationState(value, subject);
    if (state && workDelegationKey(state.subject) !== key) throw agentErrors.delegation_unreadable("Stored delegation key does not match its subject", { key: "common.error.unavailable" });
    if (box.states.has(key) && box.states.get(key)?.storage_version !== state?.storage_version) box.fences.set(key, (box.fences.get(key) ?? 0) + 1);
    const uncertain = box.uncertain.get(key);
    if (uncertain && isDeepStrictEqual(uncertain.next, state)) {
      if (uncertain.reopens) box.blocked.delete(key);
      for (const receipt of uncertain.receipts) box.cancellations.add(key, receipt);
    }
    box.uncertain.delete(key); box.unreadable.delete(key);
    box.states.set(key, state); return state;
  } catch (error) {
    if (!box.unreadable.has(key)) box.fences.set(key, (box.fences.get(key) ?? 0) + 1);
    box.unreadable.add(key); throw error;
  }
}

function invalidateDelegation(box: DelegationStoreBox, key: string, subject: AgentDelegationSubject, state: StoredDelegationState | undefined, reason: WorkDelegationInvalidation["reason"]): WorkDelegationCancellation[] {
  if (box.closed) throw agentErrors.delegation_ended("Delegation service is closed", { key: "common.error.forbidden" });
  box.changing.add(key);
  const current = currentDelegation(state);
  if (current) box.invalid.set(key, selectionKey(key, current));
  box.fences.set(key, (box.fences.get(key) ?? 0) + 1);
  // Capture original Runs synchronously. Settlement is outside the storage queue and remains retryable.
  const receipts: WorkDelegationCancellation[] = [];
  for (const listener of box.listeners) {
    const receipt = listener({ subject: structuredClone(subject), previous: state && delegationSnapshot(state), reason });
    requireSynchronous(receipt, "Run invalidation must be synchronous");
    if (receipt) receipts.push(receipt);
  }
  return receipts;
}

function mutateDelegation<T>(box: DelegationStoreBox, key: string, operation: (receipts: WorkDelegationCancellation[]) => Promise<T>, receipts: WorkDelegationCancellation[] = []): Promise<T> {
  return serializeDelegation(box, key, async () => {
    try {
      const value = await operation(receipts);
      for (const receipt of receipts) box.cancellations.add(key, receipt);
      return value;
    } finally { box.changing.delete(key); }
  }).then(async value => {
    if (box.closed) throw agentErrors.delegation_ended("Delegation service is closed", { key: "common.error.forbidden" });
    if (receipts.length) await box.cancellations.settle(key); return value;
  });
}

async function saveDelegation(box: DelegationStoreBox, key: string, next: StoredDelegationState, control: ReviewDecisionControl, assertAllowed: () => void = () => {}, receipts: readonly WorkDelegationCancellation[] = []): Promise<AgentDelegationState> {
  const fixed = readDelegationState({ ...next, submission_id: randomUUID(), storage_version: next.storage_version + 1 }, next.subject);
  box.uncertain.set(key, { next: fixed, reopens: box.states.get(key)?.lifecycle === "ended" && fixed.lifecycle === "open", receipts: [...receipts] });
  try { await box.storage.compareAndSet(key, next.storage_version, fixed, {
    beforeEffect: control.beforeEffect, assertCurrent: () => { assertControl(control); if (box.closed) throw agentErrors.delegation_ended("Delegation service is closed", { key: "common.error.forbidden" }); assertAllowed(); },
  }); }
  catch (error) {
    const current = await loadDelegation(box, key, next.subject, true);
    if (!current || !isDeepStrictEqual(current, fixed)) throw error;
    // A failed acknowledgement may follow a committed CAS. Only this exact submission proves success.
  }
  box.states.set(key, fixed); box.uncertain.delete(key); box.invalid.delete(key); return delegationSnapshot(fixed);
}

function handlePermissionRevoked(box: DelegationStoreBox, event: PermissionRevokedEvent): void {
  if (box.closed || isAskedEachUse(event.capability)) return;
  for (const key of matchingRevokedDelegationKeys(event, box.states)) {
    if (box.changing.has(key)) continue;
    const state = box.states.get(key), current = currentDelegation(state);
    if (current) box.invalid.set(key, selectionKey(key, current));
    box.fences.set(key, (box.fences.get(key) ?? 0) + 1);
    box.states.delete(key);
    if (!state) continue;
    const receipts: WorkDelegationCancellation[] = [];
    for (const listener of box.listeners) {
      const receipt = listener({ subject: structuredClone(state.subject), previous: delegationSnapshot(state), reason: "selection" });
      if (receipt) receipts.push(receipt);
    }
    for (const receipt of receipts) box.cancellations.add(key, receipt);
    if (receipts.length) void box.cancellations.settle(key).catch(() => undefined);
  }
}

/** One live owner per Home. It serializes each subject, keeps tombstones, and invalidates before an asynchronous shrink. */
export class WorkDelegationStore {
  readonly #box: DelegationStoreBox;
  readonly #unwatchPermissions: () => void;
  constructor(readonly storage: WorkDelegationStorage, readonly now: () => number = Date.now, readonly permissions: UnifiedPermissionService) {
    if (!permissions) throw new Error("WorkDelegationStore requires UnifiedPermissionService");
    this.#box = {
      storage, states: new Map(), queues: new Map(), blocked: new Set(), unreadable: new Set(), uncertain: new Map(),
      changing: new Set(), invalid: new Map(), endAttempts: new Map(), fences: new Map(), listeners: new Set(),
      cancellations: createDelegationCancellations(), lists: new Set(), closed: false,
    };
    this.#unwatchPermissions = permissions.onRevoked(event => handlePermissionRevoked(this.#box, event));
  }

  subscribe(listener: (change: WorkDelegationInvalidation) => WorkDelegationCancellation | void): () => void {
    if (this.#box.closed) throw agentErrors.delegation_ended("Delegation service is closed", { key: "common.error.forbidden" });
    this.#box.listeners.add(listener); return () => { this.#box.listeners.delete(listener); };
  }
  async read(subject: AgentDelegationSubject): Promise<AgentDelegationState | undefined> {
    const fixed = structuredClone(subject), key = workDelegationKey(fixed);
    return serializeDelegation(this.#box, key, async () => { const state = await loadDelegation(this.#box, key, fixed); return state && delegationSnapshot(state); });
  }
  /** Look up a selected management row without loading every work in the Home. The caller still checks its returned subject. */
  async readByKey(key: string): Promise<AgentDelegationState | undefined> {
    if (!/^[0-9a-f]{64}$/.test(key)) return undefined;
    return serializeDelegation(this.#box, key, async () => { const state = await loadDelegation(this.#box, key, undefined, true); return state && delegationSnapshot(state); });
  }
  /** An input or handoff holds its original lifetime, including a work that has not started its first round. */
  async holdWorkLifetime(subject: AgentDelegationSubject): Promise<() => void> {
    if (subject.kind !== "work") throw agentErrors.delegation_invalid("Input must belong to the original work", { key: "common.error.invalid" });
    const key = workDelegationKey(subject), attempt = this.#box.endAttempts.get(key);
    const state = await this.read(subject), epoch = state?.epoch;
    const check = () => {
      const current = this.#box.states.get(key);
      assertDelegationOpen(this.#box, key, current);
      if (this.#box.endAttempts.get(key) !== attempt || epoch !== undefined && current?.epoch !== epoch) throw agentErrors.delegation_ended("Original work authorization ended", { key: "workbench.agent-host.error.grant-ended" });
    };
    check();
    return check;
  }
  list(): Promise<readonly AgentDelegationState[]> {
    if (this.#box.closed) return Promise.reject(agentErrors.delegation_ended("Delegation service is closed", { key: "common.error.forbidden" }));
    const task = (async () => {
      const ids = await this.storage.list();
      return Promise.all(ids.map(key => serializeDelegation(this.#box, key, async () => {
        const state = await loadDelegation(this.#box, key, undefined, true);
        if (this.#box.closed || !state) throw agentErrors.delegation_unreadable("Delegation store closed or record missing", { key: "common.error.unavailable" });
        return delegationSnapshot(state);
      })));
    })();
    this.#box.lists.add(task);
    void task.finally(() => this.#box.lists.delete(task)).catch(() => undefined); return task;
  }
  async permission(subject: AgentDelegationSubject): Promise<WorkDelegationPermission & { readonly version: string; stoppedByPerson(): boolean }> {
    if (subject.kind !== "work") throw agentErrors.delegation_invalid("Execution permission requires a work subject", { key: "common.error.invalid" });
    const work = await this.read(subject);
    if (!work) throw agentErrors.delegation_unreadable("Work delegation has not been loaded", { key: "common.error.unavailable" });
    const ongoingSubject = ongoingDelegationSubject(subject); await this.read(ongoingSubject);
    this.assertCurrent(subject, work.epoch);
    const key = workDelegationKey(subject), ongoingKey = workDelegationKey(ongoingSubject);
    const current = this.#box.states.get(key)!, ongoing = this.#box.states.get(ongoingKey);
    assertDelegationExecuting(this.#box, ongoingKey, ongoing);
    const permission = workDelegationPermission(delegationSnapshot(current), ongoing && delegationSnapshot(ongoing));
    if (permission.automatic) this.assertCurrent(permission.automatic.state.subject, permission.automatic.state.epoch, permission.automatic.selection);
    const fence = this.#box.fences.get(key) ?? 0, ongoingFence = this.#box.fences.get(ongoingKey) ?? 0;
    // A delayed dispatch must still be under the exact work and ongoing choices accepted at assignment time.
    const version = JSON.stringify([current.epoch, current.storage_version, ongoing?.epoch, ongoing?.storage_version, permission.mode]);
    // S-subtask-stop-record permits one transition from this exact grant to its own stop.
    // A changed selection, revocation or new lifetime cannot stand in for that transition.
    const stoppedByPerson = () => {
      const state = this.#box.states.get(key);
      return !this.#box.closed && !this.#box.unreadable.has(key) && !this.#box.unreadable.has(ongoingKey)
        && state?.epoch === work.epoch && state.lifecycle !== "open" && state.ended_reason === "stopped"
        && this.#box.fences.get(key) === fence + 1 && (this.#box.fences.get(ongoingKey) ?? 0) === ongoingFence;
    };
    return { ...permission, version, stoppedByPerson, subject: structuredClone(subject), work_epoch: work.epoch, assertCurrent: () => {
      this.assertCurrent(subject, work.epoch); assertDelegationExecuting(this.#box, ongoingKey, this.#box.states.get(ongoingKey));
      const live = workDelegationPermission(this.#box.states.get(key)!, this.#box.states.get(ongoingKey));
      if ((this.#box.fences.get(key) ?? 0) !== fence || (this.#box.fences.get(ongoingKey) ?? 0) !== ongoingFence
        || live.mode !== permission.mode || live.automatic?.selection.id !== permission.automatic?.selection.id
        || live.automatic?.selection.revision !== permission.automatic?.selection.revision) throw agentErrors.delegation_changed("Work or standing permission selection changed", { key: "workbench.agent-host.error.grant-selection-changed" });
      if (permission.automatic) this.assertCurrent(permission.automatic.state.subject, permission.automatic.state.epoch, permission.automatic.selection);
    } };
  }
  /** Host-only: the original action control validates schema and captures current provider/target identities. */
  async actionDecision(subject: AgentDelegationSubject, proposal: WorkActionProposal, control: ReviewDecisionControl, captured?: WorkDelegationPermission) {
    const fixed = structuredClone(subject);
    if (captured && !sameDelegationSubject(captured.subject, fixed)) throw agentErrors.delegation_changed("Delegation subject differs from the original run", { key: "common.error.conflict" });
    const prepared = prepareActionDelegation(proposal, control);
    await prepared.beforeEffect();
    return prepared.decide(captured ?? await this.permission(fixed));
  }
  /** A stop can lose its caller between the synchronous fence and the durable ending. Never treat an open or reopened grant as blocked. */
  blockedEnd(subject: AgentDelegationSubject) {
    const key = workDelegationKey(subject), current = this.#box.states.get(key);
    if (!this.#box.blocked.has(key) || !current || current.lifecycle === "ended") return;
    return { epoch: current.epoch, lifecycle: current.lifecycle };
  }
  cancellationPending(subject: AgentDelegationSubject): boolean { return this.#box.cancellations.pending(workDelegationKey(subject)); }
  async settle(subject: AgentDelegationSubject, request?: { token: WorkDelegationChange; control: ReviewDecisionControl }): Promise<AgentDelegationState | undefined> {
    if (this.#box.closed) throw agentErrors.delegation_ended("Delegation service is closed", { key: "common.error.forbidden" });
    const fixed = structuredClone(subject), key = workDelegationKey(fixed), token = request && structuredClone(request.token);
    await this.read(fixed);
    if (request && token) { await request.control.beforeEffect(); assertControl(request.control); selectionForShrink(this.#box.states.get(key), token); }
    if (this.#box.closed) throw agentErrors.delegation_ended("Delegation service is closed", { key: "common.error.forbidden" });
    await this.#box.cancellations.settle(key);
    return this.read(fixed);
  }
  async ensureWork(subject: AgentDelegationSubject, control: ReviewDecisionControl): Promise<AgentDelegationState> {
    const fixed = structuredClone(subject), key = workDelegationKey(fixed);
    if (fixed.kind !== "work") throw agentErrors.delegation_invalid("Only a work subject has an authorization epoch", { key: "common.error.invalid" });
    return serializeDelegation(this.#box, key, async () => {
      const current = await loadDelegation(this.#box, key, fixed); assertDelegationOpen(this.#box, key, current);
      return current ? delegationSnapshot(current) : saveDelegation(this.#box, key, newDelegationState(fixed), control, () => assertDelegationOpen(this.#box, key, current));
    });
  }
  grant(subject: AgentDelegationSubject, input: WorkDelegationGrant, control: ReviewDecisionControl): Promise<AgentDelegationState> {
    return this.#grant(subject, input, control, false);
  }
  /** Only the actual work owner may call after verifying that stop/archive has closed and the person explicitly grants anew. */
  reopen(subject: AgentDelegationSubject, input: WorkDelegationGrant, control: ReviewDecisionControl): Promise<AgentDelegationState> {
    return this.#grant(subject, input, control, true);
  }
  /** Whether the person stopped this work and nothing has ended it since: they may go on with it. */
  async mayResume(subject: AgentDelegationSubject): Promise<boolean> {
    const state = await this.read(subject);
    return state?.lifecycle === "ended" && this.#box.states.get(workDelegationKey(subject))?.resumable !== undefined;
  }
  /** The person goes on with a work they stopped, by their own act in it (S-stopped-work-reopen): open again as it stood right before that stop. */
  resumeStopped(subject: AgentDelegationSubject, control: ReviewDecisionControl): Promise<AgentDelegationState | undefined> {
    const fixed = structuredClone(subject), key = workDelegationKey(fixed), endAttempt = this.#box.endAttempts.get(key) ?? 0;
    return mutateDelegation(this.#box, key, async receipts => {
      const current = await loadDelegation(this.#box, key, fixed, true);
      if (!current || current.lifecycle === "open") return current && delegationSnapshot(current);
      const settled = () => {
        if (fixed.kind !== "work" || current.lifecycle !== "ended" || !current.resumable || this.#box.cancellations.pending(key) || (this.#box.endAttempts.get(key) ?? 0) !== endAttempt)
          throw agentErrors.delegation_ended("Work did not end by a settled stop", { key: "workbench.agent-host.error.grant-inactive" });
      };
      settled();
      await control.beforeEffect(); assertControl(control);
      receipts.push(...invalidateDelegation(this.#box, key, fixed, current, "selection"));
      const saved = await saveDelegation(this.#box, key, buildResumeStoppedNextState(current), control, settled, receipts);
      this.#box.blocked.delete(key);
      return saved;
    });
  }
  #grant(subject: AgentDelegationSubject, input: WorkDelegationGrant, control: ReviewDecisionControl, reopen: boolean): Promise<AgentDelegationState> {
    const fixed = structuredClone(subject), grant = structuredClone(input), key = workDelegationKey(fixed), endAttempt = this.#box.endAttempts.get(key) ?? 0;
    if (!validDelegationMode(grant.mode) || !Array.isArray(grant.scopes) || !grant.scopes.every(validDelegationScope)) {
      return Promise.reject(agentErrors.delegation_invalid("Invalid delegation mode or scope", { key: "workbench.agent-host.error.grant-invalid" }));
    }
    return mutateDelegation(this.#box, key, async receipts => {
      const current = await loadDelegation(this.#box, key, fixed); assertStorageVersion(current, grant.expected_version);
      await control.beforeEffect(); assertControl(control);
      if (reopen) {
        if (fixed.kind !== "work" || current?.lifecycle !== "ended" || current.ended_reason === "deleted") throw agentErrors.delegation_ended("Work is still stopping or has been deleted", { key: "workbench.agent-host.error.grant-reopen" });
      } else assertDelegationOpen(this.#box, key, current);
      receipts.push(...invalidateDelegation(this.#box, key, fixed, current, "selection"));
      const saved = await saveDelegation(this.#box, key, buildGrantNextState(current, fixed, grant, reopen, this.now()), control, () => {
        if ((this.#box.endAttempts.get(key) ?? 0) !== endAttempt) throw agentErrors.delegation_ended("Cannot save a grant while work is ending", { key: "workbench.agent-host.error.work-ending" });
        if (!reopen) assertDelegationOpen(this.#box, key, current);
      }, receipts);
      if (reopen) this.#box.blocked.delete(key);
      return saved;
    });
  }
  narrow(subject: AgentDelegationSubject, expected: WorkDelegationChange, input: { scopes: readonly AgentDelegationScope[]; expires_at: string | null; mode: AgentDelegationMode }, control: ReviewDecisionControl): Promise<AgentDelegationState> {
    const change = structuredClone(input);
    return this.#change(subject, expected, control, row => buildNarrowedSelection(row, change));
  }
  revoke(subject: AgentDelegationSubject, expected: WorkDelegationChange, control: ReviewDecisionControl): Promise<AgentDelegationState> {
    return this.#change(subject, expected, control, row => buildRevokedSelection(row, this.now()));
  }
  #change(subject: AgentDelegationSubject, expected: WorkDelegationChange, control: ReviewDecisionControl, update: (row: AgentDelegationSelection) => AgentDelegationSelection): Promise<AgentDelegationState> {
    const fixed = structuredClone(subject), token = structuredClone(expected), key = workDelegationKey(fixed);
    return mutateDelegation(this.#box, key, async receipts => {
      const current = await loadDelegation(this.#box, key, fixed); assertDelegationOpen(this.#box, key, current);
      if (!current) throw agentErrors.delegation_changed("Delegation version changed", { key: "workbench.agent-host.error.grant-changed" });
      const row = selectionForShrink(current, token);
      if (row.revoked_at !== null) throw agentErrors.delegation_changed("Delegation has been revoked", { key: "workbench.agent-host.error.grant-revoked" });
      const next = { ...update(row), revision: row.revision + 1 };
      await control.beforeEffect(); assertControl(control); assertDelegationOpen(this.#box, key, current);
      receipts.push(...invalidateDelegation(this.#box, key, fixed, current, "selection"));
      return saveDelegation(this.#box, key, { ...current, selections: current.selections.map(item => item.id === row.id ? next : item) }, control, () => assertDelegationOpen(this.#box, key, current), receipts);
    });
  }
  /** Synchronous refusal begins before the storage queue. A stale stop names its original epoch, never the new work. */
  beginEnd(subject: AgentDelegationSubject, epoch: string | null, reason: string, control: ReviewDecisionControl): Promise<AgentDelegationState> {
    if (this.#box.closed) return Promise.reject(agentErrors.delegation_ended("Delegation service is closed", { key: "common.error.forbidden" }));
    const fixed = structuredClone(subject), key = workDelegationKey(fixed), known = this.#box.states.get(key), endedReason = reason.trim();
    if (fixed.kind !== "work" || !endedReason || !this.#box.states.has(key) || (known?.epoch ?? null) !== epoch) return Promise.reject(agentErrors.delegation_changed("Ending work requires its original authorization epoch", { key: "workbench.agent-host.error.work-changed" }));
    assertControl(control);
    const deletion = endedReason === "deleted", closes = (state: StoredDelegationState) => endedReason !== "stopped" && state.resumable !== undefined;
    if (known?.lifecycle === "ended" && !closes(known) && (!deletion || known.ended_reason === "deleted")) return Promise.resolve(delegationSnapshot(known));
    this.#box.endAttempts.set(key, (this.#box.endAttempts.get(key) ?? 0) + 1);
    this.#box.blocked.add(key);
    const receipts = !known || known.lifecycle === "open" ? invalidateDelegation(this.#box, key, fixed, known, "ending") : [];
    return mutateDelegation(this.#box, key, async () => {
      await control.beforeEffect(); assertControl(control);
      const current = await loadDelegation(this.#box, key, fixed, true);
      if ((current?.epoch ?? null) !== epoch && !(epoch === null && !known)) throw agentErrors.delegation_changed("Work authorization epoch changed", { key: "workbench.agent-host.error.work-changed" });
      if (current && current.lifecycle !== "open") {
        const { resumable: _resumable, ...tombstone } = current;
        if (deletion && current.ended_reason !== "deleted") return saveDelegation(this.#box, key, { ...tombstone, lifecycle: "ending", ended_reason: endedReason }, control);
        return closes(current) ? saveDelegation(this.#box, key, tombstone, control) : delegationSnapshot(current);
      }
      return saveDelegation(this.#box, key, buildEndingNextState(current, fixed, endedReason, this.now()), control, () => {}, receipts);
    }, receipts);
  }
  async finishEnd(subject: AgentDelegationSubject, epoch: string, control: ReviewDecisionControl): Promise<AgentDelegationState> {
    const fixed = structuredClone(subject), key = workDelegationKey(fixed);
    await this.read(fixed); await control.beforeEffect(); assertControl(control);
    const seen = this.#box.states.get(key);
    if (this.#box.closed || !seen || seen.epoch !== epoch || seen.lifecycle === "open") throw agentErrors.delegation_changed("Work has not begun ending", { key: "common.error.conflict" });
    await this.#box.cancellations.settle(key);
    return serializeDelegation(this.#box, key, async () => {
      const current = await loadDelegation(this.#box, key, fixed, true);
      if (!current || current.epoch !== epoch || current.lifecycle === "open") throw agentErrors.delegation_changed("Work has not begun ending", { key: "common.error.conflict" });
      return current.lifecycle === "ended" ? delegationSnapshot(current) : saveDelegation(this.#box, key, { ...current, lifecycle: "ended" }, control);
    });
  }
  async endSessionWork(owner: { project_id: string; plugin_id: string; install_id: string; actor_id: string }, sessionId: string, control: ReviewDecisionControl): Promise<void> {
    for (const { subject, epoch } of matchingSessionWorkStates(await this.list(), owner, sessionId)) {
      const ended = await this.beginEnd(subject, epoch, "archived", control);
      await this.finishEnd(subject, ended.epoch, control);
    }
  }
  /** Requires a successful load before exposing any Run. Invalidation never trusts a later replacement selection. */
  assertCurrent(subject: AgentDelegationSubject, epoch: string, selection?: Pick<AgentDelegationSelection, "id" | "revision">): void {
    const key = workDelegationKey(subject), state = this.#box.states.get(key);
    assertDelegationExecuting(this.#box, key, state);
    if (!state || state.epoch !== epoch) throw agentErrors.delegation_changed("Original work permission is no longer valid", { key: "workbench.agent-host.error.grant-ended" });
    if (selection) {
      const current = currentDelegation(state);
      if (!current || current.id !== selection.id || current.revision !== selection.revision || current.revoked_at !== null
        || this.#box.invalid.get(key) === selectionKey(key, selection)) throw agentErrors.delegation_changed("Delegation was narrowed or revoked", { key: "workbench.agent-host.error.grant-reduced" });
      if (current.mode === "automatic") {
        const decision = this.permissions.check({
          scope: delegationScopeOf(state.subject), subject: delegationPermissionSubject(state.subject),
          caller: delegationPermissionCaller(state.subject), capability: delegationCapability(key), effect: "local_write",
        });
        if (decision.verdict !== "allow") throw agentErrors.delegation_changed("Permission service revoked or disabled the grant", { key: "workbench.agent-host.error.grant-revoked" });
      }
    }
  }
  async close(): Promise<void> {
    this.#box.closed = true;
    this.#unwatchPermissions();
    await Promise.allSettled([...this.#box.queues.values(), ...this.#box.lists]); await this.#box.cancellations.close();
    this.#box.listeners.clear(); this.#box.states.clear(); this.#box.invalid.clear(); this.#box.blocked.clear(); this.#box.endAttempts.clear(); this.#box.fences.clear(); this.#box.unreadable.clear(); this.#box.uncertain.clear(); this.#box.changing.clear();
  }
}
