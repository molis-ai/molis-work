import { isNonEmptyString, isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { isDeepStrictEqual } from "node:util";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PermissionScope, PermissionSubject, UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { reviewKindPermission, type ReviewDecisionEntry, type ReviewDecisionSave, type ReviewDecisionStore } from "./review-decisions.js";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ACTION_ERROR_TEXT_KEYS, ActionError, LOCAL_PERSON_ACTOR_ID, isPlatformTextKey, platformErrorKind, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, permissionScopeKey, subjectKeyOf, type PermissionCaller, type PermissionCheckRequest } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type {
  AgentPluginOperation,
  AgentReviewBatchResult,
  AgentReviewDecisionInput,
  AgentReviewDecisions,
  AgentReviewObservation,
  AgentReviewReceipt,
  AgentReviewRecoveryInput,
  AgentReviewRecoveryView,
  AgentReviewRemember,
  AgentReviewRequest,
  AgentReviewRow,
  ReviewDecisionRecord,
  ReviewDecisionSource,
  ReviewNotice,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ReviewDecisionControl } from "./review-decisions.js";
import { keptUnder, type ReviewPermission } from "./review-decisions.js";
import { agentErrors } from "./errors.js";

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
  permission?: ReviewPermission;
  /** Its owner can stop asking in this conversation: a yes may say so (`remember: "conversation"`). */
  asksNoMore?: true;
}

export interface DecisionBoundary {
  /** Host-only rejection for a conversation transfer. Retain the reason on the receipt without steering the old run. */
  readonly withdrawForHandoff?: true;
  readonly submissionId?: string;
  beforeEffect?(): Promise<void>;
  /** A source can check that it still offers the pending decision when it is about to be saved. */
  beforeSave?(): Promise<void>;
  assertCurrent?(request: AgentReviewRequest): void;
  /**
   * What must still hold when a later step answered on the same card has its turn (`S-answered-together`). The call that carried the answer has
   * returned by then, so its own lifetime is no part of this; the person's session, account and rights are. Absent: the two checks above.
   */
  readonly laterSteps?: Pick<DecisionBoundary, "beforeSave" | "assertCurrent">;
}

