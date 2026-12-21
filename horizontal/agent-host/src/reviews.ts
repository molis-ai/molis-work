import { agentErrors } from "./errors.js";
import { isDeepStrictEqual } from "node:util";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { compareCodeUnits, reviewTextChange } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_ERROR_TEXT_KEYS, ActionError, LOCAL_PERSON_ACTOR_ID, isPlatformTextKey, platformErrorKind, requireSynchronous, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  capability, permissionScopeKey, subjectKeyOf,
  type PermissionCaller, type PermissionCheckRequest, type PermissionScope, type PermissionSubject, type UnifiedPermissionService,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type {

  AgentReviewDecisionInput,
  AgentDelegationActionChoice,
  AgentReviewDecisions,
  AgentReviewQueueApi,
  AgentReviewBatchInput,
  AgentReviewBatchResult,
  AgentReviewReceipt,
  AgentReviewRequest,
  AgentReviewRow,
  AgentReviewStatus,
  AgentSessionOwner,
  AgentPluginOperation,
  AgentReviewObservation,
  AgentReviewRecoveryInput,
  AgentReviewRecoveryView,
  ReviewDecisionSource,
  ReviewDecisionRecord,
  ReviewNotice,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ReviewDecisionControl, ReviewDecisionEntry, ReviewDecisionSave, ReviewDecisionStore, StoredReviewDecision } from "./review-decisions.js";
import type { ExactPermission } from "./adapters/prologue-exact-permission.js";
import { reviewKindPermission, type ReviewPermission } from "./review-permissions.js";

/** The owner commits first, then uses the same caller control for its recovery projection and SDK answer. */
export interface ReviewDecisionCommit {
  (assertOwnerCurrent?: () => void): Promise<AgentReviewReceipt>;
  readonly source: ReviewDecisionSource;
  assertCurrent(): void;
  effect<T>(write: () => Promise<T>, assertOwnerCurrent?: () => void): Promise<T>;
}
/**
 * What an execution owner hands over with its decision handler: whether its wait is still answerable, the checks it runs right before a
 * decision is saved and acted on, and the permission target it derived from the original proposal (105-1a), never from the card.
 */
export interface DecisionOwner {
  available?: () => Promise<() => boolean>;
  assertApprovalCurrent?: () => void;
  beforeApprovalEffect?: () => void | Promise<void>;
  delegationChoice?: () => AgentDelegationActionChoice | undefined;
  exactPermission?: () => ExactPermission | undefined;
  permission?: ReviewPermission;
}
interface DecisionBoundary {
  /** Host-only rejection for a conversation transfer. Retain the reason on the receipt without steering the old run. */
  readonly withdrawForHandoff?: true;
  readonly submissionId?: string;
  beforeEffect?(): Promise<void>;
  /** A source can check that it still offers the pending decision when it is about to be saved. */
  beforeSave?(): Promise<void>;
  assertCurrent?(request: AgentReviewRequest): void;
}

function returnedChoice(review_id: string, error: unknown): AgentReviewBatchResult {
  const code = error instanceof ActionError ? error.code : "actions.execution_failed";
  const decision = error instanceof ActionError ? error.details?.review_decision as AgentReviewDecisions["approve"] | undefined : undefined;
  if (decision?.available === false) return { review_id, code, reason: decision.reason };
  const key = error instanceof ActionError && error.text_key ? error.text_key : "common.error.unavailable";
  const args = error instanceof ActionError && error.text_args ? textArgs(error.text_args) : undefined;
  return { review_id, code, reason: { owner: "workbench", key, ...(args && { args }) } };
}

/**
 * The installation that started a plugin's person-reviewed Host operation (PG-009). It must declare and hold `review:<kind>`
 * when the operation is asked for, again when a person approves it and again right before it runs: one revoked, disabled,
 * stopped or replaced since no longer does, and the operation is refused, never run.
 */
export interface ReviewAuthority {
  readonly plugin_id: string;
  readonly install_id: string;
  /** The declared kind this authority was built for, from the installation's own Manifest (`reviews.kinds`). */
  readonly kind: string;
  /** The original activation ends or loses a grant. A later activation receives a different signal. */
  readonly signal?: AbortSignal;
  holds(): boolean;
}

/**
 * `origin` is the authority of the installation that asked for a plugin operation, as recorded in this process; absent for
 * anything else, including a review restored from history. Its `holds()` says whether that very activation still runs.
 */
export type ReviewSettlementListener = (request: AgentReviewRequest, receipt: AgentReviewReceipt, origin?: ReviewAuthority) => void;

const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value));
const filled = (value: unknown): value is string => typeof value === "string" && value.length > 0;
/** A declared kind's name, as the Manifest reader takes it: lowercase words joined by hyphens. */
const DECLARED_KIND = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const ownedText = (value: unknown) => record(value) && (filled(value.owner) && filled(value.key) || typeof value.literal === "string");
const fileMode = (value: unknown) => value === null || value === "100644" || value === "100755";

/**
 * A plugin's declared operation (`services.reviews`, batch 109-2): one of the asking plugin's declared kinds, the folder the platform resolved
 * for it, and a document in one of the two platform shapes with the kind's title. The platform reads no kind by name; it reads only this shape.
 */
export function isPluginOperationReview(request: { run: unknown; operation?: unknown; kind: unknown; document: unknown }): boolean {
  const { operation, document } = request;
  if (request.run !== null || !record(operation) || !record(document) || request.kind !== document.kind) return false;
  if (!filled(operation.operation_id) || !filled(operation.workspace_id) || typeof operation.kind !== "string" || !DECLARED_KIND.test(operation.kind) || operation.kind === "checkpoint-rewind"
    || operation.session_id !== undefined || typeof operation.writes_workspace !== "boolean" || !filled(operation.directory) || !ownedText(operation.plugin_text)
    || operation.quiet_directories !== undefined && !(Array.isArray(operation.quiet_directories) && operation.quiet_directories.every(filled))
    || operation.reconcile_action !== undefined && !(record(operation.reconcile_action) && filled(operation.reconcile_action.capability_id))
    || operation.source_run !== undefined && !(record(operation.source_run) && filled(operation.source_run.session_id) && filled(operation.source_run.run_id)
      && (operation.source_run.subagent_id === undefined || filled(operation.source_run.subagent_id)))) return false;
  if (!ownedText(document.title_text) || !ownedText(document.action_text) || document.boundary_text !== undefined && !ownedText(document.boundary_text)) return false;
  const fields = (value: unknown) => Array.isArray(value) && value.every(field => record(field) && ownedText(field.label_text)
    && (typeof field.value === "string" ? field.value_text === undefined : field.value === undefined && ownedText(field.value_text)));
  if (document.kind === "operation") return fields(document.fields);
  if (document.kind !== "file-changes") return false;
  return (document.fields === undefined || fields(document.fields))
    && [document.before_label_text, document.after_label_text].every(text => text === undefined || ownedText(text))
    && Array.isArray(document.files) && document.files.length > 0 && document.files.every(file => record(file) && filled(file.path)
      && (file.before_text === null ? file.before_mode === null : typeof file.before_text === "string" && fileMode(file.before_mode) && file.before_mode !== null)
      && (file.after_text === null ? file.after_mode === null : typeof file.after_text === "string" && fileMode(file.after_mode) && file.after_mode !== null));
}

/** The plugin operation a review is, or null for a round's review or a checkpoint rewind. */
export function pluginOperationOf(request: Pick<AgentReviewRequest, "operation">): AgentPluginOperation | null {
  const operation = request.operation;
  return operation && operation.kind !== "checkpoint-rewind" && operation.session_id === undefined && filled(operation.workspace_id) ? operation as AgentPluginOperation : null;
}

const pluginOperation = (request: AgentReviewRequest): string | null => pluginOperationOf(request)?.kind ?? null;

/**
 * S-50: the asking installation must still declare and hold `review:<kind>` for this very kind: refused with `agent.review_not_permitted`
 * when it is asked, before it is published, when a person approves and before it runs.
 */
export function assertPluginReviewHeld(authority: ReviewAuthority, kind: string): void {
  if (authority.kind !== kind || !authority.holds()) {
    throw agentErrors.review_not_permitted(`Plugin ${authority.plugin_id} does not hold review:${kind}`, { key: "workbench.agent-review.error.permission-missing" });
  }
}

/** A review belongs to a real round, or to one named Host operation whose document is of that operation's kind. */
function assertOwned(request: AgentReviewRequest): void {
  const operation = request.operation;
  const manual = operation?.operation_id && (operation.kind === "checkpoint-rewind" && operation.session_id && request.kind === "rewind"
    || isPluginOperationReview(request));
  if ((request.run === null) !== Boolean(operation) || operation && !manual) {
    throw agentErrors.review_unknown("Review requires a run or an explicit host operation", { key: "common.error.invalid" });
  }
}

type PolicySource = Extract<ReviewDecisionSource, { kind: "policy" }>;
type RunHold = {
  readonly grantId?: string;
  readonly scopeKey: string;
  readonly subjectKey: string;
  readonly subjectKeys: readonly string[];
  readonly capability: string;
  stopped: boolean;
  readonly stops: Map<string, { stop(): Promise<void>; claims: Set<string> }>;
};

