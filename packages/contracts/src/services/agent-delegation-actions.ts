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
  prepare: definition<AgentDelegationProposal, AgentDelegationPreparation>("agent.delegations.prepare", "查看工作权限候选", "List limited operations and target summaries that can be granted for this work and the proposed actions. Do not change existing permissions.", "query", inputSchemaFor<AgentDelegationProposal>()(object(proposal)), prepareOutput),
  grant: definition<AgentDelegationGrantInput, AgentDelegationProjection>("agent.delegations.grant", "保存工作权限", "确认候选摘要后保存本次工作或持续生效的有限委托选择，并返回最新权限投影。", "command", inputSchemaFor<AgentDelegationGrantInput>()(object(grant)), selectionOutput),
  narrow: definition<AgentDelegationNarrowInput, AgentDelegationProjection>("agent.delegations.narrow", "收窄现有权限", "收窄已保存的有限委托操作范围或收紧方式，并立即失效超出的在途许可；可选版本字段仅作观察信息。", "command", inputSchemaFor<AgentDelegationNarrowInput>()(object({ ...at, ...token, keep: DELEGATION_KEEP_SCHEMA, mode, expires_at: date }, ["work_id", "lifetime", "id", "keep", "mode", "expires_at"])), selectionOutput),
  revoke: definition<AgentDelegationUpdateInput, AgentDelegationProjection>("agent.delegations.revoke", "撤销现有权限", "立即撤销这条工作或持续委托，并拒绝尚未派出的受控操作；可选版本字段仅作观察信息。", "command", inputSchemaFor<AgentDelegationUpdateInput>()(object({ ...at, ...token }, ["work_id", "lifetime", "id"])), selectionOutput),
  settle: definition<AgentDelegationUpdateInput, AgentDelegationProjection>("agent.delegations.settle", "核对原执行停止回执", "重试核对撤权或停止时的原执行运行取消回执，确认收口后更新待结算状态。", "command", inputSchemaFor<AgentDelegationUpdateInput>()(object({ ...at, ...token }, ["work_id", "lifetime", "id"])), selectionOutput),
  mode: definition<AgentDelegationModeInput, AgentDelegationProjection>("agent.delegations.mode", "收紧权限方式", "把当前工作的权限方式收紧为只读协助或修改前确认，立即停止沿用更宽的自动执行。", "command", inputSchemaFor<AgentDelegationModeInput>()(object({ ...at, ...token, mode: { type: "string", enum: ["read-only", "confirm"] } }, ["work_id", "lifetime", "id", "mode"])), selectionOutput),
};
