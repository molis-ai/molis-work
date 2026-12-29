import { objectSchema as object } from "../platform/shared-helpers.js";
import type { ActionDefinition, ActionSchema, ExactActionReference } from "../platform/actions.js";
import { inputSchemaFor } from "../platform/action-types-meta.js";
import { TEXT_REF_SCHEMA, type TextRef } from "../platform/ui-surface-types.js";
import type { ReviewDecisionSource } from "../platform/placement-review-types.js";

// ── agent-delegation-actions.ts ──

export type AgentDelegationActionChoice = {
  readonly action: ExactActionReference;
} & (
  | { readonly kind: "objects"; readonly operations: readonly { key: string; targets: readonly { key: string; ids: readonly string[] }[] }[] }
  | { readonly kind: "exact"; readonly input: Record<string, unknown> }
);

export interface AgentDelegationWorkChoice {
  readonly work_id: string;
  readonly lifetime: "work" | "ongoing";
}

export interface AgentDelegationProposal extends AgentDelegationWorkChoice {
  readonly choices: readonly AgentDelegationActionChoice[];
}

export interface AgentDelegationGrantInput extends AgentDelegationProposal {
  readonly expected_version: number;
  readonly candidate_digest: string;
  readonly mode: AgentDelegationMode;
  readonly expires_at: string | null;
}

export interface AgentDelegationToken {
  /** Optional observation version (informational for narrowing/revoking/settling; `grant` keeps strict CAS). */
  readonly expected_version?: number;
  readonly id: string;
  readonly revision?: number;
}

export interface AgentDelegationUpdateInput extends AgentDelegationWorkChoice, AgentDelegationToken {}

export interface AgentDelegationNarrowInput extends AgentDelegationUpdateInput {
  readonly keep: readonly {
    scope_index: number;
    operations?: readonly { row_index: number; targets: readonly { key: string; ids: readonly string[] }[] }[];
  }[];
  readonly mode: AgentDelegationMode;
  readonly expires_at: string | null;
}

export interface AgentDelegationModeInput extends AgentDelegationUpdateInput {
  readonly mode: "read-only" | "confirm";
}

/** Resolved labels are for display only. Each range shown is tied to its exact action and complete operation row. */
export interface AgentDelegationCandidate {
  readonly action: ExactActionReference;
  readonly title: string;
  readonly provider_title: string;
  readonly state: "ready" | "unavailable";
  readonly reason?: string;
  /** Complete canonical parameters, returned only to the trusted person after secret screening. */
  readonly exact_parameters?: string;
  readonly operations?: readonly {
    key: string; title: string; title_text?: TextRef;
    targets: readonly { key: string; title: string; title_text?: TextRef; values: readonly { id: string; label: string | TextRef }[] }[];
  }[];
}

export interface AgentDelegationProjection {
  readonly storage_version: number;
  readonly lifecycle: "open" | "ending" | "ended";
  readonly cancellation_pending: boolean;
  readonly selection: {
    readonly id: string;
    readonly revision: number;
    readonly mode: AgentDelegationMode;
    readonly expires_at: string | null;
    readonly revoked_at: string | null;
  } | null;
}

export interface AgentDelegationPreparation extends AgentDelegationProjection {
  readonly candidate_digest: string;
  readonly candidates: readonly AgentDelegationCandidate[];
}

