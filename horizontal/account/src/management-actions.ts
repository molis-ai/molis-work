import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AccountOperationInput } from "@molis-ai/molis-work-contracts/services/account";
import { accountOperation } from "./operations.js";
import { accountErrors } from "./errors.js";
import openapi from "./upstream/openapi.json" with { type: "json" };
import schemas from "./upstream/schemas.json" with { type: "json" };

/** Each management operation has one action and one frozen product route. No credential operations. */
const declarations = [
  ["getTenantCreationPolicy", "account.tenant-creation-policy.read", "读取租户创建策略"],
  ["createMyTenant", "account.tenant.create", "创建租户"],
  ["listMyTenants", "account.tenants.list", "读取所属租户"],
  ["getTenant", "account.tenant.read", "读取租户资料"],
  ["updateTenant", "account.tenant.update", "修改租户资料"],
  ["listMembers", "account.members.list", "读取租户成员"],
  ["updateMemberRole", "account.member.role", "修改成员角色"],
  ["removeMember", "account.member.remove", "移除租户成员"],
  ["leaveTenant", "account.tenant.leave", "退出租户"],
  ["createInvitation", "account.invitation.create", "邀请租户成员"],
  ["listTenantInvitations", "account.tenant-invitations.list", "读取租户邀请"],
  ["revokeInvitation", "account.invitation.revoke", "撤销租户邀请"],
  ["listMyInvitations", "account.invitations.list", "读取收到的邀请"],
  ["acceptInvitation", "account.invitation.accept", "接受租户邀请"],
  ["declineInvitation", "account.invitation.decline", "拒绝租户邀请"],
  ["createOwnershipTransfer", "account.ownership.create", "发起所有权交接"],
  ["listOwnershipTransfers", "account.ownership.list", "读取所有权交接"],
  ["acceptOwnershipTransfer", "account.ownership.accept", "接受所有权交接"],
  ["cancelOwnershipTransfer", "account.ownership.cancel", "取消所有权交接"],
  ["createTenant", "account.platform-tenant.create", "平台创建租户"],
  ["listPlatformTenants", "account.platform-tenants.list", "平台读取租户列表"],
  ["getPlatformTenant", "account.platform-tenant.read", "平台读取租户资料"],
  ["disableTenant", "account.platform-tenant.disable", "平台停用租户"],
  ["enableTenant", "account.platform-tenant.enable", "平台恢复租户"],
  ["listPlatformAudit", "account.platform-audit.list", "平台读取操作记录"],
] as const;

function expand(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(expand);
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  if (typeof record.$ref === "string") return expand((schemas.$defs as Record<string, unknown>)[record.$ref.split('/').at(-1)!]);
  return Object.fromEntries(Object.entries(record).map(([key, entry]) => [key, expand(entry)]));
}
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required });
export const accountManagementActions = declarations.map(([operation, capability_id, title]) => {
  const central = accountOperation(operation), declaration = central.declaration, properties: Record<string, unknown> = {}, required: string[] = [];
  for (const [location, key] of [["path", "params"], ["query", "query"]] as const) {
    const parameters = declaration.parameters.filter(p => p.in === location);
    if (parameters.length) {
      properties[key] = object(Object.fromEntries(parameters.map(p => [p.name, expand(p.schema)])), parameters.filter(p => p.required).map(p => p.name));
      if (parameters.some(p => p.required)) required.push(key);
    }
  }
  if (declaration.requestBody) { properties.body = expand(declaration.requestBody.content["application/json"].schema); required.push("body"); }
  const idempotency = declaration.parameters.find(p => p.name === "Idempotency-Key");
  if (idempotency) { properties.idempotencyKey = expand(idempotency.schema); required.push("idempotencyKey"); }
  const response = expand(declaration.responses["200"]!.content!["application/json"].schema) as { properties: { data: Record<string, unknown> } };
  const read = central.method === "GET";
  const definition: ActionDefinition = { capability_id, operation: read ? "query" : "command", action: {
    scope: "home", audiences: ["user"], subject_kinds: [], scheduling: "concurrent", title,
    description: title + "；以中央账号、当前租户权限和版本为准，不改变本地 Home。",
    kind: read ? "query" : "operation", effect: read ? "read" : "external_send", permissions: [read ? "account:read" : "account:write"],
    input_schema: object(properties, required), output_schema: response.properties.data,
  } };
  const product = Object.entries(openapi.paths).find(([path, methods]) => path.startsWith('/api/account/') && Object.values(methods).some(d => d.operationId === 'product_' + operation));
  if (!product) throw accountErrors.invalid_configuration("Missing product management route", { key: "common.error.invalid" });
  return { operation, definition, path: product[0], method: central.method };
});

/** Route selection cannot change the upstream operation, method, origin or caller identity. */
export function matchAccountManagementRoute(method: string, url: URL): { action: ActionDefinition; input: AccountOperationInput; write: boolean; idempotency: boolean } | null {
  for (const route of accountManagementActions) {
    if (route.method !== method) continue;
    const names: string[] = [];
    const pattern = route.path.replace(/\{([^}]+)\}/gu, (_part, name: string) => { names.push(name); return "([^/]+)"; });
    const matched = new RegExp('^' + pattern + '$').exec(url.pathname);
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
