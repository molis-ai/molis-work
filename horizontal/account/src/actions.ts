import type { ActionDefinition, ActionProviderRegistration, ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AccountSessionManager } from "./session-types.js";
import schemas from "./upstream/schemas.json" with { type: "json" };
import type { AccountOperationInput } from "@molis-ai/molis-work-contracts/services/account";
import { accountManagementActions } from "./management-actions.js";
import { accountErrors } from "./errors.js";
import { expandAccountSchema, isRecord } from "./operations.js";
export const ACCOUNT_PROVIDER_ID = "system.account";
export const ACCOUNT_PERMISSIONS = ["account:read", "account:write"] as const;
const schema = (name: keyof typeof schemas.$defs) => expandAccountSchema(schemas.$defs[name]) as Record<string, unknown>;
const profileSchema = schema("ProfileUpdateRequest");
const profileInput = { ...profileSchema, properties: { ...profileSchema.properties as Record<string, unknown>, idempotencyKey: { type: "string", minLength: 16, maxLength: 128, pattern: "^[ -~]+$" } }, required: [...profileSchema.required as string[], "idempotencyKey"] };
const metadata = { scope: "home", audiences: ["user"], subject_kinds: [], scheduling: "concurrent" } as const;
function isOperationInput(value: unknown): value is AccountOperationInput {
  if (!isRecord(value)) return false;
  const { params, query, idempotencyKey } = value;
  return (params === undefined || (isRecord(params) && Object.values(params).every(item => typeof item === "string")))
    && (query === undefined || (isRecord(query) && Object.values(query).every(item => typeof item === "string" || typeof item === "number")))
    && (idempotencyKey === undefined || typeof idempotencyKey === "string");
}
export const accountActions = {
  methods: { capability_id: "account.login-methods.read", operation: "query", action: { ...metadata,
    title: "Read login methods", description: "Read login methods and verification status for the current Molis account, returning masked labels only without passwords or credentials.", kind: "query", effect: "read", permissions: [ACCOUNT_PERMISSIONS[0]], input_schema: schema("Empty"), output_schema: schema("LoginMethodsView") } },
  profile: { capability_id: "account.profile.update", operation: "command", action: { ...metadata,
    title: "Update profile", description: "Update the current Molis account display name or avatar using the observed version; updates the shared profile across both products.", kind: "operation", effect: "external_send", permissions: [ACCOUNT_PERMISSIONS[1]], input_schema: profileInput, output_schema: schema("UserView") } },
} as const satisfies Record<string, ActionDefinition>;
export function accountActionProvider(session: () => AccountSessionManager): ActionProviderRegistration {
  return { provider: { provider_id: ACCOUNT_PROVIDER_ID, kind: "system", title: "Molis Account", title_text: { owner: "workbench", key: "workbench.provider.account" } }, definitions: [...Object.values(accountActions), ...accountManagementActions.map(item => item.definition)],
    handlers: [...Object.entries(accountActions).map(([name, definition]) => ({ capability_id: definition.capability_id, 
      handle: async (caller: ActionExecutionContext, input: unknown) => {
        if (!isRecord(input)) throw accountErrors.invalid_request("Invalid account action input", { key: "common.error.invalid" });
        const { idempotencyKey, ...body } = input;
        return (await session().invoke(name === "profile" ? "updateProfile" : "listLoginMethods", name === "profile" ? { body, idempotencyKey: String(idempotencyKey) } : {}, {
        signal: caller.signal, assertCurrent: () => { caller.signal?.throwIfAborted(); caller.assert_authority_current?.(); }, beforeEffect: caller.beforeEffect,
      })).data; },
    })), ...accountManagementActions.map(({ operation, definition }) => ({ capability_id: definition.capability_id, 
      handle: async (caller: ActionExecutionContext, input: unknown) => {
        if (!isOperationInput(input)) throw accountErrors.invalid_request("Invalid account operation input", { key: "common.error.invalid" });
        return (await session().invoke(operation, input, {
          signal: caller.signal, assertCurrent: () => { caller.signal?.throwIfAborted(); caller.assert_authority_current?.(); }, beforeEffect: caller.beforeEffect,
        })).data;
      },
    }))],
  };
}
