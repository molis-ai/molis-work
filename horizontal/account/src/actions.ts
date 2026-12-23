import type {
  ActionDefinition,
  ActionExecutionContext,
  ActionProviderRegistration,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { AccountOperationInput } from "@molis-ai/molis-work-contracts/services/account";
import { accountErrors, accountFail, accountOperation, expandAccountSchema, isRecord } from "./client.js";
import type { AccountSessionManager } from "./session-state.js";
import openapi from "./upstream/openapi.json" with { type: "json" };
import schemas from "./upstream/schemas.json" with { type: "json" };

export const ACCOUNT_PROVIDER_ID = "system.account";
export const ACCOUNT_PERMISSIONS = ["account:read", "account:write"] as const;

const schema = (name: keyof typeof schemas.$defs) =>
  expandAccountSchema(schemas.$defs[name]) as Record<string, unknown>;
const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
});
const profileSchema = schema("ProfileUpdateRequest");
const profileInput = {
  ...profileSchema,
  properties: {
    ...(profileSchema.properties as Record<string, unknown>),
    idempotencyKey: { type: "string", minLength: 16, maxLength: 128, pattern: "^[ -~]+$" },
  },
  required: [...(profileSchema.required as string[]), "idempotencyKey"],
};
const metadata = { scope: "home", audiences: ["user"], subject_kinds: [], scheduling: "concurrent" } as const;
const actionControl = (caller: ActionExecutionContext) => ({
  signal: caller.signal,
  assertCurrent: () => {
    caller.signal?.throwIfAborted();
    caller.assert_authority_current?.();
  },
  beforeEffect: caller.beforeEffect,
});

function isOperationInput(value: unknown): value is AccountOperationInput {
  if (!isRecord(value)) return false;
  const { params, query, idempotencyKey } = value;
  return (
    (params === undefined || (isRecord(params) && Object.values(params).every((item) => typeof item === "string"))) &&
    (query === undefined ||
      (isRecord(query) &&
        Object.values(query).every((item) => typeof item === "string" || typeof item === "number"))) &&
    (idempotencyKey === undefined || typeof idempotencyKey === "string")
  );
}

/** Each management operation has one action and one frozen product route. No credential operations. */
const declarations = [
  ["getTenantCreationPolicy", "account.tenant-creation-policy.read", "Read tenant creation policy"],
  ["createMyTenant", "account.tenant.create", "Create tenant"],
  ["listMyTenants", "account.tenants.list", "List my tenants"],
  ["getTenant", "account.tenant.read", "Read tenant details"],
  ["updateTenant", "account.tenant.update", "Update tenant details"],
  ["listMembers", "account.members.list", "List tenant members"],
  ["updateMemberRole", "account.member.role", "Update member role"],
  ["removeMember", "account.member.remove", "Remove tenant member"],
  ["leaveTenant", "account.tenant.leave", "Leave tenant"],
  ["createInvitation", "account.invitation.create", "Invite tenant member"],
  ["listTenantInvitations", "account.tenant-invitations.list", "List tenant invitations"],
  ["revokeInvitation", "account.invitation.revoke", "Revoke tenant invitation"],
  ["listMyInvitations", "account.invitations.list", "List received invitations"],
  ["acceptInvitation", "account.invitation.accept", "Accept tenant invitation"],
  ["declineInvitation", "account.invitation.decline", "Decline tenant invitation"],
  ["createOwnershipTransfer", "account.ownership.create", "Start ownership transfer"],
  ["listOwnershipTransfers", "account.ownership.list", "List ownership transfers"],
  ["acceptOwnershipTransfer", "account.ownership.accept", "Accept ownership transfer"],
  ["cancelOwnershipTransfer", "account.ownership.cancel", "Cancel ownership transfer"],
  ["createTenant", "account.platform-tenant.create", "Create platform tenant"],
  ["listPlatformTenants", "account.platform-tenants.list", "List platform tenants"],
  ["getPlatformTenant", "account.platform-tenant.read", "Read platform tenant details"],
  ["disableTenant", "account.platform-tenant.disable", "Disable platform tenant"],
  ["enableTenant", "account.platform-tenant.enable", "Enable platform tenant"],
  ["listPlatformAudit", "account.platform-audit.list", "List platform audit entries"],
] as const;

