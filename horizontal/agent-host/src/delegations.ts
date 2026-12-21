import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { permissionScopeKey, subjectKeyOf, type PermissionCaller, type PermissionScope, type PermissionSubject, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentDelegationMode, AgentDelegationScope, AgentDelegationSelection, AgentDelegationState, AgentDelegationSubject } from "@molis-ai/molis-work-contracts/services/agent-host";
import { reviewProposalVersion, type ReviewDecisionControl } from "./review-decisions.js";
import { currentDelegation, delegationModeRank, delegationSnapshot, readDelegationState, sameDelegationSubject, validDelegationMode, validDelegationSubject, WORK_DELEGATION_SCHEMA_VERSION, type StoredDelegationState } from "./delegation-state.js";
import { delegationScopesNarrow, validDelegationScope } from "./delegation-scopes.js";
import { agentErrors } from "./errors.js";
import { ongoingDelegationSubject, workDelegationPermission, type WorkDelegationPermission } from "./delegation-permissions.js";
import { DelegationCancellations, type WorkDelegationCancellation } from "./delegation-cancellations.js";
import { prepareActionDelegation, type WorkActionProposal } from "./delegation-actions.js";

export interface WorkDelegationStorage {
  read(id: string): Promise<unknown | undefined>;
  compareAndSet(id: string, expectedVersion: number, value: unknown, control: ReviewDecisionControl): Promise<void>;
  list(): Promise<readonly string[]>;
}
export interface WorkDelegationGrant {
  readonly expected_version: number;
  readonly mode: AgentDelegationMode;
  readonly scopes: readonly AgentDelegationScope[];
  readonly expires_at: string | null;
}
export interface WorkDelegationChange {
  readonly expected_version?: number;
  readonly id: string;
  readonly revision?: number;
}
export interface WorkDelegationInvalidation {
  readonly subject: AgentDelegationSubject;
  readonly previous: AgentDelegationState | undefined;
  readonly reason: "selection" | "ending";
}

export const DELEGATION_CAPABILITY_PREFIX = "delegation:";
export const delegationCapability = (key: string): string => `${DELEGATION_CAPABILITY_PREFIX}${key}`;
export const delegationScopeOf = (subject: Pick<AgentDelegationSubject, "project_id">): PermissionScope =>
  subject.project_id === null ? { kind: "home" } : { kind: "partition", partitionId: subject.project_id };
export const delegationPermissionSubject = (subject: Pick<AgentDelegationSubject, "executor">): PermissionSubject =>
  subject.executor.plugin_id === ASSISTANT_PLUGIN_ID
    ? { kind: "assistant" }
    : { kind: "plugin", pluginUuid: subject.executor.plugin_id as PluginUuid };
export const delegationPermissionCaller = (subject: Pick<AgentDelegationSubject, "project_id" | "executor">): PermissionCaller => ({
  principal: subject.executor.plugin_id === ASSISTANT_PLUGIN_ID
    ? { kind: "assistant" }
    : { kind: "plugin", plugin_uuid: subject.executor.plugin_id as PluginUuid },
  project_id: subject.project_id,
});

