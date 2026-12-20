import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AccountOperationInput } from "@molis-ai/molis-work-contracts/services/account";
import { accountOperation, expandAccountSchema } from "./operations.js";
import { accountErrors } from "./errors.js";
import openapi from "./upstream/openapi.json" with { type: "json" };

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

const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required });
export const accountManagementActions = declarations.map(([operation, capability_id, title]) => {
  const central = accountOperation(operation), declaration = central.declaration, properties: Record<string, unknown> = {}, required: string[] = [];
  for (const [location, key] of [["path", "params"], ["query", "query"]] as const) {
    const parameters = declaration.parameters.filter(p => p.in === location);
    if (parameters.length) {
      properties[key] = object(Object.fromEntries(parameters.map(p => [p.name, expandAccountSchema(p.schema)])), parameters.filter(p => p.required).map(p => p.name));
      if (parameters.some(p => p.required)) required.push(key);
    }
  }
  if (declaration.requestBody) { properties.body = expandAccountSchema(declaration.requestBody.content["application/json"].schema); required.push("body"); }
  const idempotency = declaration.parameters.find(p => p.name === "Idempotency-Key");
  if (idempotency) { properties.idempotencyKey = { ...(expandAccountSchema(idempotency.schema) as Record<string, unknown>), pattern: "^[ -~]+$" }; required.push("idempotencyKey"); }
  const response = expandAccountSchema(declaration.responses["200"]!.content!["application/json"].schema) as { properties: { data: Record<string, unknown> } };
  const read = central.method === "GET";
  const definition: ActionDefinition = { capability_id, operation: read ? "query" : "command", action: {
    scope: "home", audiences: ["user"], subject_kinds: [], scheduling: "concurrent", title,
    description: `${title}; governed by the central account, current tenant permissions and revision without modifying the local Home.`,
    kind: read ? "query" : "operation", effect: read ? "read" : "external_send", permissions: [read ? "account:read" : "account:write"],
    input_schema: object(properties, required), output_schema: response.properties.data,
  } };
  const product = Object.entries(openapi.paths).find(([path, methods]) => path.startsWith('/api/account/') && Object.values(methods).some(d => d.operationId === 'product_' + operation));
  if (!product) throw accountErrors.invalid_configuration("Missing product management route", { key: "common.error.invalid" });
  return { operation, definition, path: product[0], method: central.method };
});

const compiledRoutes = accountManagementActions.map(route => {
  const names: string[] = [];
  const pattern = route.path.replace(/\{([^}]+)\}/gu, (_part, name: string) => { names.push(name); return "([^/]+)"; });
  return { route, names, regex: new RegExp("^" + pattern + "$") };
});

/** Route selection cannot change the upstream operation, method, origin or caller identity. */
export function matchAccountManagementRoute(method: string, url: URL): { action: ActionDefinition; input: AccountOperationInput; write: boolean; idempotency: boolean } | null {
  for (const { route, names, regex } of compiledRoutes) {
    if (route.method !== method) continue;
    const matched = regex.exec(url.pathname);
    if (!matched) continue;
    const params: Record<string, string> = {}, query: Record<string, string | number> = {};
    try { names.forEach((name, i) => { params[name] = decodeURIComponent(matched[i + 1]!); }); }
    catch { throw accountErrors.invalid_request("Invalid account route encoding", { key: "common.error.invalid" }); }
    const parameters = accountOperation(route.operation).declaration.parameters;
    for (const [key, value] of url.searchParams) {
      const p = parameters.find(p => p.in === "query" && p.name === key);
      if (!p || Object.hasOwn(query, key) || (p.schema.type === "integer" && !/^[1-9][0-9]*$/u.test(value))) throw accountErrors.invalid_request("Invalid account query", { key: "common.error.invalid" });
      query[key] = p.schema.type === "integer" ? Number(value) : value;
    }
    return { action: route.definition, input: { ...(names.length ? { params } : {}), ...(Object.keys(query).length ? { query } : {}) }, write: method !== "GET", idempotency: parameters.some(p => p.name === "Idempotency-Key") };
  }
  return null;
}
