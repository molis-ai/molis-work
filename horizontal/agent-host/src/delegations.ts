import { isDeepStrictEqual } from "node:util";
import { actionReferenceOf, canonicalJsonText, isRecord, extractActionDelegation } from "@molis-ai/molis-work-plugin-sdk";
import { type ActionDelegationEffect, requireSynchronous, type ActionView, type ActionDelegationExtraction } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionDelegationScope, AgentDelegationScope, AgentDelegationOperationScope, AgentDelegationTargetOwner, AgentExactDelegationScope, AgentDelegationMode, AgentDelegationSelection, AgentDelegationState, AgentDelegationSubject, ReviewDecisionSource } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "./errors.js";
import { reviewProposalVersion, type ReviewDecisionControl } from "./review-decisions.js";
import { randomUUID } from "node:crypto";
import { isAskedEachUse, permissionScopeKey, subjectKeyOf, type PermissionCaller, type PermissionScope, type PermissionSubject, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";

const text = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value === value.trim();

const keys = (value: Record<string, unknown>, expected: readonly string[]) => Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key));

const exactAction = (value: unknown) => isRecord(value) && keys(value, ["capability_id", "provider_id"])
  && text(value.capability_id) && text(value.provider_id);

const targetOwner = (value: unknown) => isRecord(value) && keys(value, ["provider_id", "installation_generation", "kind"])
  && text(value.provider_id) && text(value.kind) && typeof value.installation_generation === "string";

/** Target ownership matches on stable provider identity and kind, never an installation generation (Decision 70). */
function sameTargetOwner(left: AgentDelegationTargetOwner | null, right: AgentDelegationTargetOwner | null): boolean {
  if (left === null || right === null) return left === right;
  return left.provider_id === right.provider_id && left.kind === right.kind;
}

function targetSet(value: unknown): boolean {
  if (!isRecord(value) || !keys(value, ["owner", "ids"]) || !Array.isArray(value.ids) || !value.ids.length
    || new Set(value.ids).size !== value.ids.length) return false;
  if (value.owner === null) return value.ids.length === 1 && value.ids[0] === "";
  return targetOwner(value.owner) && value.ids.every(id => text(id) && id !== "*");
}

function operation(value: unknown): boolean {
  return isRecord(value) && keys(value, ["key", "targets"]) && text(value.key) && isRecord(value.targets)
    && Object.keys(value.targets).length > 0 && Object.keys(value.targets).every(text) && Object.values(value.targets).every(targetSet);
}

/** Stored exact arguments must be complete canonical JSON, not a lossy stringify of undefined/functions or duplicate keys. */
function canonicalInput(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try { return canonicalJsonText(JSON.parse(value)) === value; }
  catch { return false; }
}

function validDelegationScope(value: unknown): value is AgentDelegationScope {
  if (!isRecord(value)) return false;
  if (value.kind === "action-objects") return keys(value, ["kind", "action", "operations"])
    && exactAction(value.action)
    && Array.isArray(value.operations) && value.operations.length > 0 && value.operations.every(operation);
  if (!canonicalInput(value.input_json)) return false;
  if (value.kind === "action-exact") return keys(value, ["kind", "action", "input_json"])
    && exactAction(value.action);
  return value.kind === "command-exact" && keys(value, ["kind", "workspace_id", "workspace_path", "input_json"])
    && text(value.workspace_id) && text(value.workspace_path);
}

/** Action grants match on stable action identity, never a declaration digest or installation generation (Decision 70). */
function sameAction(left: Pick<AgentActionDelegationScope, "action">, right: Pick<AgentActionDelegationScope, "action">): boolean {
  return isDeepStrictEqual(left.action, right.action);
}

/** Exact-parameter scopes match on stable provider/workspace identity and canonical JSON, never digest or install generation fingerprints. */
export function exactDelegationScopeMatches(stored: AgentDelegationScope, candidate: AgentExactDelegationScope): boolean {
  if (stored.kind !== candidate.kind) return false;
  if (stored.kind === "action-exact" && candidate.kind === "action-exact") {
    return sameAction(stored, candidate) && stored.input_json === candidate.input_json;
  }
  if (stored.kind === "command-exact" && candidate.kind === "command-exact") {
    return stored.workspace_id === candidate.workspace_id && stored.workspace_path === candidate.workspace_path
      && stored.input_json === candidate.input_json;
  }
  return false;
}

