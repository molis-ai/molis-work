import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { matchPluginConnectionSlot, PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import {
  PLUGIN_EVIDENCE_READ_PERMISSION,
  PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION,
  PLUGIN_SOURCE_PULL_PUBLIC_FEED_PERMISSION,
  PLUGIN_SOURCE_PULL_QUERY_PERMISSION,
  type AccountPull,
  type ConfiguredPull,
  type ConnectorPullReceipt,
  type ConnectorSignalDraft,
  type PluginConnectorAccountState,
  type PluginConnectorSourceClient,
  type PluginSourcePullClient,
  type PluginSourceVocabulary,
  type RawEventAdapter,
  type SourceConfiguration,
  type SourceDeliveryCheck,
  type SourcePullKind,
  type SourcePullOptions,
  type SourcePullRequest,
  type SourcePullResult, type SourceAttachmentSave } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import type { ConnectorRawEvent } from "@molis-ai/molis-work-contracts/services/connector-host";
import { checkedSourcePresentation, checkedSourcePresentationInput } from "@molis-ai/molis-work-plugin-sdk";
import {
  assertCapturedPluginActionCurrent,
  currentPluginInvocation,
  enterPluginRead,
  holdPluginResult,
  inPluginInstance,
  pluginInvocationReadOnly,
  type PluginInstance,
} from "./action-scope.js";
import { slotTarget, type PluginConnectionTarget } from "./connections-service.js";

type InvocationScope = NonNullable<ReturnType<typeof currentPluginInvocation>>;

const errors = defineErrorCodes("plugin", {
  source_pull_connector_call_required: "forbidden", source_pull_connector_permission_undeclared: "forbidden", source_pull_connector_action_not_concurrent: "forbidden",
  source_pull_connector_read_only: "forbidden", source_pull_connector_slot_undeclared: "invalid", source_pull_connector_request_invalid: "invalid",
  source_pull_call_required: "forbidden", source_pull_permission_undeclared: "forbidden", source_pull_action_not_concurrent: "forbidden",
  source_pull_read_only: "forbidden", source_pull_request_invalid: "invalid", source_pull_hold_invalid: "invalid",
});

const INTEGRATION_ID = /^[a-z0-9][a-z0-9-]{0,99}$/u;
const DELIVERY_SCOPE = /^[0-9a-f]{64}$/u;
const SETTING_KEY = /^[a-z][a-z0-9_]{0,31}$/u;
/** Names the platform reads from the bound account: a plugin cannot supply them, not even to be ignored. */
const RESERVED_SETTINGS = new Set(["token_refs", "connection_id", "credential_ref", "config"]);
const MAX_SETTINGS = 8, MAX_SETTING_VALUE = 512, MAX_CURSOR = 64 * 1024, MAX_EVENT = 1024 * 1024, MAX_SERVICES = 64;
const RAW_EVENT_TEXT = ["raw_event_id", "provider_dedupe_id", "occurred_at", "observed_at"] as const;

const OPERATION_ID = /^[A-Za-z0-9._:-]{1,200}$/u;
const EVIDENCE_REF = /^molis-work-evidence\/sha256\/[0-9a-f]{64}$/u;
/** The fields each kind of request may carry, and no others: where a pull goes is the platform's to decide, never an argument. */
const REQUEST_FIELDS: Readonly<Record<SourcePullKind, readonly string[]>> = Object.freeze({
  web_query: ["kind", "operation_id", "source_name", "query", "read_pages"],
});

/** What the Host's side is handed for one pull. `hold` is the plugin's; everything else is the call's own state. */
export interface PluginSourcePullRun {
  /** Told the references of the bodies about to be written; the write waits for it. */
  hold(content_refs: readonly string[]): Promise<void>;
  readonly signal: AbortSignal;
  /** Throws when the call is no longer current (cancelled, revoked, stopped, ended). */
  current(): void;
  /** The same recheck, and the action's own, right before an effect (a body written, a record kept). */
  beforeEffect(): Promise<void>;
}

/** The Host's side: the request's route, the transports, the evidence store. No plugin code chooses any of them. */
export interface PluginSourcePullPort {
  plan(request: SourcePullRequest): { intent_fingerprint: string };
  pull(request: SourcePullRequest, run: PluginSourcePullRun): Promise<SourcePullResult>;
  readEvidence(content_ref: string): string | null;
  /** Pure: no I/O, no state. */
  readonly vocabulary: PluginSourceVocabulary;
  /** Sources through the integration registry; a Host without a registry leaves it out and the plugin gets no `connector`. */
  readonly connector?: PluginConnectorPort;
}

export interface PluginSourcePullGate extends PluginInstance {
  /** The project this activation belongs to: the record of a `per_record` slot is always the call's, and the call's project must be this one. */
  readonly project_id?: string;
  assertActive(): void;
  requireGrant(permission: string): void;
  /**
   * A pure read of a held service (whether an account is connected, a source presentation), asked as a read: the space's default serves
   * an enabled plugin and the person's refusal refuses (总规范 §5.9 统筹口径二十四). Absent, `requireGrant` answers.
   */
  requireRead?(permission: string): void;
  /** The instance's declared files, when its Manifest declares any (`owner_files`): where `saveAttachment` puts a file. */
  readonly files?: {
    readonly write_permission: string;
    receive(relative: string, body: AsyncIterable<Uint8Array>, commit: () => Promise<void>): Promise<{ byte_length: number }>;
  };
}

/** Takes a file as it arrives and keeps it only once `commit`, asked after the last byte, lets it. Called again from the start when a download is resent. */
export type AttachmentReceiver = (body: AsyncIterable<Uint8Array>, commit: () => Promise<void>) => Promise<{ byte_length: number }>;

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
      onDeliveryScope?(scope: string): void;
    }): Promise<ConnectorPullReceipt>;
  verifyDelivery(target: PluginConnectionTarget, request: Omit<SourceDeliveryCheck, "slot_id" | "record_key">,
    run: Parameters<PluginConnectorPort["pull"]>[2]): Promise<void>;
  saveAttachment(target: PluginConnectionTarget, request: { readonly integration_id: string; readonly item_id: string; readonly attachment_id: string;
    readonly settings?: Readonly<Record<string, string>> }, run: Parameters<PluginConnectorPort["pull"]>[2], receive: AttachmentReceiver): Promise<{ byte_length: number }>;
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
    if (!scope || !inPluginInstance(scope, gate)) throw errors.source_pull_connector_call_required("Account sources require an action or job of this plugin", { key: "common.error.forbidden" });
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
      const onDeliveryScope = options?.onDeliveryScope;
      let delivery: string | undefined;
      await beforeEffect();
      const receipt = await port.pull(target, { integration_id: checked.integration_id, cursor: checked.cursor, ...(checked.intent ? { intent: checked.intent } : {}),
        ...(checked.settings ? { settings: checked.settings } : {}) }, { signal, current, beforeEffect, retainProvider: validate => holdPluginResult(scope, validate),
        ...(onDeliveryScope && { onDeliveryScope(value: string) { delivery = value; } }) });
      await beforeEffect();
      // Rebuilt from five fields, so nothing else the Host's side might carry (a connection, a reference) reaches the plugin.
      const { receipt_id, driver_id, started_at, completed_at, result } = structuredClone(receipt);
      if (result.ok && typeof delivery === "string" && DELIVERY_SCOPE.test(delivery)) { onDeliveryScope?.(delivery); current(); }
      return { receipt_id, driver_id, started_at, completed_at, result };
    },
    async verifyDelivery(request) {
      const value = closed(request, ["slot_id", "integration_id", "record_key", "settings", "delivery_scope"], "Delivery check");
      const scope = enter(both, true), slot = slotOf(value.slot_id);
      const target = slotTarget(manifest, gate, slot, value.record_key, scope.caller.project_id);
      const delivery_scope = value.delivery_scope;
      if (typeof delivery_scope !== "string" || !DELIVERY_SCOPE.test(delivery_scope)) throw errors.source_pull_connector_request_invalid("Invalid delivery scope", { key: "common.error.invalid" });
      const checked = { integration_id: integration(value.integration_id), delivery_scope,
        ...(value.settings === undefined ? {} : { settings: checkedSettings(value.settings) }) };
      const signal = scope.signal ?? new AbortController().signal;
      const current = currentFor(scope, both, signal);
      const beforeEffect = async () => { current(); if ("definition" in scope) await scope.caller.beforeEffect(); current(); };
      await beforeEffect();
      await port.verifyDelivery(target, checked, { signal, current, beforeEffect, retainProvider: validate => holdPluginResult(scope, () => {
        gate.assertActive();
        for (const permission of both) gate.requireGrant(permission);
        validate();
      }) });
      await beforeEffect();
    },
    ...(gate.files ? { async saveAttachment(request: SourceAttachmentSave, options?: { readonly signal?: AbortSignal }) {
      const files = gate.files!, value = closed(request, ["slot_id", "integration_id", "record_key", "item_id", "attachment_id", "file", "settings"], "Attachment request");
      for (const key of ["item_id", "attachment_id", "file"]) {
        const text = value[key];
        if (typeof text !== "string" || !text || text.length > 2_048) throw errors.source_pull_connector_request_invalid("Invalid attachment request", { key: "common.error.invalid" });
      }
      const permissions = [...both, files.write_permission], slot = slotOf(value.slot_id), scope = enter(permissions, true);
      const target = slotTarget(manifest, gate, slot, value.record_key, scope.caller.project_id);
      const signal = AbortSignal.any([scope.signal, options?.signal].filter((item): item is AbortSignal => item !== undefined));
      const current = currentFor(scope, [...permissions, "storage:private"], signal);
      const beforeEffect = async () => { current(); if ("definition" in scope) await scope.caller.beforeEffect(); current(); };
      await beforeEffect();
      const { byte_length } = await port.saveAttachment(target, { integration_id: integration(value.integration_id), item_id: value.item_id as string, attachment_id: value.attachment_id as string,
        ...(value.settings === undefined ? {} : { settings: checkedSettings(value.settings) }) }, { signal, current, beforeEffect, retainProvider: validate => holdPluginResult(scope, validate) },
        (body, commit) => files.receive(value.file as string, body, async () => { await commit(); await beforeEffect(); }));
      return { byte_length };
    } } : {}),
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
    // L5: what one request line carries; no source is asked about a longer one.
    if (values && typeof values === "object" && Object.values(values).some(v => typeof v === "string" && v.length > 2048)) {
      throw errors.source_pull_connector_request_invalid("Source field exceeds 2048 characters", { key: "common.error.too-large" });
    }
    if (!values || typeof values !== "object" || Array.isArray(values) || Object.values(values).some(v => typeof v !== "string" || !v.trim())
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

// ── Public source-pull service (formerly source-pull-service.ts) ───────────

/**
 * The client a plugin's `services.sourcePull` is. Authority comes from the call the plugin's code is running in, never from an
 * argument (as `services.connections`): this installation's own action declaring the permission (and `scheduling: "concurrent"` to
 * pull), or one of its kept jobs. Outside every call, from another installation, and in a read-only call for the
 * methods that write, it refuses. The request is closed: a field the kind does not list is refused before anything leaves.
 */
export function createPluginSourcePullClient(manifest: PluginManifest, port: PluginSourcePullPort, gate: PluginSourcePullGate): PluginSourcePullClient {
  const declared = (permission: string) => manifest.permissions.some(item => item.permission === permission);
  const enter = (permissions: readonly string[], writes: boolean, concurrent: boolean) => {
    const scope = currentPluginInvocation();
    if (!scope || !inPluginInstance(scope, gate)) throw errors.source_pull_call_required("Source pulls and evidence reads require an action or job of this plugin", { key: "common.error.forbidden" });
    const permission = permissions.find(item => scope.caller.permissions.includes(item) && ("definition" in scope ? scope.definition.action.permissions.includes(item) : true));
    if (!permission) throw errors.source_pull_permission_undeclared("Caller lacks a declared and granted source permission", { key: "common.error.forbidden" });
    if ("definition" in scope && concurrent && scope.definition.action.scheduling !== "concurrent") throw errors.source_pull_action_not_concurrent("Source pulls require a concurrent action", { key: "common.error.forbidden" });
    if (writes && pluginInvocationReadOnly(scope)) throw errors.source_pull_read_only("A read-only call cannot pull source data", { key: "common.error.forbidden" });
    return { scope, permission };
  };
  const currentFor = (scope: InvocationScope, permission: string, signal?: AbortSignal) => () => {
    signal?.throwIfAborted(); gate.assertActive(); gate.requireGrant(permission);
    assertCapturedPluginActionCurrent(scope, gate); signal?.throwIfAborted();
  };
  const entered = (request: unknown, writes: boolean) => {
    const checked = checkedRequest(request);
    return { checked, ...enter([PLUGIN_SOURCE_PULL_QUERY_PERMISSION], writes, writes) };
  };
  const client: { -readonly [Key in keyof PluginSourcePullClient]: PluginSourcePullClient[Key] } = {};
  if (declared(PLUGIN_SOURCE_PULL_QUERY_PERMISSION)) {
    client.plan = async request => {
      const { checked, scope, permission } = entered(request, false);
      currentFor(scope, permission)();
      return { intent_fingerprint: port.plan(checked).intent_fingerprint };
    };
    client.pull = async (request: SourcePullRequest, options: SourcePullOptions): Promise<SourcePullResult> => {
      if (!options || typeof options.hold !== "function") throw errors.source_pull_hold_invalid("A hold is required before writing source content", { key: "common.error.invalid" });
      const { checked, scope, permission } = entered(request, true);
      const signal = AbortSignal.any([scope.signal, options.signal].filter((item): item is AbortSignal => item !== undefined));
      const current = currentFor(scope, permission, signal);
      const beforeEffect = async () => { current(); if ("definition" in scope) await scope.caller.beforeEffect(); current(); };
      await beforeEffect();
      const result = await port.pull(checked, {
        signal, current, beforeEffect,
        async hold(content_refs) {
          if (!Array.isArray(content_refs) || content_refs.length === 0 || content_refs.length > 100 || !content_refs.every(ref => typeof ref === "string" && EVIDENCE_REF.test(ref))) {
            throw errors.source_pull_hold_invalid("Invalid content reference in source hold", { key: "common.error.invalid" });
          }
          current();
          await options.hold(Object.freeze([...new Set(content_refs)]));
          current();
        },
      });
      await beforeEffect();
      return structuredClone(result);
    };
  }
  if (declared(PLUGIN_SOURCE_PULL_PUBLIC_FEED_PERMISSION)) {
    // Pure and read-only: any call of this installation may ask, its action declaring the permission or not, and the permission service is
    // asked as for a read (总规范 §5.9 统筹口径二十四); the person turning the permission off refuses it. Each answer is a copy of plain data.
    const vocabulary = port.vocabulary;
    const reading = () => enterPluginRead(gate, PLUGIN_SOURCE_PULL_PUBLIC_FEED_PERMISSION, message => errors.source_pull_call_required(message, { key: "common.error.forbidden" }));
    const word = (value: unknown, max = 2_048): string => {
      if (typeof value !== "string" || value.length === 0 || value.length > max) throw errors.source_pull_request_invalid(`Source argument must be text between 1 and ${max} characters`, { key: "common.error.invalid" });
      return value;
    };
    client.vocabulary = Object.freeze<PluginSourceVocabulary>({
      presentation: async (id, input) => {
        const checked = checkedSourcePresentationInput(input), name = word(id, 64);
        const current = reading();
        const result = await vocabulary.presentation(name, checked);
        current();
        return checkedSourcePresentation(result);
      },
    });
  }
  if (declared(PLUGIN_EVIDENCE_READ_PERMISSION)) {
    client.evidence = Object.freeze({
      async read(content_ref: string): Promise<string | null> {
        if (typeof content_ref !== "string" || !EVIDENCE_REF.test(content_ref)) throw errors.source_pull_request_invalid("Invalid evidence content reference", { key: "common.error.invalid" });
        const { scope, permission } = enter([PLUGIN_EVIDENCE_READ_PERMISSION], false, false);
        currentFor(scope, permission, scope.signal)();
        return port.readEvidence(content_ref);
      },
    });
  }
  if (declared(PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION) && port.connector) client.connector = createPluginConnectorSourceClient(manifest, port.connector, gate);
  return Object.freeze(client);
}

function checkedRequest(request: unknown): SourcePullRequest {
  if (!request || typeof request !== "object" || Array.isArray(request)) throw errors.source_pull_request_invalid("Source request must be an object", { key: "common.error.invalid" });
  const value = request as Record<string, unknown>, kind = value.kind;
  if (typeof kind !== "string" || !Object.hasOwn(REQUEST_FIELDS, kind)) throw errors.source_pull_request_invalid("Unknown source request kind", { key: "common.error.invalid" });
  const allowed = REQUEST_FIELDS[kind as SourcePullKind];
  const extra = Object.keys(value).filter(key => !allowed.includes(key));
  if (extra.length > 0) throw errors.source_pull_request_invalid("Source request contains unknown fields", { key: "common.error.invalid" });
  if (typeof value.operation_id !== "string" || !OPERATION_ID.test(value.operation_id)) throw errors.source_pull_request_invalid("Invalid source operation ID", { key: "common.error.invalid" });
  if (typeof value.source_name !== "string" || !value.source_name.length) throw errors.source_pull_request_invalid("Source name must be a nonempty string", { key: "common.error.invalid" });
  const base = { operation_id: value.operation_id, source_name: value.source_name };
  if (typeof value.query !== "string" || !value.query.length) throw errors.source_pull_request_invalid("Source query must be a nonempty string", { key: "common.error.invalid" });
  if (!Number.isSafeInteger(value.read_pages) || (value.read_pages as number) < 1) throw errors.source_pull_request_invalid("read_pages must be a positive integer", { key: "common.error.invalid" });
  return { kind: "web_query", ...base, query: value.query, read_pages: value.read_pages as number };
}