/** Space-scoped UPS subject key (`space:<partitionId>`, matching `horizontal/permissions` and the permission contract). */
const spaceSubjectKey = (partitionId: string): string => `space:${partitionId}`;

/**
 * The UPS revocation target a standing policy hold actually depends on: folder writes and workspace-auto tiers are stored
 * under `space:<partitionId>` (with `trust:workspace-auto` for the tier), while command rules and desktop-app grants belong
 * to the check's own subject. Keying `#runHolds` by the full target prevents default `dir:write:<folder>` holds in different
 * partitions from colliding.
 */
function policyHoldTarget(source: PolicySource, check: PermissionCheckRequest): { readonly key: string; readonly grantId?: string; readonly scopeKey: string; readonly subjectKey: string; readonly subjectKeys: readonly string[]; readonly capability: string } {
  const scopeKey = permissionScopeKey(check.scope);
  if (source.owner === "agent.folder-write" && check.scope.kind === "partition") {
    const spaceKey = spaceSubjectKey(check.scope.partitionId);
    const subjectKey = subjectKeyOf(check.subject);
    const subjectKeys = spaceKey === subjectKey ? [spaceKey] : [spaceKey, subjectKey];
    const grantId = source.id === check.capability ? undefined : source.id;
    return { key: `${scopeKey}\u0000${spaceKey}\u0000${subjectKey}\u0000${check.capability}\u0000${source.id}`, grantId, scopeKey, subjectKey: spaceKey, subjectKeys, capability: check.capability };
  }
  if (source.owner === "agent.workspace-tier" && check.scope.kind === "partition") {
    const subjectKey = spaceSubjectKey(check.scope.partitionId);
    return { key: `${scopeKey}\u0000${subjectKey}\u0000${capability.workspaceAuto}\u0000${source.id}`, grantId: source.id, scopeKey, subjectKey, subjectKeys: [subjectKey], capability: capability.workspaceAuto };
  }
  const subjectKey = subjectKeyOf(check.subject);
  return { key: `${scopeKey}\u0000${subjectKey}\u0000${check.capability}\u0000${source.id}`, grantId: source.id, scopeKey, subjectKey, subjectKeys: [subjectKey], capability: check.capability };
}

const personPermissionCaller = (_actorId: string, projectId: string | null, callId: string): PermissionCaller => ({
  principal: { kind: "human", entry: "workbench" },
  project_id: projectId,
  call_id: callId,
});

const personListCaller = (projectId: string | null): ActionCallContext => ({
  actor_id: LOCAL_PERSON_ACTOR_ID,
  project_id: projectId,
  audience: "user",
  principal: { kind: "human", entry: "workbench" },
  permissions: [],
});

const subjectCheckCaller = (request: AgentReviewRequest): PermissionCaller => ({
  principal: request.plugin_id === ASSISTANT_PLUGIN_ID ? { kind: "assistant" } : { kind: "plugin", plugin_uuid: request.plugin_id },
  project_id: request.project_id,
  call_id: request.review_id,
});

// What the queue is told why a review stands where it does; only a person's own note on their decision is text as they wrote it.
export interface QueueNotice {
  readonly code: string;
  readonly text_key: string;
  readonly text_args?: ActionError["text_args"];
  /** A refusal kept as the notice itself carries its kind, and for a plugin's key the words it read as where it arrived (`SavedRefusal`). */
  readonly kind?: ActionError["kind"];
  readonly words?: string;
  /** A confirmed non-execution can include the original refusal, also read in the current language. */
  readonly reason?: Pick<ActionError, "code" | "kind" | "text_key" | "text_args"> & { readonly words?: string };
}

/**
 * A notice's words, the same wherever and whenever the receipt is read: the platform's own key, read in the reader's language; a plugin's key
 * (readable only inside that plugin's live activation, never by its id) as the words it read where it arrived, else the shared sentence for its kind.
 */
function noticeText(notice: Pick<ActionError, "code" | "kind" | "text_key" | "text_args"> & { readonly words?: string }): OwnedTextRef {
  if (notice.text_key && isPlatformTextKey(notice.text_key)) return { owner: "workbench", key: notice.text_key, ...(notice.text_args ? { args: textArgs(notice.text_args) } : {}) };
  if (notice.words) return { literal: notice.words };
  return { owner: "workbench", key: ACTION_ERROR_TEXT_KEYS[notice.kind ?? platformErrorKind(notice.code) ?? "internal"] };
}
const failedEffect = { code: "actions.execution_failed", text_key: "workbench.agent-review.error.effect-failed" } as const;

/** A notice as the receipt keeps it from the moment it is told: its code and its words, never a sentence already read in one language. */
export function reviewNotice(notice: QueueNotice): ReviewNotice {
  return { code: notice.code, text: noticeText(notice), ...(notice.reason ? { reason: noticeText(notice.reason) } : {}) };
}

interface ReviewRow {
  request: AgentReviewRequest;
  receipt: AgentReviewReceipt;
  decision?: NonNullable<AgentReviewRow["decision"]>;
}
type HistoricalDecision = Pick<AgentReviewReceipt, "status" | "decided_by" | "decided_at" | "note">;
interface DecisionClaim {
  unknown: boolean;
  cancelled: boolean;
  responding: boolean;
  restoreMissing?: () => Promise<{ request: AgentReviewRequest; decision: HistoricalDecision | null }>;
  refreshing?: Promise<void>;
}

/** Asks the kind's reconcile action about the place an uncertain plugin operation was to change (`PluginReviewReconcileAnswer`). */
export type RecoveryObserver = (request: AgentReviewRequest) => Promise<AgentReviewObservation>;
interface RecoveryHandler {
  inspect(observe: () => Promise<AgentReviewObservation>): Promise<AgentReviewRecoveryView>;
  resolve(input: AgentReviewRecoveryInput, observe: () => Promise<AgentReviewObservation>, control: ReviewDecisionControl): Promise<AgentReviewRecoveryView>;
}

function deciderRow(row: ReviewRow | undefined, hasDecider: boolean): ReviewRow {
  if (!row) throw agentErrors.review_unknown("Review not found", { key: "workbench.agent-review.review-missing" });
  if (hasDecider) throw agentErrors.review_already_decided("Review already has an execution owner", { key: "common.error.invalid" });
  if (row.receipt.status !== "pending") throw agentErrors.review_already_decided("Review already decided", { key: "workbench.agent-review.cannot-decide" });
  return row;
}

/**
 * Host-owned approval queue.
 *
 * Only a recorded decision releases an effect: an adapter asks, the user
 * decides here, and the adapter may act only after `consumeApproval` hands it
 * the one-time authority. A rejected, cancelled or already-consumed review can
 * never be turned into permission by asking a second way.
 */
function projectDecisionReceipt(row: ReviewRow, record: ReviewDecisionRecord): void {
    row.decision = { reference: structuredClone(record.reference), decision_id: record.reference.id };
    row.receipt = {
      ...row.receipt,
      status: record.decision === "approve" ? "approved" : "rejected",
      decided_by: record.actor_id, decided_at: record.decided_at, note: record.note, source: structuredClone(record.source),
      ...(record.source.kind === "policy" && (record.source.owner === "agent.command-rule" || record.source.owner === "agent.mcp-tool")
        ? { standing_rule: { set_by: record.source.set_by, set_at: record.source.set_at } } : {}),
    };
    delete row.receipt.decision_save_error;
}

export class AgentReviewQueue implements AgentReviewQueueApi {
  #permissions: UnifiedPermissionService;
  #offRevoked?: () => void;
  readonly #runHolds = new Map<string, RunHold>();
  readonly #claims = new Map<string, DecisionClaim>();
  #decisionStore?: ReviewDecisionStore;
  readonly #rows = new Map<string, ReviewRow>();
  readonly #consumed = new Set<string>();
  readonly #settlements = new Set<ReviewSettlementListener>();
  readonly #listeners = new Set<(request: AgentReviewRequest) => void>();
  readonly #deciders = new Map<string, DecisionOwner & { respond: (input: AgentReviewDecisionInput, commit: ReviewDecisionCommit) => Promise<AgentReviewReceipt> }>();
  readonly #refreshers = new Set<(projectId: string) => Promise<void>>();
  readonly #recoverers = new Map<string, RecoveryHandler>();
  /** Only for a plugin's operation asked for in this process; a restored one has none, so it can never be approved. */
  readonly #authorities = new Map<string, ReviewAuthority>();
  readonly #stopWatching = new Map<string, () => void>();
  readonly #now: () => Date;
  #closed = false;

  constructor(options: { now?: () => Date; decisions?: ReviewDecisionStore; permissions: UnifiedPermissionService }) {
    if (!options?.permissions) throw agentErrors.review_not_permitted("Review queue requires the permission service", { key: "common.error.forbidden" });
    this.#now = options.now ?? (() => new Date());
    this.#decisionStore = options.decisions;
    this.#permissions = options.permissions;
    this.#subscribeRevocations();
  }

