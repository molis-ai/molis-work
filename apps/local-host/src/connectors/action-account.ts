import { isDeepStrictEqual } from "node:util";
import { ActionError, SERVICE_REFUSAL_KEYS, defineErrorCodes, serviceOutcomeUnknown, type ActionAccount, type ActionCallContext, type ActionDefinition,
  type ActionInputAuthority, type ActionProvider } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { connectorRequestServiceFrom } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { isRecord, canonicalJsonText, createExecutionLifetime, pageCaller, pageCursor } from "@molis-ai/molis-work-plugin-sdk";
import { integrationRegistryFor } from "../integration-registry.js";
import { onHomePermissionRevoked } from "../permission-host.js";
import { setOffByPluginPage } from "../plugin-page-commands.js";
import { actionAccountRequest, matchesDeliveryPath } from "./access.js";
import { apiOAuthContext, gatewayUrl } from "./oauth.js";
import { materialOwner, selectedUpload } from "./action-files.js";
import { keepServiceMaterial } from "../material-attachments.js";
import type { ProjectVersionStores } from "../project-version-stores.js";
import { CONNECTOR_RECORDS_READ_CAPABILITY_ID } from "./directory.js";
import { connectionAccess, connectionSettingsPath, connectorBindingUseId, lastConnectorCheck, pluginBindingScope, shownState,
  withConnectorConnections } from "./store.js";

const failures = defineErrorCodes("service", {
  account_required: "unavailable", account_choice: "conflict", account_unavailable: "unavailable", reauth_required: "forbidden",
  method_unsupported: "invalid", scope_required: "forbidden", forbidden: "forbidden", upstream: "upstream",
});

function refuse(reason: keyof typeof failures, service: string, details?: Record<string, unknown>): never {
  throw failures[reason]("Service account: " + reason, { service_id: service, settings: connectionSettingsPath(service), ...details },
    { key: SERVICE_REFUSAL_KEYS[reason] });
}

type Permissions = Pick<UnifiedPermissionService, "check"> | undefined;

function candidates(home: string, caller: ActionCallContext, use: ActionAccount, permissions: Permissions, selected?: string) {
  const service = integrationRegistryFor(home).connectionService(use.service_id);
  const profile = service && connectorRequestServiceFrom(service.declaration);
  if (!service || !profile) refuse("account_unavailable", use.service_id);
  const rows = withConnectorConnections(home, (store, readProtocol) => {
    const all = selected === undefined ? store.list(use.service_id) : [store.get(selected)];
    return all.flatMap(row => {
      if (!row || row.service_id !== use.service_id || caller.account_visible?.(row.connection_id) === false) return [];
      const bindings = connectionAccess(home, permissions, caller, row.connection_id, CONNECTOR_RECORDS_READ_CAPABILITY_ID);
      if (!bindings) return [];
      const uses = bindings.map(binding => connectorBindingUseId(home, row.connection_id, { ...binding, scope_id: pluginBindingScope(binding) }));
      const method = row.auth_method;
      const problem = !row.enabled || row.disconnected_at ? "account_unavailable" as const
        : (method !== "oauth" && method !== "token") || !use.methods.includes(method) || !profile.credential[method] ? "method_unsupported" as const
        : shownState(home, row, store.state(row), lastConnectorCheck(store, row.connection_id)) !== "connected" ? "reauth_required" as const : undefined;
      const protocol = readProtocol(row.connection_id);
      const granted = protocol?.protocol === method && protocol.serviceId === use.service_id ? protocol.grantedScopes : undefined;
      const unknownScopes = method === "token" && granted === undefined;
      const missing = unknownScopes && use.send ? [] : use.scopes?.filter(scope => !granted?.includes(scope)) ?? [];
      const label = row.account_label && row.account_label !== row.display_name ? `${row.display_name} · ${row.account_label}` : row.display_name;
      return [{ row, uses, problem, missing, unknownScopes, origin: store.targetOrigin(row.connection_id) ?? profile.origins[0],
        choice: { account: row.connection_id, label, method } }];
    });
  }, true) ?? [];
  return { service, rows, profile };
}

export function listActionAccounts(home: string, caller: ActionCallContext, use: ActionAccount, permissions: Permissions) {
  return candidates(home, caller, use, permissions).rows.filter(item => !item.problem).map(item => item.choice);
}