const delegationId = { type: "string", minLength: 1, maxLength: 300 } as const;
const number = { type: "integer", minimum: 1 } as const;
const mode = { type: "string", enum: ["read-only", "confirm", "automatic"] } as const;
const date = { anyOf: [{ type: "string", format: "date-time" }, { type: "null" }] } as const;
const digest = { type: "string", pattern: "^[a-f0-9]{64}$" } as const;
const delegationAction = object({ capability_id: delegationId, provider_id: delegationId });
const target = object({ key: delegationId, ids: { type: "array", minItems: 1, uniqueItems: true, items: { type: "string", maxLength: 300 } } });
const targets = { type: "array", minItems: 1, items: target } as const;
const choices = { type: "array", items: { oneOf: [
  object({ action: delegationAction, kind: { const: "exact" }, input: { type: "object" } }),
  object({ action: delegationAction, kind: { const: "objects" }, operations: { type: "array", minItems: 1, items: object({ key: delegationId, targets }) } }),
] } } as const;
const at = { work_id: delegationId, lifetime: { type: "string", enum: ["work", "ongoing"] } } as const;
const proposal = { ...at, choices } as const;
const grant = { ...proposal, expected_version: { type: "integer", minimum: 0 }, candidate_digest: digest, mode, expires_at: date } as const;
const token = { expected_version: number, id: delegationId, revision: number } as const;
const label = { anyOf: [{ type: "string" }, TEXT_REF_SCHEMA] } as const;
const candidateTarget = { type: "object", required: ["key", "title", "values"], properties: {
  key: delegationId, title: { type: "string" }, title_text: TEXT_REF_SCHEMA, values: { type: "array", items: object({ id: { type: "string", maxLength: 300 }, label }) },
} } as const;
const candidateOperation = { type: "object", required: ["key", "title", "targets"], properties: {
  key: delegationId, title: { type: "string" }, title_text: TEXT_REF_SCHEMA, targets: { type: "array", items: candidateTarget },
} } as const;
const index = { type: "integer", minimum: 0 } as const;
export const DELEGATION_KEEP_SCHEMA = { type: "array", items: { type: "object", required: ["scope_index"], properties: {
  scope_index: index, operations: { type: "array", minItems: 1, items: object({ row_index: index, targets }) },
} } } as const;
const projection = {
  storage_version: grant.expected_version, lifecycle: { type: "string", enum: ["open", "ending", "ended"] },
  cancellation_pending: { type: "boolean" },
  selection: { anyOf: [{ type: "null" }, object({ id: delegationId, revision: number, mode, expires_at: date, revoked_at: date })] },
};
const selectionOutput = object(projection);
const prepareOutput = object({ ...projection, candidate_digest: digest, candidates: { type: "array",
  items: { type: "object", required: ["action", "title", "provider_title", "state"], properties: {
    action: delegationAction, title: { type: "string" }, provider_title: { type: "string" }, state: { type: "string", enum: ["ready", "unavailable"] },
    reason: { type: "string" }, exact_parameters: { type: "string" }, operations: { type: "array", items: candidateOperation },
  } },
} });

export const AGENT_DELEGATIONS_PROVIDER_ID = "system.agent-delegations";

function definition<I, O>(name: string, title: string, description: string, operation: "query" | "command", input_schema: ActionSchema, output_schema: ActionSchema): ActionDefinition<I, O> {
  return { capability_id: name, operation, provider_id: AGENT_DELEGATIONS_PROVIDER_ID, action: {
    title, description, kind: operation === "query" ? "query" : "operation", scope: "home", effect: operation === "query" ? "read" : "local_write",
    // The Assistant's work and its delegations are the person's, not a space's: no plugin reads them through the agent route (batch 113 P3).
    scheduling: "concurrent", audiences: operation === "query" ? ["user", "agent"] : ["user"], space: "home", permissions: [], subject_kinds: [], input_schema, output_schema,
  } };
}

export const agentDelegationActions = {
  prepare: definition<AgentDelegationProposal, AgentDelegationPreparation>("agent.delegations.prepare", "Review access options", "List limited operations and target summaries that can be granted for this work and the proposed actions. Do not change existing permissions.", "query", inputSchemaFor<AgentDelegationProposal>()(object(proposal)), prepareOutput),
  grant: definition<AgentDelegationGrantInput, AgentDelegationProjection>("agent.delegations.grant", "Save work permissions", "After the person confirms the candidate summary, save the limited grant for this work or for ongoing use. Return the current permissions.", "command", inputSchemaFor<AgentDelegationGrantInput>()(object(grant)), selectionOutput),
  narrow: definition<AgentDelegationNarrowInput, AgentDelegationProjection>("agent.delegations.narrow", "Narrow a grant", "Narrow the saved operations or tighten the mode. Immediately invalidate outstanding permissions outside the new limits. The optional version is informational only.", "command", inputSchemaFor<AgentDelegationNarrowInput>()(object({ ...at, ...token, keep: DELEGATION_KEEP_SCHEMA, mode, expires_at: date }, ["work_id", "lifetime", "id", "keep", "mode", "expires_at"])), selectionOutput),
  revoke: definition<AgentDelegationUpdateInput, AgentDelegationProjection>("agent.delegations.revoke", "Revoke a grant", "Immediately revoke this work-specific or ongoing grant and block governed operations that have not been dispatched. The optional version is informational only.", "command", inputSchemaFor<AgentDelegationUpdateInput>()(object({ ...at, ...token }, ["work_id", "lifetime", "id"])), selectionOutput),
  settle: definition<AgentDelegationUpdateInput, AgentDelegationProjection>("agent.delegations.settle", "Check the original cancellation receipt", "Recheck the original run's cancellation receipt after a stop or revocation. Update the pending status only once the outcome is confirmed.", "command", inputSchemaFor<AgentDelegationUpdateInput>()(object({ ...at, ...token }, ["work_id", "lifetime", "id"])), selectionOutput),
  mode: definition<AgentDelegationModeInput, AgentDelegationProjection>("agent.delegations.mode", "Restrict the work permission mode", "Restrict this work to read-only assistance or confirmation before changes. Stop using broader automatic permissions immediately.", "command", inputSchemaFor<AgentDelegationModeInput>()(object({ ...at, ...token, mode: { type: "string", enum: ["read-only", "confirm"] } }, ["work_id", "lifetime", "id", "mode"])), selectionOutput),
};