export function returnedChoice(review_id: string, error: unknown): AgentReviewBatchResult {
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

/** A declared kind's name, as the Manifest reader takes it: lowercase words joined by hyphens. */
const DECLARED_KIND = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const ownedText = (value: unknown) => isRecord(value) && (isNonEmptyString(value.owner) && isNonEmptyString(value.key) || typeof value.literal === "string");
const fileMode = (value: unknown) => value === null || value === "100644" || value === "100755";

/**
 * A plugin's declared operation (`services.reviews`, batch 109-2): one of the asking plugin's declared kinds, the folder the platform resolved
 * for it, and a document in one of the two platform shapes with the kind's title. The platform reads no kind by name; it reads only this shape.
 */
export function isPluginOperationReview(request: { run: unknown; operation?: unknown; kind: unknown; document: unknown }): boolean {
  const { operation, document } = request;
  if (request.run !== null || !isRecord(operation) || !isRecord(document) || request.kind !== document.kind) return false;
  if (!isNonEmptyString(operation.operation_id) || !isNonEmptyString(operation.workspace_id) || typeof operation.kind !== "string" || !DECLARED_KIND.test(operation.kind) || operation.kind === "checkpoint-rewind"
    || operation.session_id !== undefined || typeof operation.writes_workspace !== "boolean" || !isNonEmptyString(operation.directory) || !ownedText(operation.plugin_text)
    || operation.quiet_directories !== undefined && !(Array.isArray(operation.quiet_directories) && operation.quiet_directories.every(directory => isNonEmptyString(directory)))
    || operation.reconcile_action !== undefined && !(isRecord(operation.reconcile_action) && isNonEmptyString(operation.reconcile_action.capability_id))
    || operation.source_run !== undefined && !(isRecord(operation.source_run) && isNonEmptyString(operation.source_run.session_id) && isNonEmptyString(operation.source_run.run_id))) return false;
  if (!ownedText(document.title_text) || !ownedText(document.action_text) || document.boundary_text !== undefined && !ownedText(document.boundary_text)) return false;
  const fields = (value: unknown) => Array.isArray(value) && value.every(field => isRecord(field) && ownedText(field.label_text)
    && (typeof field.value === "string" ? field.value_text === undefined : field.value === undefined && ownedText(field.value_text)));
  if (document.kind === "operation") return fields(document.fields);
  if (document.kind !== "file-changes") return false;
  return (document.fields === undefined || fields(document.fields))
    && [document.before_label_text, document.after_label_text].every(text => text === undefined || ownedText(text))
    && Array.isArray(document.files) && document.files.length > 0 && document.files.every(file => isRecord(file) && isNonEmptyString(file.path)
      && (file.before_text === null ? file.before_mode === null : typeof file.before_text === "string" && fileMode(file.before_mode) && file.before_mode !== null)
      && (file.after_text === null ? file.after_mode === null : typeof file.after_text === "string" && fileMode(file.after_mode) && file.after_mode !== null));
}

/** The plugin operation a review is, or null for a round's review or a checkpoint rewind. */
export function pluginOperationOf(request: Pick<AgentReviewRequest, "operation">): AgentPluginOperation | null {
  const operation = request.operation;
  return operation && operation.kind !== "checkpoint-rewind" && operation.session_id === undefined && isNonEmptyString(operation.workspace_id) ? operation as AgentPluginOperation : null;
}

export const pluginOperation = (request: AgentReviewRequest): string | null => pluginOperationOf(request)?.kind ?? null;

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
export function assertOwned(request: AgentReviewRequest): void {
  const operation = request.operation;
  const manual = operation?.operation_id && (operation.kind === "checkpoint-rewind" && operation.session_id && request.kind === "rewind"
    || operation.kind === "hand-work" && request.kind === "tool-operation"
    || operation.kind === "external-session" && operation.session_id && (request.kind === "operation" || request.kind === "file-changes") || isPluginOperationReview(request));
  if ((request.run === null) !== Boolean(operation) || operation && !manual) {
    throw agentErrors.review_unknown("Review requires a run or an explicit host operation", { key: "common.error.invalid" });
  }
}

export type PolicySource = Extract<ReviewDecisionSource, { kind: "policy" }>;
export type RunHold = {
  readonly grantId?: string;
  readonly scopeKey: string;
  readonly subjectKey: string;
  readonly subjectKeys: readonly string[];
  readonly capability: string;
  stopped: boolean;
  readonly stops: Map<string, { stop(): Promise<void>; claims: Set<string> }>;
};

/** Space-scoped UPS subject key (`space:<partitionId>`, matching `horizontal/permissions` and the permission contract). */
export const spaceSubjectKey = (partitionId: string): string => `space:${partitionId}`;

/**
 * The UPS revocation target a standing policy hold actually depends on: folder writes and workspace-auto tiers are stored
 * under `space:<partitionId>` (with `trust:workspace-auto` for the tier), while command rules and desktop-app grants belong
 * to the check's own subject. Keying `#runHolds` by the full target prevents default `dir:write:<folder>` holds in different
 * partitions from colliding.
 */
export function policyHoldTarget(source: PolicySource, check: PermissionCheckRequest): { readonly key: string; readonly grantId?: string; readonly scopeKey: string; readonly subjectKey: string; readonly subjectKeys: readonly string[]; readonly capability: string } {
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

export const personPermissionCaller = (_actorId: string, projectId: string | null, callId: string): PermissionCaller => ({
  principal: { kind: "human", entry: "workbench" },
  project_id: projectId,
  call_id: callId,
});

export const personListCaller = (projectId: string | null): ActionCallContext => ({
  actor_id: LOCAL_PERSON_ACTOR_ID,
  project_id: projectId,
  audience: "user",
  principal: { kind: "human", entry: "workbench" },
  permissions: [],
});

export const subjectCheckCaller = (request: AgentReviewRequest): PermissionCaller => ({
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
export const failedEffect = { code: "actions.execution_failed", text_key: "workbench.agent-review.error.effect-failed" } as const;

/** A notice as the receipt keeps it from the moment it is told: its code and its words, never a sentence already read in one language. */
export function reviewNotice(notice: QueueNotice): ReviewNotice {
  return { code: notice.code, text: noticeText(notice), ...(notice.reason ? { reason: noticeText(notice.reason) } : {}) };
}

export interface ReviewRow {
  request: AgentReviewRequest;
  receipt: AgentReviewReceipt;
  decision?: NonNullable<AgentReviewRow["decision"]>;
}
export type HistoricalDecision = Pick<AgentReviewReceipt, "status" | "decided_by" | "decided_at" | "note">;
export interface DecisionClaim {
  unknown: boolean;
  cancelled: boolean;
  responding: boolean;
  restoreMissing?: () => Promise<{ request: AgentReviewRequest; decision: HistoricalDecision | null }>;
  refreshing?: Promise<void>;
}

/** Asks the kind's reconcile action about the place an uncertain plugin operation was to change (`PluginReviewReconcileAnswer`). */
export type RecoveryObserver = (request: AgentReviewRequest) => Promise<AgentReviewObservation>;
export interface RecoveryHandler {
  inspect(observe: () => Promise<AgentReviewObservation>): Promise<AgentReviewRecoveryView>;
  resolve(input: AgentReviewRecoveryInput, observe: () => Promise<AgentReviewObservation>, control: ReviewDecisionControl): Promise<AgentReviewRecoveryView>;
}

export function deciderRow(row: ReviewRow | undefined, hasDecider: boolean): ReviewRow {
  if (!row) throw agentErrors.review_unknown("Review not found", { key: "workbench.agent-review.review-missing" });
  if (hasDecider) throw agentErrors.review_already_decided("Review already has an execution owner", { key: "common.error.invalid" });
  if (row.receipt.status !== "pending") throw agentErrors.review_already_decided("Review already decided", { key: "workbench.agent-review.cannot-decide" });
  return row;
}

export function projectDecisionReceipt(row: ReviewRow, record: ReviewDecisionRecord): void {
  row.decision = { reference: structuredClone(record.reference), decision_id: record.reference.id };
  row.receipt = {
    ...row.receipt,
    status: record.decision === "approve" ? "approved" : "rejected",
    decided_by: record.actor_id, decided_at: record.decided_at, note: record.note, source: structuredClone(record.source),
    ...(record.source.kind === "policy" && ["agent.command-rule", "agent.mcp-tool", "agent.action-rule"].includes(record.source.owner)
      ? { standing_rule: { set_by: record.source.set_by, set_at: record.source.set_at } } : {}),
  };
  delete row.receipt.decision_save_error;
}

/**
 * How a person's yes to this card may be kept for good: what every card offers, and what is checked when it is kept (`resolveKeptRule`). A
 * command that asks for more than its sandbox, or runs in a round that keeps no rules, is answered for this once. An ordinary app's lasting
 * yes is offered on the computer's own card (`round_allow`).
 */
export function keptAnswers({ kind, document }: AgentReviewRequest, { permission, asksNoMore }: Pick<DecisionOwner, "permission" | "asksNoMore"> = {}): readonly AgentReviewRemember[] {
  if (document.kind === "step-continuation") return asksNoMore ? ["conversation"] : [];
  if (document.kind === "command" && (document.escalate !== false || document.grants !== undefined || document.session_rule_blocked)) return [];
  if (kind !== "command" && kind !== "tool-operation" && !permission?.mcp && !permission?.action) return [];
  return [...(permission?.lasting && document.kind === "tool-operation" && document.sends ? ["sends" as const] : []), ...(permission?.lasting ? ["permanent" as const] : []), ...(kind === "command" && permission && fileRulePermissions(permission).length ? ["files" as const] : [])];
}

/** Validates standing-rule requests against proposal kind and owner permission bounds; returns the rule to persist if any. */
export function resolveKeptRule(input: AgentReviewDecisionInput, source: ReviewDecisionSource, request: AgentReviewRequest, owner: Pick<DecisionOwner, "permission" | "asksNoMore">): ReviewPermission | undefined {
  const { permission } = owner;
  if (input.lifespan === "once" && input.remember) {
    throw agentErrors.review_not_permitted("One-time approval cannot be remembered", { key: "workbench.agent-review.error.duration-conflict" });
  }
  if (input.remember === undefined) return undefined;
  if (source.kind !== "person") throw agentErrors.review_not_permitted("Only a person's explicit approval may create a standing rule", { key: "workbench.agent-review.error.person-only" });
  // An ordinary app, work handed to another plugin, and what a plugin's own review does are kept by the card's own owner before it goes on (`keepRule`).
  const app = request.kind === "tool-operation" && permission?.subject.kind === "desktop_app" && permission.capability === capability.operateSurface;
  if (input.decision !== "approve" || !keptAnswers(request, owner).includes(input.remember) && !(app && input.remember === "permanent")) {
    if (input.decision === "approve" && permission?.mcp) throw agentErrors.review_not_permitted("Tool requires confirmation on every call", { key: "workbench.agent-review.error.remember-tool" });
    if (input.decision === "approve" && request.kind === "command") throw agentErrors.capability_unavailable("This command cannot be kept that way", { key: "workbench.agent-review.error.remember-command" });
    if (input.decision === "approve" && request.kind === "tool-operation") throw agentErrors.review_not_permitted("This review does not offer standing application permission", { key: "workbench.agent-review.error.remember-app" });
    throw agentErrors.capability_unavailable("Standing approval requires a bounded command, eligible application or eligible MCP tool", { key: "workbench.agent-review.error.remember-unsupported" });
  }
  if (input.remember === "files") return fileRulePermissions(permission!)[0];
  return request.kind === "command" || permission?.mcp || permission?.action && !pluginOperation(request) ? permission : undefined;
}

/** Validates ownership and pinned reference invariants for an admitted review request. */
export function assertAdmissibleReview(request: AgentReviewRequest, authority?: ReviewAuthority): void {
  assertOwned(request);
  if (request.reference?.id !== request.review_id || request.reference.owner.kind !== "agent-review"
    || request.reference.owner.project_id !== request.project_id || request.reference.owner.plugin_id !== request.plugin_id
    || !request.reference.owner.install_id || !request.reference.version
    || authority && request.reference.owner.install_id !== authority.install_id) {
    throw agentErrors.review_unknown("Review lacks its original owner or pinned version", { key: "common.error.invalid" });
  }
}

/** The rules that cover a command with another file, each as the permission it would be kept and checked as. */
const fileRulePermissions = ({ files, download: _download, ...exact }: ReviewPermission): readonly ReviewPermission[] =>
  (files ?? []).map(({ capability: key, label, coverage }) => ({ ...exact, capability: key, lasting: { label, coverage } }));

export function policyCheckFor(permission: ReviewPermission, caller: PermissionCaller): PermissionCheckRequest {
  const trust = permission.mcp?.trust;
  return trust
    ? { scope: permission.scope, subject: { kind: "mcp", serverId: trust.serverId }, capability: capability.mcpTrustAnnotations, mcpIdentity: trust.identity, effect: "read", caller }
    : { scope: permission.scope, subject: permission.subject, capability: permission.capability, effect: permission.effect, caller, ...permission.action };
}

export function checkRequestForPolicy(permissions: UnifiedPermissionService, source: PolicySource, request: AgentReviewRequest, permission: ReviewPermission | undefined): PermissionCheckRequest | undefined {
  // A command rule is the exact command's or one that lets its file change: the one whose stored grant answered.
  if (source.owner === "agent.command-rule" && permission?.lasting) {
    return [permission, ...fileRulePermissions(permission)].map(rule => policyCheckFor(rule, subjectCheckCaller(request)))
      .find(check => { const decision = permissions.check(check); return decision.verdict === "allow" && decision.grantId === source.id; });
  }
  const fits = source.owner === "agent.desktop-app" || source.owner === "agent.browser-site" ? permission?.subject.kind === (source.owner === "agent.desktop-app" ? "desktop_app" : "browser") && permission.capability === capability.operateSurface
    : source.owner === "agent.folder-write" ? permission?.byFolder === true
    : source.owner === "agent.mcp-trust" ? !!permission?.mcp?.trust
    : source.owner === "agent.mcp-tool" ? !!permission?.mcp && !!permission.lasting
    : source.owner === "agent.action-rule" ? !!permission?.action && !!permission.lasting
    : source.owner === "agent.workspace-tier" && (permission?.lasting !== undefined || permission?.download === true || permission?.local_page === true) && !permission.mcp;
  return fits && permission ? policyCheckFor(permission, subjectCheckCaller(request)) : undefined;
}


export function isFolderWritable(permissions: UnifiedPermissionService, check: PermissionCheckRequest): boolean {
  return check.capability.startsWith(capability.dirWrite("")) && permissions.check({ ...check, folder_default: "read_write" }).verdict === "allow";
}

export function assertGrantCurrent(permissions: UnifiedPermissionService, check: PermissionCheckRequest, grantId: string): void {
  const decision = permissions.check(check);
  if (decision.verdict !== "allow" || decision.via !== "persistent_grant" || decision.grantId !== grantId) {
    throw agentErrors.review_not_permitted("Reused permission was revoked", { key: "workbench.agent-host.error.grant-revoked" });
  }
}

export function assertRuleCurrent(permissions: UnifiedPermissionService, source: PolicySource, check: PermissionCheckRequest, options?: { readonly round?: boolean }): void {
  if (source.owner === "agent.folder-write") {
    if (!isFolderWritable(permissions, check)) throw agentErrors.review_not_permitted("Read-only folder no longer allows automatic writes", { key: "workbench.agent-review.error.folder-read-only" });
    return;
  }
  if (source.owner !== "agent.workspace-tier") return assertGrantCurrent(permissions, check, source.id);
  // `operate:local-page` is `isAskedEachUse`: a flip before a step commits blocks that step, while
  // later model dispatches of an already-started round rest only on `workspace-auto` (Decision 138).
  if (!options?.round && check.capability === capability.exec("local-page") && localPagesAsked(permissions, check.caller)) {
    throw agentErrors.review_not_permitted("Local pages now require confirmation on every step", { key: "workbench.agent-review.error.automatic-off" });
  }
  const decision = permissions.check(check);
  // An efficient workspace by default has no stored grant: its answer holds until the person turns the project cautious, not when they confirm it.
  if (decision.verdict !== "allow" || !(decision.via === "persistent_grant" || decision.via === "tier_default" && (source.id === capability.workspaceAuto || decision.grantId === source.id))) {
    throw agentErrors.review_not_permitted("Project no longer allows automatic command execution", { key: "workbench.agent-review.error.automatic-off" });
  }
}

export async function rememberRuleGrant(permissions: UnifiedPermissionService, permission: ReviewPermission, request: AgentReviewRequest, actor: string, at: string): Promise<void> {
  if (!request.run && request.operation?.kind !== "hand-work" && !permission.action || !permission.lasting) return;
  await permissions.recordGrant(personPermissionCaller(actor, request.project_id, request.review_id), {
    scope: permission.scope, subjectKey: subjectKeyOf(permission.subject), capability: keptUnder(permission),
    origin: "explicit_grant", source: "approval_card", subjectLabel: { literal: permission.lasting.label },
    coverage: { ...permission.lasting.coverage, set_by: actor, set_at: at },
  }, current => {
    if (current?.effect === "deny") throw agentErrors.review_not_permitted("Current permission policy denies this operation", { key: "workbench.agent-review.error.policy-denied" });
  });
}

/** What the person lets AI do for good in one application or on one site, for a step there: the one lasting allow of it, wherever it was given. */
export async function matchSurfaceGrant(permissions: UnifiedPermissionService, projectId: string, pluginId: string, subject: Extract<PermissionSubject, { kind: "desktop_app" | "browser" }>): Promise<{ source: PolicySource; assertCurrent(): void } | undefined> {
  const scope: PermissionScope = { kind: "home" };
  const caller: PermissionCaller = {
    principal: pluginId === ASSISTANT_PLUGIN_ID ? { kind: "assistant" } : { kind: "plugin", plugin_uuid: pluginId },
    project_id: projectId,
  };
  const checkRequest: PermissionCheckRequest = { scope, subject, capability: capability.operateSurface, effect: "external_send", caller };
  const decision = permissions.check(checkRequest);
  if (decision.verdict !== "allow" || decision.via !== "persistent_grant" || !decision.grantId) return undefined;
  const listed = await permissions.listGrants(personListCaller(null), { scopeKey: permissionScopeKey(scope), subjectKey: subjectKeyOf(subject), capabilityPrefix: capability.operateSurface, effect: "allow" });
  const row = listed.items.find(item => item.grantId === decision.grantId && item.capability === capability.operateSurface);
  if (!row) return undefined;
  const still = permissions.check(checkRequest);
  if (still.verdict !== "allow" || still.grantId !== row.grantId) return undefined;
  const setBy = typeof row.coverage?.set_by === "string" ? row.coverage.set_by : LOCAL_PERSON_ACTOR_ID;
  const setAt = typeof row.coverage?.set_at === "string" ? row.coverage.set_at : row.createdAt;
  const source: PolicySource = { kind: "policy", owner: subject.kind === "browser" ? "agent.browser-site" : "agent.desktop-app", id: row.grantId, revision: 1, set_by: setBy, set_at: setAt };
  return { source, assertCurrent: () => assertGrantCurrent(permissions, checkRequest, row.grantId) };
}

export async function matchFolderGrant(permissions: UnifiedPermissionService, projectId: string, permission: ReviewPermission, now: () => Date): Promise<{ source: PolicySource; assertCurrent(): void } | undefined> {
  const check: PermissionCheckRequest = { scope: permission.scope, subject: permission.subject, capability: permission.capability, effect: permission.effect,
    caller: { principal: permission.subject.kind === "plugin" ? { kind: "plugin", plugin_uuid: permission.subject.pluginUuid } : { kind: "assistant" }, project_id: projectId } };
  if (!isFolderWritable(permissions, check)) return undefined;
  const listed = await permissions.listGrants(personListCaller(projectId), { scopeKey: permissionScopeKey(permission.scope), subjectKey: spaceSubjectKey(projectId), effect: "allow", capabilityPrefix: permission.capability });
  const grant = listed.items.find(item => item.capability === permission.capability);
  const source: PolicySource = { kind: "policy", owner: "agent.folder-write", id: grant?.grantId ?? permission.capability, revision: 1,
    set_by: LOCAL_PERSON_ACTOR_ID, set_at: grant?.createdAt ?? now().toISOString() };
  const assertCurrent = () => assertRuleCurrent(permissions, source, check);
  assertCurrent();
  return { source, assertCurrent };
}

export async function matchRuleGrant(permissions: UnifiedPermissionService, permission: ReviewPermission, sandboxed: boolean, now: () => Date): Promise<{ source: PolicySource; assertCurrent(): void } | undefined> {
  const { scope, subject } = permission;
  if (subject.kind !== "assistant" && subject.kind !== "plugin" && subject.kind !== "folder_checks") return undefined;
  // Without a working sandbox a command runs unconfined, so it is always asked: the person's lasting allows of exact commands were
  // given for sandboxed runs, and the efficient workspace tier answers only sandboxed ones (D-28, 65-0).
  if (permission.effect === "exec" && !permission.local_page && !sandboxed) return undefined;
  if (permission.byFolder && scope.kind === "partition") return matchFolderGrant(permissions, scope.partitionId, permission, now);
  if (!permission.lasting && !permission.download && !permission.local_page && !permission.mcp?.trust) return undefined;
  const files = fileRulePermissions(permission);
  if (files.length) {
    // Of what the person said of this command and of it with another file, the narrowest counts; only where they said nothing does the workspace answer.
    const said = (await permissions.listGrants(personListCaller(partitionIdOf(scope)), { scopeKey: permissionScopeKey(scope), subjectKey: subjectKeyOf(subject) })).items;
    for (const rule of [permission, ...files]) {
      const kept = said.find(row => row.capability === rule.capability);
      if (kept) return kept.effect === "allow" ? matchOneRule(permissions, rule, sandboxed, now) : undefined;
    }
  }
  return matchOneRule(permissions, permission, sandboxed, now);
}

const partitionIdOf = (scope: PermissionScope): string | null => scope.kind === "partition" ? scope.partitionId : null;

const callerOf = ({ subject, scope, mcp }: ReviewPermission): PermissionCaller => ({ project_id: partitionIdOf(scope) ?? mcp?.project ?? null,
  principal: subject.kind === "assistant" ? { kind: "assistant" } : subject.kind === "plugin" ? { kind: "plugin", plugin_uuid: subject.pluginUuid } : { kind: "system" } });

/**
 * The person's own "don't allow" of what this asks for: of the very thing, of the command with any file, or of every act of its kind by an AI. It is
 * answered no in their name, and they are not asked again.
 */
export function refusedByRule(permissions: UnifiedPermissionService, permission: ReviewPermission, now: () => Date): PolicySource | undefined {
  const { action, mcp } = permission;
  if (permission.byFolder || mcp?.trust || !action && !mcp && permission.effect !== "exec") return undefined;
  for (const rule of [permission, ...fileRulePermissions(permission)]) {
    const decision = permissions.check({ ...policyCheckFor(rule, callerOf(permission)), ...(action || mcp ? { by_agent: { undoable: false } } : {}) });
    if (decision.verdict === "deny" && decision.reasonKey === "permissions.deny.explicit") return { kind: "policy", owner: action ? "agent.action-rule" : mcp ? "agent.mcp-tool" : "agent.command-rule",
      id: keptUnder(rule), revision: 1, set_by: LOCAL_PERSON_ACTOR_ID, set_at: now().toISOString() };
  }
  return undefined;
}

/**
 * The person turned 「本机网页不逐次询问」 off: the next step on a page served from this computer is asked about like one on any other site.
 * What was done goes on: the switch is looked at for each step (`isAskedEachUse`) and is not what a round rests on.
 */
const localPagesAsked = (permissions: UnifiedPermissionService, caller: PermissionCaller): boolean =>
  permissions.check({ scope: { kind: "home" }, subject: { kind: "assistant" }, capability: capability.operateLocalPage, effect: "external_send", caller }).verdict === "deny";

async function matchOneRule(permissions: UnifiedPermissionService, permission: ReviewPermission, sandboxed: boolean, now: () => Date): Promise<{ source: PolicySource; assertCurrent(): void } | undefined> {
  const { scope, subject } = permission;
  if (subject.kind !== "assistant" && subject.kind !== "plugin" && subject.kind !== "folder_checks") return undefined;
  const caller = callerOf(permission), projectId = caller.project_id;
  if (!projectId && !permission.action) return undefined;
  const check = policyCheckFor(permission, caller);
  if (permission.local_page && localPagesAsked(permissions, caller)) return undefined;
  const decision = permissions.check(check);
  if (decision.verdict !== "allow" || permission.standing_only && decision.via !== "persistent_grant") return undefined;
  const owner = decision.via === "persistent_grant"
    ? permission.mcp?.trust ? "agent.mcp-trust" : permission.mcp ? "agent.mcp-tool" : permission.action ? "agent.action-rule" : "agent.command-rule"
    : !permission.mcp && decision.via === "tier_default" && (sandboxed || permission.local_page) ? "agent.workspace-tier" : undefined;
  if (!owner) return undefined;
  if (owner === "agent.workspace-tier" && !decision.grantId && projectId) {
    const source: PolicySource = { kind: "policy", owner, id: capability.workspaceAuto, revision: 1, set_by: "molis-work", set_at: now().toISOString() };
    return { source, assertCurrent: () => assertRuleCurrent(permissions, source, check) };
  }
  // An action's allow may be kept for the project or for every one, for this AI or for all of them.
  const listed = await permissions.listGrants(personListCaller(projectId), permission.action ? { effect: "allow" } : { scopeKey: permissionScopeKey(scope), effect: "allow",
    ...(owner !== "agent.workspace-tier" ? { subjectKey: subjectKeyOf(check.subject), capabilityPrefix: check.capability }
      : { subjectKey: spaceSubjectKey(projectId!), capabilityPrefix: capability.workspaceAuto }) });
  const grant = listed.items.find(item => item.grantId === decision.grantId);
  if (!grant) return undefined;
  const setBy = owner !== "agent.workspace-tier" && typeof grant.coverage?.set_by === "string" ? grant.coverage.set_by : LOCAL_PERSON_ACTOR_ID;
  const setAt = owner !== "agent.workspace-tier" && typeof grant.coverage?.set_at === "string" ? grant.coverage.set_at : grant.createdAt;
  const source: PolicySource = { kind: "policy", owner, id: grant.grantId, revision: 1, set_by: setBy, set_at: setAt };
  const assertCurrent = () => assertRuleCurrent(permissions, source, check);
  assertCurrent();
  return { source, assertCurrent };
}

export async function projectReviewDecisions(
  reviewId: string,
  rows: ReadonlyMap<string, ReviewRow>,
  claims: ReadonlyMap<string, DecisionClaim>,
  deciders: ReadonlyMap<string, DecisionOwner>,
  authorities: ReadonlyMap<string, ReviewAuthority>,
  canReadDocument: (request: AgentReviewRequest) => boolean,
): Promise<() => AgentReviewDecisions> {
  const unavailable = (code: string, key: string): AgentReviewDecisions => {
    const decision = { available: false as const, code, reason: { owner: "workbench", key } };
    return { approve: decision, reject: decision };
  };
  const row = rows.get(reviewId);
  if (!row) return () => unavailable("agent.review_unknown", "workbench.agent-review.review-missing");
  const ended = () => unavailable("agent.review_already_decided", "workbench.agent-review.cannot-decide");
  const handler = deciders.get(reviewId);
  let answerable = () => true, readable = true;
  if (row.receipt.status === "pending" && handler?.available) {
    try { answerable = await handler.available(); } catch { readable = false; }
  }
  const keep = keptAnswers(row.request, handler);
  return () => {
    if (row.receipt.status !== "pending") return ended();
    if (claims.has(reviewId)) return unavailable("agent.review_decision_pending", "workbench.agent-review.decision-saving");
    if (!handler || deciders.get(reviewId) !== handler) return unavailable("agent.capability_unavailable", "workbench.agent-review.no-owner");
    if (!readable) return unavailable("agent.capability_unavailable", "workbench.agent-review.owner-unreadable");
    let current: boolean;
    try { current = answerable(); } catch { return unavailable("agent.capability_unavailable", "workbench.agent-review.owner-unreadable"); }
    if (row.receipt.status !== "pending") return ended();
    if (!current) return unavailable("agent.pending_not_open", "workbench.agent-review.no-waiter");
    const allowed = { available: true as const };
    if (row.request.kind === "text-edit" || row.request.document.kind === "text-edit") {
      if (row.request.kind !== row.request.document.kind || !canReadDocument(row.request)) {
        return { reject: allowed, approve: { available: false, code: "agent.review_not_permitted",
          reason: { owner: "workbench", key: "workbench.agent-review.change-unavailable" } } };
      }
    }
    try { requireSynchronous(handler.assertApprovalCurrent?.()); }
    catch { return { reject: allowed, approve: { available: false, code: "agent.review_not_permitted", reason: { owner: "workbench", key: "workbench.agent-review.authority-ended" } } }; }
    if (pluginOperation(row.request) && !authorities.get(reviewId)?.holds()) {
      return { reject: allowed, approve: { available: false, code: "agent.review_not_permitted", reason: { owner: "workbench", key: "workbench.agent-review.authority-ended" } } };
    }
    // C-08: nobody can approve what cannot be read; it can still be rejected.
    if (canReadDocument(row.request)) return { reject: allowed, approve: allowed, ...(keep.length ? { keep } : {}) };
    return { reject: allowed, approve: { available: false, code: "agent.review_not_permitted", reason: { owner: "workbench", key: "workbench.agent-review.unreadable" } } };
  };
}

export interface RespondOneContext {
  readonly input: AgentReviewDecisionInput;
  readonly source: ReviewDecisionSource;
  readonly store: ReviewDecisionStore;
  readonly save: (entry: ReviewDecisionEntry) => Promise<ReviewDecisionSave>;
  readonly boundary?: DecisionBoundary;
  readonly permissions: () => UnifiedPermissionService;
  readonly isClosed: () => boolean;
  readonly now: () => Date;
  readonly claims: Map<string, DecisionClaim>;
  readonly deciders: ReadonlyMap<string, DecisionOwner & { respond: (input: AgentReviewDecisionInput, commit: ReviewDecisionCommit) => Promise<AgentReviewReceipt> }>;
  readonly authorities: ReadonlyMap<string, ReviewAuthority>;
  readonly consumed: Set<string>;
  readonly pending: (reviewId: string) => ReviewRow;
  readonly decisions: (reviewId: string) => Promise<AgentReviewDecisions>;
  readonly projectDecision: (record: ReviewDecisionRecord) => void;
  readonly restoreRecordedDecision: (saved: Extract<ReviewDecisionSave, { state: "conflict" }>) => void;
  readonly deliveryFailed: (reviewId: string, message: QueueNotice) => AgentReviewReceipt;
  readonly rememberFailed: (reviewId: string, message: QueueNotice) => void;
  readonly receipt: (reviewId: string) => AgentReviewReceipt | null;
}

export async function executeRespondOne(ctx: RespondOneContext) {
  const { input, source, store, save, boundary, claims, deciders, authorities, consumed } = ctx;
  const row = ctx.pending(input.review_id), request = row.request;
  if (input.version !== request.reference.version) throw agentErrors.review_version_changed("Review proposal version changed", { key: "workbench.agent-review.error.proposal-changed" });
  // What the card lists beside its own is answered as it stood there, all of it or none.
  if (input.later && (input.later.length !== (request.later?.length ?? 0) || !request.later?.every(step => input.later!.some(answer => answer.step_id === step.step_id && answer.version === step.version))))
    throw agentErrors.review_version_changed("The later steps are not the ones the card listed", { key: "workbench.agent-review.error.proposal-changed" });
  if (claims.has(input.review_id)) throw agentErrors.review_decision_pending("Review decision is being saved or checked", { key: "workbench.agent-review.decision-saving" });
  const handler = deciders.get(input.review_id);
  if (!handler) throw agentErrors.capability_unavailable("Review has no active decision handler", { key: "workbench.agent-review.no-owner" });
  const decision = (await ctx.decisions(input.review_id))[input.decision];
  if (!decision.available) {
    const refuse = agentErrors[decision.code.slice("agent.".length) as keyof typeof agentErrors];
    const key = "key" in decision.reason ? decision.reason.key : "workbench.agent-review.cannot-decide";
    throw refuse("Review cannot accept this decision", { key }, { review_decision: decision });
  }
  if (input.folder !== undefined && !(request.document.kind === "tool-operation" && request.document.folders?.items.some(item => item.workspace_id === input.folder)))
    throw agentErrors.answer_invalid("The card offered no such folder", { key: "workbench.agent-host.error.handout-folder" });
  const permission = handler.permission;
  const keptRule = resolveKeptRule(input, source, request, handler);
  await boundary?.beforeEffect?.();
  const answerable = await handler.available?.();
  ctx.pending(input.review_id);
  if (claims.has(input.review_id)) throw agentErrors.review_decision_pending("Another decision is being saved", { key: "workbench.agent-review.decision-saving" });
  const claim: DecisionClaim = { unknown: false, cancelled: false, responding: true }; claims.set(input.review_id, claim);
  let committed = false;
  const assertCurrent = () => {
    requireSynchronous(boundary?.assertCurrent?.(request));
    if (!claim.responding) throw agentErrors.pending_not_open("Decision submission already ended", { key: "workbench.agent-review.cannot-decide" });
    if (claim.cancelled) throw agentErrors.pending_not_open("Operation cancelled while saving the decision", { key: "workbench.agent-review.error.cancelled-during-save" });
    if (ctx.isClosed()) throw agentErrors.pending_not_open("Review queue closed before delivery", { key: "workbench.agent-review.error.closed-during-save" });
    if (input.decision === "approve") requireSynchronous(handler.assertApprovalCurrent?.());
    if (input.decision === "approve" && permission?.mcp) {
      const allowed = ctx.permissions().check({ ...permission, caller: subjectCheckCaller(request) });
      if (allowed.verdict === "deny" || permission.mcp.trust && allowed.verdict !== "allow") {
        throw agentErrors.review_not_permitted("Current permission policy denies this operation", { key: "workbench.agent-review.error.policy-denied" });
      }
    }
    if (input.decision === "approve" && pluginOperation(request) && !authorities.get(input.review_id)?.holds()) throw agentErrors.review_not_permitted("The original installation lost execution authority", { key: "workbench.agent-review.authority-ended" });
  };
  const control = { beforeEffect: async () => { await boundary?.beforeEffect?.(); if (input.decision === "approve") await handler.beforeApprovalEffect?.(); }, assertCurrent };
  const commit: ReviewDecisionCommit = Object.assign(async (assertOwnerCurrent?: () => void) => {
    if (committed) throw agentErrors.review_already_decided("Decision already saved", { key: "workbench.agent-review.cannot-decide" });
    if (input.decision === "approve" && input.lifespan === "once" && source.kind === "person") {
      const target = permission ?? reviewKindPermission(request);
      const recorded = await ctx.permissions().recordGrant(personPermissionCaller(input.actor_id, request.project_id, request.review_id), {
        scope: target.scope, subjectKey: subjectKeyOf(target.subject), capability: target.capability,
        origin: "explicit_grant", source: "approval_card", lifespan: "once", call_id: request.review_id,
      });
      const checked = ctx.permissions().check({
        scope: target.scope, subject: target.subject, capability: target.capability,
        effect: target.effect, caller: subjectCheckCaller(request), once_grant_id: recorded.grantId, ...permission?.action,
      });
      if (checked.verdict !== "allow") throw agentErrors.review_not_permitted("Permission policy denied execution", { key: "workbench.agent-review.error.policy-denied" });
    }
    const assertAnswerable = () => {
      assertCurrent();
      requireSynchronous(assertOwnerCurrent?.());
      if (answerable && !answerable()) throw agentErrors.pending_not_open("Original execution wait ended", { key: "workbench.agent-review.no-waiter" });
    };
    const saveControl = {
      beforeEffect: async () => { await control.beforeEffect(); await boundary?.beforeSave?.(); },
      assertCurrent: () => {
        assertAnswerable();
        if (ctx.pending(input.review_id).request.reference.version !== input.version) throw agentErrors.review_version_changed("Review proposal changed before commit", { key: "workbench.agent-review.error.proposal-changed" });
        if (claims.get(input.review_id) !== claim || deciders.get(input.review_id) !== handler) throw agentErrors.pending_not_open("Original execution wait ended", { key: "workbench.agent-review.no-waiter" });
      },
    };
    const saved = await save({ request, control: saveControl, record: { reference: request.reference, decision: input.decision,
      actor_id: input.actor_id, decided_at: ctx.now().toISOString(), note: input.note ?? null, source } });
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
      ctx.restoreRecordedDecision(saved); throw agentErrors.review_already_decided("Stored decision cannot be delivered twice", { key: "workbench.agent-review.error.already-saved" });
    }
    committed = true;
    ctx.projectDecision(saved.record);
    try { assertAnswerable(); }
    catch (error) { ctx.deliveryFailed(input.review_id, { code: "actions.delivery_unknown", text_key: "workbench.agent-review.error.delivery-unknown" }); throw error; }
    return ctx.receipt(input.review_id)!;
  }, { source, assertCurrent, effect: <T>(write: () => Promise<T>, assertOwnerCurrent?: () => void) => store.withControl({ ...control,
    assertCurrent: () => { assertCurrent(); requireSynchronous(assertOwnerCurrent?.()); },
  }, write) });
  try {
    const receipt = await handler.respond(input, commit);
    if (committed && (receipt.delivery_error || receipt.effect_error !== null) && row.receipt.status === "approved") consumed.add(input.review_id);
    if (keptRule && committed && !receipt.delivery_error && !receipt.effect_error) {
      try { assertCurrent(); await rememberRuleGrant(ctx.permissions(), keptRule, request, input.actor_id, row.receipt.decided_at!); }
      catch { ctx.rememberFailed(input.review_id, { code: "agent.review_not_permitted", text_key: "workbench.agent-review.error.remember-changed" }); }
    }
    return { receipt: ctx.receipt(input.review_id)! };
  } catch (error) {
    if (!committed) throw error;
    consumed.add(input.review_id);
    return { error, receipt: ctx.receipt(input.review_id)! };
  } finally { claim.responding = false; if (!claim.unknown && claims.get(input.review_id) === claim) claims.delete(input.review_id); }
}

/** Each owner waits for its own in-flight work on close. Concurrent reads of one project share the same refresh. */
export function reviewRefresh(pending: Map<string, Promise<void>>, closed: () => boolean, refresh: (projectId: string) => Promise<void>) {
  return (projectId: string) => {
    if (closed()) return Promise.resolve();
    const previous = pending.get(projectId);
    if (previous) return previous;
    const work = refresh(projectId).finally(() => pending.delete(projectId));
    pending.set(projectId, work);
    return work;
  };
}