/** Stable delegation identity: keyed by scope, actor, work and executor UUID/role, never install_id or installation_generation (Decision 70). */
export function workDelegationKey(subject: AgentDelegationSubject): string {
  if (!validDelegationSubject(subject)) throw agentErrors.delegation_invalid("Delegation has no trusted subject", { key: "common.error.invalid" });
  return reviewProposalVersion({
    kind: subject.kind,
    actor_id: subject.actor_id,
    project_id: subject.project_id,
    executor: { plugin_id: subject.executor.plugin_id, role_id: subject.executor.role_id },
    ...(subject.kind === "work" ? { work: subject.work } : {}),
  });
}
const selectionKey = (key: string, row: Pick<AgentDelegationSelection, "id" | "revision">) => `${key}:${row.id}:${row.revision}`;
const assertControl = (control: ReviewDecisionControl) => requireSynchronous(control.assertCurrent(), "Final delegation check must be synchronous");
function assertStorageVersion(state: StoredDelegationState | undefined, expected: number): void {
  if (!Number.isSafeInteger(expected) || expected < 0 || (state?.storage_version ?? 0) !== expected) throw agentErrors.delegation_changed("Delegation version changed", { key: "workbench.agent-host.error.grant-changed" });
}
function selectionForShrink(state: StoredDelegationState | undefined, token: WorkDelegationChange): AgentDelegationSelection {
  const row = currentDelegation(state);
  if (!row || row.id !== token.id) throw agentErrors.delegation_changed("Delegation version changed", { key: "workbench.agent-host.error.grant-changed" });
  return row;
}
function newDelegationState(subject: AgentDelegationSubject): StoredDelegationState {
  return { schema: WORK_DELEGATION_SCHEMA_VERSION, submission_id: randomUUID(), subject, storage_version: 0, epoch: randomUUID(), lifecycle: "open", ended_at: null, ended_reason: null, selection_id: null, selections: [] };
}

/** One live owner per Home. It serializes each subject, keeps tombstones, and invalidates before an asynchronous shrink. */
export class WorkDelegationStore {
  readonly #states = new Map<string, StoredDelegationState | undefined>();
  readonly #queues = new Map<string, Promise<unknown>>();
  readonly #blocked = new Set<string>();
  readonly #unreadable = new Set<string>();
  readonly #uncertain = new Map<string, { next: StoredDelegationState; reopens: boolean; receipts: WorkDelegationCancellation[] }>();
  readonly #changing = new Set<string>();
  readonly #invalid = new Map<string, string>();
  readonly #endAttempts = new Map<string, number>();
  readonly #fences = new Map<string, number>();
  readonly #listeners = new Set<(change: WorkDelegationInvalidation) => WorkDelegationCancellation | void>();
  readonly #cancellations = new DelegationCancellations();
  readonly #lists = new Set<Promise<readonly AgentDelegationState[]>>();
  readonly #unwatchPermissions: () => void;
  #closed = false;
  constructor(readonly storage: WorkDelegationStorage, readonly now: () => number = Date.now, readonly permissions: UnifiedPermissionService) {
    if (!permissions) throw new Error("WorkDelegationStore requires UnifiedPermissionService");
    this.#unwatchPermissions = permissions.onRevoked(event => {
        if (this.#closed) return;
        const matchedKeys = new Set<string>();
        if (event.capability.startsWith(DELEGATION_CAPABILITY_PREFIX)) {
          matchedKeys.add(event.capability.slice(DELEGATION_CAPABILITY_PREFIX.length));
        } else {
          for (const [key, state] of this.#states) {
            if (!state) continue;
            const scopeKey = permissionScopeKey(delegationScopeOf(state.subject));
            const subjectKey = subjectKeyOf(delegationPermissionSubject(state.subject));
            if (subjectKey === event.subjectKey && (event.scopeKey === "home" || event.scopeKey === scopeKey)) matchedKeys.add(key);
          }
        }
        for (const key of matchedKeys) {
          if (this.#changing.has(key)) continue;
          const state = this.#states.get(key);
          const current = currentDelegation(state);
          if (current) this.#invalid.set(key, selectionKey(key, current));
          this.#fences.set(key, (this.#fences.get(key) ?? 0) + 1);
          this.#states.delete(key);
          if (!state) continue;
          const receipts: WorkDelegationCancellation[] = [];
          for (const listener of this.#listeners) {
            const receipt = listener({ subject: structuredClone(state.subject), previous: delegationSnapshot(state), reason: "selection" });
            if (receipt) receipts.push(receipt);
          }
          for (const receipt of receipts) this.#cancellations.add(key, receipt);
          if (receipts.length) void this.#cancellations.settle(key).catch(() => undefined);
        }
      });
  }