function rowSubset(next: AgentDelegationOperationScope, previous: AgentDelegationOperationScope): boolean {
  return next.key === previous.key && keys(next.targets, Object.keys(previous.targets))
    && Object.entries(next.targets).every(([key, target]) => {
      const old = previous.targets[key]!;
      return sameTargetOwner(target.owner, old.owner) && target.ids.every(id => old.ids.includes(id));
    });
}

/** Every new row must fit wholly inside one old row. No widening by mixing separate target combinations. */
export function delegationScopesNarrow(previous: readonly AgentDelegationScope[], next: readonly AgentDelegationScope[]): boolean {
  return next.every(scope => validDelegationScope(scope) && previous.some(old => {
    if (scope.kind !== "action-objects" || old.kind !== "action-objects") {
      return scope.kind !== "action-objects" && exactDelegationScopeMatches(old, scope);
    }
    return sameAction(scope, old) && scope.operations.every(row => old.operations.some(previousRow => rowSubset(row, previousRow)));
  }));
}

/** Called only after original input validation/extraction and trusted owner resolution, never from display text. */
export function actionDelegationMatches(scope: AgentActionDelegationScope, call: Omit<AgentActionDelegationScope, "operations"> & {
  operations: readonly ActionDelegationEffect[]; target_owners: Readonly<Record<string, AgentDelegationTargetOwner | null>>;
}): boolean {
  if (!validDelegationScope(scope) || !sameAction(scope, call) || !call.operations.length) return false;
  return call.operations.every(effect => scope.operations.some(row => row.key === effect.key && keys(row.targets, Object.keys(effect.targets))
    && Object.entries(effect.targets).every(([key, id]) => Object.hasOwn(call.target_owners, key)
      && sameTargetOwner(row.targets[key]!.owner, call.target_owners[key]!) && row.targets[key]!.ids.includes(id))));
}

const WORK_DELEGATION_SCHEMA_VERSION = 1;

export interface StoredDelegationState extends AgentDelegationState {
  readonly schema: typeof WORK_DELEGATION_SCHEMA_VERSION;
  readonly submission_id: string;
  /**
   * The person stopped the work and may go on with it (`resumeStopped`), as `mode` says its chosen selection stood right before: null when there was
   * none, or they had taken it back. Absent: nothing to go on with; whatever ends the work after the stop takes this away.
   */
  readonly resumable?: { readonly mode: AgentDelegationMode | null };
}

const integer = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

const delegationModeRank = (mode: AgentDelegationMode): number => ({ automatic: 0, confirm: 1, "read-only": 2 })[mode];

const validDelegationMode = (value: unknown): value is AgentDelegationMode => value === "automatic" || value === "confirm" || value === "read-only";

function delegationDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
}

function validDelegationSubject(value: unknown): value is AgentDelegationSubject {
  if (!isRecord(value) || !text(value.actor_id) || value.project_id !== null && !text(value.project_id) || !isRecord(value.executor)
    || !keys(value.executor, ["plugin_id", "install_id", "installation_generation", "role_id"])
    || !Object.values(value.executor).every(text)) return false;
  if (value.kind === "ongoing") return keys(value, ["kind", "actor_id", "project_id", "executor"]);
  return value.kind === "work" && keys(value, ["kind", "actor_id", "project_id", "executor", "work"])
    && isRecord(value.work) && keys(value.work, ["owner_id", "id"]) && Object.values(value.work).every(text);
}

function selection(value: unknown): value is AgentDelegationSelection {
  return isRecord(value) && keys(value, ["id", "revision", "mode", "scopes", "expires_at", "granted_by", "granted_at", "revoked_at", "supersedes"])
    && text(value.id) && integer(value.revision) && validDelegationMode(value.mode)
    && Array.isArray(value.scopes) && value.scopes.every(validDelegationScope)
    && (value.mode !== "automatic" || value.scopes.length > 0)
    && text(value.granted_by) && delegationDate(value.granted_at)
    && (value.expires_at === null || delegationDate(value.expires_at)) && (value.revoked_at === null || delegationDate(value.revoked_at))
    && (value.supersedes === null || text(value.supersedes) && value.supersedes !== value.id);
}

function sameDelegationSubject(left: AgentDelegationSubject, right: AgentDelegationSubject): boolean {
  if (left.kind !== right.kind || left.actor_id !== right.actor_id || left.project_id !== right.project_id
    || left.executor.plugin_id !== right.executor.plugin_id || left.executor.role_id !== right.executor.role_id) return false;
  if (left.kind === "work" && right.kind === "work") return left.work.owner_id === right.work.owner_id && left.work.id === right.work.id;
  return true;
}