function checkPost(post: NonNullable<ActionAccount["post"]>, body: unknown, id: string) {
  if (typeof body !== "string") refuse("forbidden", id);
  let value: unknown;
  try { value = JSON.parse(body); } catch { refuse("forbidden", id); }
  if (!isRecord(value)) refuse("forbidden", id);
  if (post.graphql) {
    if (!isRecord(value.variables) || !Object.keys(value.variables).every(key => post.parameters.includes(key)) ||
      !isDeepStrictEqual(value, { query: post.graphql, variables: value.variables })) refuse("forbidden", id);
  } else {
    const fixed = Object.fromEntries(Object.entries(value).filter(([name]) => !post.parameters.includes(name)));
    if (!isDeepStrictEqual(fixed, post.fixed)) refuse("forbidden", id);
  }
  // Send a single unambiguous JSON value even if the sender repeated a property.
  return JSON.stringify(value);
}

function writeTarget(send: NonNullable<ActionAccount["send"]>, fields: Record<string, unknown>, origin: string, id: string) {
  const content = { ...fields };
  const path = send.path.replace(/\{(\w+)\}/gu, (_, key: string) => {
    const value = fields[key];
    if (typeof value !== "string" && !Number.isSafeInteger(value)) refuse("forbidden", id);
    const segment = String(value);
    if (!segment || segment === "." || segment === ".." || /[/\\\p{Cc}]/u.test(segment)) refuse("forbidden", id);
    delete content[key];
    return encodeURIComponent(segment);
  });
  const url = new URL(path, origin);
  if (send.query) url.search = new URLSearchParams(send.query).toString();
  return { url, body: send.upload ? undefined : JSON.stringify(content) };
}

/** RFC 8288. A next link provides a value, never a destination or a header for the worker. */
function continuation(link: string | undefined, parameter?: string) {
  for (const part of link?.split(/,\s*(?=<)/u) ?? []) {
    const next = /<([^>]+)>\s*;.*?\brel\s*=\s*"?next"?(?:[;\s]|$)/iu.exec(part);
    if (!next) continue;
    if (!parameter) return { hasNext: true };
    const query = next[1]!.split("#", 1)[0]!;
    const cursor = query.includes("?") && new URLSearchParams(query.slice(query.indexOf("?") + 1)).get(parameter);
    if (cursor) return { hasNext: true, nextCursor: cursor };
  }
  return { hasNext: false };
}

