import {
  type ActionCallContext,
  type ActionClient,
  type ActionDefinition,
  ActionError,
  type ActionHandlerBinding,
  type InferActionInput,
  bindActionHandler,
  defineErrorCodes,
  retainActionAuthority,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  PLUGIN_CONNECTION_RECORD_KEY_MAX,
  matchPluginConnectionSlot,
} from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { UUID_PATTERN } from "@molis-ai/molis-work-contracts/platform/uuid";
import {
  CONNECTOR_USAGES_INPUT_SCHEMA,
  CONNECTOR_USAGES_INPUT_TYPE,
  CONNECTOR_USAGES_OUTPUT_TYPE,
  CONNECTOR_USAGES_SWITCH_INPUT_TYPE,
  CONNECTOR_USAGES_SWITCH_OUTPUT_TYPE,
  type ConnectorConnectionView,
  type ConnectorUsage,
  type ConnectorUsagesSwitchResult,
  defineConnectorUsagesAction,
  defineConnectorUsagesSwitchAction,
} from "@molis-ai/molis-work-contracts/services/connector-host";
import { pluginTextOwner, resolveManifestText, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText, resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import { pluginSlotScope, targetScope } from "./access-transport.js";
import { connectorHost } from "./connector-host.js";
import { CONNECTOR_MANAGEMENT_READ, CONNECTOR_MANAGEMENT_WRITE } from "./connector-permissions.js";
import type { ConnectorConnectionStore } from "./store-connections.js";
import { lastConnectorCheck, withConnectorConnections } from "./store-lifecycle.js";
import { actionAllowedForCaller, connectionSwitchErrors, refusalCode, shownState, switchTarget } from "./store.js";

// ---------------------------------------------------------------------------
// Usage switch & usages read
// ---------------------------------------------------------------------------

// Moving what uses one account of a service to another account of it (spec assistant-service-connections §13.4, S-108). Each consumer
// declares its own switch beside its usages read; this action finds them in the directory and calls each once with the person's own
// context. Only the person decides which account a plugin or a model uses, so every switch here is `user` only. The accounts stay.
// Each consumer the Host holds checks everything itself (the same service, the account switched to connected, its confirmed addresses, the
// declaration a bind would ask for, the model's address), so calling it directly gives no more than calling it through here.

type Source = { capability_id: string; provider_id: string };
export interface ConnectorUsagesSwitchReport { results: Array<Source & ConnectorUsagesSwitchResult & { reporter: string }>; failed: Array<Source & { code: string }> }
const code = { type: "string", minLength: 1, maxLength: 200 };
const source = { capability_id: code, provider_id: code };
const connectionId = { type: "string", minLength: 1, maxLength: 160 } as const;

const switchInput = { type: "object", properties: { from_connection_id: connectionId, to_connection_id: connectionId }, required: ["from_connection_id", "to_connection_id"] } as const;
export const connectorUsagesSwitchAction: ActionDefinition<InferActionInput<typeof switchInput>, ConnectorUsagesSwitchReport> = {
  capability_id: "connectors.usages.switch", operation: "command", action: {
    title: "Switch to another account for the same service", description: "Switch models, plugin connection slots, and other consumers from one account to another connected account of the same service, reporting switched and refused usages separately. Both accounts remain unchanged.",
    kind: "operation", effect: "local_write", scope: "home", scheduling: "concurrent", audiences: ["user"], permissions: ["connectors:management:write"], subject_kinds: ["connector"],
    input_schema: switchInput,
    output_schema: { type: "object", properties: {
      results: { type: "array", items: { type: "object", properties: { ...source, reporter: code, switched: { type: "array", items: code },
        refused: { type: "array", items: { type: "object", properties: { usage_id: code, code }, required: ["usage_id", "code"] } } },
      required: ["capability_id", "provider_id", "reporter", "switched", "refused"] } },
      failed: { type: "array", items: { type: "object", properties: { ...source, code }, required: ["capability_id", "provider_id", "code"] } } },
    required: ["results", "failed"] },
  } };

/**
 * One request per consumer, never one per usage (N42～N56). When the account switched to stops being usable part way, the consumers not yet
 * asked are not asked and are reported as failed; what was switched stays switched and is reported as it is.
 */
export function connectorUsagesSwitchHandler(home: string, clientFor?: (caller: ActionCallContext) => ActionClient): ActionHandlerBinding {
  return bindActionHandler(connectorUsagesSwitchAction, async (input, caller) => {
    if (!clientFor) throw new ActionError("actions.unavailable", "Connector usage directory is unavailable", { text_key: "common.error.unavailable" });
    switchTarget(home, input.from_connection_id, input.to_connection_id);
    const client = clientFor(caller), nested = retainActionAuthority(caller, { ...connectorUsagesSwitchAction, provider_id: "system.connectors" });
    const consumers = (await client.discover(nested)).filter(view => view.action.input_type === CONNECTOR_USAGES_SWITCH_INPUT_TYPE && view.action.output_type === CONNECTOR_USAGES_SWITCH_OUTPUT_TYPE);
    const report: ConnectorUsagesSwitchReport = { results: [], failed: [] };
    let stopped: string | undefined;
    for (const consumer of consumers) {
      const at: Source = { capability_id: consumer.capability_id, provider_id: consumer.provider.provider_id };
      if (!stopped) try { switchTarget(home, input.from_connection_id, input.to_connection_id); } catch (error) { stopped = refusalCode(error, connectionSwitchErrors.target_unavailable); }
      if (stopped) { report.failed.push({ ...at, code: stopped }); continue; }
      // Only the Host's own consumers for now: one a plugin declares cannot yet tell this nested call from a direct one, and B is not
      // checked against S-95 for it, so it is never called (BL-1045; the hub, 2026-11-05).
      if (consumer.provider.kind !== "system") { report.failed.push({ ...at, code: connectionSwitchErrors.consumer_unsupported("Only system consumers support account switching", { key: "common.error.forbidden" }).code }); continue; }
      if (!consumer.availability.available) { report.failed.push({ ...at, code: connectionSwitchErrors.consumer_unavailable("Account switch consumer is unavailable", { key: "common.error.conflict" }).code }); continue; }
      try {
        const result = await client.invoke(nested, at, input) as ConnectorUsagesSwitchResult;
        // Copied by name, not passed on: a consumer's free text or a credential it adds never reaches the page (C-02).
        report.results.push({ ...at, reporter: consumer.provider.title, switched: result.switched.map(String),
          refused: result.refused.map(({ usage_id, code }) => ({ usage_id, code })) });
      } catch (error) {
        caller.signal?.throwIfAborted();
        report.failed.push({ ...at, code: refusalCode(error, connectionSwitchErrors.consumer_failed) });
      }
    }
    return report;
  });
}

export const connectorUsagesAction: ActionDefinition<InferActionInput<typeof CONNECTOR_USAGES_INPUT_SCHEMA>, object> = { capability_id: "connectors.usages.read", operation: "query", action: {
  title: "Read connection usages", description: "List actual accessible uses of the connection by models, service settings and project objects, including existing actions and current permissions. No new bindings or business calls. Exclude other projects.",
  kind: "query", effect: "read", scope: "home", scheduling: "concurrent", audiences: ["user", "agent", "mcp"], space: "home", permissions: ["connectors:management:read"], subject_kinds: ["connector"],
  input_schema: CONNECTOR_USAGES_INPUT_SCHEMA, output_schema: { type: "object", properties: { usages: { type: "array" }, issues: { type: "array", items: { type: "string" } } }, required: ["usages", "issues"] },
} };

export function connectorUsagesHandler(home: string, clientFor?: (caller: ActionCallContext) => ActionClient): ActionHandlerBinding {
  return bindActionHandler(connectorUsagesAction, async (value, caller) => {
    if (!clientFor) throw new ActionError("actions.unavailable", "Connector usage directory is unavailable", { text_key: "common.error.unavailable" });
    const client = clientFor(caller), nested = retainActionAuthority(caller, { ...connectorUsagesAction, provider_id: "system.connectors" });
    const directory = await client.discover(nested);
    const reporters = directory.filter(view => view.action.input_type === CONNECTOR_USAGES_INPUT_TYPE && view.action.output_type === CONNECTOR_USAGES_OUTPUT_TYPE);
    const issue = (title: string, reason: string) => readWorkbenchText("workbench.connectors-settings.title-reason", undefined, textArgs({ title, reason }));
    const reports: Array<{ usage: ConnectorUsage; source: { capability_id: string; provider_id: string }; reporter: string }> = [], issues: string[] = [];
    for (const reporter of reporters) {
      if (!reporter.availability.available) { issues.push(issue(reporter.provider.title, resolveActionErrorText(reporter.availability) ?? readWorkbenchText("workbench.connectors.error.usages-unavailable"))); continue; }
      const source = { capability_id: reporter.capability_id, provider_id: reporter.provider.provider_id };
      try {
        const { usages } = await client.invoke(nested, source, value) as { usages: ConnectorUsage[] };
        if (new Set(usages.map(usage => usage.usage_id)).size !== usages.length) throw new ActionError("actions.output_invalid", "Duplicate connector usage ID", { text_key: "common.error.internal" });
        reports.push(...usages.map(usage => ({ usage, source, reporter: reporter.provider.title })));
      } catch (error) {
        caller.signal?.throwIfAborted();
        issues.push(issue(reporter.provider.title, resolveActionErrorText(error) ?? readWorkbenchText("workbench.connectors.error.usages-unavailable")));
      }
    }
    await caller.beforeEffect();
    const current = await client.discover(nested);
    const connectionActive = withConnectorConnections(home, store => { const row = store.get(value.connection_id); return !!row && row.enabled && !row.disconnected_at; }, true) ?? false;
    const valid: typeof reports = [];
    for (const report of reports) {
      try {
        if (!current.some(view => view.capability_id === report.source.capability_id
          && view.provider.provider_id === report.source.provider_id && view.availability.available)) throw new ActionError("actions.provider_changed", "Usage reporter is no longer available", { text_key: "workbench.connectors.error.usages-unavailable" });
        await nested.validate_authority?.(report.source); valid.push(report);
      } catch (error) { caller.signal?.throwIfAborted(); issues.push(issue(report.reporter, resolveActionErrorText(error) ?? readWorkbenchText("workbench.connectors.error.usages-permission"))); }
    }
    return { usages: valid.map(({ usage, ...report }) => ({ ...report, ...usage,
      actions: usage.actions.map(entry => {
        const view = current.find(view => view.capability_id === entry.action.capability_id && view.provider.provider_id === entry.action.provider_id);
        const authorized = view && actionAllowedForCaller(view, caller);
        const reason = !connectionActive ? readWorkbenchText("workbench.connectors.error.disconnected")
          : !usage.enabled ? readWorkbenchText("workbench.connectors.error.usage-disabled")
          : !view ? readWorkbenchText("workbench.connectors.error.action-missing")
          : !authorized ? readWorkbenchText("common.error.forbidden")
          : !view.availability.available ? resolveActionErrorText(view.availability) ?? view.availability.reason : undefined;
        return { ...entry, available: !reason, ...(reason ? { reason } : {}), ...(view ? { title: view.action.title, input_schema: view.action.input_schema, permissions: view.action.permissions } : {}) };
      }),
    })), issues };
  });
}

// ---------------------------------------------------------------------------
// Plugin connection slot binding, usages & switch
// ---------------------------------------------------------------------------

// Which of the person's accounts a plugin installation's connection slot uses (`services.connections`, S0b-2, S-57). Only the person
// binds: the audience is `user`, so neither a plugin page nor an Agent nor MCP can choose the account a plugin sends requests with.
// Binding checks the installation's Manifest (BL-350): an installation of that plugin in the caller's project (or the Home's) that
// declares the slot, for that service and with that kind of binding; the plugin's send checks the declaration again. The installation action binds an
// `installation` slot: one account for the installation, in every project. The record action binds a `per_record` slot (S-71 provisional): one
// account for one of the plugin's records, in the caller's project.

const slot = {
  install_id: { type: "string", minLength: 1, maxLength: 160 },
  plugin_id: { type: "string", pattern: UUID_PATTERN },
  slot_id: { type: "string", pattern: "^[a-z][a-z0-9-]{0,63}$" },
} as const;
const pluginSlotActionMetadata = { scope: "home", audiences: ["user"], subject_kinds: ["connector"] } as const;
const record = { ...slot, record_key: { type: "string", minLength: 1, maxLength: PLUGIN_CONNECTION_RECORD_KEY_MAX, pattern: "^[^/:\\u0000-\\u001f\\u007f]+$" } } as const;
const binding = { service_id: { type: "string", pattern: "^[a-z0-9-]{1,100}$" }, connection_id: { anyOf: [{ type: "string", pattern: "^[a-z0-9-]{1,100}$" }, { type: "null" }] } } as const;
const slotInput = { type: "object", properties: slot, required: ["install_id", "plugin_id", "slot_id"] } as const;
const slotBindInput = { type: "object", properties: { ...slot, ...binding, only_if_unbound: { type: "boolean" } }, required: ["install_id", "plugin_id", "slot_id", "service_id", "connection_id"] } as const;
const recordInput = { type: "object", properties: record, required: ["install_id", "plugin_id", "slot_id", "record_key"] } as const;
const recordBindInput = { type: "object", properties: { ...record, ...binding, expected_connection_id: { type: "string", pattern: "^[a-z0-9-]{1,100}$" } }, required: ["install_id", "plugin_id", "slot_id", "record_key", "service_id", "connection_id"] } as const;
const result = { type: "object", properties: { connection: { type: ["object", "null"] } }, required: ["connection"] };

export const pluginSlotErrors = defineErrorCodes("connector.plugin_slots", { installation_missing: "not_found", slot_undeclared: "invalid", project_required: "invalid",
  usage_missing: "not_found", switch_failed: "conflict" });

/** What the platform knows about the plugins and projects a slot belongs to. */
export interface PluginSlotDirectory {
  /** The Manifest of that plugin's installation in this project (or the Home's), `null` when neither has it. */
  manifest(install_id: string, plugin_id: string, project_id: string | null | undefined): Promise<PluginManifest | null>;
  /** Every project's display name by id, read in one go: a report names many uses. */
  projectNames(): Promise<ReadonlyMap<string, string>>;
}
const noInstallations: PluginSlotDirectory = { manifest: async () => null, projectNames: async () => new Map() };

export const connectorPluginSlotActions: {
  read: ActionDefinition<InferActionInput<typeof slotInput>, { connection: ConnectorConnectionView | null }>;
  bind: ActionDefinition<InferActionInput<typeof slotBindInput>, { connection: ConnectorConnectionView | null }>;
  readRecord: ActionDefinition<InferActionInput<typeof recordInput>, { connection: ConnectorConnectionView | null }>;
  bindRecord: ActionDefinition<InferActionInput<typeof recordBindInput>, { connection: ConnectorConnectionView | null }>;
} = {
  read: { capability_id: "connectors.plugin_slot.read", operation: "query", action: { ...pluginSlotActionMetadata,
    title: "Read plugin connection slot account", description: "Read the account currently bound to a plugin installation's connection slot. An unbound slot can send only unauthenticated requests, and cannot contact a tenant site. Never returns credentials.",
    kind: "query", effect: "read", permissions: [CONNECTOR_MANAGEMENT_READ],
    input_schema: slotInput,
    output_schema: { type: "object", properties: { connection: { type: ["object", "null"] } }, required: ["connection"] } } },
  bind: { capability_id: "connectors.plugin_slot.bind", operation: "command", action: { ...pluginSlotActionMetadata,
    title: "Select account for plugin connection slot", description: "Bind a connected service account to a plugin installation's connection slot, or pass connection_id: null to unbind. Set only_if_unbound to true for an initial choice that must not replace a different account. Plugins send requests through the platform to fixed origins and never see credentials.",
    kind: "operation", effect: "local_write", permissions: [CONNECTOR_MANAGEMENT_WRITE],
    input_schema: slotBindInput,
    output_schema: { type: "object", properties: { connection: { type: ["object", "null"] } }, required: ["connection"] } } },
  readRecord: { capability_id: "connectors.plugin_slot.record.read", operation: "query", action: { ...pluginSlotActionMetadata, scope: "project",
    title: "Read plugin record account", description: "Read the account bound to a record in a per_record connection slot in this project. An unbound record may only use services that allow requests without credentials. Never returns credentials.",
    kind: "query", effect: "read", permissions: [CONNECTOR_MANAGEMENT_READ],
    input_schema: recordInput,
    output_schema: result } },
  bindRecord: { capability_id: "connectors.plugin_slot.record.bind", operation: "command", action: { ...pluginSlotActionMetadata, scope: "project",
    title: "Select account for plugin record", description: "Bind a connected service account to a record in a per_record connection slot declared by an installation in this project or Home, or pass connection_id: null to unbind. Plugins never see credentials.",
    kind: "operation", effect: "local_write", permissions: [CONNECTOR_MANAGEMENT_WRITE],
    input_schema: recordBindInput,
    output_schema: result } },
};

/**
 * An installation here that declares this slot, for this service, with this kind of binding. Only binding asks: unbinding only takes an
 * account away, so a binding left by a plugin no longer installed (or whose Manifest dropped the slot) can still be removed.
 */
async function assertDeclared(home: string, directory: PluginSlotDirectory, caller: ActionCallContext, input: Omit<InferActionInput<typeof slotBindInput>, "connection_id">, bindingKind: "installation" | "per_record") {
  const manifest = await directory.manifest(input.install_id, input.plugin_id, caller.project_id);
  const declared = matchPluginConnectionSlot(manifest?.connections, input.slot_id);
  if (!manifest) throw pluginSlotErrors.installation_missing("Plugin installation not found", { key: "workbench.connectors-settings.plugin-that-used-gone" });
  if (!declared || (declared.binding ?? "installation") !== bindingKind || declared.service_id !== input.service_id) {
    throw pluginSlotErrors.slot_undeclared("Account binding does not match the declared slot", { key: "common.error.invalid" });
  }
  if (declared.service_kind !== "source") return;
  const registry = await connectorHost().integrations.running(home);
  // S-71/S-97: the record belongs to the consumer, but only the current source provider uses the credential.
  // Read this again at the write so uninstalling the provider during beforeEffect cannot authorize a binding.
  const checkSource = () => {
    if (!registry.hasSource(declared.service_id)) throw pluginSlotErrors.slot_undeclared("Service is no longer in the source directory", { key: "workbench.connectors.error.source-missing" });
  };
  checkSource();
  return checkSource;
}

function bound(home: string, input: InferActionInput<typeof slotInput>, scope = pluginSlotScope(input.install_id)): ConnectorConnectionView | null {
  return withConnectorConnections(home, store => {
    const row = store.binding(scope, input.plugin_id, input.slot_id);
    const connection = row && store.get(row.connection_id);
    return connection ? { ...store.view(connection), state: shownState(home, connection, store.state(connection), lastConnectorCheck(store, connection.connection_id)) } : null;
  }, true) ?? null;
}

/** A record's scope, in the caller's project: the project is never read from the input. */
function recordScope(caller: ActionCallContext, input: InferActionInput<typeof recordInput>): string {
  if (!caller.project_id) throw pluginSlotErrors.project_required("Account binding requires the record's project", { key: "workbench.connectors.error.record-project" });
  return targetScope({ install_id: input.install_id, project_id: caller.project_id, record_key: input.record_key });
}

function assertSlotSwitchTarget(home: string, store: ConnectorConnectionStore, connectionId: string): void {
  const now = store.get(connectionId);
  if (!now || shownState(home, now, store.state(now), lastConnectorCheck(store, connectionId)) !== "connected") throw connectionSwitchErrors.target_unavailable("Switch target is unavailable", { key: "workbench.connectors-settings.new-connection-isn-t-available-right-now-check" });
}

export function connectorPluginSlotHandlers(home: string, directory: PluginSlotDirectory = noInstallations): ActionHandlerBinding[] {
  return [
    bindActionHandler(connectorPluginSlotActions.read, input => ({ connection: bound(home, input) })),
    bindActionHandler(connectorPluginSlotActions.bind, async (input, caller) => {
      if (input.only_if_unbound && input.connection_id === null) throw new ActionError("actions.input_invalid", "An initial choice needs an account", { text_key: "workbench.plugin-slots.error.choose-account" });
      const checkSource = input.connection_id !== null ? await assertDeclared(home, directory, caller, input, "installation") : undefined;
      await caller.beforeEffect();
      withConnectorConnections(home, store => {
        const scopeId = pluginSlotScope(input.install_id);
        if (input.connection_id === null) return store.unbind(scopeId, input.plugin_id, input.slot_id);
        checkSource?.();
        if (input.only_if_unbound) assertSlotSwitchTarget(home, store, input.connection_id);
        store.bind({ scopeId, pluginId: input.plugin_id, slotId: input.slot_id, serviceId: input.service_id, connectionId: input.connection_id,
          onlyIfUnbound: input.only_if_unbound });
      });
      return { connection: bound(home, input) };
    }),
    bindActionHandler(connectorPluginSlotActions.readRecord, (input, caller) => ({ connection: bound(home, input, recordScope(caller, input)) })),
    bindActionHandler(connectorPluginSlotActions.bindRecord, async (input, caller) => {
      const scope = recordScope(caller, input);
      if (input.expected_connection_id !== undefined && input.connection_id === null) throw new ActionError("actions.input_invalid", "Missing replacement account", { text_key: "workbench.connectors.error.choose-replacement" });
      const checkSource = input.connection_id !== null ? await assertDeclared(home, directory, caller, input, "per_record") : undefined;
      await caller.beforeEffect();
      withConnectorConnections(home, store => {
        if (input.connection_id === null) return store.unbind(scope, input.plugin_id, input.slot_id);
        checkSource?.();
        if (input.expected_connection_id !== undefined) assertSlotSwitchTarget(home, store, input.connection_id);
        store.bind({ expectedConnectionId: input.expected_connection_id, scopeId: scope, pluginId: input.plugin_id, slotId: input.slot_id, serviceId: input.service_id, connectionId: input.connection_id });
      });
      return { connection: bound(home, input, scope) };
    }),
  ];
}

/**
 * The plugin slots a connection is bound to, as its uses (T-121): installation slots, and `per_record` ones counted per plugin, slot and project,
 * never naming a record. A caller in a project sees that project's records only; one at the Home sees every project's. A plugin keeps no
 * connection of its own, so the platform, which holds the bindings, is the one to say where an account is used.
 */
export const connectorPluginSlotUsages = defineConnectorUsagesAction("connectors.plugin_slot.usages", "插件连接槽使用的连接", [CONNECTOR_MANAGEMENT_READ], "home");

/** One use of a connection: an installation slot, or one plugin slot's `per_record` bindings in one project; `scopes` are its binding rows. */
interface SlotUse { usage_id: string; install_id: string; plugin_id: string; slot_id: string; project_id?: string; scopes: string[] }

/** The uses of a connection the caller may see: a caller in a project sees that project's records only, one at the Home every project's. */
function slotUses(home: string, caller: ActionCallContext, connectionId: string): { connected: boolean; uses: Map<string, SlotUse> } | null {
  const found = withConnectorConnections(home, store => { const connection = store.get(connectionId); return connection ? { connected: store.state(connection) === "connected", bindings: store.pluginBindings(connectionId) } : null; }, true) ?? null;
  if (!found) return null;
  const uses = new Map<string, SlotUse>();
  for (const row of found.bindings) {
    if (row.project_id !== undefined && caller.project_id && row.project_id !== caller.project_id) continue;
    const usage_id = JSON.stringify([row.install_id, row.plugin_id, row.slot_id, row.project_id ?? null]);
    const use = uses.get(usage_id) ?? { usage_id, install_id: row.install_id, plugin_id: row.plugin_id, slot_id: row.slot_id, ...(row.project_id === undefined ? {} : { project_id: row.project_id }), scopes: [] };
    use.scopes.push(targetScope(row));
    uses.set(usage_id, use);
  }
  return { connected: found.connected, uses };
}

/**
 * A use reads as the person knows it (BL-920): the plugin's name and what the slot is for, as its Manifest says, and the project's name.
 * Each installation's Manifest is read once however many uses it has; an id is shown only where its name cannot be read.
 */
export function connectorPluginSlotUsagesHandler(home: string, directory: PluginSlotDirectory = noInstallations): ActionHandlerBinding {
  return bindActionHandler(connectorPluginSlotUsages, async (input, caller) => {
    const found = slotUses(home, caller, input.connection_id);
    if (!found) return { usages: [] };
    const manifests = new Map<string, Promise<PluginManifest | null>>();
    // The project list is opened only when a use is counted per project.
    const names = [...found.uses.values()].some(use => use.project_id !== undefined) ? directory.projectNames().catch(() => new Map<string, string>()) : Promise.resolve(new Map<string, string>());
    const manifestOf = (use: SlotUse) => {
      const key = JSON.stringify([use.install_id, use.plugin_id, use.project_id ?? caller.project_id ?? null]);
      const read = manifests.get(key) ?? directory.manifest(use.install_id, use.plugin_id, use.project_id ?? caller.project_id).catch(() => null);
      manifests.set(key, read);
      return read;
    };
    const usages: ConnectorUsage[] = await Promise.all([...found.uses.values()].map(async use => {
      const manifest = await manifestOf(use);
      const declared = matchPluginConnectionSlot(manifest?.connections, use.slot_id);
      const project = use.project_id === undefined ? undefined : (await names).get(use.project_id) ?? use.project_id;
      const title = manifest ? connectorHost().text.plugin(manifest, resolve => {
        const owner = pluginTextOwner(manifest);
        const name = resolveManifestText(owner, manifest.name, manifest.name_text, resolve);
        const reason = declared ? resolveManifestText(owner, declared.reason, declared.reason_text, resolve) : use.slot_id;
        return `${name} · ${reason}`;
      }) : `${use.plugin_id} · ${use.slot_id}`;
      return { usage_id: use.usage_id, title, enabled: found.connected, actions: [],
        detail: project === undefined
          ? readWorkbenchText("workbench.connectors.usage.installation")
          : readWorkbenchText("workbench.connectors.usage.records", undefined, textArgs({ project, count: use.scopes.length })) };
    }));
    return { usages };
  });
}

/**
 * Switching a plugin slot's account (§13.4) is binding it again, so each use passes what binding it would (S-57, S-71): an installation here
 * that declares the slot for this service with this kind of binding, and an account with confirmed service addresses. A
 * `per_record` use is switched only in the caller's own project, which comes from the call, never from the input. A use that does not pass is
 * refused alone; the account the use already has stays. Nothing is written before `beforeEffect`, and a use whose binding changed meanwhile is left.
 */
export const connectorPluginSlotSwitch = defineConnectorUsagesSwitchAction("connectors.plugin_slot.switch", "Switch plugin connection slot account", [CONNECTOR_MANAGEMENT_WRITE], "home");

export function connectorPluginSlotSwitchHandler(home: string, directory: PluginSlotDirectory = noInstallations): ActionHandlerBinding {
  return bindActionHandler(connectorPluginSlotSwitch, async (input, caller) => {
    const { to } = switchTarget(home, input.from_connection_id, input.to_connection_id);
    const found = slotUses(home, caller, input.from_connection_id), uses = found?.uses ?? new Map<string, SlotUse>();
    const out: ConnectorUsagesSwitchResult = { switched: [], refused: [] }, ready: { use: SlotUse; checkSource?: () => void }[] = [];
    for (const usage_id of input.usage_ids ?? [...uses.keys()]) {
      const use = uses.get(usage_id);
      try {
        if (!use) throw pluginSlotErrors.usage_missing("Account usage not found", { key: "workbench.connectors-settings.no-longer-uses-old-connection" });
        if (use.project_id !== undefined && use.project_id !== caller.project_id) throw pluginSlotErrors.project_required("Account binding requires the record's project", { key: "workbench.connectors.error.record-project" });
        const checkSource = await assertDeclared(home, directory, caller, { ...use, service_id: to.service_id }, use.project_id === undefined ? "installation" : "per_record");
        ready.push({ use, checkSource });
      } catch (error) { caller.signal?.throwIfAborted(); out.refused.push({ usage_id, code: refusalCode(error, pluginSlotErrors.switch_failed) }); }
    }
    for (const { use, checkSource } of ready) {
      await caller.beforeEffect();
      try {
        // Asked again at the write, in the one open this use takes: the account switched to may have been disconnected, marked (S-70)
        // or changed its declared addresses meanwhile, and the slot may have been bound to something else.
        withConnectorConnections(home, store => {
          checkSource?.();
          assertSlotSwitchTarget(home, store, to.connection_id);
          let switched = false;
          for (const scope of use.scopes) {
            if (store.binding(scope, use.plugin_id, use.slot_id)?.connection_id !== input.from_connection_id) continue;
            store.bind({ expectedConnectionId: input.from_connection_id, scopeId: scope, pluginId: use.plugin_id, slotId: use.slot_id, serviceId: to.service_id, connectionId: to.connection_id });
            switched = true;
          }
          if (!switched) throw pluginSlotErrors.usage_missing("Account usage not found", { key: "workbench.connectors-settings.no-longer-uses-old-connection" });
        });
        out.switched.push(use.usage_id);
      } catch (error) { out.refused.push({ usage_id: use.usage_id, code: refusalCode(error, pluginSlotErrors.switch_failed) }); }
    }
    return out;
  });
}
