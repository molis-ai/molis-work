import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { matchPluginConnectionSlot, PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import {
  PLUGIN_SOURCE_PULL_PUBLIC_FEED_PERMISSION, PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION, type ConnectorPullReceipt, type AccountPull, type ConfiguredPull, type SourceConfiguration, type ConnectorSignalDraft, type PluginConnectorAccountState, type PluginConnectorSourceClient, type RawEventAdapter,
} from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import type { ConnectorRawEvent } from "@molis-ai/molis-work-contracts/services/connector-host";
import { assertCapturedPluginActionCurrent, currentPluginInvocation, enterPluginRead, holdPluginResult, inPluginInstance, pluginInvocationReadOnly } from "./action-scope.js";
import { slotTarget, type PluginConnectionTarget } from "./connections-service.js";
import type { PluginSourcePullGate, PluginSourcePullRun } from "./source-pull-service.js";

const errors = defineErrorCodes("plugin", {
  source_pull_connector_call_required: "forbidden", source_pull_connector_permission_undeclared: "forbidden", source_pull_connector_action_not_concurrent: "forbidden",
  source_pull_connector_read_only: "forbidden", source_pull_connector_slot_undeclared: "invalid", source_pull_connector_request_invalid: "invalid",
});

const INTEGRATION_ID = /^[a-z0-9][a-z0-9-]{0,99}$/u;
const SETTING_KEY = /^[a-z][a-z0-9_]{0,31}$/u;
/** Names the platform reads from the bound account: a plugin cannot supply them, not even to be ignored. */
const RESERVED_SETTINGS = new Set(["token_refs", "connection_id", "credential_ref", "config"]);
const MAX_SETTINGS = 8, MAX_SETTING_VALUE = 512, MAX_CURSOR = 64 * 1024, MAX_EVENT = 1024 * 1024, MAX_SERVICES = 64;
const RAW_EVENT_TEXT = ["raw_event_id", "provider_dedupe_id", "occurred_at", "observed_at"] as const;

/** The Host's side of a connector pull: the registry's integrations and the person's binding. No plugin code chooses either. */
export interface PluginConnectorPort {
  configure(request: SourceConfiguration, retain: (validate: () => void) => void): Promise<SourceConfiguration>;
  pullConfigured(request: ConfiguredPull, run: PluginSourcePullRun & {
    authorize(permission: string): void;
    retainProvider(validate: () => void): void;
  }): Promise<ConnectorPullReceipt>;
  catalog: PluginConnectorSourceClient["catalog"];
  /** Whether the integration is registered as a source of this service, and its adapter's identity. Refuses what is not. */
  open(service_id: string, integration_id: string): Promise<RawEventAdapter["adapter"]>;
  pull(target: PluginConnectionTarget, request: { readonly integration_id: string; readonly cursor: unknown; readonly intent?: { readonly sync_mode?: string }; readonly settings?: Readonly<Record<string, string>> },
    run: Pick<PluginSourcePullRun, "signal" | "current" | "beforeEffect"> & {
      /** Trusted Host producer check, retained for every subsequent commit by this invocation. Never plugin input. */
      retainProvider(validate: () => void): void;
    }): Promise<ConnectorPullReceipt>;
  adapt(target: PluginConnectionTarget, integration_id: string, event: ConnectorRawEvent): Promise<ConnectorSignalDraft>;
  accounts(service_ids: readonly string[]): Promise<Readonly<Record<string, PluginConnectorAccountState>>>;
}

/**
 * The client a plugin's `services.sourcePull.connector` is. Authority comes from the call the plugin's code is running in, as with
 * `services.connections`: this installation's own action (or kept job) declaring `connections:use` and `sources:pull_connector`, both held
 * by the caller; a pull also needs `scheduling: "concurrent"` and a call that may write. The slot is a `per_record` slot of the Manifest and
 * the record is the call's project's. The request is closed: the account is the person's binding, never a field.
 */
export function createPluginConnectorSourceClient(manifest: PluginManifest, port: PluginConnectorPort, gate: PluginSourcePullGate): PluginConnectorSourceClient {
  const slots = manifest.connections?.slots ?? [];
  const enter = (permissions: readonly string[], pulls: boolean) => {
    const scope = currentPluginInvocation();
    if (!scope || !inPluginInstance(scope, gate) || "scene" in scope) throw errors.source_pull_connector_call_required("Account sources require an action or job of this plugin", { key: "common.error.forbidden" });
    const missing = permissions.find(item => !manifest.permissions.some(p => p.permission === item) || !scope.caller.permissions.includes(item) || ("definition" in scope && !scope.definition.action.permissions.includes(item)));
    if (missing) throw errors.source_pull_connector_permission_undeclared(`Caller lacks a declared and granted ${missing} permission`, { key: "common.error.forbidden" });
    if (pulls && "definition" in scope && scope.definition.action.scheduling !== "concurrent") throw errors.source_pull_connector_action_not_concurrent("Pulling an account source requires a concurrent action", { key: "common.error.forbidden" });
    if (pulls && pluginInvocationReadOnly(scope)) throw errors.source_pull_connector_read_only("A read-only call cannot pull an account source", { key: "common.error.forbidden" });
    return scope;
  };
  const currentFor = (scope: NonNullable<ReturnType<typeof currentPluginInvocation>>, permissions: readonly string[], signal?: AbortSignal) => () => {
    signal?.throwIfAborted(); gate.assertActive();
    for (const permission of permissions) gate.requireGrant(permission);
    assertCapturedPluginActionCurrent(scope, gate); signal?.throwIfAborted();
  };
  const slotOf = (slot_id: unknown) => {
    const slot = matchPluginConnectionSlot(manifest.connections, slot_id);
    if (!slot || slot.binding !== "per_record") throw errors.source_pull_connector_slot_undeclared("Connection slot is not declared for per-record binding", { key: "common.error.invalid" });
    return slot;
  };
  const integration = (value: unknown): string => {
    if (typeof value !== "string" || !INTEGRATION_ID.test(value)) throw errors.source_pull_connector_request_invalid("Invalid integration ID", { key: "common.error.invalid" });
    return value;
  };
  const both = [PLUGIN_CONNECTIONS_PERMISSION, PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION];
  return Object.freeze<PluginConnectorSourceClient>({
    async open(slot_id, integration_id) {
      const slot = slotOf(slot_id), id = integration(integration_id), scope = enter(both, false);
      const current = currentFor(scope, both, scope.signal);
      current();
      const adapter = await port.open(slot.service_id, id);
      current();
      return { adapter: { plugin_id: String(adapter.plugin_id) } };
    },
    async configure(request) {
      const scope = enter([PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION], false);
      const current = currentFor(scope, [PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION], scope.signal);
      current();
      const config = await port.configure(configuration(closed(request, ["integration_id", "values", "preset_id"], "Source configuration")), validate => holdPluginResult(scope, validate));
      current();
      return structuredClone(config);
    },
    async pull(request, options) {
      if (request && typeof request === "object" && "values" in request) {
        const value = closed(request, ["integration_id", "values", "preset_id", "record_key", "operation_id", "cursor", "limits"], "Source request");
        const permissions = [PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION];
        const scope = enter(permissions, true);
        if (scope.caller.project_id !== gate.project_id || typeof value.record_key !== "string" || !value.record_key.trim() || value.record_key.length > 200
          || typeof value.operation_id !== "string" || !/^[A-Za-z0-9._:-]{1,200}$/u.test(value.operation_id)) throw errors.source_pull_connector_request_invalid("Invalid source record or operation ID", { key: "common.error.invalid" });
        const limits = value.limits === undefined ? {} : closed(value.limits, ["max_items", "max_bytes", "deadline_ms"], "Source limits");
        if (Object.values(limits).some(n => typeof n !== "number" || !Number.isSafeInteger(n) || n <= 0)) throw errors.source_pull_connector_request_invalid("Source limits must be positive integers", { key: "common.error.invalid" });
        const checked = { ...configuration(value), record_key: value.record_key, operation_id: value.operation_id,
          cursor: plainCursor(value.cursor), limits: { ...manifest.limits?.source_pull, ...limits } };
        const signal = AbortSignal.any([scope.signal, options?.signal].filter((item): item is AbortSignal => item !== undefined));
        const current = currentFor(scope, permissions, signal);
        const beforeEffect = async () => { current(); if ("definition" in scope) await scope.caller.beforeEffect(); current(); };
        await beforeEffect();
        const receipt = await port.pullConfigured(checked, { signal, current, beforeEffect,
          authorize(permission) { enter([permission], true); permissions.push(permission); current();
            if (permission === PLUGIN_SOURCE_PULL_PUBLIC_FEED_PERMISSION && typeof options?.hold !== "function") throw errors.source_pull_connector_request_invalid("A hold is required before writing source content", { key: "common.error.invalid" });
          },
          retainProvider: validate => holdPluginResult(scope, validate),
          async hold(refs) {
            current(); await options!.hold!(Object.freeze([...refs])); current();
          },
        });
        await beforeEffect();
        return structuredClone(receipt);
      }
      const checked = checkedPull(request), slot = slotOf(checked.slot_id), scope = enter(both, true);
      const target = slotTarget(manifest, gate, slot, checked.record_key, scope.caller.project_id);
      const signal = AbortSignal.any([scope.signal, options?.signal].filter((item): item is AbortSignal => item !== undefined));
      const current = currentFor(scope, both, signal);
      const beforeEffect = async () => { current(); if ("definition" in scope) await scope.caller.beforeEffect(); current(); };
      await beforeEffect();
      const receipt = await port.pull(target, { integration_id: checked.integration_id, cursor: checked.cursor, ...(checked.intent ? { intent: checked.intent } : {}),
        ...(checked.settings ? { settings: checked.settings } : {}) }, { signal, current, beforeEffect, retainProvider: validate => holdPluginResult(scope, validate) });
      await beforeEffect();
      // Rebuilt from five fields, so nothing else the Host's side might carry (a connection, a reference) reaches the plugin.
      const { receipt_id, driver_id, started_at, completed_at, result } = structuredClone(receipt);
      return { receipt_id, driver_id, started_at, completed_at, result };
    },
    async adapt(request) {
      const checked = checkedAdapt(request), slot = slotOf(checked.slot_id), scope = enter(both, false);
      const target = slotTarget(manifest, gate, slot, checked.record_key, scope.caller.project_id);
      const current = currentFor(scope, both, scope.signal);
      current();
      const adapted = await port.adapt(target, checked.integration_id, checked.event);
      current();
      return structuredClone(adapted);
    },
    async catalog() {
      const current = enterPluginRead(gate, PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION, message => errors.source_pull_connector_call_required(message, { key: "common.error.forbidden" }));
      const entries = await port.catalog();
      current();
      return structuredClone(entries);
    },
    async accounts(requested) {
      if (requested !== undefined && (!Array.isArray(requested) || requested.length > MAX_SERVICES || !requested.every(id => typeof id === "string"))) {
        throw errors.source_pull_connector_request_invalid("No connection slot declared for the requested service", { key: "common.error.invalid" });
      }
      // Which of the declared services has an account, and whether it can be pulled: a pure read, never a credential or token (C-02). Any call
      // of this installation may ask, its action declaring the permission or not, and the permission service is asked as for a read (总规范
      // §5.9 统筹口径二十四); the person turning the permission off refuses it.
      const current = enterPluginRead(gate, PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION, message => errors.source_pull_connector_call_required(message, { key: "common.error.forbidden" }));
      const selected = requested && new Set(requested);
      const declared = new Set(slots.flatMap(slot => slot.service_id === undefined ? [] : [slot.service_id]));
      if (slots.some(slot => slot.service_kind === "source")) {
        for (const { service_id, setup } of await port.catalog()) if (!setup) declared.add(service_id);
        current();
      }
      if (selected && [...selected].some(id => !declared.has(id))) throw errors.source_pull_connector_request_invalid("No connection slot declared for the requested service", { key: "common.error.invalid" });
      const services = selected ?? declared;
      const answer = await port.accounts([...services]);
      current();
      return Object.fromEntries(Object.entries(answer).filter(([service]) => services.has(service)).map(([service, state]) => [service, {
        bound: state.bound === true, pullable: state.pullable === true, title: typeof state.title === "string" && state.title.trim() ? [...state.title.trim()].slice(0, 120).join("") : service }]));
    },
  });

  function configuration(value: Record<string, unknown>): SourceConfiguration {
    const { values, preset_id } = value;
    if (!values || typeof values !== "object" || Array.isArray(values) || Object.values(values).some(v => typeof v !== "string" || !v.trim() || v.length > 2048)
      || preset_id !== undefined && typeof preset_id !== "string") throw errors.source_pull_connector_request_invalid("Invalid source fields or preset", { key: "common.error.invalid" });
    return { integration_id: integration(value.integration_id), values: structuredClone(values) as SourceConfiguration["values"], ...(preset_id === undefined ? {} : { preset_id }) };
  }

  function checkedPull(request: unknown): AccountPull {
    const value = closed(request, ["slot_id", "integration_id", "record_key", "cursor", "intent", "settings"], "Connector pull request");
    const intent = value.intent === undefined ? undefined : closed(value.intent, ["sync_mode"], "intent");
    if (intent?.sync_mode !== undefined && (typeof intent.sync_mode !== "string" || intent.sync_mode.length === 0 || intent.sync_mode.length > 40)) throw errors.source_pull_connector_request_invalid("Invalid sync_mode", { key: "common.error.invalid" });
    return { slot_id: value.slot_id as string, integration_id: integration(value.integration_id), record_key: value.record_key as string, cursor: plainCursor(value.cursor),
      ...(intent ? { intent: intent as { sync_mode?: string } } : {}), ...(value.settings === undefined ? {} : { settings: checkedSettings(value.settings) }) };
  }

  function checkedAdapt(request: unknown): { slot_id: string; integration_id: string; record_key: string; event: ConnectorRawEvent } {
    const value = closed(request, ["slot_id", "integration_id", "record_key", "event"], "Adaptation request");
    return { slot_id: value.slot_id as string, integration_id: integration(value.integration_id), record_key: value.record_key as string, event: checkedEvent(value.event) };
  }
}

/** A request object with only the fields listed: any other is refused before anything leaves. */
function closed(value: unknown, allowed: readonly string[], what: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw errors.source_pull_connector_request_invalid(`${what} must be an object`, { key: "common.error.invalid" });
  const extra = Object.keys(value).filter(key => !allowed.includes(key));
  if (extra.length > 0) throw errors.source_pull_connector_request_invalid(`${what} contains unknown fields`, { key: "common.error.invalid" });
  return value as Record<string, unknown>;
}

function checkedSettings(value: unknown): Readonly<Record<string, string>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw errors.source_pull_connector_request_invalid("Connector settings must be an object", { key: "common.error.invalid" });
  const entries = Object.entries(value);
  if (entries.length > MAX_SETTINGS) throw errors.source_pull_connector_request_invalid(`Connector settings exceed ${MAX_SETTINGS} entries`, { key: "common.error.invalid" });
  for (const [key, setting] of entries) {
    if (!SETTING_KEY.test(key) || RESERVED_SETTINGS.has(key)) throw errors.source_pull_connector_request_invalid("Invalid or reserved connector setting name", { key: "common.error.invalid" });
    if (typeof setting !== "string" || setting.length > MAX_SETTING_VALUE) throw errors.source_pull_connector_request_invalid(`Connector setting must be text of at most ${MAX_SETTING_VALUE} characters`, { key: "common.error.invalid" });
  }
  return Object.freeze({ ...(value as Record<string, string>) });
}