function validState(stored: unknown, subject?: AgentDelegationSubject): stored is StoredDelegationState {
  if (!isRecord(stored)) return false;
  const { resumable, ...value } = stored;
  if (!keys(value, ["schema", "submission_id", "subject", "storage_version", "epoch", "lifecycle", "ended_at", "ended_reason", "selection_id", "selections"])
    || value.schema !== WORK_DELEGATION_SCHEMA_VERSION || !text(value.submission_id) || !validDelegationSubject(value.subject)
    || subject && !sameDelegationSubject(subject, value.subject) || !integer(value.storage_version) || !text(value.epoch)
    || value.lifecycle !== "open" && value.lifecycle !== "ending" && value.lifecycle !== "ended"
    || !Array.isArray(value.selections) || !value.selections.every(selection)) return false;
  const actor = value.subject.actor_id;
  if (
    new Set(value.selections.map(row => row.id)).size !== value.selections.length
    || value.selections.some(row => row.granted_by !== actor)
    || (value.selection_id === null ? value.selections.length !== 0 : !text(value.selection_id) || !value.selections.some(row => row.id === value.selection_id))
    || value.selections.some(row => row.id !== value.selection_id && row.revoked_at === null)
    || (value.lifecycle === "open" ? value.ended_at !== null || value.ended_reason !== null : !delegationDate(value.ended_at) || !text(value.ended_reason))
    || value.lifecycle !== "open" && value.selections.some(row => row.revoked_at === null)
    || value.subject.kind === "ongoing" && value.lifecycle !== "open") return false;
  if (!Object.hasOwn(stored, "resumable")) return true;
  if (!isRecord(resumable) || !keys(resumable, ["mode"]) || value.lifecycle === "open" || value.ended_reason !== "stopped") return false;
  const held = value.selections.find(row => row.id === value.selection_id), { mode } = resumable;
  return mode === null || validDelegationMode(mode) && held !== undefined && (mode !== "automatic" || held.scopes.length > 0);
}

/** Missing is different from corrupt: never turn a damaged permission record into an unset work. */
export function readDelegationState(value: unknown, subject?: AgentDelegationSubject): StoredDelegationState {
  if (!validState(value, subject)) throw agentErrors.delegation_unreadable("Stored delegation is unreadable", { key: "workbench.agent-host.error.grant-unreadable" });
  return structuredClone(value);
}

export function currentDelegation(state: AgentDelegationState | undefined): AgentDelegationSelection | undefined {
  return state?.selections.find(row => row.id === state.selection_id);
}

function delegationSnapshot(state: StoredDelegationState): AgentDelegationState {
  const { schema: _schema, submission_id: _submission, resumable: _resumable, ...snapshot } = state;
  return structuredClone(snapshot);
}

export interface WorkDelegationPermission {
  readonly subject: AgentDelegationSubject;
  /** The actual work epoch captured with this permission, including when the selected grant is ongoing. */
  readonly work_epoch: string;
  readonly mode: AgentDelegationMode | "original";
  /** Only automatic has a reusable source. Confirm/read-only never borrow an old scope. */
  readonly automatic: { readonly state: AgentDelegationState; readonly selection: AgentDelegationSelection } | null;
  /** Original work AND ongoing limits, including unset choices. The owner alone maintains this synchronous fence. */
  assertCurrent(): void;
}

function ongoingDelegationSubject(subject: AgentDelegationSubject): AgentDelegationSubject {
  return { kind: "ongoing", actor_id: subject.actor_id, project_id: subject.project_id, executor: structuredClone(subject.executor) };
}

/** A revoked choice remains a choice. It must never restore an older policy or ongoing permission. Grants are permanent by default (Decision 70). */
function mode(selection: AgentDelegationSelection | undefined): AgentDelegationMode | undefined {
  if (!selection) return undefined;
  if (selection.mode !== "automatic") return selection.mode;
  return selection.revoked_at !== null || !selection.scopes.length ? "confirm" : "automatic";
}