// ── agent-authorizations.ts ──

export const AUTHORIZATION_OWNERS = ["work-delegation", "desktop-app", "command", "browser", "mcp-client", "assistant-policy", "uninstalled-plugin", "unsandboxed-commands", "voice-transcription", "unattended-work", "plugin-handover", "trial-renewal"] as const;
export type AuthorizationOwner = typeof AUTHORIZATION_OWNERS[number];
export type AuthorizationChangeKind = "narrow" | "revoke" | "confirm" | "read-only" | "disable" | "settle";
export type AuthorizationStatus = "active" | "restricted" | "revoked" | "expired" | "ended" | "unavailable" | "settling";

export interface AuthorizationKey { readonly owner: AuthorizationOwner; readonly id: string }
export interface AuthorizationFilter { readonly project_id?: string | null; readonly owners?: readonly AuthorizationOwner[]; readonly client_id?: string }
export interface AuthorizationEntry extends AuthorizationKey {
  readonly expected: string;
  readonly project_id: string | null;
  readonly title: string;
  readonly actor: string;
  readonly scope: readonly string[];
  readonly mode: AgentDelegationMode;
  readonly lifetime: "work" | "ongoing" | "conversation";
  readonly expires_at: string | null;
  readonly status: AuthorizationStatus;
  readonly source: ReviewDecisionSource | null;
  readonly recent_use_at: string | null;
  readonly changes: readonly AuthorizationChangeKind[];
  readonly reason?: string;
}
export interface AuthorizationList {
  readonly entries: readonly AuthorizationEntry[];
  readonly owners: readonly { owner: AuthorizationOwner; state: "complete" | "failed"; reason?: string }[];
  readonly clients: readonly { id: string; title: string }[];
}
export type AuthorizationDetail = AuthorizationEntry & {
  readonly availability?: "available" | "unavailable" | "unknown";
  readonly action?: ExactActionReference;
  readonly candidates?: readonly (Pick<AgentDelegationCandidate, "title" | "state" | "reason" | "exact_parameters" | "operations"> & { scope_index: number })[];
};
export type AuthorizationChange = AuthorizationKey & { readonly expected: string } & (
  | { readonly owner: "work-delegation"; readonly kind: "narrow"; readonly keep: AgentDelegationNarrowInput["keep"] }
  | { readonly owner: "work-delegation"; readonly kind: "revoke" | "confirm" | "read-only" | "settle" }
  | { readonly owner: "desktop-app" | "command" | "browser" | "mcp-client" | "uninstalled-plugin" | "unsandboxed-commands" | "voice-transcription" | "unattended-work" | "plugin-handover" | "trial-renewal"; readonly kind: "revoke" }
  | { readonly owner: "assistant-policy"; readonly kind: "confirm" | "disable" }
);

const authId = { type: "string", minLength: 1, maxLength: 2400 } as const;
const revision = { type: "string", maxLength: 300 } as const;
const owner = { enum: AUTHORIZATION_OWNERS } as const;
const key = { owner, id: authId } as const;
const mutation = <const O extends ActionSchema, const K extends ActionSchema>(owner: O, kind: K) => object({ ...key, owner, kind, expected: revision });
export const AGENT_AUTHORIZATIONS_PROVIDER_ID = "system.agent-authorizations";
function authAction<I, O>(name: string, title: string, operation: "command" | "query", input_schema: ActionSchema): ActionDefinition<I, O> {
  return { capability_id: name, provider_id: AGENT_AUTHORIZATIONS_PROVIDER_ID, operation, action: { title, description: title, scope: "home",
    audiences: ["user"], permissions: [], subject_kinds: [], scheduling: "concurrent", kind: operation === "query" ? "query" : "operation",
    effect: operation === "query" ? "read" : "local_write", input_schema, output_schema: { type: "object" } } };
}
export const agentAuthorizationActions = {
  list: authAction<AuthorizationFilter, AuthorizationList>("agent.authorizations.list", "List authorizations", "query",
    inputSchemaFor<AuthorizationFilter>()(object({ project_id: { anyOf: [authId, { type: "null" }] }, owners: { type: "array", uniqueItems: true, items: owner }, client_id: authId }, []))),
  read: authAction<AuthorizationKey, AuthorizationDetail>("agent.authorizations.read", "Read authorization details", "query", inputSchemaFor<AuthorizationKey>()(object(key))),
  change: authAction<AuthorizationChange, AuthorizationDetail>("agent.authorizations.change", "Restrict an authorization", "command",
    inputSchemaFor<AuthorizationChange>()({ oneOf: [
      object({ ...key, owner: { const: "work-delegation" }, kind: { const: "narrow" }, expected: revision, keep: DELEGATION_KEEP_SCHEMA }),
      mutation({ const: "work-delegation" }, { enum: ["revoke", "confirm", "read-only", "settle"] }),
      mutation({ enum: ["desktop-app", "command", "browser", "mcp-client", "uninstalled-plugin", "unsandboxed-commands", "voice-transcription", "unattended-work", "plugin-handover", "trial-renewal"] }, { const: "revoke" }),
      mutation({ const: "assistant-policy" }, { enum: ["confirm", "disable"] }),
    ] })),
};

