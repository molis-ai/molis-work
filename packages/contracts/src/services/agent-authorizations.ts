import type { ActionDefinition, ActionSchema, ExactActionReference } from "../platform/actions.js";
import { inputSchemaFor } from "../platform/action-input.js";
import { objectSchema as object } from "../platform/object-schema.js";
import type { ReviewDecisionSource } from "../platform/reviews.js";
import type { AgentDelegationMode } from "./agent-delegations.js";
import { DELEGATION_KEEP_SCHEMA, type AgentDelegationCandidate, type AgentDelegationNarrowInput } from "./agent-delegation-actions.js";

export const AUTHORIZATION_OWNERS = ["work-delegation", "desktop-app", "command", "browser", "mcp-client", "assistant-policy", "uninstalled-plugin", "unsandboxed-commands"] as const;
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
  | { readonly owner: "desktop-app" | "command" | "browser" | "mcp-client" | "uninstalled-plugin" | "unsandboxed-commands"; readonly kind: "revoke" }
  | { readonly owner: "assistant-policy"; readonly kind: "confirm" | "disable" }
);

const id = { type: "string", minLength: 1, maxLength: 2400 } as const;
const revision = { type: "string", maxLength: 300 } as const;
const owner = { enum: AUTHORIZATION_OWNERS } as const;
const key = { owner, id } as const;
const mutation = <const O extends ActionSchema, const K extends ActionSchema>(owner: O, kind: K) => object({ ...key, owner, kind, expected: revision });
export const AGENT_AUTHORIZATIONS_PROVIDER_ID = "system.agent-authorizations";
function action<I, O>(name: string, title: string, operation: "command" | "query", input_schema: ActionSchema): ActionDefinition<I, O> {
  return { capability_id: name, provider_id: AGENT_AUTHORIZATIONS_PROVIDER_ID, operation, action: { title, description: title, scope: "home",
    audiences: ["user"], permissions: [], subject_kinds: [], scheduling: "concurrent", kind: operation === "query" ? "query" : "operation",
    effect: operation === "query" ? "read" : "local_write", input_schema, output_schema: { type: "object" } } };
}
export const agentAuthorizationActions = {
  list: action<AuthorizationFilter, AuthorizationList>("agent.authorizations.list", "List authorizations", "query",
    inputSchemaFor<AuthorizationFilter>()(object({ project_id: { anyOf: [id, { type: "null" }] }, owners: { type: "array", uniqueItems: true, items: owner }, client_id: id }, []))),
  read: action<AuthorizationKey, AuthorizationDetail>("agent.authorizations.read", "Read authorization details", "query", inputSchemaFor<AuthorizationKey>()(object(key))),
  change: action<AuthorizationChange, AuthorizationDetail>("agent.authorizations.change", "Restrict an authorization", "command",
    inputSchemaFor<AuthorizationChange>()({ oneOf: [
      object({ ...key, owner: { const: "work-delegation" }, kind: { const: "narrow" }, expected: revision, keep: DELEGATION_KEEP_SCHEMA }),
      mutation({ const: "work-delegation" }, { enum: ["revoke", "confirm", "read-only", "settle"] }),
      mutation({ enum: ["desktop-app", "command", "browser", "mcp-client", "uninstalled-plugin", "unsandboxed-commands"] }, { const: "revoke" }),
      mutation({ const: "assistant-policy" }, { enum: ["confirm", "disable"] }),
    ] })),
};
