import type { ActionDefinition, ActionSchema, ExactActionReference } from "../platform/actions.js";
import { inputSchemaFor } from "../platform/action-input.js";
import { objectSchema as object } from "../platform/object-schema.js";
import { TEXT_REF_SCHEMA, type TextRef } from "../platform/ui-text.js";
import type { AgentDelegationMode } from "./agent-delegations.js";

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

const id = { type: "string", minLength: 1, maxLength: 300 } as const;
const number = { type: "integer", minimum: 1 } as const;
const mode = { type: "string", enum: ["read-only", "confirm", "automatic"] } as const;
const date = { anyOf: [{ type: "string", format: "date-time" }, { type: "null" }] } as const;
const digest = { type: "string", pattern: "^[a-f0-9]{64}$" } as const;
const action = object({ capability_id: id, provider_id: id });
const target = object({ key: id, ids: { type: "array", minItems: 1, uniqueItems: true, items: { type: "string", maxLength: 300 } } });
const targets = { type: "array", minItems: 1, items: target } as const;
const choices = { type: "array", items: { oneOf: [
  object({ action, kind: { const: "exact" }, input: { type: "object" } }),
  object({ action, kind: { const: "objects" }, operations: { type: "array", minItems: 1, items: object({ key: id, targets }) } }),
] } } as const;
const at = { work_id: id, lifetime: { type: "string", enum: ["work", "ongoing"] } } as const;
const proposal = { ...at, choices } as const;
const grant = { ...proposal, expected_version: { type: "integer", minimum: 0 }, candidate_digest: digest, mode, expires_at: date } as const;
const token = { expected_version: number, id, revision: number } as const;
const label = { anyOf: [{ type: "string" }, TEXT_REF_SCHEMA] } as const;
const candidateTarget = { type: "object", required: ["key", "title", "values"], properties: {
  key: id, title: { type: "string" }, title_text: TEXT_REF_SCHEMA, values: { type: "array", items: object({ id: { type: "string", maxLength: 300 }, label }) },
} } as const;
const candidateOperation = { type: "object", required: ["key", "title", "targets"], properties: {
  key: id, title: { type: "string" }, title_text: TEXT_REF_SCHEMA, targets: { type: "array", items: candidateTarget },
} } as const;
const index = { type: "integer", minimum: 0 } as const;
export const DELEGATION_KEEP_SCHEMA = { type: "array", items: { type: "object", required: ["scope_index"], properties: {
  scope_index: index, operations: { type: "array", minItems: 1, items: object({ row_index: index, targets }) },
} } } as const;
const projection = {
  storage_version: grant.expected_version, lifecycle: { type: "string", enum: ["open", "ending", "ended"] },
  cancellation_pending: { type: "boolean" },
  selection: { anyOf: [{ type: "null" }, object({ id, revision: number, mode, expires_at: date, revoked_at: date })] },
};
const selectionOutput = object(projection);
const prepareOutput = object({ ...projection, candidate_digest: digest, candidates: { type: "array",
  items: { type: "object", required: ["action", "title", "provider_title", "state"], properties: {
    action, title: { type: "string" }, provider_title: { type: "string" }, state: { type: "string", enum: ["ready", "unavailable"] },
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