function workDelegationPermission(work: AgentDelegationState, ongoing: AgentDelegationState | undefined): Omit<WorkDelegationPermission, "assertCurrent" | "work_epoch" | "subject"> {
  const current = currentDelegation(work), persistent = currentDelegation(ongoing);
  const currentMode = mode(current), ongoingMode = mode(persistent);
  const strongest = [currentMode, ongoingMode].filter((value): value is AgentDelegationMode => value !== undefined)
    .sort((left, right) => delegationModeRank(right) - delegationModeRank(left))[0];
  if (!strongest) return { mode: "original", automatic: null };
  if (strongest !== "automatic") return { mode: strongest, automatic: null };
  const state = current ? work : ongoing!, selection = current ?? persistent!;
  return { mode: "automatic", automatic: { state, selection } };
}

/** Captures only the original affected Runs. Retrying never discovers or cancels their replacements. */
interface WorkDelegationCancellation { settle(): Promise<void> }

function createDelegationCancellations() {
  const pendingMap = new Map<string, Set<WorkDelegationCancellation>>();
  const tasks = new Map<string, Promise<void>>();
  return {
    add(key: string, receipt: WorkDelegationCancellation): void {
      const pending = pendingMap.get(key) ?? new Set(); pending.add(receipt); pendingMap.set(key, pending);
    },
    pending(key: string): boolean { return Boolean(pendingMap.get(key)?.size); },
    settle(key: string): Promise<void> {
      const running = tasks.get(key); if (running) return running;
      const run = async () => {
        const pending = pendingMap.get(key);
        while (pending?.size) {
          const batch = [...pending], results = await Promise.allSettled(batch.map(async receipt => receipt.settle()));
          results.forEach((result, index) => { if (result.status === "fulfilled") pending.delete(batch[index]!); });
          if (results.some(result => result.status === "rejected")) throw agentErrors.delegation_cancellation_pending("Delegation revoked but run cancellation is unconfirmed", { key: "workbench.agent-host.error.stop-unconfirmed" });
        }
        pendingMap.delete(key);
      };
      const task = run(); tasks.set(key, task);
      void task.finally(() => { if (tasks.get(key) === task) tasks.delete(key); }).catch(() => undefined);
      return task;
    },
    async close(): Promise<void> { await Promise.allSettled([...tasks.values()]); pendingMap.clear(); tasks.clear(); },
  };
}

/** Trusted adapter facts, not an action's business input. The original review control already validated the schema. */
interface WorkActionProposal {
  readonly work_epoch: string;
  readonly view: ActionView;
  readonly input: unknown;
  /** Includes explicit human-review policy and the person's current confirm-always setting. */
  readonly confirmation_required: boolean;
  /** Only nonempty targets need owners. Each fence retains that exact registration and installation generation. */
  readonly target_owners: Readonly<Record<string, { readonly identity: AgentDelegationTargetOwner; assertCurrent(): void }>>;
}

type ActionDecision =
  | { readonly state: "read" | "original" }
  | { readonly state: "confirm"; readonly reason: "required" | "mode" | "identity" | "scope" | Extract<ActionDelegationExtraction, { state: "confirmation-required" }>["reason"] }
  | { readonly state: "delegation"; readonly subject: AgentDelegationSubject; readonly source: Extract<ReviewDecisionSource, { kind: "delegation" }> };

function exactJson(input: unknown): string {
  try {
    const text = canonicalJsonText(input);
    if (text !== undefined && isDeepStrictEqual(JSON.parse(text), input)) return text;
  } catch { /* Unsupported or cyclic values cannot become a smaller, more permissive JSON proposal. */ }
  throw agentErrors.delegation_invalid("Delegation arguments must round-trip as JSON", { key: "common.error.invalid" });
}