  subscribe(listener: (change: WorkDelegationInvalidation) => WorkDelegationCancellation | void): () => void {
    if (this.#closed) throw agentErrors.delegation_ended("Delegation service is closed", { key: "common.error.forbidden" });
    this.#listeners.add(listener); return () => { this.#listeners.delete(listener); };
  }
  #serial<T>(key: string, operation: () => Promise<T>): Promise<T> {
    if (this.#closed) return Promise.reject(agentErrors.delegation_ended("Delegation service is closed", { key: "common.error.forbidden" }));
    const previous = this.#queues.get(key) ?? Promise.resolve();
    const run = () => { if (this.#closed) throw agentErrors.delegation_ended("Delegation service is closed", { key: "common.error.forbidden" }); return operation(); };
    const next = previous.then(run, run); this.#queues.set(key, next);
    void next.finally(() => { if (this.#queues.get(key) === next) this.#queues.delete(key); }).catch(() => undefined);
    return next;
  }
  async #load(key: string, subject?: AgentDelegationSubject, fresh = false): Promise<StoredDelegationState | undefined> {
    if (!fresh && !this.#unreadable.has(key) && this.#states.has(key)) return this.#states.get(key);
    try {
      const value = await this.storage.read(key), state = value === undefined ? undefined : readDelegationState(value, subject);
      if (state && workDelegationKey(state.subject) !== key) throw agentErrors.delegation_unreadable("Stored delegation key does not match its subject", { key: "common.error.unavailable" });
      if (this.#states.has(key) && this.#states.get(key)?.storage_version !== state?.storage_version) this.#fences.set(key, (this.#fences.get(key) ?? 0) + 1);
      const uncertain = this.#uncertain.get(key);
      if (uncertain && isDeepStrictEqual(uncertain.next, state)) {
        if (uncertain.reopens) this.#blocked.delete(key);
        for (const receipt of uncertain.receipts) this.#cancellations.add(key, receipt);
      }
      this.#uncertain.delete(key); this.#unreadable.delete(key);
      this.#states.set(key, state); return state;
    } catch (error) {
      if (!this.#unreadable.has(key)) this.#fences.set(key, (this.#fences.get(key) ?? 0) + 1);
      this.#unreadable.add(key); throw error;
    }
  }
  async read(subject: AgentDelegationSubject): Promise<AgentDelegationState | undefined> {
    const fixed = structuredClone(subject), key = workDelegationKey(fixed);
    return this.#serial(key, async () => { const state = await this.#load(key, fixed); return state && delegationSnapshot(state); });
  }
  /** Look up a selected management row without loading every work in the Home. The caller still checks its returned subject. */
  async readByKey(key: string): Promise<AgentDelegationState | undefined> {
    if (!/^[0-9a-f]{64}$/.test(key)) return undefined;
    return this.#serial(key, async () => { const state = await this.#load(key, undefined, true); return state && delegationSnapshot(state); });
  }
  /** An input or handoff holds its original lifetime, including a work that has not started its first round. */
  async holdWorkLifetime(subject: AgentDelegationSubject): Promise<() => void> {
    if (subject.kind !== "work") throw agentErrors.delegation_invalid("Input must belong to the original work", { key: "common.error.invalid" });
    const key = workDelegationKey(subject), attempt = this.#endAttempts.get(key);
    const state = await this.read(subject), epoch = state?.epoch;
    const check = () => {
      const current = this.#states.get(key);
      this.#open(key, current);
      if (this.#endAttempts.get(key) !== attempt || epoch !== undefined && current?.epoch !== epoch) throw agentErrors.delegation_ended("Original work authorization ended", { key: "workbench.agent-host.error.grant-ended" });
    };
    check();
    return check;
  }
  list(): Promise<readonly AgentDelegationState[]> {
    if (this.#closed) return Promise.reject(agentErrors.delegation_ended("Delegation service is closed", { key: "common.error.forbidden" }));
    const read = async () => {
      const ids = await this.storage.list();
      return Promise.all(ids.map(key => this.#serial(key, async () => {
        const state = await this.#load(key, undefined, true);
        if (this.#closed || !state) throw agentErrors.delegation_unreadable("Delegation store closed or record missing", { key: "common.error.unavailable" });
        return delegationSnapshot(state);
      })));
    };
    const task = read(); this.#lists.add(task);
    void task.finally(() => this.#lists.delete(task)).catch(() => undefined); return task;
  }
  async permission(subject: AgentDelegationSubject): Promise<WorkDelegationPermission & { readonly version: string; stoppedByPerson(): boolean }> {
    if (subject.kind !== "work") throw agentErrors.delegation_invalid("Execution permission requires a work subject", { key: "common.error.invalid" });
    const work = await this.read(subject);
    if (!work) throw agentErrors.delegation_unreadable("Work delegation has not been loaded", { key: "common.error.unavailable" });
    const ongoingSubject = ongoingDelegationSubject(subject); await this.read(ongoingSubject);
    this.assertCurrent(subject, work.epoch);
    const current = this.#states.get(workDelegationKey(subject))!, ongoing = this.#states.get(workDelegationKey(ongoingSubject));
    this.#executing(workDelegationKey(ongoingSubject), ongoing);
    const permission = workDelegationPermission(delegationSnapshot(current), ongoing && delegationSnapshot(ongoing));
    if (permission.automatic) this.assertCurrent(permission.automatic.state.subject, permission.automatic.state.epoch, permission.automatic.selection);
    const key = workDelegationKey(subject), ongoingKey = workDelegationKey(ongoingSubject);
    const fence = this.#fences.get(key) ?? 0, ongoingFence = this.#fences.get(ongoingKey) ?? 0;
    // A delayed dispatch must still be under the exact work and ongoing choices accepted at assignment time.
    const version = JSON.stringify([current.epoch, current.storage_version, ongoing?.epoch, ongoing?.storage_version, permission.mode]);
    // S-subtask-stop-record permits one transition from this exact grant to its own stop.
    // A changed selection, revocation or new lifetime cannot stand in for that transition.
    const stoppedByPerson = () => {
      const state = this.#states.get(key);
      return !this.#closed && !this.#unreadable.has(key) && !this.#unreadable.has(ongoingKey)
        && state?.epoch === work.epoch && state.lifecycle !== "open" && state.ended_reason === "stopped"
        && this.#fences.get(key) === fence + 1 && (this.#fences.get(ongoingKey) ?? 0) === ongoingFence;
    };
    return { ...permission, version, stoppedByPerson, subject: structuredClone(subject), work_epoch: work.epoch, assertCurrent: () => {
      this.assertCurrent(subject, work.epoch); this.#executing(ongoingKey, this.#states.get(ongoingKey));
      const live = workDelegationPermission(this.#states.get(key)!, this.#states.get(ongoingKey));
      if ((this.#fences.get(key) ?? 0) !== fence || (this.#fences.get(ongoingKey) ?? 0) !== ongoingFence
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
    const permission = captured ?? await this.permission(fixed);
    return prepared.decide(permission);
  }
  #open(key: string, state: StoredDelegationState | undefined): void {
    if (this.#closed || this.#blocked.has(key) || this.#unreadable.has(key) || state && state.lifecycle !== "open") throw agentErrors.delegation_ended("Work authorization has ended or is unresolved", { key: "workbench.agent-host.error.grant-inactive" });
  }
  #executing(key: string, state: StoredDelegationState | undefined): void {
    this.#open(key, state);
    if (this.#changing.has(key)) throw agentErrors.delegation_changed("Delegation change is still pending", { key: "workbench.agent-host.error.grant-pending" });
  }
  #invalidate(key: string, subject: AgentDelegationSubject, state: StoredDelegationState | undefined, reason: WorkDelegationInvalidation["reason"]): WorkDelegationCancellation[] {
    if (this.#closed) throw agentErrors.delegation_ended("Delegation service is closed", { key: "common.error.forbidden" });
    this.#changing.add(key);
    const current = currentDelegation(state);
    if (current) this.#invalid.set(key, selectionKey(key, current));
    this.#fences.set(key, (this.#fences.get(key) ?? 0) + 1);
    // Capture original Runs synchronously. Settlement is outside the storage queue and remains retryable.
    const receipts: WorkDelegationCancellation[] = [];
    for (const listener of this.#listeners) {
      const receipt = listener({ subject: structuredClone(subject), previous: state && delegationSnapshot(state), reason });
      requireSynchronous(receipt, "Run invalidation must be synchronous");
      if (receipt) receipts.push(receipt);
    }
    return receipts;
  }
  #mutating<T>(key: string, operation: (receipts: WorkDelegationCancellation[]) => Promise<T>, receipts: WorkDelegationCancellation[] = []): Promise<T> {
    return this.#serial(key, async () => {
      try {
        const value = await operation(receipts);
        for (const receipt of receipts) this.#cancellations.add(key, receipt);
        return value;
      } finally { this.#changing.delete(key); }
    }).then(async value => {
      if (this.#closed) throw agentErrors.delegation_ended("Delegation service is closed", { key: "common.error.forbidden" });
      if (receipts.length) await this.#cancellations.settle(key); return value;
    });
  }
  /** A stop can lose its caller between the synchronous fence and the
   * durable ending. Only a fresh, authorized control for this exact lifetime
   * can complete it. Never treat a merely open or reopened grant as blocked. */
  blockedEnd(subject: AgentDelegationSubject) {
    const key = workDelegationKey(subject), current = this.#states.get(key);
    if (!this.#blocked.has(key) || !current || current.lifecycle === "ended") return;
    return { epoch: current.epoch, lifecycle: current.lifecycle };
  }
  cancellationPending(subject: AgentDelegationSubject): boolean { return this.#cancellations.pending(workDelegationKey(subject)); }
  async settle(subject: AgentDelegationSubject, request?: { token: WorkDelegationChange; control: ReviewDecisionControl }): Promise<AgentDelegationState | undefined> {
    if (this.#closed) throw agentErrors.delegation_ended("Delegation service is closed", { key: "common.error.forbidden" });
    const fixed = structuredClone(subject), key = workDelegationKey(fixed), token = request && structuredClone(request.token);
    await this.read(fixed);
    if (request && token) {
      await request.control.beforeEffect(); assertControl(request.control);
      selectionForShrink(this.#states.get(key), token);
    }
    if (this.#closed) throw agentErrors.delegation_ended("Delegation service is closed", { key: "common.error.forbidden" });
    await this.#cancellations.settle(key);
    return this.read(fixed);
  }
  async #save(key: string, next: StoredDelegationState, control: ReviewDecisionControl, assertAllowed: () => void = () => {}, receipts: readonly WorkDelegationCancellation[] = []): Promise<AgentDelegationState> {
    const fixed = readDelegationState({ ...next, submission_id: randomUUID(), storage_version: next.storage_version + 1 }, next.subject);
    this.#uncertain.set(key, { next: fixed, reopens: this.#states.get(key)?.lifecycle === "ended" && fixed.lifecycle === "open", receipts: [...receipts] });
    try { await this.storage.compareAndSet(key, next.storage_version, fixed, {
      beforeEffect: control.beforeEffect, assertCurrent: () => { assertControl(control); if (this.#closed) throw agentErrors.delegation_ended("Delegation service is closed", { key: "common.error.forbidden" }); assertAllowed(); },
    }); }
    catch (error) {
      const current = await this.#load(key, next.subject, true);
      if (!current || !isDeepStrictEqual(current, fixed)) throw error;
      // A failed acknowledgement may follow a committed CAS. Only this exact submission proves success.
    }
    this.#states.set(key, fixed); this.#uncertain.delete(key); this.#invalid.delete(key); return delegationSnapshot(fixed);
  }
  async ensureWork(subject: AgentDelegationSubject, control: ReviewDecisionControl): Promise<AgentDelegationState> {
    const fixed = structuredClone(subject), key = workDelegationKey(fixed);
    if (fixed.kind !== "work") throw agentErrors.delegation_invalid("Only a work subject has an authorization epoch", { key: "common.error.invalid" });
    return this.#serial(key, async () => {
      const current = await this.#load(key, fixed); this.#open(key, current);
      return current ? delegationSnapshot(current) : this.#save(key, newDelegationState(fixed), control, () => this.#open(key, current));
    });
  }
  grant(subject: AgentDelegationSubject, input: WorkDelegationGrant, control: ReviewDecisionControl): Promise<AgentDelegationState> {
    return this.#grant(subject, input, control, false);
  }
  /** Only the actual work owner may call after verifying that stop/archive has closed and the person explicitly grants anew. */
  reopen(subject: AgentDelegationSubject, input: WorkDelegationGrant, control: ReviewDecisionControl): Promise<AgentDelegationState> {
    return this.#grant(subject, input, control, true);
  }
  #grant(subject: AgentDelegationSubject, input: WorkDelegationGrant, control: ReviewDecisionControl, reopen: boolean): Promise<AgentDelegationState> {
    const fixed = structuredClone(subject), grant = structuredClone(input), key = workDelegationKey(fixed);
    const endAttempt = this.#endAttempts.get(key) ?? 0;
    if (!validDelegationMode(grant.mode) || !Array.isArray(grant.scopes) || !grant.scopes.every(validDelegationScope)) {
      return Promise.reject(agentErrors.delegation_invalid("Invalid delegation mode or scope", { key: "workbench.agent-host.error.grant-invalid" }));
    }
    return this.#mutating(key, async receipts => {
      const current = await this.#load(key, fixed); assertStorageVersion(current, grant.expected_version);
      await control.beforeEffect(); assertControl(control);
      if (reopen) {
        if (fixed.kind !== "work" || current?.lifecycle !== "ended" || current.ended_reason === "deleted") {
          throw agentErrors.delegation_ended("Work is still stopping or has been deleted", { key: "workbench.agent-host.error.grant-reopen" });
        }
      } else this.#open(key, current);
      const at = new Date(this.now()).toISOString(), previous = currentDelegation(current);
      // Permanent by default (Decision 70): never persist or enforce artificial expiry timers.
      const row: AgentDelegationSelection = { id: randomUUID(), revision: 1, mode: grant.mode === "automatic" && !grant.scopes.length ? "confirm" : grant.mode,
        scopes: grant.scopes, expires_at: null, granted_by: fixed.actor_id, granted_at: at, revoked_at: null, supersedes: previous?.id ?? null };
      receipts.push(...this.#invalidate(key, fixed, current, "selection"));
      const next: StoredDelegationState = { ...(current ?? newDelegationState(fixed)), ...(reopen ? { epoch: randomUUID() } : {}), lifecycle: "open", ended_at: null, ended_reason: null,
        selection_id: row.id, selections: [...(current?.selections ?? []).map(old => old.revoked_at ? old : { ...old, revoked_at: at }), row] };
      const saved = await this.#save(key, next, control, () => {
        if ((this.#endAttempts.get(key) ?? 0) !== endAttempt) throw agentErrors.delegation_ended("Cannot save a grant while work is ending", { key: "workbench.agent-host.error.work-ending" });
        if (!reopen) this.#open(key, current);
      }, receipts);
      if (reopen) this.#blocked.delete(key);
      return saved;
    });
  }
  narrow(subject: AgentDelegationSubject, expected: WorkDelegationChange, input: { scopes: readonly AgentDelegationScope[]; expires_at: string | null; mode: AgentDelegationMode }, control: ReviewDecisionControl): Promise<AgentDelegationState> {
    const change = structuredClone(input);
    return this.#change(subject, expected, control, row => {
      if (!validDelegationMode(change.mode) || delegationModeRank(change.mode) < delegationModeRank(row.mode)
        || !Array.isArray(change.scopes) || !delegationScopesNarrow(row.scopes, change.scopes)) throw agentErrors.delegation_invalid("New delegation would widen the existing grant", { key: "workbench.agent-host.error.grant-narrow-only" });
      return { ...row, scopes: change.scopes, expires_at: null, mode: change.mode === "automatic" && !change.scopes.length ? "confirm" : change.mode };
    });
  }
  revoke(subject: AgentDelegationSubject, expected: WorkDelegationChange, control: ReviewDecisionControl): Promise<AgentDelegationState> {
    return this.#change(subject, expected, control, row => ({ ...row, mode: row.mode === "read-only" ? "read-only" : "confirm", scopes: [], revoked_at: new Date(this.now()).toISOString() }));
  }
  #change(subject: AgentDelegationSubject, expected: WorkDelegationChange, control: ReviewDecisionControl, update: (row: AgentDelegationSelection) => AgentDelegationSelection): Promise<AgentDelegationState> {
    const fixed = structuredClone(subject), token = structuredClone(expected), key = workDelegationKey(fixed);
    return this.#mutating(key, async receipts => {
      const current = await this.#load(key, fixed); this.#open(key, current);
      if (!current) throw agentErrors.delegation_changed("Delegation version changed", { key: "workbench.agent-host.error.grant-changed" });
      const row = selectionForShrink(current, token);
      if (row.revoked_at !== null) throw agentErrors.delegation_changed("Delegation has been revoked", { key: "workbench.agent-host.error.grant-revoked" });
      const next = { ...update(row), revision: row.revision + 1 };
      await control.beforeEffect(); assertControl(control); this.#open(key, current);
      receipts.push(...this.#invalidate(key, fixed, current, "selection"));
      const saved = await this.#save(key, { ...current, selections: current.selections.map(item => item.id === row.id ? next : item) }, control, () => this.#open(key, current), receipts);
      return saved;
    });
  }
  /** Synchronous refusal begins before the storage queue. A stale stop names its original epoch, never the new work. */
  beginEnd(subject: AgentDelegationSubject, epoch: string | null, reason: string, control: ReviewDecisionControl): Promise<AgentDelegationState> {
    if (this.#closed) return Promise.reject(agentErrors.delegation_ended("Delegation service is closed", { key: "common.error.forbidden" }));
    const fixed = structuredClone(subject), key = workDelegationKey(fixed), known = this.#states.get(key);
    const endedReason = reason.trim();
    if (fixed.kind !== "work" || !endedReason || !this.#states.has(key) || (known?.epoch ?? null) !== epoch) return Promise.reject(agentErrors.delegation_changed("Ending work requires its original authorization epoch", { key: "workbench.agent-host.error.work-changed" }));
    assertControl(control);
    const deletion = endedReason === "deleted";
    if (known?.lifecycle === "ended" && (!deletion || known.ended_reason === "deleted")) return Promise.resolve(delegationSnapshot(known));
    this.#endAttempts.set(key, (this.#endAttempts.get(key) ?? 0) + 1);
    this.#blocked.add(key);
    const receipts = !known || known.lifecycle === "open" ? this.#invalidate(key, fixed, known, "ending") : [];
    return this.#mutating(key, async () => {
      await control.beforeEffect(); assertControl(control);
      const current = await this.#load(key, fixed, true);
      if ((current?.epoch ?? null) !== epoch && !(epoch === null && !known)) throw agentErrors.delegation_changed("Work authorization epoch changed", { key: "workbench.agent-host.error.work-changed" });
      if (current && current.lifecycle !== "open") {
        // A deletion receipt can arrive after Stop, but the removed work can never get another lifetime.
        return deletion && current.ended_reason !== "deleted" ? this.#save(key, { ...current, lifecycle: "ending", ended_reason: endedReason }, control) : delegationSnapshot(current);
      }
      const at = new Date(this.now()).toISOString(), next = { ...(current ?? newDelegationState(fixed)), lifecycle: "ending" as const, ended_at: at, ended_reason: endedReason,
        selections: (current?.selections ?? []).map(row => ({ ...row, mode: row.mode === "read-only" ? "read-only" as const : "confirm" as const, revoked_at: row.revoked_at ?? at })) };
      return this.#save(key, next, control, () => {}, receipts);
    }, receipts);
  }
  async finishEnd(subject: AgentDelegationSubject, epoch: string, control: ReviewDecisionControl): Promise<AgentDelegationState> {
    const fixed = structuredClone(subject), key = workDelegationKey(fixed);
    await this.read(fixed); await control.beforeEffect(); assertControl(control);
    const seen = this.#states.get(key);
    if (this.#closed || !seen || seen.epoch !== epoch || seen.lifecycle === "open") throw agentErrors.delegation_changed("Work has not begun ending", { key: "common.error.conflict" });
    await this.#cancellations.settle(key);
    return this.#serial(key, async () => {
      const current = await this.#load(key, fixed, true);
      if (!current || current.epoch !== epoch || current.lifecycle === "open") throw agentErrors.delegation_changed("Work has not begun ending", { key: "common.error.conflict" });
      return current.lifecycle === "ended" ? delegationSnapshot(current) : this.#save(key, { ...current, lifecycle: "ended" }, control);
    });
  }
  async endSessionWork(owner: { project_id: string; plugin_id: string; install_id: string; actor_id: string }, sessionId: string, control: ReviewDecisionControl): Promise<void> {
    const states = (await this.list()).filter(({ subject, lifecycle }) => lifecycle !== "ended" && subject.kind === "work"
      && subject.project_id === owner.project_id && subject.actor_id === owner.actor_id && subject.work.id === sessionId
      && subject.work.owner_id === owner.plugin_id && subject.executor.plugin_id === owner.plugin_id && subject.executor.install_id === owner.install_id);
    for (const { subject, epoch } of states) {
      const ended = await this.beginEnd(subject, epoch, "archived", control);
      await this.finishEnd(subject, ended.epoch, control);
    }
  }
  /** Requires a successful load before exposing any Run. Invalidation never trusts a later replacement selection. */
  assertCurrent(subject: AgentDelegationSubject, epoch: string, selection?: Pick<AgentDelegationSelection, "id" | "revision">): void {
    const key = workDelegationKey(subject), state = this.#states.get(key);
    this.#executing(key, state);
    if (!state || state.epoch !== epoch) throw agentErrors.delegation_changed("Original work permission is no longer valid", { key: "workbench.agent-host.error.grant-ended" });
    if (selection) {
      const current = currentDelegation(state);
      if (!current || current.id !== selection.id || current.revision !== selection.revision || current.revoked_at !== null
        || this.#invalid.get(key) === selectionKey(key, selection)) throw agentErrors.delegation_changed("Delegation was narrowed or revoked", { key: "workbench.agent-host.error.grant-reduced" });
      if (current.mode === "automatic") {
        const decision = this.permissions.check({
          scope: delegationScopeOf(state.subject),
          subject: delegationPermissionSubject(state.subject),
          caller: delegationPermissionCaller(state.subject),
          capability: delegationCapability(key),
          effect: "local_write",
        });
        if (decision.verdict !== "allow") throw agentErrors.delegation_changed("Permission service revoked or disabled the grant", { key: "workbench.agent-host.error.grant-revoked" });
      }
    }
  }
  async close(): Promise<void> {
    this.#closed = true;
    this.#unwatchPermissions();
    await Promise.allSettled([...this.#queues.values(), ...this.#lists]); await this.#cancellations.close();
    this.#listeners.clear(); this.#states.clear(); this.#invalid.clear(); this.#blocked.clear(); this.#endAttempts.clear(); this.#fences.clear(); this.#unreadable.clear(); this.#uncertain.clear(); this.#changing.clear();
  }
}
