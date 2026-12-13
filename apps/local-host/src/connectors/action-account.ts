import { isDeepStrictEqual } from "node:util";
import { ActionError, SERVICE_REFUSAL_KEYS, defineErrorCodes, type ActionAccount, type ActionCallContext, type ActionDefinition,
  type ActionInputAuthority, type ActionProvider } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import { connectorRequestServiceFrom } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { ConnectorConnectionRecord } from "@molis-ai/molis-work-contracts/services/connector-host";
import { canonicalJsonText, createExecutionLifetime, pageCaller, pageCursor } from "@molis-ai/molis-work-plugin-sdk";
import { integrationRegistryFor } from "../integration-registry.js";
import { onHomePermissionRevoked } from "../permission-host.js";
import { setOffByPluginPage } from "../plugin-page-commands.js";
import { actionAccountRequest } from "./access.js";
import { connectionSettingsPath, connectorBindingUseId, lastConnectorCheck, pluginBindingScope, shownState,
  withConnectorConnections, type ConnectorConnectionStore } from "./store.js";

const failures = defineErrorCodes("service", {
  account_required: "unavailable", account_choice: "conflict", account_unavailable: "unavailable", reauth_required: "forbidden",
  method_unsupported: "invalid", scope_required: "forbidden", forbidden: "forbidden", upstream: "upstream",
});

function refuse(reason: keyof typeof failures, service: string, details?: Record<string, unknown>): never {
  throw failures[reason]("Service account: " + reason, { service_id: service, settings: connectionSettingsPath(service), ...details },
    { key: SERVICE_REFUSAL_KEYS[reason] });
}

/** A plugin reaching another provider only sees its own slots, including through a delegation. */
function slotUses(home: string, store: ConnectorConnectionStore, caller: ActionCallContext, row: ConnectorConnectionRecord, owner: string) {
  const callers = new Set([caller.host_plugin, ...caller.artifact_read_callers ?? []]);
  const consumers = new Set([caller.host_plugin?.plugin_id, caller.delegated_by, setOffByPluginPage(caller), ...caller.enclosing_plugins ?? []]);
  if (caller.audience === "plugin" && !caller.host_plugin) return;
  const uses: string[] = [];
  for (const plugin of consumers) {
    if (!plugin || plugin === owner) continue;
    const installed = [...callers].find(item => item?.plugin_id === plugin);
    if (!installed) return;
    installed.assertActive();
    const binding = store.pluginBindings(row.connection_id).find(item => item.install_id === installed.install_id &&
      item.plugin_id === plugin && item.project_id === undefined &&
      installed.declaration.manifest.connections?.slots.some(slot => slot.binding !== "per_record" && slot.slot_id === item.slot_id && slot.service_id === row.service_id));
    if (!binding) return;
    uses.push(connectorBindingUseId(home, row.connection_id, { ...binding, scope_id: pluginBindingScope(binding) }));
  }
  return uses;
}

function candidates(home: string, caller: ActionCallContext, use: ActionAccount, selected?: string) {
  const service = integrationRegistryFor(home).connectionService(use.service_id);
  const profile = service && connectorRequestServiceFrom(service.declaration);
  if (!service || !profile) refuse("account_unavailable", use.service_id);
  const rows = withConnectorConnections(home, (store, readProtocol) => {
    const all = selected === undefined ? store.list(use.service_id) : [store.get(selected)];
    return all.flatMap(row => {
      if (!row || row.service_id !== use.service_id || caller.account_visible?.(row.connection_id) === false) return [];
      const uses = slotUses(home, store, caller, row, service.owner);
      if (!uses) return [];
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

export function listActionAccounts(home: string, caller: ActionCallContext, use: ActionAccount) {
  return candidates(home, caller, use).rows.filter(item => !item.problem).map(item => item.choice);
}

export function resolveActionAccount(home: string, caller: ActionCallContext, definition: ActionDefinition, provider: ActionProvider, input: unknown): ActionInputAuthority {
  const use = definition.action.account!, id = use.service_id;
  const { account, ...fields } = input as Record<string, unknown>;
  if (account !== undefined && typeof account !== "string") refuse("account_unavailable", id);
  const resolve = () => {
    const { service, rows, profile } = candidates(home, caller, use, account);
    if (service.owner !== provider.plugin_id) refuse("forbidden", id);
    if (!rows.length) refuse(account === undefined ? "account_required" : "account_unavailable", id);
    const usable = rows.filter(item => !item.problem);
    if (!usable.length) refuse(rows[0]!.problem!, id);
    const ready = usable.filter(item => !item.missing.length);
    const choices = ready.length ? ready : usable;
    if (choices.length > 1) refuse("account_choice", id, { accounts: choices.map(item => item.choice) });
    const selected = choices[0]!;
    if (selected.missing.length) refuse("scope_required", id, { ...selected.choice, scopes: selected.missing,
      repair: selected.row.auth_method === "token" ? "replace_token" : service.declaration.scope_upgrade });
    if (!selected.origin) refuse("reauth_required", id);
    return { ...selected, origin: selected.origin, service, profile };
  };
  const first = resolve();
  const { row, service, origin } = first;
  let lifetime: ReturnType<typeof createExecutionLifetime> | undefined;
  const assertCurrent = () => {
    lifetime?.assertActive();
    const now = resolve();
    if (now.row.connection_id !== row.connection_id || now.row.updated_at !== row.updated_at || now.service.generation !== service.generation ||
        !isDeepStrictEqual(now.uses, first.uses)) refuse("account_unavailable", id);
  };
  return { selection: first.choice, assertCurrent, dispose: () => lifetime?.dispose(),
    open(execution) {
      if (use.send && !(caller.audience === "user" && isDirectHuman(caller) && !setOffByPluginPage(caller))) {
        if (caller.audience !== "agent" || !caller.reviewed_account) refuse("forbidden", id);
        caller.reviewed_account(execution.current_action!, input, row.connection_id);
      }
      const current = () => execution.assert_authority_current!();
      lifetime = createExecutionLifetime({ signal: execution.execution_signal, watch: { check: current, subscribe: changed => onHomePermissionRevoked(home, changed) } });
      const { cursor, ...query } = fields;
      const page = pageCursor(["text"], pageCaller(execution), [row.connection_id, canonicalJsonText(query)]);
      let dispatched = false;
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
            current();
            if (error instanceof ActionError && (error.code === "actions.outcome_unknown" || error.code.startsWith("plugin."))) throw error;
            refuse("upstream", id);
          }
        },
      };
    },
  };
}