/** Freeze before the first await. Display labels never resolve an owner or grant a scope. */
function prepareActionDelegation(proposal: WorkActionProposal, control: ReviewDecisionControl) {
  const inputJson = exactJson(proposal.input), input = JSON.parse(inputJson) as unknown;
  const { work_epoch: workEpoch, confirmation_required: required } = proposal;
  if (!workEpoch || typeof required !== "boolean") throw agentErrors.delegation_invalid("Action decision lacks a work epoch or confirmation policy", { key: "common.error.invalid" });
  const view = structuredClone(proposal.view), extracted = extractActionDelegation(view.action, input);
  const ownerEntries: Array<[string, AgentDelegationTargetOwner | null]> = [], fences: Array<() => void> = [];
  if (extracted.state === "resolved" && view.action.delegation && view.action.delegation !== "confirmation-only") {
    for (const key of new Set(extracted.operations.flatMap(operation => Object.keys(operation.targets)))) {
      const declaration = view.action.delegation.targets.find(target => target.key === key)!;
      const id = extracted.operations.find(operation => Object.hasOwn(operation.targets, key))!.targets[key];
      if (id === "") { ownerEntries.push([key, null]); continue; }
      const target = Object.hasOwn(proposal.target_owners, key) ? proposal.target_owners[key] : undefined;
      if (!target || target.identity.kind !== declaration.kind || typeof target.assertCurrent !== "function") continue;
      ownerEntries.push([key, structuredClone(target.identity)]); fences.push(target.assertCurrent.bind(target));
    }
  }
  const originalCheck = control.assertCurrent.bind(control), before = control.beforeEffect.bind(control);
  const assertCurrent = () => { requireSynchronous(originalCheck()); };
  const beforeEffect = async () => { assertCurrent(); await before(); assertCurrent(); };
  const reference = actionReferenceOf(view);
  const owners = Object.fromEntries(ownerEntries);
  const inputVersion = reviewProposalVersion(input);
  return { beforeEffect, decide(permission: WorkDelegationPermission) {
    let matchedObject = false;
    const current = () => {
      assertCurrent(); requireSynchronous(permission.assertCurrent());
      if (permission.work_epoch !== workEpoch) throw agentErrors.delegation_changed("Run and delegation have different work epochs", { key: "workbench.agent-host.error.work-changed" });
      if (matchedObject) for (const check of fences) requireSynchronous(check());
    };
    current();
    let decision: ActionDecision;
    const isRead = view.operation === "query" && view.action.effect === "read";
    if (!isRead && permission.mode === "read-only") throw agentErrors.review_not_permitted("Read-only work cannot approve or execute a change", { key: "workbench.agent-host.error.work-read-only" });
    else if (required) decision = { state: "confirm", reason: "required" };
    else if (isRead) decision = { state: "read" };
    else if (permission.mode === "original") decision = { state: "original" };
    else if (permission.mode === "confirm") decision = { state: "confirm", reason: "mode" };
    else if (view.provider.kind === "mcp") decision = { state: "confirm", reason: "identity" };
    else {
      const automatic = permission.automatic;
      const matched = automatic?.selection.scopes.some(scope => {
        if (extracted.state === "resolved") return scope.kind === "action-objects"
          && actionDelegationMatches(scope, { kind: "action-objects", action: reference, operations: extracted.operations, target_owners: owners });
        return extracted.reason === "undeclared" && exactDelegationScopeMatches(scope, { kind: "action-exact", action: reference, input_json: inputJson });
      });
      matchedObject = Boolean(matched && extracted.state === "resolved");
      decision = matched && automatic ? { state: "delegation", subject: structuredClone(automatic.state.subject), source: { kind: "delegation", delegation: {
        id: automatic.selection.id, revision: automatic.selection.revision, work_epoch: workEpoch, grantor_id: automatic.selection.granted_by,
      } } } : { state: "confirm", reason: extracted.state === "resolved" || extracted.reason === "undeclared" ? "scope" : extracted.reason };
    }
    current();
    return { decision, input_version: inputVersion, assertCurrent: current, beforeEffect: async () => { current(); await beforeEffect(); current(); } };
  } };
}

export interface WorkDelegationStorage {
  read(id: string): Promise<unknown | undefined>;
  compareAndSet(id: string, expectedVersion: number, value: unknown, control: ReviewDecisionControl): Promise<void>;
  list(): Promise<readonly string[]>;
}

interface WorkDelegationGrant {
  readonly expected_version: number;
  readonly mode: AgentDelegationMode;
  readonly scopes: readonly AgentDelegationScope[];
  readonly expires_at: string | null;
}

interface WorkDelegationChange {
  readonly expected_version?: number;
  readonly id: string;
  readonly revision?: number;
}