function plainCursor(value: unknown): unknown {
  try {
    const text = JSON.stringify(value);
    if (text !== undefined && text.length > MAX_CURSOR) throw new Error("too large");
    return structuredClone(value);
  } catch { throw errors.source_pull_connector_request_invalid(`Cursor must be plain data of at most ${MAX_CURSOR / 1024} KB`, { key: "common.error.invalid" }); }
}

function checkedEvent(value: unknown): ConnectorRawEvent {
  const event = closed(value, [...RAW_EVENT_TEXT, "payload", "cursor_after"], "Raw event");
  if (!RAW_EVENT_TEXT.every(key => key === "occurred_at" && event[key] === null || typeof event[key] === "string" && (event[key] as string).length > 0 && (event[key] as string).length <= 2_048)
    || !event.payload || typeof event.payload !== "object" || Array.isArray(event.payload)) throw errors.source_pull_connector_request_invalid("Invalid raw event fields", { key: "common.error.invalid" });
  try {
    if (JSON.stringify(event).length > MAX_EVENT) throw new Error("too large");
    const copy = structuredClone(event);
    return { raw_event_id: copy.raw_event_id as string, provider_dedupe_id: copy.provider_dedupe_id as string, occurred_at: copy.occurred_at as string | null,
      observed_at: copy.observed_at as string, payload: copy.payload as Record<string, unknown>, ...(copy.cursor_after === undefined ? {} : { cursor_after: copy.cursor_after }) };
  } catch { throw errors.source_pull_connector_request_invalid("Raw event must be plain data of at most 1 MB", { key: "common.error.invalid" }); }
}
