import { objectSchema as object } from "../platform/shared-helpers.js";
import type { ActionDefinition, ActionSchema } from "../platform/actions.js";
import { inputSchemaFor } from "../platform/action-types-meta.js";
import type { EffectClass, PermissionAnswer } from "../platform/permissions.js";
import type { ReviewDecisionSource } from "../platform/placement-review-types.js";

/** What a stored answer is about. What has a switch of its own elsewhere (a folder, the command tier, who reads a memory) is changed there and not listed twice. */
export const AUTHORIZATION_OWNERS = ["action", "mcp-tool", "command", "plugin-handover", "unattended-work", "unsandboxed-commands", "desktop-app", "browser", "mcp-client",
  "voice-transcription", "plugin", "trial-renewal", "uninstalled-plugin"] as const;
export type AuthorizationOwner = typeof AUTHORIZATION_OWNERS[number];
/** The kinds of an AI's acts whose answer the person may choose as a whole. */
export const AUTHORIZATION_DEFAULTS = ["local_write", "external_send", "destructive"] as const satisfies readonly EffectClass[];
export type AuthorizationDefaultKind = typeof AUTHORIZATION_DEFAULTS[number];

export interface AuthorizationKey { readonly owner: AuthorizationOwner; readonly id: string }
export interface AuthorizationFilter { readonly project_id?: string | null; readonly owners?: readonly AuthorizationOwner[]; readonly client_id?: string }
/** One answer that stands: whose, about what, and what the person may make of it here (decision 143). */
export interface AuthorizationEntry extends AuthorizationKey {
  /** Changes with the answer; a change names the one it was made from. */
  readonly expected: string;
  readonly project_id: string | null;
  readonly title: string;
  readonly actor: string;
  readonly scope: readonly string[];
  readonly answer: PermissionAnswer;
  /** The answers it can be given here; none where it only stands or is taken back. */
  readonly answers: readonly PermissionAnswer[];
  /** Whether it can be taken away, back to what goes where nothing was said. A plugin's own agreements go with the plugin. */
  readonly removable: boolean;
  readonly lifetime: "ongoing" | "conversation";
  readonly source: ReviewDecisionSource | null;
  readonly recent_use_at: string | null;
  readonly reason?: string;
}
/** What goes for every act of one kind an AI does, where nothing was said about the act itself. `answer` null: the platform's own default. */
export interface AuthorizationDefault { readonly kind: AuthorizationDefaultKind; readonly answer: PermissionAnswer | null; readonly answers: readonly PermissionAnswer[] }
export interface AuthorizationList {
  readonly entries: readonly AuthorizationEntry[];
  readonly defaults: readonly AuthorizationDefault[];
  readonly clients: readonly { id: string; title: string }[];
}
/** `answer` null takes it away. A whole kind is named by `default` and has no version of its own: the last choice stands. */
export type AuthorizationChange =
  | AuthorizationKey & { readonly expected: string; readonly answer: PermissionAnswer | null }
  | { readonly default: AuthorizationDefaultKind; readonly answer: PermissionAnswer | null };

const id = { type: "string", minLength: 1, maxLength: 2400 } as const;
const owner = { enum: AUTHORIZATION_OWNERS } as const;
const answer = { enum: ["allow", "ask", "deny", null] } as const;
export const AGENT_AUTHORIZATIONS_PROVIDER_ID = "system.agent-authorizations";
function authAction<I, O>(name: string, title: string, operation: "command" | "query", input_schema: ActionSchema): ActionDefinition<I, O> {
  return { capability_id: name, provider_id: AGENT_AUTHORIZATIONS_PROVIDER_ID, operation, action: { title, description: title, scope: "home",
    audiences: ["user"], permissions: [], subject_kinds: [], scheduling: "concurrent", kind: operation === "query" ? "query" : "operation",
    effect: operation === "query" ? "read" : "local_write", input_schema, output_schema: { type: "object" } } };
}
export const agentAuthorizationActions = {
  list: authAction<AuthorizationFilter, AuthorizationList>("agent.authorizations.list", "List authorizations", "query",
    inputSchemaFor<AuthorizationFilter>()(object({ project_id: { anyOf: [id, { type: "null" }] }, owners: { type: "array", uniqueItems: true, items: owner }, client_id: id }, []))),
  /** What stands after it; `entry` null: nothing does any more. */
  change: authAction<AuthorizationChange, { readonly entry: AuthorizationEntry | null }>("agent.authorizations.change", "Change an authorization", "command",
    inputSchemaFor<AuthorizationChange>()({ oneOf: [
      object({ owner, id, expected: { type: "string", maxLength: 300 }, answer }),
      object({ default: { enum: AUTHORIZATION_DEFAULTS }, answer }),
    ] })),
};
