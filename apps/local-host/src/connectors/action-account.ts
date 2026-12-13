import { isDeepStrictEqual } from "node:util";
import { ActionError, SERVICE_REFUSAL_KEYS, defineErrorCodes, serviceOutcomeUnknown, type ActionAccount, type ActionCallContext, type ActionDefinition,
  type ActionInputAuthority, type ActionProvider } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { connectorRequestServiceFrom } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { canonicalJsonText, createExecutionLifetime, pageCaller, pageCursor } from "@molis-ai/molis-work-plugin-sdk";
import { integrationRegistryFor } from "../integration-registry.js";
import { onHomePermissionRevoked } from "../permission-host.js";
import { setOffByPluginPage } from "../plugin-page-commands.js";
import { actionAccountRequest } from "./access.js";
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
      const missing = use.scopes?.filter(scope => !granted?.includes(scope)) ?? [];
      const label = row.account_label && row.account_label !== row.display_name ? `${row.display_name} · ${row.account_label}` : row.display_name;
      return [{ row, uses, problem, missing, origin: store.targetOrigin(row.connection_id) ?? profile.origins[0],
        choice: { account: row.connection_id, label, method } }];
    });
  }, true) ?? [];
  return { service, rows, profile };
}

export function listActionAccounts(home: string, caller: ActionCallContext, use: ActionAccount, permissions: Permissions) {
  return candidates(home, caller, use, permissions).rows.filter(item => !item.problem).map(item => item.choice);
}

export function resolveActionAccount(home: string, caller: ActionCallContext, definition: ActionDefinition, provider: ActionProvider, input: unknown, permissions: Permissions): ActionInputAuthority {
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
  let lifetime: ReturnType<typeof createExecutionLifetime> | undefined;
  let dispatched = false;
  const assertCurrent = () => {
    lifetime?.assertActive();
    const now = resolve();
    if (now.row.connection_id !== row.connection_id || now.row.updated_at !== row.updated_at || now.service.generation !== service.generation ||
        !isDeepStrictEqual(now.uses, first.uses)) refuse("account_unavailable", id);
  };
  return { selection: first.choice, assertCurrent, dispose: () => lifetime?.dispose(),
    rethrow(error) {
      if (!dispatched) throw error;
      if (error instanceof ActionError && use.send) {
        const code = error.details?.provider_code, failures = use.send.definite_failures;
        if (typeof code === "string" && Object.hasOwn(failures, code) && error.code === "service." + failures[code]) throw error;
      }
      throw serviceOutcomeUnknown();
    },
    open(execution) {
      if (use.send && !(caller.audience === "user" && isDirectHuman(caller) && !setOffByPluginPage(caller))) {
        if (caller.audience !== "agent" || !caller.reviewed_account) refuse("forbidden", id);
        caller.reviewed_account(execution.current_action!, input, row.connection_id);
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
          const url = new URL(path, origin);
          if (url.origin !== origin) refuse("forbidden", id);
          const method = init.method ?? "GET";
          if (use.send) {
            if (dispatched || method !== use.send.method || path !== use.send.path || init.body !== JSON.stringify(fields) ||
              !isDeepStrictEqual(init.headers, { "content-type": "application/json" })) refuse("forbidden", id);
            dispatched = true;
          } else if (method !== "GET" && method !== "HEAD") refuse("forbidden", id);
          try {
            const answer = await actionAccountRequest(home, service.declaration, row, first.profile, control,
              { url: url.href, method, headers: init.headers, body: init.body });
            current();
            return answer;
          } catch (error) {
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