interface WorkDelegationInvalidation {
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

const delegationPermissionCaller = (subject: Pick<AgentDelegationSubject, "project_id" | "executor">): PermissionCaller => ({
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
  readonly #cancellations = createDelegationCancellations();
  readonly #lists = new Set<Promise<readonly AgentDelegationState[]>>();
  readonly #unwatchPermissions: () => void;
  #closed = false;
  constructor(readonly storage: WorkDelegationStorage, readonly now: () => number = Date.now, readonly permissions: UnifiedPermissionService) {
    if (!permissions) throw new Error("WorkDelegationStore requires UnifiedPermissionService");
    this.#unwatchPermissions = permissions.onRevoked(event => {
        if (this.#closed || isAskedEachUse(event.capability)) return;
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
  /** Whether the person stopped this work and nothing has ended it since: they may go on with it. */
  async mayResume(subject: AgentDelegationSubject): Promise<boolean> {
    const state = await this.read(subject);
    return state?.lifecycle === "ended" && this.#states.get(workDelegationKey(subject))?.resumable !== undefined;
  }
  /**
   * The person goes on with a work they stopped, by their own act in it (S-stopped-work-reopen): open again as it stood right before that stop, nothing added,
   * for rounds that start from here. The caller has proof of the act. One that ended any other way, or whose stop is not settled, stays closed:
   * only permissions the person chooses anew open it (`reopen`).
   */
  resumeStopped(subject: AgentDelegationSubject, control: ReviewDecisionControl): Promise<AgentDelegationState | undefined> {
    const fixed = structuredClone(subject), key = workDelegationKey(fixed), endAttempt = this.#endAttempts.get(key) ?? 0;
    return this.#mutating(key, async receipts => {
      const current = await this.#load(key, fixed, true);
      if (!current || current.lifecycle === "open") return current && delegationSnapshot(current);
      const settled = () => {
        if (fixed.kind !== "work" || current.lifecycle !== "ended" || !current.resumable || this.#cancellations.pending(key) || (this.#endAttempts.get(key) ?? 0) !== endAttempt)
          throw agentErrors.delegation_ended("Work did not end by a settled stop", { key: "workbench.agent-host.error.grant-inactive" });
      };
      settled();
      await control.beforeEffect(); assertControl(control);
      receipts.push(...this.#invalidate(key, fixed, current, "selection"));
      const { resumable, ...kept } = current, stood = resumable?.mode ?? null;
      const saved = await this.#save(key, { ...kept, epoch: randomUUID(), lifecycle: "open", ended_at: null, ended_reason: null, selections: stood === null ? kept.selections
        : kept.selections.map(row => row.id === kept.selection_id ? { ...row, mode: stood, revision: row.revision + 1, revoked_at: null } : row) }, control, settled, receipts);
      this.#blocked.delete(key);
      return saved;
    });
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
      const { resumable: _resumable, ...before }: StoredDelegationState = current ?? newDelegationState(fixed);
      const next: StoredDelegationState = { ...before, ...(reopen ? { epoch: randomUUID() } : {}), lifecycle: "open", ended_at: null, ended_reason: null,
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
    // A stop leaves the person a way to go on. Whatever ends the work after it takes that way; the record still says that they stopped it.
    const deletion = endedReason === "deleted", closes = (state: StoredDelegationState) => endedReason !== "stopped" && state.resumable !== undefined;
    if (known?.lifecycle === "ended" && !closes(known) && (!deletion || known.ended_reason === "deleted")) return Promise.resolve(delegationSnapshot(known));
    this.#endAttempts.set(key, (this.#endAttempts.get(key) ?? 0) + 1);
    this.#blocked.add(key);
    const receipts = !known || known.lifecycle === "open" ? this.#invalidate(key, fixed, known, "ending") : [];
    return this.#mutating(key, async () => {
      await control.beforeEffect(); assertControl(control);
      const current = await this.#load(key, fixed, true);
      if ((current?.epoch ?? null) !== epoch && !(epoch === null && !known)) throw agentErrors.delegation_changed("Work authorization epoch changed", { key: "workbench.agent-host.error.work-changed" });
      if (current && current.lifecycle !== "open") {
        // A deletion receipt can arrive after Stop, but the removed work can never get another lifetime.
        const { resumable: _resumable, ...tombstone } = current;
        if (deletion && current.ended_reason !== "deleted") return this.#save(key, { ...tombstone, lifecycle: "ending", ended_reason: endedReason }, control);
        return closes(current) ? this.#save(key, tombstone, control) : delegationSnapshot(current);
      }
      const held = endedReason === "stopped" ? currentDelegation(current) : undefined;
      const at = new Date(this.now()).toISOString(), next = { ...(current ?? newDelegationState(fixed)), lifecycle: "ending" as const, ended_at: at, ended_reason: endedReason,
        ...(endedReason === "stopped" ? { resumable: { mode: held && held.revoked_at === null ? held.mode : null } } : {}),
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