export function resolveActionAccount(home: string, caller: ActionCallContext, definition: ActionDefinition, provider: ActionProvider, input: unknown, permissions: Permissions,
  stores: () => ProjectVersionStores | undefined): ActionInputAuthority {
  const use = definition.action.account!, id = use.service_id;
  const { account, ...fields } = input as Record<string, unknown>;
  if (account !== undefined && typeof account !== "string") refuse("account_unavailable", id);
  const resolve = () => {
    const { service, rows, profile } = candidates(home, caller, use, permissions, account);
    if (service.owner !== provider.plugin_id) refuse("forbidden", id);
    if (!rows.length) refuse(account === undefined ? "account_required" : "account_unavailable", id);
    const usable = rows.filter(item => !item.problem);
    if (!usable.length) refuse(rows[0]!.problem!, id);
    if (usable.length > 1) refuse("account_choice", id, { accounts: usable.map(({ choice, missing }) =>
      missing.length ? { ...choice, missing_scopes: missing } : choice) });
    const selected = usable[0]!;
    if (selected.missing.length) refuse("scope_required", id, { ...selected.choice, scopes: selected.missing,
      repair: selected.row.auth_method === "token" ? "replace_token" : service.declaration.scope_upgrade });
    if (!selected.origin) refuse("reauth_required", id);
    return { ...selected, origin: selected.origin, service, profile };
  };
  const first = resolve();
  const { row, service, origin } = first;
  const direct = caller.audience === "user" && isDirectHuman(caller) && !setOffByPluginPage(caller);
  const send = use.send;
  const target = send && writeTarget(send, fields, origin, id);
  const file = send?.upload && selectedUpload(home, caller, direct, fields[send.upload.field], stores);
  const destination = () => {
    if (!target) return;
    const tenant = first.profile.tenant;
    return tenant?.gateway && row.auth_method === "oauth"
      ? gatewayUrl(tenant, id, target.url, origin, apiOAuthContext(home, row.connection_id))?.href ?? refuse("forbidden", id)
      : target.url.href;
  };
  const selection = { ...first.choice, ...(send && target ? { delivery: { method: send.method, url: destination()!,
    content: file ? { name: file.name, bytes: file.bytes, sha256: file.sha256, content_type: send.upload!.content_type } : target.body! } } : {}) };
  let lifetime: ReturnType<typeof createExecutionLifetime> | undefined;
  let dispatched = false, scopeDenied = false;
  const scopeRefused = (): never => {
    scopeDenied = true;
    refuse("scope_required", id, { ...first.choice, scopes: use.scopes, repair: "replace_token" });
  };
  const assertCurrent = () => {
    lifetime?.assertActive();
    const now = resolve();
    file?.current();
    if (now.origin !== origin || selection.delivery?.url !== destination() || now.row.connection_id !== row.connection_id ||
        now.row.updated_at !== row.updated_at || now.service.generation !== service.generation || !isDeepStrictEqual(now.uses, first.uses))
      refuse("account_unavailable", id);
  };
  return { selection, assertCurrent, dispose: () => lifetime?.dispose(),
    rethrow(error) {
      if (scopeDenied) scopeRefused();
      if (!dispatched) throw error;
      if (error instanceof ActionError && use.send) {
        const code = error.details?.provider_code, failures = use.send.definite_failures;
        if (typeof code === "string" && failures && Object.hasOwn(failures, code) && error.code === "service." + failures[code]) throw error;
      }
      throw serviceOutcomeUnknown();
    },
    open(execution) {
      if (send && !direct) {
        if (caller.audience !== "agent" || !caller.reviewed_account) refuse("forbidden", id);
        caller.reviewed_account(execution.current_action!, input, selection);
      }
      const current = () => execution.assert_authority_current!();
      lifetime = createExecutionLifetime({ signal: execution.execution_signal, watch: { check: current, subscribe: changed => onHomePermissionRevoked(home, changed) } });
      const { cursor, ...query } = fields;
      const page = pageCursor(["text"], pageCaller(execution), [row.connection_id, canonicalJsonText(query)]);
      const control = { signal: lifetime.signal, current, beforeEffect: execution.beforeEffect };
      return {
        cursor: { read() { current(); return page.decode(cursor as string | null)?.[0] ?? null; }, next(value) { current(); return page.encode(value); } },
        async request(path, init = {}) {
          current();
          if (typeof path !== "string" || !/^\/(?!\/)/u.test(path) || /[\\#\u0000-\u001f]/u.test(path)) refuse("forbidden", id);
          const method = init.method ?? "GET";
          const url = target?.url ?? new URL(path, origin);
          if (url.origin !== origin) refuse("forbidden", id);
          let body = init.body, headers = init.headers;
          if (send || use.post) {
            const content = file ? undefined : { "content-type": "application/json" };
            if (!isDeepStrictEqual(headers, content)) refuse("forbidden", id);
            if (send) {
              if (method !== send.method || path !== send.path || body !== target!.body) refuse("forbidden", id);
              if (send.upload) headers = { "content-type": send.upload.content_type };
            } else if (use.post) {
              if (method !== "POST" || path !== use.post.path ||
                !use.post.graphql && service.sendRequests.some(request => request.method === "POST" && matchesDeliveryPath(request.path, url))) refuse("forbidden", id);
              body = checkPost(use.post, body, id);
            }
          } else if (method !== "GET" && method !== "HEAD") refuse("forbidden", id);
          const upload = file && await file.read(control.signal);
          current();
          if (send) {
            if (dispatched) refuse("forbidden", id);
            dispatched = true;
          }
          const format = use.response;
          try {
            const answer = await actionAccountRequest(home, service.declaration, row, first.profile, control,
              { url: url.href, method, headers: { ...headers, ...use.headers }, body },
              { declaration: use, upload,
                ...(send && first.unknownScopes ? { scopeRefused } : {}),
                ...(typeof format === "object" ? {
                  material: (bytes: Buffer) => keepServiceMaterial(home, materialOwner(caller), format.material, bytes, control),
                } : {}) });
            current();
            const { link, location: _location, ...visible } = answer.headers;
            const nextCursor = use.cursor && "header" in use.cursor ? visible[use.cursor.header.toLowerCase()] : undefined;
            const more = use.cursor && "header" in use.cursor ? { nextCursor, hasNext: Boolean(nextCursor) } : continuation(link, use.cursor?.link);
            return { ...answer, headers: visible, ...more, header: use.response_header && visible[use.response_header.toLowerCase()] };
          } catch (error) {
            if (scopeDenied) throw error;
            if (dispatched) throw serviceOutcomeUnknown();
            current();
            if (error instanceof ActionError && (error.code === "actions.outcome_unknown" || error.code.startsWith("plugin."))) throw error;
            refuse("upstream", id);
          }
        },
      };
    },
  };
}