export const accountManagementActions = declarations.map(([operation, capability_id, title]) => {
  const central = accountOperation(operation);
  const { declaration } = central;
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [location, key] of [
    ["path", "params"],
    ["query", "query"],
  ] as const) {
    const parameters = declaration.parameters.filter((p) => p.in === location);
    if (parameters.length) {
      properties[key] = object(
        Object.fromEntries(parameters.map((p) => [p.name, expandAccountSchema(p.schema)])),
        parameters.filter((p) => p.required).map((p) => p.name),
      );
      if (parameters.some((p) => p.required)) required.push(key);
    }
  }
  if (declaration.requestBody) {
    properties.body = expandAccountSchema(declaration.requestBody.content["application/json"].schema);
    required.push("body");
  }
  const idempotency = declaration.parameters.find((p) => p.name === "Idempotency-Key");
  if (idempotency) {
    properties.idempotencyKey = {
      ...(expandAccountSchema(idempotency.schema) as Record<string, unknown>),
      pattern: "^[ -~]+$",
    };
    required.push("idempotencyKey");
  }
  const response = expandAccountSchema(declaration.responses["200"]!.content!["application/json"].schema) as {
    properties: { data: Record<string, unknown> };
  };
  const read = central.method === "GET";
  const definition: ActionDefinition = {
    capability_id,
    operation: read ? "query" : "command",
    action: {
      ...metadata,
      title,
      description: `${title}; governed by the central account, current tenant permissions and revision without modifying the local Home.`,
      kind: read ? "query" : "operation",
      effect: read ? "read" : "external_send",
      permissions: [read ? ACCOUNT_PERMISSIONS[0] : ACCOUNT_PERMISSIONS[1]],
      input_schema: object(properties, required),
      output_schema: response.properties.data,
    },
  };
  const product = Object.entries(openapi.paths).find(
    ([path, methods]) =>
      path.startsWith("/api/account/") && Object.values(methods).some((d) => d.operationId === "product_" + operation),
  );
  if (!product)
    throw accountErrors.invalid_configuration("Missing product management route", { key: "common.error.invalid" });
  return { operation, definition, path: product[0], method: central.method };
});

const compiledRoutes = accountManagementActions.map((route) => {
  const names: string[] = [];
  const pattern = route.path.replace(/\{([^}]+)\}/gu, (_part, name: string) => {
    names.push(name);
    return "([^/]+)";
  });
  return { route, names, regex: new RegExp("^" + pattern + "$") };
});

/** Route selection cannot change the upstream operation, method, origin or caller identity. */
export function matchAccountManagementRoute(
  method: string,
  url: URL,
): { action: ActionDefinition; input: AccountOperationInput; write: boolean; idempotency: boolean } | null {
  for (const { route, names, regex } of compiledRoutes) {
    if (route.method !== method) continue;
    const matched = regex.exec(url.pathname);
    if (!matched) continue;
    const params: Record<string, string> = {};
    const query: Record<string, string | number> = {};
    try {
      names.forEach((name, i) => {
        params[name] = decodeURIComponent(matched[i + 1]!);
      });
    } catch {
      throw accountFail.invalid("Invalid account route encoding");
    }
    const parameters = accountOperation(route.operation).declaration.parameters;
    for (const [key, value] of url.searchParams) {
      const p = parameters.find((item) => item.in === "query" && item.name === key);
      if (!p || Object.hasOwn(query, key) || (p.schema.type === "integer" && !/^[1-9][0-9]*$/u.test(value))) {
        throw accountFail.invalid("Invalid account query");
      }
      query[key] = p.schema.type === "integer" ? Number(value) : value;
    }
    return {
      action: route.definition,
      input: { ...(names.length ? { params } : {}), ...(Object.keys(query).length ? { query } : {}) },
      write: method !== "GET",
      idempotency: parameters.some((p) => p.name === "Idempotency-Key"),
    };
  }
  return null;
}

export const accountActions = {
  methods: {
    capability_id: "account.login-methods.read",
    operation: "query",
    action: {
      ...metadata,
      title: "Read login methods",
      description:
        "Read login methods and verification status for the current Molis account, returning masked labels only without passwords or credentials.",
      kind: "query",
      effect: "read",
      permissions: [ACCOUNT_PERMISSIONS[0]],
      input_schema: schema("Empty"),
      output_schema: schema("LoginMethodsView"),
    },
  },
  profile: {
    capability_id: "account.profile.update",
    operation: "command",
    action: {
      ...metadata,
      title: "Update profile",
      description:
        "Update the current Molis account display name or avatar using the observed version; updates the shared profile across both products.",
      kind: "operation",
      effect: "external_send",
      permissions: [ACCOUNT_PERMISSIONS[1]],
      input_schema: profileInput,
      output_schema: schema("UserView"),
    },
  },
} as const satisfies Record<string, ActionDefinition>;

export function accountActionProvider(session: () => AccountSessionManager): ActionProviderRegistration {
  return {
    provider: {
      provider_id: ACCOUNT_PROVIDER_ID,
      kind: "system",
      title: "Molis Account",
      title_text: { owner: "workbench", key: "workbench.provider.account" },
    },
    definitions: [...Object.values(accountActions), ...accountManagementActions.map((item) => item.definition)],
    handlers: [
      ...Object.entries(accountActions).map(([name, definition]) => ({
        capability_id: definition.capability_id,
        handle: async (caller: ActionExecutionContext, input: unknown) => {
          if (!isRecord(input)) throw accountFail.invalid("Invalid account action input");
          const { idempotencyKey, ...body } = input;
          return (
            await session().invoke(
              name === "profile" ? "updateProfile" : "listLoginMethods",
              name === "profile" ? { body, idempotencyKey: String(idempotencyKey) } : {},
              actionControl(caller),
            )
          ).data;
        },
      })),
      ...accountManagementActions.map(({ operation, definition }) => ({
        capability_id: definition.capability_id,
        handle: async (caller: ActionExecutionContext, input: unknown) => {
          if (!isOperationInput(input)) throw accountFail.invalid("Invalid account operation input");
          return (await session().invoke(operation, input, actionControl(caller))).data;
        },
      })),
    ],
  };
}