// ── agent-delegations.ts ──

export type AgentDelegationMode = "read-only" | "confirm" | "automatic";

/** Resolved by the work/installation owner, never copied from an action's business input. */
export interface AgentDelegationExecutor {
  readonly plugin_id: string;
  readonly install_id: string;
  readonly installation_generation: string;
  readonly role_id: string;
}

/** A stable work identity. Its owner verifies the original Session on every Run; a work may precede its first Session. */
export type AgentDelegationSubject = {
  readonly actor_id: string;
  readonly project_id: string | null;
  readonly executor: AgentDelegationExecutor;
} & (
  | { readonly kind: "work"; readonly work: { readonly owner_id: string; readonly id: string } }
  | { readonly kind: "ongoing" }
);

export interface AgentDelegationTargetOwner {
  readonly provider_id: string;
  readonly installation_generation: string;
  readonly kind: string;
}

export interface AgentDelegationOperationScope {
  readonly key: string;
  /** All targets in one row are required together. Several rows never combine their columns. */
  readonly targets: Readonly<Record<string, {
    /** null is only the declaration's explicit empty-string constant, not an unknown owner. */
    readonly owner: AgentDelegationTargetOwner | null;
    readonly ids: readonly string[];
  }>>;
}

export interface AgentActionDelegationScope {
  readonly kind: "action-objects";
  readonly action: ExactActionReference;
  readonly operations: readonly AgentDelegationOperationScope[];
}

/** The original owner supplies every identity and canonical JSON field; display names cannot form an identity. */
export type AgentExactDelegationScope = {
  readonly input_json: string;
} & (
  | { readonly kind: "action-exact"; readonly action: ExactActionReference }
  | { readonly kind: "command-exact"; readonly workspace_id: string; readonly workspace_path: string }
);

export type AgentDelegationScope = AgentActionDelegationScope | AgentExactDelegationScope;

/** A single current choice per subject; retained predecessors explain history and never add permissions. */
export interface AgentDelegationSelection {
  readonly id: string;
  readonly revision: number;
  readonly mode: AgentDelegationMode;
  readonly scopes: readonly AgentDelegationScope[];
  readonly expires_at: string | null;
  readonly granted_by: string;
  readonly granted_at: string;
  readonly revoked_at: string | null;
  readonly supersedes: string | null;
}

/** Owner snapshot. Storage revision is not a work epoch or a delegation revision. Detail reads may expose scopes. */
export interface AgentDelegationState {
  readonly subject: AgentDelegationSubject;
  readonly storage_version: number;
  readonly epoch: string;
  readonly lifecycle: "open" | "ending" | "ended";
  readonly ended_at: string | null;
  readonly ended_reason: string | null;
  readonly selection_id: string | null;
  readonly selections: readonly AgentDelegationSelection[];
}

// ── agent-history.ts ──

/**
 * One round of a saved conversation as another device reads it: read from the same events by the same projection as a round of its own,
 * with nothing that could act on it. No execution handles, grants, folders or setup.
 */
export interface AgentSavedHistoryRun extends Pick<import("./agent-host-run-view.js").AgentRunView, "ref" | "phase" | "started_at" | "ended_at" | "turns" | "activity" | "error_code" | "stop_reason" | "stop_category" | "model_failure" | "turn_changes"> {
  /** The opening turn holds the person's own words. False: the round was not opened by words of theirs, and that turn is empty. */
  readonly requested: boolean;
  /** What the person sent the round with, by name; what is in them is for the model and is not in a transcript, nor is what the platform or a plugin added. */
  readonly materials: readonly { readonly material_id: string; readonly title?: string }[];
  /** How the check after each write ended, by its own receipt; `unreadable`: there was one, and its receipt could not be read. */
  readonly write_checks: readonly (Pick<import("./agent-host-run-view.js").AgentWriteCheckResult, "call_id" | "exit_code" | "timed_out" | "cancelled"> | { readonly call_id: string; readonly unreadable: true })[];
}
/** A passive, portable view of canonical saved SDK history. */
export interface AgentSavedHistoryView { runs: AgentSavedHistoryRun[] }