  /** The bound UnifiedPermissionService backing lasting grants, once grants, and C-09 revocations. */
  get permissions(): UnifiedPermissionService { return this.#permissions; }

  /** Bound by the one Home execution owner; a queue without durable storage cannot accept decisions. */
  bindDecisionStore(store: ReviewDecisionStore): void { this.#decisionStore = store; }

  /** Binds the Host's one UnifiedPermissionService so lasting command/desktop grants and C-09 revocations share one store. */
  bindPermissions(service: UnifiedPermissionService): void {
    if (this.#permissions === service) return;
    this.#offRevoked?.();
    this.#permissions = service;
    this.#subscribeRevocations();
  }

  #subscribeRevocations(): void {
    this.#offRevoked = this.#permissions.onRevoked(event => {
      for (const [holdKey, hold] of this.#runHolds) {
        const matched = (hold.grantId !== undefined && hold.grantId === event.grantId)
          || (hold.scopeKey === event.scopeKey && hold.subjectKeys.includes(event.subjectKey) && (hold.capability === event.capability || event.capability === "*"));
        if (!matched) continue;
        hold.stopped = true;
        for (const [runId, use] of [...hold.stops]) {
          hold.stops.delete(runId);
          void use.stop().catch(() => undefined);
        }
        this.#runHolds.delete(holdKey);
      }
    });
  }

