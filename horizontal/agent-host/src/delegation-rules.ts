import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { actionReferenceOf, canonicalJsonText, isRecord, extractActionDelegation } from "@molis-ai/molis-work-plugin-sdk";
import { type ActionDelegationEffect, requireSynchronous, type ActionView, type ActionDelegationExtraction } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionDelegationScope, AgentDelegationScope, AgentDelegationOperationScope, AgentDelegationTargetOwner, AgentExactDelegationScope, AgentDelegationMode, AgentDelegationSelection, AgentDelegationState, AgentDelegationSubject, ReviewDecisionSource } from "@molis-ai/molis-work-contracts/services/agent-host";
import { permissionScopeKey, subjectKeyOf, type PermissionCaller, type PermissionRevokedEvent, type PermissionScope, type PermissionSubject } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { agentErrors } from "./errors.js";
import { reviewProposalVersion, type ReviewDecisionControl } from "./review-decisions.js";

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

export function validDelegationScope(value: unknown): value is AgentDelegationScope {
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

export const delegationModeRank = (mode: AgentDelegationMode): number => ({ automatic: 0, confirm: 1, "read-only": 2 })[mode];

export const validDelegationMode = (value: unknown): value is AgentDelegationMode => value === "automatic" || value === "confirm" || value === "read-only";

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

export function sameDelegationSubject(left: AgentDelegationSubject, right: AgentDelegationSubject): boolean {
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

export function delegationSnapshot(state: StoredDelegationState): AgentDelegationState {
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

export function ongoingDelegationSubject(subject: AgentDelegationSubject): AgentDelegationSubject {
  return { kind: "ongoing", actor_id: subject.actor_id, project_id: subject.project_id, executor: structuredClone(subject.executor) };
}

/** A revoked choice remains a choice. It must never restore an older policy or ongoing permission. Grants are permanent by default (Decision 70). */
function mode(selection: AgentDelegationSelection | undefined): AgentDelegationMode | undefined {
  if (!selection) return undefined;
  if (selection.mode !== "automatic") return selection.mode;
  return selection.revoked_at !== null || !selection.scopes.length ? "confirm" : "automatic";
}

export function workDelegationPermission(work: AgentDelegationState, ongoing: AgentDelegationState | undefined): Omit<WorkDelegationPermission, "assertCurrent" | "work_epoch" | "subject"> {
  const current = currentDelegation(work), persistent = currentDelegation(ongoing);
  const currentMode = mode(current), ongoingMode = mode(persistent);
  const strongest = [currentMode, ongoingMode].filter((value): value is AgentDelegationMode => value !== undefined)
    .sort((left, right) => delegationModeRank(right) - delegationModeRank(left))[0];
  if (!strongest) return { mode: "original", automatic: null };
  if (strongest !== "automatic") return { mode: strongest, automatic: null };
  const state = current ? work : ongoing!, selected = current ?? persistent!;
  return { mode: "automatic", automatic: { state, selection: selected } };
}

/** Captures only the original affected Runs. Retrying never discovers or cancels their replacements. */
export interface WorkDelegationCancellation { settle(): Promise<void> }

export function createDelegationCancellations() {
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
export interface WorkActionProposal {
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
    const encoded = canonicalJsonText(input);
    if (encoded !== undefined && isDeepStrictEqual(JSON.parse(encoded), input)) return encoded;
  } catch { /* Unsupported or cyclic values cannot become a smaller, more permissive JSON proposal. */ }
  throw agentErrors.delegation_invalid("Delegation arguments must round-trip as JSON", { key: "common.error.invalid" });
}

/** Freeze before the first await. Display labels never resolve an owner or grant a scope. */
export function prepareActionDelegation(proposal: WorkActionProposal, control: ReviewDecisionControl) {
  const inputJson = exactJson(proposal.input), input = JSON.parse(inputJson) as unknown;
  const { work_epoch: workEpoch, confirmation_required: required } = proposal;
  if (!workEpoch || typeof required !== "boolean") throw agentErrors.delegation_invalid("Action decision lacks a work epoch or confirmation policy", { key: "common.error.invalid" });
  const view = structuredClone(proposal.view), extracted = extractActionDelegation(view.action, input);
  const ownerEntries: Array<[string, AgentDelegationTargetOwner | null]> = [], fences: Array<() => void> = [];
  if (extracted.state === "resolved" && view.action.delegation && view.action.delegation !== "confirmation-only") {
    for (const key of new Set(extracted.operations.flatMap(op => Object.keys(op.targets)))) {
      const declaration = view.action.delegation.targets.find(target => target.key === key)!;
      const id = extracted.operations.find(op => Object.hasOwn(op.targets, key))!.targets[key];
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

export const selectionKey = (key: string, row: Pick<AgentDelegationSelection, "id" | "revision">) => `${key}:${row.id}:${row.revision}`;

export const assertControl = (control: ReviewDecisionControl) => requireSynchronous(control.assertCurrent(), "Final delegation check must be synchronous");

export function assertStorageVersion(state: StoredDelegationState | undefined, expected: number): void {
  if (!Number.isSafeInteger(expected) || expected < 0 || (state?.storage_version ?? 0) !== expected) throw agentErrors.delegation_changed("Delegation version changed", { key: "workbench.agent-host.error.grant-changed" });
}

export function selectionForShrink(state: StoredDelegationState | undefined, token: WorkDelegationChange): AgentDelegationSelection {
  const row = currentDelegation(state);
  if (!row || row.id !== token.id) throw agentErrors.delegation_changed("Delegation version changed", { key: "workbench.agent-host.error.grant-changed" });
  return row;
}

export function newDelegationState(subject: AgentDelegationSubject): StoredDelegationState {
  return { schema: WORK_DELEGATION_SCHEMA_VERSION, submission_id: randomUUID(), subject, storage_version: 0, epoch: randomUUID(), lifecycle: "open", ended_at: null, ended_reason: null, selection_id: null, selections: [] };
}

export function buildGrantNextState(
  current: StoredDelegationState | undefined,
  fixed: AgentDelegationSubject,
  grant: WorkDelegationGrant,
  reopen: boolean,
  nowMs: number,
): StoredDelegationState {
  const at = new Date(nowMs).toISOString(), previous = currentDelegation(current);
  // Permanent by default (Decision 70): never persist or enforce artificial expiry timers.
  const row: AgentDelegationSelection = { id: randomUUID(), revision: 1, mode: grant.mode === "automatic" && !grant.scopes.length ? "confirm" : grant.mode,
    scopes: grant.scopes, expires_at: null, granted_by: fixed.actor_id, granted_at: at, revoked_at: null, supersedes: previous?.id ?? null };
  const { resumable: _resumable, ...before }: StoredDelegationState = current ?? newDelegationState(fixed);
  return { ...before, ...(reopen ? { epoch: randomUUID() } : {}), lifecycle: "open", ended_at: null, ended_reason: null,
    selection_id: row.id, selections: [...(current?.selections ?? []).map(old => old.revoked_at ? old : { ...old, revoked_at: at }), row] };
}

export function buildResumeStoppedNextState(current: StoredDelegationState): StoredDelegationState {
  const { resumable, ...kept } = current, stood = resumable?.mode ?? null;
  return { ...kept, epoch: randomUUID(), lifecycle: "open", ended_at: null, ended_reason: null, selections: stood === null ? kept.selections
    : kept.selections.map(row => row.id === kept.selection_id ? { ...row, mode: stood, revision: row.revision + 1, revoked_at: null } : row) };
}

export function buildNarrowedSelection(row: AgentDelegationSelection, change: { scopes: readonly AgentDelegationScope[]; expires_at: string | null; mode: AgentDelegationMode }): AgentDelegationSelection {
  if (!validDelegationMode(change.mode) || delegationModeRank(change.mode) < delegationModeRank(row.mode)
    || !Array.isArray(change.scopes) || !delegationScopesNarrow(row.scopes, change.scopes)) {
    throw agentErrors.delegation_invalid("New delegation would widen the existing grant", { key: "workbench.agent-host.error.grant-narrow-only" });
  }
  return { ...row, scopes: change.scopes, expires_at: null, mode: change.mode === "automatic" && !change.scopes.length ? "confirm" : change.mode };
}

export function buildRevokedSelection(row: AgentDelegationSelection, nowMs: number): AgentDelegationSelection {
  return { ...row, mode: row.mode === "read-only" ? "read-only" : "confirm", scopes: [], revoked_at: new Date(nowMs).toISOString() };
}

export function buildEndingNextState(current: StoredDelegationState | undefined, fixed: AgentDelegationSubject, endedReason: string, nowMs: number): StoredDelegationState {
  const held = endedReason === "stopped" ? currentDelegation(current) : undefined;
  const at = new Date(nowMs).toISOString();
  return { ...(current ?? newDelegationState(fixed)), lifecycle: "ending" as const, ended_at: at, ended_reason: endedReason,
    ...(endedReason === "stopped" ? { resumable: { mode: held && held.revoked_at === null ? held.mode : null } } : {}),
    selections: (current?.selections ?? []).map(row => ({ ...row, mode: row.mode === "read-only" ? "read-only" as const : "confirm" as const, revoked_at: row.revoked_at ?? at })) };
}

export function matchingRevokedDelegationKeys(event: PermissionRevokedEvent, states: ReadonlyMap<string, StoredDelegationState | undefined>): Set<string> {
  const matchedKeys = new Set<string>();
  if (event.capability.startsWith(DELEGATION_CAPABILITY_PREFIX)) {
    matchedKeys.add(event.capability.slice(DELEGATION_CAPABILITY_PREFIX.length));
  } else {
    for (const [key, state] of states) {
      if (!state) continue;
      const scopeKey = permissionScopeKey(delegationScopeOf(state.subject));
      const subjectKey = subjectKeyOf(delegationPermissionSubject(state.subject));
      if (subjectKey === event.subjectKey && (event.scopeKey === "home" || event.scopeKey === scopeKey)) matchedKeys.add(key);
    }
  }
  return matchedKeys;
}

export function matchingSessionWorkStates(
  states: readonly AgentDelegationState[],
  owner: { project_id: string; plugin_id: string; install_id: string; actor_id: string },
  sessionId: string,
): AgentDelegationState[] {
  return states.filter(({ subject, lifecycle }) => lifecycle !== "ended" && subject.kind === "work"
    && subject.project_id === owner.project_id && subject.actor_id === owner.actor_id && subject.work.id === sessionId
    && subject.work.owner_id === owner.plugin_id && subject.executor.plugin_id === owner.plugin_id && subject.executor.install_id === owner.install_id);
}