  /** Records a permanent ordinary desktop-app allow in UnifiedPermissionService (Decision 70); refuses C-07 denied apps. */
  async rememberDesktopApp(request: AgentReviewRequest, app: { id: string; label: string }, actor: string, at: string): Promise<void> {
    if (!request.run) throw agentErrors.review_not_permitted("Desktop approval has no originating run", { key: "common.error.forbidden" });
    const scope: PermissionScope = { kind: "home" }, subject: PermissionSubject = { kind: "desktop_app", bundleId: app.id };
    const current = this.#permissions.check({ scope, subject, capability: capability.operateSurface, effect: "external_send", caller: subjectCheckCaller(request) });
    if (current.verdict === "deny") throw agentErrors.review_not_permitted("Blocked application cannot be allowed permanently", { key: "workbench.agent-review.error.app-blocked" });
    await this.#permissions.recordGrant(personPermissionCaller(actor, null, request.review_id), {
      scope, subjectKey: subjectKeyOf(subject), capability: capability.operateSurface,
      origin: "explicit_grant", source: "approval_card", subjectLabel: { literal: app.label },
      coverage: { kind: "desktop-app", label: app.label, set_by: actor, set_at: at },
    });
  }

  /** Checks UnifiedPermissionService for a permanent desktop-app allow; returns undefined unless explicitly allowed and not denied. */
  async matchDesktopApp(projectId: string, pluginId: string, bundleId: string): Promise<{ source: PolicySource; assertCurrent(): void } | undefined> {
    const scope: PermissionScope = { kind: "home" }, subject: PermissionSubject = { kind: "desktop_app", bundleId };
    const caller: PermissionCaller = {
      principal: pluginId === ASSISTANT_PLUGIN_ID ? { kind: "assistant" } : { kind: "plugin", plugin_uuid: pluginId },
      project_id: projectId,
    };
    const checkRequest: PermissionCheckRequest = { scope, subject, capability: capability.operateSurface, effect: "external_send", caller };
    const decision = this.#permissions.check(checkRequest);
    if (decision.verdict !== "allow" || decision.via !== "persistent_grant" || !decision.grantId) return undefined;
    const listed = await this.#permissions.listGrants(personListCaller(null), { scopeKey: permissionScopeKey(scope), subjectKey: subjectKeyOf(subject), capabilityPrefix: capability.operateSurface, effect: "allow" });
    const row = listed.items.find(item => item.grantId === decision.grantId && item.capability === capability.operateSurface);
    if (!row) return undefined;
    const still = this.#permissions.check(checkRequest);
    if (still.verdict !== "allow" || still.grantId !== row.grantId) return undefined;
    const setBy = typeof row.coverage?.set_by === "string" ? row.coverage.set_by : LOCAL_PERSON_ACTOR_ID;
    const setAt = typeof row.coverage?.set_at === "string" ? row.coverage.set_at : row.createdAt;
    const source: PolicySource = { kind: "policy", owner: "agent.desktop-app", id: row.grantId, revision: 1, set_by: setBy, set_at: setAt };
    return { source, assertCurrent: () => this.#assertGrantCurrent(checkRequest, row.grantId) };
  }

  /**
   * The one automatic answer a command, MCP tool or file write can have (105-1a): for a command, the person's lasting allow of exactly this plan,
   * or the project's efficient workspace tier while the command stays inside a working system sandbox (`sandboxed`, the Host's own report);
   * for a write into the round's own read-write folder, that folder while it stays read-write (spec §5.9 item 38). Anything else is asked.
   */
  async matchRule(permission: ReviewPermission, sandboxed: boolean): Promise<{ source: PolicySource; assertCurrent(): void } | undefined> {
    const { scope, subject } = permission;
    if (subject.kind !== "assistant" && subject.kind !== "plugin") return undefined;
    // Without a working sandbox a command runs unconfined, so it is always asked: the person's lasting allows of exact commands were
    // given for sandboxed runs, and the efficient workspace tier answers only sandboxed ones (D-28, 65-0).
    if (permission.effect === "exec" && !sandboxed) return undefined;
    if (permission.byFolder && scope.kind === "partition") return this.#matchFolder(scope.partitionId, permission);
    if (!permission.lasting && !permission.mcp?.trust) return undefined;
    const projectId = scope.kind === "partition" ? scope.partitionId : permission.mcp?.project;
    if (!projectId) return undefined;
    const caller: PermissionCaller = { principal: subject.kind === "assistant" ? { kind: "assistant" } : { kind: "plugin", plugin_uuid: subject.pluginUuid }, project_id: projectId };
    const check = this.#policyCheck(permission, caller);
    const decision = this.#permissions.check(check);
    if (decision.verdict !== "allow" || !decision.grantId) return undefined;
    const owner = decision.via === "persistent_grant"
      ? permission.mcp?.trust ? "agent.mcp-trust" : permission.mcp ? "agent.mcp-tool" : "agent.command-rule"
      : !permission.mcp && decision.via === "tier_default" && sandboxed ? "agent.workspace-tier" : undefined;
    if (!owner) return undefined;
    const listed = await this.#permissions.listGrants(personListCaller(projectId), { scopeKey: permissionScopeKey(scope), effect: "allow",
      ...(owner !== "agent.workspace-tier" ? { subjectKey: subjectKeyOf(check.subject), capabilityPrefix: check.capability }
        : { subjectKey: spaceSubjectKey(projectId), capabilityPrefix: capability.workspaceAuto }) });
    const grant = listed.items.find(item => item.grantId === decision.grantId);
    if (!grant) return undefined;
    // Who kept the rule is recorded with it; the tier is the person's own setting (only a person can change it).
    const setBy = owner !== "agent.workspace-tier" && typeof grant.coverage?.set_by === "string" ? grant.coverage.set_by : LOCAL_PERSON_ACTOR_ID;
    const setAt = owner !== "agent.workspace-tier" && typeof grant.coverage?.set_at === "string" ? grant.coverage.set_at : grant.createdAt;
    const source: PolicySource = { kind: "policy", owner, id: grant.grantId, revision: 1, set_by: setBy, set_at: setAt };
    const assertCurrent = () => this.#assertRuleCurrent(source, check);
    assertCurrent();
    return { source, assertCurrent };
  }

  /**
   * A write into the round's own folder, which was read-write when the round started (`byFolder`, from the folders the Host froze for it).
   * Whether a folder is read-write is the projects module's (the default working directory always is, a folder the person added is unless
   * they switched it); the permission service keeps only the switch, so a stored read-only is what takes the answer away, checked again
   * right before the write. The source is the stored read-write switch when there is one, else the folder itself.
   */
  async #matchFolder(projectId: string, permission: ReviewPermission): Promise<{ source: PolicySource; assertCurrent(): void } | undefined> {
    const check: PermissionCheckRequest = { scope: permission.scope, subject: permission.subject, capability: permission.capability, effect: permission.effect,
      caller: { principal: permission.subject.kind === "plugin" ? { kind: "plugin", plugin_uuid: permission.subject.pluginUuid } : { kind: "assistant" }, project_id: projectId } };
    if (!this.#folderWritable(check)) return undefined;
    const listed = await this.#permissions.listGrants(personListCaller(projectId), { scopeKey: permissionScopeKey(permission.scope), subjectKey: spaceSubjectKey(projectId), effect: "allow", capabilityPrefix: permission.capability });
    const grant = listed.items.find(item => item.capability === permission.capability);
    const source: PolicySource = { kind: "policy", owner: "agent.folder-write", id: grant?.grantId ?? permission.capability, revision: 1,
      set_by: LOCAL_PERSON_ACTOR_ID, set_at: grant?.createdAt ?? this.#now().toISOString() };
    const assertCurrent = () => this.#assertRuleCurrent(source, check);
    assertCurrent();
    return { source, assertCurrent };
  }

  /** The folder a write names is not switched to read-only and the subject is not denied or disabled in UPS (P0-03). */
  #folderWritable(check: PermissionCheckRequest): boolean {
    const folder = check.capability.startsWith(capability.dirWrite("")) ? check.capability.slice(capability.dirWrite("").length) : undefined;
    if (folder === undefined || check.scope.kind !== "partition") return false;
    if (this.#permissions.directoryAccess(check.scope.partitionId, folder) === "read-only") return false;
    const decision = this.#permissions.check(check);
    return decision.verdict !== "deny" || decision.floorId === "directory_read_only";
  }

  /** Binds a live run's stop hook to a lasting UPS grant so C-09 revocation stops the run immediately. */
  holdForRun(source: PolicySource, request: AgentReviewRequest, permission: ReviewPermission | undefined, stop: () => Promise<void>) {
    const run = request.run;
    if (!run) throw agentErrors.review_not_permitted("Reused permission belongs to another run", { key: "common.error.forbidden" });
    const check = this.#checkRequestForPolicy(source, request, permission);
    if (!check) throw agentErrors.review_not_permitted("Reused permission belongs to another run", { key: "common.error.forbidden" });
    this.#assertRuleCurrent(source, check);
    const target = policyHoldTarget(source, check);
    let hold = this.#runHolds.get(target.key);
    if (!hold || hold.stopped) {
      hold = { grantId: target.grantId, scopeKey: target.scopeKey, subjectKey: target.subjectKey, subjectKeys: target.subjectKeys, capability: target.capability, stopped: false, stops: new Map() };
      this.#runHolds.set(target.key, hold);
    }
    const use = hold.stops.get(run.run_id) ?? { stop, claims: new Set<string>() };
    use.claims.add(request.review_id);
    hold.stops.set(run.run_id, use);
    const currentHold = hold;
    return {
      assertCurrent: () => {
        if (currentHold.stopped) throw agentErrors.review_not_permitted("Reused permission was revoked", { key: "workbench.agent-host.error.grant-revoked" });
        this.#assertRuleCurrent(source, check);
      },
      release: () => {
        use.claims.delete(request.review_id);
        if (!currentHold.stopped && !use.claims.size && currentHold.stops.get(run.run_id) === use) {
          currentHold.stops.delete(run.run_id);
          if (!currentHold.stops.size && this.#runHolds.get(target.key) === currentHold) this.#runHolds.delete(target.key);
        }
      },
    };
  }

  /** Detaches C-09 active-run stop hooks when a run reaches a terminal state; never deletes lasting UPS grants. */
  releaseRun(runId: string): void {
    for (const [holdKey, hold] of this.#runHolds) {
      hold.stops.delete(runId);
      if (!hold.stops.size) this.#runHolds.delete(holdKey);
    }
  }

  /** The original permission target a standing rule answers: an ordinary desktop app's allow, or a command inside the Host boundary. */
  #policyCheck(permission: ReviewPermission, caller: PermissionCaller): PermissionCheckRequest {
    const trust = permission.mcp?.trust;
    return trust ? { scope: permission.scope, subject: { kind: "mcp", serverId: trust.serverId },
      capability: capability.mcpTrustAnnotations, mcpIdentity: trust.identity, effect: "read", caller }
      : { scope: permission.scope, subject: permission.subject, capability: permission.capability, effect: permission.effect, caller };
  }

  #checkRequestForPolicy(source: PolicySource, request: AgentReviewRequest, permission: ReviewPermission | undefined): PermissionCheckRequest | undefined {
    const fits = source.owner === "agent.desktop-app" ? permission?.subject.kind === "desktop_app" && permission.capability === capability.operateSurface
      : source.owner === "agent.folder-write" ? permission?.byFolder === true
      : source.owner === "agent.mcp-trust" ? !!permission?.mcp?.trust
      : source.owner === "agent.mcp-tool" ? !!permission?.mcp && !!permission.lasting
      : (source.owner === "agent.command-rule" || source.owner === "agent.workspace-tier") && permission?.lasting !== undefined;
    return fits && permission ? this.#policyCheck(permission, subjectCheckCaller(request)) : undefined;
  }

  /**
   * A rule answers only while it still does: the same lasting grant, or the same tier with the command still inside it. The person's own
   * lasting allow of the same plan, added meanwhile, keeps a tier's answer good: it is the stronger of the two.
   */
  #assertRuleCurrent(source: PolicySource, check: PermissionCheckRequest): void {
    if (source.owner === "agent.folder-write") {
      if (!this.#folderWritable(check)) throw agentErrors.review_not_permitted("Read-only folder no longer allows automatic writes", { key: "workbench.agent-review.error.folder-read-only" });
      return;
    }
    if (source.owner !== "agent.workspace-tier") return this.#assertGrantCurrent(check, source.id);
    const decision = this.#permissions.check(check);
    if (decision.verdict !== "allow" || !(decision.via === "persistent_grant" || decision.via === "tier_default" && decision.grantId === source.id)) {
      throw agentErrors.review_not_permitted("Project no longer allows automatic command execution", { key: "workbench.agent-review.error.automatic-off" });
    }
  }

  #assertGrantCurrent(check: PermissionCheckRequest, grantId: string): void {
    const decision = this.#permissions.check(check);
    if (decision.verdict !== "allow" || decision.via !== "persistent_grant" || decision.grantId !== grantId) {
      throw agentErrors.review_not_permitted("Reused permission was revoked", { key: "workbench.agent-host.error.grant-revoked" });
    }
  }

  async #rememberRule(permission: ReviewPermission, request: AgentReviewRequest, actor: string, at: string): Promise<void> {
    if (!request.run || !permission.lasting) return;
    await this.#permissions.recordGrant(personPermissionCaller(actor, request.project_id, request.review_id), {
      scope: permission.scope, subjectKey: subjectKeyOf(permission.subject), capability: permission.capability,
      origin: "explicit_grant", source: "approval_card", subjectLabel: { literal: permission.lasting.label },
      coverage: { ...permission.lasting.coverage, set_by: actor, set_at: at },
    }, current => {
      if (current?.effect === "deny") throw agentErrors.review_not_permitted("Current permission policy denies this operation", { key: "workbench.agent-review.error.policy-denied" });
    });
  }

  /** Only the final Host shutdown closes a shared queue, after execution owners finish settling. */
  close(): void {
    this.#closed = true;
    for (const row of this.#rows.values()) this.cancel(row.request.review_id, { code: "actions.host_closed", text_key: "workbench.agent-review.error.wait-closed" });
    this.#offRevoked?.();
    this.#offRevoked = undefined;
    this.#runHolds.clear();
    this.#deciders.clear();
    this.#authorities.clear();
    this.#recoverers.clear();
    this.#refreshers.clear();
    this.#listeners.clear();
    this.#settlements.clear();
    this.#claims.clear();
  }

  /** Query execution owners before presenting receipts; this never dispatches work. */
  registerRefresh(handler: (projectId: string) => Promise<void>): () => void {
    this.#refreshers.add(handler);
    return () => { this.#refreshers.delete(handler); };
  }

  async refresh(projectId: string): Promise<void> {
    for (const [id, claim] of this.#claims) {
      const request = this.get(id);
      if (!claim.unknown || !request || request.project_id !== projectId || !this.#decisionStore) continue;
      claim.refreshing ??= this.#refreshDecision(request, claim).finally(() => { delete claim.refreshing; });
      await claim.refreshing;
    }
    await Promise.all([...this.#refreshers].map(handler => handler(projectId)));
  }

  /** Use the original settled receipts. A saved but undelivered approval does not count as use. */
  recentAuthorizationUses() {
    const uses = new Map<string, string>();
    for (const { receipt } of this.#rows.values()) {
      const { source, decided_at, effect_settled, status } = receipt;
      if (status !== "approved" || !effect_settled || !decided_at || !source) continue;
      const id = source.kind === "delegation" ? source.delegation.id : source.kind === "policy" ? source.id : undefined;
      if (id && decided_at > (uses.get(id) ?? "")) uses.set(id, decided_at);
    }
    return uses;
  }

  async #refreshDecision(request: AgentReviewRequest, claim: DecisionClaim): Promise<void> {
    try {
      const saved = await this.#decisionStore!.read(request.reference);
      if (this.#claims.get(request.review_id) !== claim) return;
      if (saved) { this.restoreRecordedDecision(saved); return; }
      const historical = await claim.restoreMissing?.();
      if (this.#claims.get(request.review_id) !== claim) return;
      if (historical) {
        if (!isDeepStrictEqual(historical.request.reference, request.reference)) throw agentErrors.review_version_changed("Historical decision does not match the request", { key: "workbench.agent-review.error.decision-mismatch" });
        this.#projectHistoricalDecision(historical.request, historical.decision);
      }
      this.#claims.delete(request.review_id); delete this.#rows.get(request.review_id)!.receipt.decision_save_error;
    } catch { /* This row stays blocked; other original operations can still be read. */ }
  }

  /** Only a Host caller supplies current facts; Plugins receive no recovery capability. */
  registerRecoveryHandler(reviewId: string, handler: RecoveryHandler): void {
    this.#recoverers.set(reviewId, handler);
  }

  async inspectRecovery(reviewId: string, observe: RecoveryObserver): Promise<AgentReviewRecoveryView> {
    const request = this.get(reviewId), handler = this.#recoverers.get(reviewId);
    if (!request || !handler) throw agentErrors.capability_unavailable("No reconciliation handler for this operation", { key: "workbench.agent-review.reconcile-unavailable" });
    return handler.inspect(() => observe(request));
  }

  async recover(input: AgentReviewRecoveryInput, observe: RecoveryObserver, control: ReviewDecisionControl): Promise<AgentReviewRecoveryView> {
    const request = this.get(input.review_id), handler = this.#recoverers.get(input.review_id);
    if (!request || !handler) throw agentErrors.capability_unavailable("No reconciliation handler for this operation", { key: "workbench.agent-review.reconcile-unavailable" });
    return handler.resolve(input, () => observe(request), control);
  }

  recordReconciliation(reviewId: string, value: NonNullable<AgentReviewReceipt["reconciliation"]>): void {
    const row = this.#rows.get(reviewId);
    if (!row || row.receipt.effect_uncertain || !row.receipt.effect_error) return;
    row.receipt.reconciliation = structuredClone(value);
  }

  /**
   * Restore only the Host decision, or a pending review when none was recorded. Runtime receipts are independently queried
   * afterwards. The installation that asked belongs to an earlier process, so a plugin's operation brought back is never approved.
   */
  restoreDecision(request: AgentReviewRequest, decision: HistoricalDecision | null): void {
    if (this.#rows.has(request.review_id)) return;
    this.#admit(request);
    this.#projectHistoricalDecision(request, decision);
  }

  #projectHistoricalDecision(request: AgentReviewRequest, decision: HistoricalDecision | null): void {
    if (decision && !["approved", "rejected", "cancelled"].includes(decision.status)) throw new Error("Invalid historical review decision");
    const row = this.#rows.get(request.review_id)!;
    row.request = structuredClone(request);
    if (!decision) return;
    const { status, decided_by, decided_at, note } = decision;
    row.receipt = { ...row.receipt, status, decided_by, decided_at, note };
    this.#release(request.review_id);
    // This authority has already been handed to the execution owner. Restoring
    // it only permits receipt projection, never consuming or dispatching again.
    if (decision.status === "approved") this.#consumed.add(request.review_id);
  }

  /** Recovery projects the atomic fact even over a stale in-process cancellation; it never restores delivery authority. */
  restoreRecordedDecision(saved: StoredReviewDecision): void {
    if (!this.#rows.has(saved.request.review_id)) this.#admit(saved.request);
    this.#projectDecision(saved.record);
    const row = this.#rows.get(saved.request.review_id)!;
    row.request = structuredClone(saved.request);
    if (!row.receipt.effect_settled && !row.receipt.effect_error) row.receipt.delivery_error = reviewNotice({ code: "actions.delivery_unknown", text_key: "workbench.agent-review.error.checking-delivery" });
    this.#claims.delete(saved.request.review_id);
    if (saved.record.decision === "approve") this.#consumed.add(saved.request.review_id);
  }

  /** An unreadable decision is never an undecided operation. Keep it visible and retry the original key on refresh. */
  restoreUnreadableDecision(request: AgentReviewRequest, restoreMissing?: DecisionClaim["restoreMissing"]): void {
    if (this.#rows.has(request.review_id)) return;
    this.#admit(request);
    this.#rows.get(request.review_id)!.receipt.decision_save_error = reviewNotice({ code: "agent.review_unreadable", text_key: "workbench.agent-review.error.decision-unreadable" });
    this.#claims.set(request.review_id, { unknown: true, cancelled: true, responding: false, restoreMissing });
  }

  /**
   * An adapter asks for permission. This never grants anything by itself. A plugin's Host operation names the installation
   * that started it, which must hold `review:<kind>` now and again when a person approves (PG-009).
   */
  request(request: AgentReviewRequest, authority?: ReviewAuthority, cancelPendingEffect?: () => void): AgentReviewRequest {
    const kind = pluginOperation(request);
    if (kind && (!authority || authority.plugin_id !== request.plugin_id || authority.kind !== kind || !authority.holds())) {
      throw agentErrors.review_not_permitted(`Plugin ${request.plugin_id} does not hold review:${kind}`, { key: "workbench.agent-review.error.permission-missing" });
    }
    return this.#admit(request, kind ? authority : undefined, cancelPendingEffect);
  }

  #admit(request: AgentReviewRequest, authority?: ReviewAuthority, cancelPendingEffect?: () => void): AgentReviewRequest {
    if (this.#closed) throw agentErrors.capability_unavailable("Review queue is closed", { key: "common.error.invalid" });
    assertOwned(request);
    if (request.reference?.id !== request.review_id || request.reference.owner.kind !== "agent-review"
      || request.reference.owner.project_id !== request.project_id || request.reference.owner.plugin_id !== request.plugin_id
      || !request.reference.owner.install_id || !request.reference.version
      || authority && request.reference.owner.install_id !== authority.install_id) throw agentErrors.review_unknown("Review lacks its original owner or pinned version", { key: "common.error.invalid" });
    const stored = structuredClone(request);
    const existing = this.#rows.get(request.review_id);
    if (existing) {
      if (!isDeepStrictEqual(existing.request, stored)) {
        throw agentErrors.review_already_decided("Review reference already identifies a different proposal", { key: "workbench.agent-review.error.content-changed" });
      }
      return structuredClone(existing.request);
    }
    this.#rows.set(stored.review_id, {
      request: stored,
      receipt: {
        review_id: stored.review_id,
        status: "pending",
        decided_by: null,
        decided_at: null,
        note: null,
        effect_settled: false,
        effect_error: null,
      },
    });
    if (authority) this.#authorities.set(stored.review_id, authority);
    const signal = authority?.signal;
    if (signal) {
      const withdraw = () => {
        this.cancel(stored.review_id, null);
        cancelPendingEffect?.();
      };
      this.#stopWatching.set(stored.review_id, () => signal.removeEventListener("abort", withdraw));
      signal.addEventListener("abort", withdraw, { once: true });
      if (signal.aborted) withdraw();
    }
    for (const listener of this.#listeners) listener(structuredClone(stored));
    return structuredClone(stored);
  }

  /**
   * Host-only dispatch to the execution owner; never exposed as a Plugin capability. An automatic answer (a standing rule, the
   * workspace tier, a work delegation) is the owner's to find from the original proposal, through `respondAutomatically`.
   */
  registerDecisionHandler(reviewId: string, handler: (input: AgentReviewDecisionInput, commit: ReviewDecisionCommit) => Promise<AgentReviewReceipt>, owner: DecisionOwner = {}): void {
    deciderRow(this.#rows.get(reviewId), this.#deciders.has(reviewId));
    this.#deciders.set(reviewId, { ...owner, respond: handler });
  }

  respond(input: AgentReviewDecisionInput, boundary?: DecisionBoundary): Promise<AgentReviewReceipt> {
    return this.#respond(input, { kind: "person", actor_id: input.actor_id }, boundary);
  }

  async respondMany({ items, actor_id, submission_id }: AgentReviewBatchInput, boundary?: DecisionBoundary): Promise<AgentReviewBatchResult[]> {
    if (!submission_id || !items.length || new Set(items.map(item => item.review_id)).size !== items.length) {
      throw agentErrors.answer_invalid("A submission needs a key and distinct review ids", { key: "common.error.invalid" });
    }
    // A batch is one round, even when its answers are a subset or one version has changed.
    if (items.length > 1) {
      const first = this.#rows.get(items[0]!.review_id)?.request;
      if (!first?.run || items.some(item => {
        const request = this.#rows.get(item.review_id)?.request;
        return !request?.run || request.project_id !== first.project_id ||
          request.run.session_id !== first.run!.session_id || request.run.run_id !== first.run!.run_id;
      })) throw agentErrors.answer_invalid("All submitted reviews must belong to the same round", { key: "common.error.invalid" });
    }
    const inputs = items.map(({ review_id, version, decision, note, lifespan, remember }) =>
      ({ review_id, version, decision, actor_id, ...(note ? { note } : {}), ...(lifespan ? { lifespan } : {}), ...(remember ? { remember } : {}) }));
    const handoff = boundary?.withdrawForHandoff && items.every(item => item.decision === "reject");
    const results = await this.#respondBatch(inputs, { kind: "person", actor_id, ...(handoff ? { handoff: true } : {}) }, boundary, submission_id);
    return results.map((result, index) => {
      const { review_id } = inputs[index]!;
      return result.status === "fulfilled" ? { review_id, receipt: result.value.receipt } : returnedChoice(review_id, result.reason);
    });
  }

  /** Only the trusted execution owner may consume a matched permission for the exact original request. */
  respondAutomatically(request: AgentReviewRequest, source: Extract<ReviewDecisionSource, { kind: "delegation" | "policy" }>, assertCurrent: () => void,
    beforeEffect?: () => void | Promise<void>): Promise<AgentReviewReceipt> {
    return this.#respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: source.kind === "delegation" ? source.delegation.grantor_id : source.set_by },
      source, { assertCurrent, ...(beforeEffect ? { beforeEffect: async () => { await beforeEffect(); } } : {}) });
  }

  /** The original handler owns settlement until it returns; refresh must not race its final receipt. */
  isDeciding(reviewId: string): boolean { return this.#claims.get(reviewId)?.responding === true; }

  async #respond(input: AgentReviewDecisionInput, source: ReviewDecisionSource, boundary?: DecisionBoundary): Promise<AgentReviewReceipt> {
    const [result] = await this.#respondBatch([input], source, boundary, boundary?.submissionId);
    if (result.status === "rejected") throw result.reason;
    if ("error" in result.value) throw result.value.error;
    return result.value.receipt;
  }

  async #respondBatch(inputs: readonly AgentReviewDecisionInput[], source: ReviewDecisionSource, boundary?: DecisionBoundary, submissionId?: string) {
    const store = this.#decisionStore;
    if (!store) throw agentErrors.capability_unavailable("Decision store is not ready", { key: "workbench.agent-review.error.store-unavailable" });
    const entries: ReviewDecisionEntry[] = [];
    let remaining = inputs.length, release!: () => void;
    const ready = new Promise<void>(resolve => { release = resolve; });
    const saved = ready.then(() => entries.length ? store.saveMany(entries, submissionId) : []);
    return Promise.allSettled(inputs.map(input => {
      // Each owner either reaches commit or leaves before it. Delivery must never be part of the wait for persistence.
      let waiting = true;
      const arrive = () => {
        if (!waiting) return;
        waiting = false;
        if (--remaining === 0) release();
      };
      return this.#respondOne(input, source, store, async entry => {
        if (!waiting) throw agentErrors.review_already_decided("Review already decided", { key: "workbench.agent-review.cannot-decide" });
        const index = entries.push(entry) - 1;
        arrive();
        return (await saved)[index]!;
      }, boundary).finally(arrive);
    }));
  }

  async #respondOne(input: AgentReviewDecisionInput, source: ReviewDecisionSource, store: ReviewDecisionStore,
    save: (entry: ReviewDecisionEntry) => Promise<ReviewDecisionSave>, boundary?: DecisionBoundary) {
    const row = this.#pending(input.review_id), request = row.request;
    if (input.version !== request.reference.version) throw agentErrors.review_version_changed("Review proposal version changed", { key: "workbench.agent-review.error.proposal-changed" });
    if (this.#claims.has(input.review_id)) throw agentErrors.review_decision_pending("Review decision is being saved or checked", { key: "workbench.agent-review.decision-saving" });
    const handler = this.#deciders.get(input.review_id);
    if (!handler) throw agentErrors.capability_unavailable("Review has no active decision handler", { key: "workbench.agent-review.no-owner" });
    const decision = (await this.decisions(input.review_id))[input.decision];
    if (!decision.available) {
      const refuse = agentErrors[decision.code.slice("agent.".length) as keyof typeof agentErrors];
      const key = "key" in decision.reason ? decision.reason.key : "workbench.agent-review.cannot-decide";
      throw refuse("Review cannot accept this decision", { key }, { review_decision: decision });
    }
    if (input.lifespan === "once" && input.remember) {
      throw agentErrors.review_not_permitted("One-time approval cannot be remembered", { key: "workbench.agent-review.error.duration-conflict" });
    }
    // What a lasting allow would cover is the owner's reading of the original proposal, never the card's.
    const permission = handler.permission;
    const keptRule = input.remember === "permanent" && (request.kind === "command" || permission?.mcp) ? permission : undefined;
    if (input.remember === "permanent") {
      if (source.kind !== "person") throw agentErrors.review_not_permitted("Only a person's explicit approval may create a standing rule", { key: "workbench.agent-review.error.person-only" });
      if (input.decision !== "approve") {
        throw agentErrors.capability_unavailable("Standing approval requires a bounded command, eligible application or eligible MCP tool", { key: "workbench.agent-review.error.remember-unsupported" });
      }
      if (permission?.mcp) {
        if (!keptRule?.lasting) throw agentErrors.review_not_permitted("Tool requires confirmation on every call", { key: "workbench.agent-review.error.remember-tool" });
      } else if (request.kind === "command") {
        if (!keptRule?.lasting) throw agentErrors.capability_unavailable("Command outside the execution boundary cannot be remembered", { key: "workbench.agent-review.error.remember-command" });
      } else if (request.kind === "tool-operation") {
        if (permission?.subject.kind !== "desktop_app" || permission.capability !== capability.operateSurface) throw agentErrors.review_not_permitted("This review does not offer standing application approval", { key: "workbench.agent-review.error.remember-app" });
      } else {
        throw agentErrors.capability_unavailable("Standing approval requires a bounded command, eligible application or eligible MCP tool", { key: "workbench.agent-review.error.remember-unsupported" });
      }
    }
    await boundary?.beforeEffect?.();
    const answerable = await handler.available?.();
    this.#pending(input.review_id);
    if (this.#claims.has(input.review_id)) throw agentErrors.review_decision_pending("Another decision is being saved", { key: "workbench.agent-review.decision-saving" });
    const claim = { unknown: false, cancelled: false, responding: true }; this.#claims.set(input.review_id, claim);
    let committed = false;
    const assertCurrent = () => {
      requireSynchronous(boundary?.assertCurrent?.(request));
      if (!claim.responding) throw agentErrors.pending_not_open("Decision submission already ended", { key: "workbench.agent-review.cannot-decide" });
      if (claim.cancelled) throw agentErrors.pending_not_open("Operation cancelled while saving the decision", { key: "workbench.agent-review.error.cancelled-during-save" });
      if (this.#closed) throw agentErrors.pending_not_open("Review queue closed before delivery", { key: "workbench.agent-review.error.closed-during-save" });
      if (input.decision === "approve") requireSynchronous(handler.assertApprovalCurrent?.());
      if (input.decision === "approve" && permission?.mcp) {
        const allowed = this.#permissions.check({ ...permission, caller: subjectCheckCaller(request) });
        if (allowed.verdict === "deny" || permission.mcp.trust && allowed.verdict !== "allow") {
          throw agentErrors.review_not_permitted("Current permission policy denies this operation", { key: "workbench.agent-review.error.policy-denied" });
        }
      }
      if (input.decision === "approve" && pluginOperation(request) && !this.#authorities.get(input.review_id)?.holds()) throw agentErrors.review_not_permitted("The original installation lost execution authority", { key: "workbench.agent-review.authority-ended" });
    };
    const control = { beforeEffect: async () => { await boundary?.beforeEffect?.(); if (input.decision === "approve") await handler.beforeApprovalEffect?.(); }, assertCurrent };
    const commit: ReviewDecisionCommit = Object.assign(async (assertOwnerCurrent?: () => void) => {
      if (committed) throw agentErrors.review_already_decided("Decision already saved", { key: "workbench.agent-review.cannot-decide" });
      if (input.decision === "approve" && input.lifespan === "once" && source.kind === "person") {
        const target = permission ?? reviewKindPermission(request);
        const recorded = await this.#permissions.recordGrant(personPermissionCaller(input.actor_id, request.project_id, request.review_id), {
          scope: target.scope, subjectKey: subjectKeyOf(target.subject), capability: target.capability,
          origin: "explicit_grant", source: "approval_card", lifespan: "once", call_id: request.review_id,
        });
        const checked = this.#permissions.check({
          scope: target.scope, subject: target.subject, capability: target.capability,
          effect: target.effect, caller: subjectCheckCaller(request), once_grant_id: recorded.grantId,
        });
        if (checked.verdict !== "allow") throw agentErrors.review_not_permitted("Permission policy denied execution", { key: "workbench.agent-review.error.policy-denied" });
      }
      const assertAnswerable = () => {
        assertCurrent();
        requireSynchronous(assertOwnerCurrent?.());
        if (answerable && !answerable()) throw agentErrors.pending_not_open("Original execution wait ended", { key: "workbench.agent-review.no-waiter" });
      };
      const saveControl = {
        beforeEffect: async () => {
          await control.beforeEffect();
          await boundary?.beforeSave?.();
        },
        assertCurrent: () => {
          assertAnswerable();
          if (this.#pending(input.review_id).request.reference.version !== input.version) throw agentErrors.review_version_changed("Review proposal changed before commit", { key: "workbench.agent-review.error.proposal-changed" });
          if (this.#claims.get(input.review_id) !== claim || this.#deciders.get(input.review_id) !== handler) throw agentErrors.pending_not_open("Original execution wait ended", { key: "workbench.agent-review.no-waiter" });
        },
      };
      const saved = await save({ request, control: saveControl, record: { reference: request.reference, decision: input.decision,
        actor_id: input.actor_id, decided_at: this.#now().toISOString(), note: input.note ?? null, source } });
      if (saved.state === "not-saved") throw saved.error;
      if (saved.state === "unknown") {
        claim.unknown = true;
        const text_key = "workbench.agent-review.decision-saving";
        const error = agentErrors.review_decision_pending("Cannot confirm whether the decision was saved", { key: text_key });
        row.receipt.decision_save_error = reviewNotice({ code: error.code, text_key });
        throw error;
      }
      if (saved.state === "conflict") {
        if (!isDeepStrictEqual(saved.record.reference, request.reference)) {
          claim.unknown = true;
          const text_key = "workbench.agent-review.error.decision-mismatch";
          const error = agentErrors.review_version_changed("Stored decision belongs to another proposal", { key: text_key });
          row.receipt.decision_save_error = reviewNotice({ code: error.code, text_key });
          throw error;
        }
        this.restoreRecordedDecision(saved); throw agentErrors.review_already_decided("Stored decision cannot be delivered twice", { key: "workbench.agent-review.error.already-saved" });
      }
      committed = true;
      this.#projectDecision(saved.record);
      try { assertAnswerable(); }
      catch (error) { this.deliveryFailed(input.review_id, { code: "actions.delivery_unknown", text_key: "workbench.agent-review.error.delivery-unknown" }); throw error; }
      return this.receipt(input.review_id)!;
    }, { source, assertCurrent, effect: <T>(write: () => Promise<T>, assertOwnerCurrent?: () => void) => store.withControl({ ...control,
      assertCurrent: () => { assertCurrent(); requireSynchronous(assertOwnerCurrent?.()); },
    }, write) });
    try {
      const receipt = await handler.respond(input, commit);
      if (committed && (receipt.delivery_error || receipt.effect_error !== null) && row.receipt.status === "approved") {
        this.#consumed.add(input.review_id);
      }
      if (keptRule && committed && !receipt.delivery_error && !receipt.effect_error) {
        try { assertCurrent(); await this.#rememberRule(keptRule, request, input.actor_id, row.receipt.decided_at!); }
        catch { this.rememberFailed(input.review_id, { code: "agent.delegation_changed", text_key: "workbench.agent-review.error.remember-changed" }); }
      }
      return { receipt: this.receipt(input.review_id)! };
    } catch (error) {
      if (!committed) throw error;
      // A saved choice is spent and never offered for resubmission; what the owner recorded about its delivery stays as it said.
      this.#consumed.add(input.review_id);
      return { error, receipt: this.receipt(input.review_id)! };
    } finally { claim.responding = false; if (!claim.unknown && this.#claims.get(input.review_id) === claim) this.#claims.delete(input.review_id); }
  }

  deliveryFailed(reviewId: string, message: QueueNotice): AgentReviewReceipt {
    const row = this.#rows.get(reviewId);
    if (!row) throw agentErrors.review_unknown("Review not found", { key: "workbench.agent-review.review-missing" });
    if (row.receipt.status === "approved") this.#consumed.add(reviewId);
    if (!row.receipt.effect_settled && row.receipt.effect_error === null) row.receipt.delivery_error = reviewNotice(message);
    return structuredClone(row.receipt);
  }

  rememberFailed(reviewId: string, message: QueueNotice): void {
    const row = this.#rows.get(reviewId);
    if (row) row.receipt.remember_error = reviewNotice(message);
  }

  /** Only an owner observing the original pending/dispatch may confirm that a saved decision is closed. */
  confirmDecisionClosed(reviewId: string): void {
    const row = this.#rows.get(reviewId);
    if (row) { delete row.receipt.delivery_error; delete row.receipt.effect_uncertain; }
  }

  /** One stale pending must not withdraw unrelated operations in the same run. */
  cancel(reviewId: string, reason: QueueNotice | null): void {
    const row = this.#rows.get(reviewId);
    if (!row || row.receipt.status !== "pending") return;
    const claim = this.#claims.get(reviewId); if (claim) claim.cancelled = true;
    row.receipt = { ...row.receipt, status: "cancelled", decided_at: this.#now().toISOString(), note: reason && reviewNotice(reason) };
    this.#release(reviewId);
  }

  list(projectId: string, status?: AgentReviewStatus): AgentReviewRequest[] {
    return [...this.#rows.values()]
      .filter((row) => row.request.project_id === projectId
        && (status === undefined || row.receipt.status === status))
      .map((row) => structuredClone(row.request))
      .sort((left, right) => compareCodeUnits(left.requested_at, right.requested_at));
  }

  /** Task providers only need IDs. Scan once without copying any of the proposals. */
  pendingIds(owner: Pick<AgentSessionOwner, "project_id" | "plugin_id" | "install_id">, sessionIds: readonly string[]) {
    const sessions = new Set(sessionIds), matches = new Map<string, string[]>();
    for (const row of this.#rows.values()) {
      const { run, reference, review_id } = row.request;
      if (!run || !sessions.has(run.session_id) || review_id.length > 200 || reference.owner.kind !== "agent-review"
        || reference.owner.project_id !== owner.project_id || reference.owner.plugin_id !== owner.plugin_id
        || reference.owner.install_id !== owner.install_id || row.receipt.status !== "pending") continue;
      const ids = matches.get(run.session_id) ?? [];
      ids.push(review_id);
      matches.set(run.session_id, ids);
    }
    return Array.from(matches, ([session_id, ids]) => ({ session_id, ids }));
  }

  get(reviewId: string): AgentReviewRequest | null {
    const row = this.#rows.get(reviewId);
    return row ? structuredClone(row.request) : null;
  }

  /** Used only after the original work owner checked the local person and the review's exact scope. */
  delegationChoice(reviewId: string, version: string): { choice: AgentDelegationActionChoice; assertPending(): void } | undefined {
    const row = this.#pending(reviewId), handler = this.#deciders.get(reviewId);
    if (row.request.reference.version !== version) throw agentErrors.review_version_changed("Review proposal version changed", { key: "workbench.agent-review.error.proposal-changed" });
    if (!handler?.delegationChoice) return undefined;
    if (this.#claims.has(reviewId)) throw agentErrors.review_decision_pending("Another decision is being saved", { key: "workbench.agent-review.decision-saving" });
    requireSynchronous(handler.assertApprovalCurrent?.());
    const choice = handler.delegationChoice();
    return choice && { choice: structuredClone(choice), assertPending: () => {
      if (this.#claims.has(reviewId)) throw agentErrors.review_decision_pending("Another decision is being saved", { key: "workbench.agent-review.decision-saving" });
      if (this.#pending(reviewId) !== row || this.#deciders.get(reviewId) !== handler || handler.delegationChoice?.() !== choice) {
        throw agentErrors.pending_not_open("Original approval request expired", { key: "workbench.agent-review.error.permission-stale" });
      }
    } };
  }

  canProposeDelegation(reviewId: string): boolean {
    return Boolean(this.#deciders.get(reviewId)?.delegationChoice);
  }

  /** A person can use the original pending operation as the candidate for a later round. */
  exactPermission(reviewId: string, version: string) {
    const row = this.#pending(reviewId), handler = this.#deciders.get(reviewId);
    if (row.request.reference.version !== version) throw agentErrors.review_version_changed("Review proposal version changed", { key: "workbench.agent-review.error.proposal-changed" });
    if (this.#claims.has(reviewId)) throw agentErrors.review_decision_pending("Another decision is being saved", { key: "workbench.agent-review.decision-saving" });
    const held = handler?.exactPermission?.();
    if (!held) return undefined;
    return { title: held.title, scope: structuredClone(held.scope), subject: structuredClone(held.work.permission.subject),
      beforeEffect: held.control.beforeEffect, assertCurrent: held.control.assertCurrent, assertPending: () => {
      if (this.#claims.has(reviewId)) throw agentErrors.review_decision_pending("Another decision is being saved", { key: "workbench.agent-review.decision-saving" });
      if (this.#pending(reviewId) !== row || this.#deciders.get(reviewId) !== handler || handler?.exactPermission?.() !== held) {
        throw agentErrors.pending_not_open("Original approval request expired", { key: "workbench.agent-review.error.permission-stale" });
      }
    } };
  }

  hasExactPermission(reviewId: string): boolean { return Boolean(this.#deciders.get(reviewId)?.exactPermission); }

  #projectDecision(record: ReviewDecisionRecord): void {
    const row = this.#rows.get(record.reference.id);
    if (!row || !isDeepStrictEqual(row.request.reference, record.reference)) throw agentErrors.review_version_changed("Stored decision belongs to another proposal", { key: "workbench.agent-review.error.decision-mismatch" });
    projectDecisionReceipt(row, record);
    this.#release(record.reference.id, record.decision === "approve");
  }

  receipt(reviewId: string): AgentReviewReceipt | null {
    const row = this.#rows.get(reviewId);
    if (!row) return null;
    return structuredClone(row.receipt);
  }

  // Queue requests are immutable snapshots. Keep only the result of producing the diff, scoped to this exact request.
  readonly #readableChanges = new WeakMap<AgentReviewRequest, boolean>();
  #canProduceTextChange(request: AgentReviewRequest): boolean {
    const known = this.#readableChanges.get(request);
    if (known !== undefined) return known;
    const readable = request.document.kind === "text-edit" && reviewTextChange(request.document) !== null;
    this.#readableChanges.set(request, readable);
    return readable;
  }

  async decisions(reviewId: string): Promise<AgentReviewDecisions> {
    return (await this.#decisionProjection(reviewId))();
  }

  /** Consult the original decision, never a handler. Another submission or actor cannot certify a lost reply. */
  async submitted(request: AgentReviewRequest, submissionId: string, actorId: string): Promise<AgentReviewReceipt | "not_saved" | undefined> {
    if (!this.#decisionStore) return undefined;
    const id = request.review_id, row = this.#rows.get(id);
    if (row?.receipt.status === "pending") {
      // A claim covers both an in-flight save and one whose outcome is still unknown. Absence
      // is conclusive only for the same open proposal with no claim and no decision of any kind.
      if (this.#claims.has(id) || row.receipt.decision_save_error || !isDeepStrictEqual(row.request.reference, request.reference)) return undefined;
      const decision = await this.#decisionStore.read(request.reference);
      return !decision && this.#rows.get(id) === row && row.receipt.status === "pending"
        && !this.#claims.has(id) && !row.receipt.decision_save_error ? "not_saved" : undefined;
    }
    const saved = await this.#decisionStore.read(request.reference, submissionId);
    if (saved?.record.source.kind !== "person" || saved.record.source.actor_id !== actorId) return undefined;
    const current = this.#rows.get(request.review_id);
    if (!current || !isDeepStrictEqual(current.request.reference, saved.record.reference) || current.receipt.status === "pending") return undefined;
    return this.receipt(request.review_id) ?? undefined;
  }

  /** Reuse owner reads, then project all rows together against current queue, handler and installation facts. */
  async readMany(reviewIds: readonly string[]): Promise<AgentReviewRow[]> {
    const projections = await Promise.all(reviewIds.map(id => this.#decisionProjection(id)));
    return reviewIds.flatMap((id, index) => {
      const request = this.get(id);
      const decision = this.#rows.get(id)?.decision;
      return request ? [{ request, decisions: projections[index]!(), receipt: this.receipt(id) ?? undefined,
        ...(decision ? { decision: structuredClone(decision) } : {}) }] : [];
    });
  }

  async #decisionProjection(reviewId: string): Promise<() => AgentReviewDecisions> {
    const unavailable = (code: string, key: string): AgentReviewDecisions => {
      const decision = { available: false as const, code, reason: { owner: "workbench", key } };
      return { approve: decision, reject: decision };
    };
    const row = this.#rows.get(reviewId);
    if (!row) return () => unavailable("agent.review_unknown", "workbench.agent-review.review-missing");
    const ended = () => unavailable("agent.review_already_decided", "workbench.agent-review.cannot-decide");
    const handler = this.#deciders.get(reviewId);
    let answerable = () => true, readable = true;
    if (row.receipt.status === "pending" && handler?.available) {
      try { answerable = await handler.available(); } catch { readable = false; }
    }
    return () => {
      if (row.receipt.status !== "pending") return ended();
      if (this.#claims.has(reviewId)) return unavailable("agent.review_decision_pending", "workbench.agent-review.decision-saving");
      if (!handler || this.#deciders.get(reviewId) !== handler) return unavailable("agent.capability_unavailable", "workbench.agent-review.no-owner");
      if (!readable) return unavailable("agent.capability_unavailable", "workbench.agent-review.owner-unreadable");
      let current: boolean;
      try { current = answerable(); } catch { return unavailable("agent.capability_unavailable", "workbench.agent-review.owner-unreadable"); }
      if (row.receipt.status !== "pending") return ended();
      if (!current) return unavailable("agent.pending_not_open", "workbench.agent-review.no-waiter");
      const allowed = { available: true as const };
      if (row.request.kind === "text-edit" || row.request.document.kind === "text-edit") {
        if (row.request.kind !== row.request.document.kind || !this.#canProduceTextChange(row.request)) {
          return { reject: allowed, approve: { available: false, code: "agent.review_not_permitted",
            reason: { owner: "workbench", key: "workbench.agent-review.change-unavailable" } } };
        }
      }
      try { requireSynchronous(handler.assertApprovalCurrent?.()); }
      catch { return { reject: allowed, approve: { available: false, code: "agent.review_not_permitted", reason: { owner: "workbench", key: "workbench.agent-review.authority-ended" } } }; }
      return { reject: allowed, approve: pluginOperation(row.request) && !this.#authorities.get(reviewId)?.holds()
        ? { available: false, code: "agent.review_not_permitted", reason: { owner: "workbench", key: "workbench.agent-review.authority-ended" } } : allowed };
    };
  }

  observe(listener: (request: AgentReviewRequest) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** UI invalidation after an execution owner records a new outcome; never replays history. */
  observeSettlement(listener: ReviewSettlementListener): () => void {
    this.#settlements.add(listener);
    return () => { this.#settlements.delete(listener); };
  }

  #notifySettlement(row: ReviewRow): void {
    for (const listener of this.#settlements) {
      try { listener(structuredClone(row.request), structuredClone(row.receipt), this.#authorities.get(row.request.review_id)); }
      catch { /* A projection failure cannot turn a committed Effect into an execution failure. */ }
    }
  }

  /**
   * One-time authority to perform exactly the approved effect. Calling it twice
   * fails: a replayed approval must never authorize a second write.
   */
  consumeApproval(reviewId: string): AgentReviewRequest {
    const row = this.#rows.get(reviewId);
    if (!row) {
      throw agentErrors.review_unknown("Review not found", { key: "workbench.agent-review.review-missing" });
    }
    if (row.receipt.status !== "approved" || this.#consumed.has(reviewId)) {
      throw agentErrors.review_not_approved("No unconsumed approval for this operation", { key: "workbench.agent-review.error.approval-required" });
    }
    this.#consumed.add(reviewId);
    return structuredClone(row.request);
  }

  /** Record what really happened after an approved effect ran. */
  settle(reviewId: string, outcome: { ok: boolean; error?: QueueNotice }, options?: { restored?: boolean }): AgentReviewReceipt {
    return this.#settle(reviewId, outcome, !options?.restored);
  }

  /** The execution owner verified cancellation AND a not-dispatched receipt; no workspace change was possible. */
  settleNotDispatched(reviewId: string, error: QueueNotice): AgentReviewReceipt {
    if (this.#rows.get(reviewId)?.receipt.status === "approved") this.#consumed.add(reviewId);
    return this.#settle(reviewId, { ok: false, error }, false);
  }

  #settle(reviewId: string, outcome: { ok: boolean; error?: QueueNotice }, notify: boolean): AgentReviewReceipt {
    const row = this.#rows.get(reviewId);
    if (!row) {
      throw agentErrors.review_unknown("Review not found", { key: "workbench.agent-review.review-missing" });
    }
    if (!this.#consumed.has(reviewId)) {
      throw agentErrors.review_not_approved("Cannot settle an operation before consuming approval", { key: "common.error.invalid" });
    }
    const effectError = outcome.ok ? null : reviewNotice(outcome.error ?? failedEffect);
    if (row.receipt.effect_settled || row.receipt.effect_error !== null) {
      if (row.receipt.effect_settled !== outcome.ok || !isDeepStrictEqual(row.receipt.effect_error, effectError)) {
        throw agentErrors.review_already_decided("Recorded outcome cannot be replaced", { key: "workbench.agent-review.error.result-final" });
      }
      return structuredClone(row.receipt);
    }
    delete row.receipt.delivery_error;
    delete row.receipt.effect_uncertain;
    row.receipt = {
      ...row.receipt,
      effect_settled: outcome.ok,
      effect_error: effectError,
    };
    try { if (notify) this.#notifySettlement(row); }
    finally { this.#release(reviewId); }
    return structuredClone(row.receipt);
  }

  uncertain(reviewId: string, reason: QueueNotice, options?: { restored?: boolean }): void {
    const row = this.#rows.get(reviewId);
    if (!row || row.receipt.effect_settled || row.receipt.effect_error !== null) return;
    // Compared in the shape it is kept in: a repeat (every refresh asks again) changes nothing and tells no one.
    const notice = reviewNotice(reason);
    if (isDeepStrictEqual(row.receipt.effect_uncertain, notice)) return;
    row.receipt.effect_uncertain = notice;
    if (!options?.restored) this.#notifySettlement(row);
  }

  /** SUP-04: undo a manual not-happened closure, returning the review to uncertain state without replaying the effect. */
  reopenReconciliation(reviewId: string, reason: QueueNotice, options?: { restored?: boolean }): void {
    const row = this.#rows.get(reviewId);
    if (!row || row.receipt.status !== "approved" || row.receipt.effect_settled || !row.receipt.reconciliation) return;
    delete row.receipt.reconciliation;
    row.receipt.effect_error = null;
    row.receipt.effect_uncertain = reviewNotice(reason);
    if (!options?.restored) this.#notifySettlement(row);
  }

  /** Withdraw everything still pending for one run, e.g. when the user stops it. */
  cancelPending(runId: string, reason: QueueNotice = { code: "actions.cancelled", text_key: "common.workspaces.cancelled" }): number {
    let cancelled = 0;
    for (const row of this.#rows.values()) {
      if (row.request.run?.run_id !== runId || row.receipt.status !== "pending") continue;
      this.cancel(row.request.review_id, reason);
      cancelled += 1;
    }
    return cancelled;
  }

  #pending(reviewId: string): ReviewRow {
    const row = this.#rows.get(reviewId);
    if (!row) throw agentErrors.review_unknown("Review not found", { key: "workbench.agent-review.review-missing" });
    if (row.receipt.status !== "pending") throw agentErrors.review_already_decided("Review already decided", { key: "workbench.agent-review.cannot-decide" });
    return row;
  }

  #release(reviewId: string, awaitingEffect = false): void {
    this.#stopWatching.get(reviewId)?.();
    this.#stopWatching.delete(reviewId);
    this.#deciders.delete(reviewId);
    if (!awaitingEffect) this.#authorities.delete(reviewId);
  }
}
