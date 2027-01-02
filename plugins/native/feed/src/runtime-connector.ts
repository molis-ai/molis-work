import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { feedErrors } from "./contract/feed.js";
import type { SignalCommands } from "./contract/signals.js";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { pluginErrors, type IntegrationProviderItem } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConnectionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import type { PluginConnectorSourceClient } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import type { ConnectorHostApi, ConnectorRawEvent, SourceAttachment } from "@molis-ai/molis-work-contracts/services/connector-host";
import { listenerErrors } from "./store/listener.js";
import type { ConnectorAuthStatus } from "./source-sync-support.js";
import type { FeedApplication } from "./application.js";
import type { FeedInboxActionPorts } from "./inbox-actions.js";
import { FeedConnectorSync } from "./connector-sync.js";
import { accountSyncKind, connectorSlotOf, integrationKeyOf } from "./helpers.js";
import type { FeedSourceRecord } from "./projection.js";
import { ListenerHost, readListenerCheckpoint, type FeedRawEventAdapter, type FeedSql } from "./store/index.js";

// How a Runtime Feed syncs an account source (FI-4 step 4c-4, S-97 provisional, specs/archive/repository-anti-corruption/slices/feed-inbox-runtime-plugins.md §12).
// The account is the one the person bound to the Manifest's `per_record` slot of the source's service, the record being the source: the
// platform reads that binding and pulls through the Home's integration, and Feed never holds a connection, a credential or a token reference.
// The listener is the Host's own (`ListenerHost`); what changes is the connector under it and that every write after a wait is a commit.

interface RuntimeConnectorServices {
  readonly connector: PluginConnectorSourceClient;
  readonly connections: PluginConnectionsClient;
}

interface RuntimeConnectorSyncPorts {
  readonly feed: FeedApplication;
  readonly caller: ActionCallContext;
  readonly projectId: string;
  readonly sql: FeedSql;
  readonly signals: SignalCommands;
  readonly services: RuntimeConnectorServices;
  /** The call's own commit (`createFeedWriter().commit` for the caller). */
  commit<T>(operation: () => T): Promise<T>;
  acquireSync(projectId: string, sourceId: string): () => void;
  wantAttachments?(itemId: string): void;
  appendEvent(projectId: string, sourceId: string, type: string, reason: string, payload: Record<string, unknown>): void;
}

const unavailable = (): never => { throw pluginErrors.integration_unavailable("Direct connector access is unavailable in the Feed runtime", { key: "common.error.unavailable" }); };

/** A connector host that pulls through the platform: `invoke` is the only part a listener uses. */
function platformConnector(services: RuntimeConnectorServices, source: FeedSourceRecord, slot: string, integration_id: string, signal: AbortSignal | undefined) {
  // Gmail's range is the source's own setting; the account, its tokens and everything else about it are the platform's.
  const settings = source.sync_kind === "gmail" && typeof source.config.scope === "string" ? { scope: source.config.scope } : undefined;
  const target = { slot_id: slot, integration_id, record_key: source.source_id, ...(settings ? { settings } : {}) };
  let deliveryScope: string | undefined;
  const connector: ConnectorHostApi = {
    registerDriver: unavailable, connect: unavailable, test: unavailable, revoke: unavailable,
    async invoke(input) {
      const sync_mode = typeof input.intent?.sync_mode === "string" ? input.intent.sync_mode : undefined;
      deliveryScope = undefined;
      const receipt = await services.connector.pull({ ...target, cursor: input.cursor, ...(sync_mode ? { intent: { sync_mode } } : {}) },
        { signal, onDeliveryScope: scope => { deliveryScope = scope; } });
      return { ...receipt, connection_id: input.connection_id };
    },
  };
  return { connector, account: { scope: () => deliveryScope, verify: (delivery_scope: string) => services.connector.verifyDelivery({ ...target, delivery_scope }) } };
}

/** `FeedConnectorSync` over the platform: the listener, the adapter and the account's name all come from the connector service. */
export function createRuntimeConnectorSync(ports: RuntimeConnectorSyncPorts): FeedConnectorSync {
  const { services, projectId } = ports;
  // The name the person gave the account, read when a sync starts and written to the source with the sync's result.
  const labels = new Map<string, string>();
  return new FeedConnectorSync({
    feed: ports.feed, caller: ports.caller, wantAttachments: ports.wantAttachments, acquireSync: ports.acquireSync, commit: ports.commit, appendEvent: ports.appendEvent, transaction: operation => operation(),
    connectionAuthority(source) {
      const slot = connectorSlotOf(source);
      let original: string | undefined;
      // The account the sync started with is the one it ends with: unbinding, disconnecting or naming another is the person changing it.
      return async () => {
        if (slot === null) return;
        const now = await services.connections.describe(slot, source.source_id);
        const mark = JSON.stringify([now.bound, now.state ?? null, now.display_name ?? null, now.origin ?? null]);
        original ??= mark;
        if (mark !== original) throw feedErrors.source_connection_changed("Source account binding changed during pull", { key: "feed.error.source-connection-changed" });
      };
    },
    async createListener(source, afterAccepted, checked) {
      const slot = connectorSlotOf(source), integration_id = integrationKeyOf(source);
      if (slot === null || integration_id === null) throw pluginErrors.integration_unavailable(`Source ${source.source_id} has no account integration`, { key: "common.error.unavailable" });
      const { adapter } = await services.connector.open(slot, integration_id);
      const described = await services.connections.describe(slot, source.source_id);
      if (described.display_name) labels.set(source.source_id, described.display_name);
      const raw: FeedRawEventAdapter = { adapter, toSignalDraft: (event, context) =>
        services.connector.adapt({ slot_id: slot, integration_id, record_key: context.source_id, event }) };
      const listener = (signal?: AbortSignal) => {
        const { connector, account } = platformConnector(services, source, slot, integration_id, signal);
        return new ListenerHost(ports.sql, connector, ports.signals, {
          account,
          commit: checked ?? ports.commit,
          ownsSourceLease: true,
          afterSignalAccepted: (event, receipt) => afterAccepted(providerItemOf(event.payload), receipt.signal, event.occurred_at),
        });
      };
      return {
        retry: beforeEffect => listener().retry(projectId, source.source_id, raw, beforeEffect),
        run: (operationId, mode, execution) => listener(execution?.signal).run({ ...execution, project_id: projectId, source_id: source.source_id, connection_id: `source:${source.source_id}`, operation_id: operationId,
          adapter: raw, intent: { sync_mode: mode } }),
        checkpoint: () => readListenerCheckpoint(ports.sql, projectId, source.source_id),
      };
    },
    sourceMetadata(source): Pick<FeedSourceRecord, "account_label" | "config"> | Record<string, never> {
      const account_label = labels.get(source.source_id);
      return account_label ? { account_label, config: source.config } : {};
    },
  }, projectId);
}

const KINDS: ReadonlySet<unknown> = new Set(["message", "notification", "issue", "pr", "mention", "update"]);
const PRIORITIES: ReadonlySet<unknown> = new Set(["low", "medium", "high", "urgent"]);
const text = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;

// R8 L5 structural DoS guardrails for attention detail JSON payloads.
const ATTENTION_DETAIL_MAX_KEYS = 32;
const ATTENTION_DETAIL_MAX_ARRAY = 32;
const ATTENTION_DETAIL_MAX_STRING = 500;
const ATTENTION_DETAIL_MAX_DEPTH = 3;
const ATTENTION_DETAIL_MAX_NODES = 128;
const ATTENTION_DETAIL_MAX_BYTES = 4096;
/** An id is part of the attachment's subject id, which one action input carries. */
const ATTACHMENT_ID = 128;
const ATTENTION_DETAIL_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/u;
const ATTENTION_DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ATTENTION_FORBIDDEN_TOKENS = ["title", "summary", "body", "message", "content", "credential", "cursor"] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function sanitizeDetailValue(
  value: unknown,
  depth: number,
  budget: { nodes: number },
): { ok: true; value: unknown } | { ok: false } {
  if (budget.nodes >= ATTENTION_DETAIL_MAX_NODES) {
    return { ok: false };
  }
  budget.nodes += 1;
  if (value === null || typeof value === "boolean") {
    return { ok: true, value };
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? { ok: true, value } : { ok: false };
  }
  if (typeof value === "string") {
    return { ok: true, value: cutHead(value, ATTENTION_DETAIL_MAX_STRING) };
  }
  if (Array.isArray(value)) {
    if (depth >= ATTENTION_DETAIL_MAX_DEPTH) {
      return { ok: false };
    }
    const items: unknown[] = [];
    for (const element of value) {
      if (items.length >= ATTENTION_DETAIL_MAX_ARRAY) break;
      const sanitized = sanitizeDetailValue(element, depth + 1, budget);
      if (sanitized.ok) items.push(sanitized.value);
    }
    return { ok: true, value: items };
  }
  if (isPlainObject(value)) {
    if (depth >= ATTENTION_DETAIL_MAX_DEPTH) {
      return { ok: false };
    }
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [key, nested] of Object.entries(value)) {
      if (count >= ATTENTION_DETAIL_MAX_KEYS) break;
      if (ATTENTION_DANGEROUS_KEYS.has(key) || !ATTENTION_DETAIL_KEY_PATTERN.test(key)) continue;
      const lowered = key.toLowerCase();
      if (ATTENTION_FORBIDDEN_TOKENS.some((token) => lowered.includes(token))) continue;
      const sanitized = sanitizeDetailValue(nested, depth + 1, budget);
      if (!sanitized.ok) continue;
      out[key] = sanitized.value;
      count += 1;
    }
    return { ok: true, value: out };
  }
  return { ok: false };
}

function sanitizeAttentionDetail(raw: unknown): Record<string, unknown> | undefined {
  if (!isPlainObject(raw)) return undefined;
  const sanitized = sanitizeDetailValue(raw, 0, { nodes: 0 });
  if (!sanitized.ok || !isPlainObject(sanitized.value)) return undefined;
  const result = sanitized.value;
  const entries = Object.entries(result);
  while (entries.length > 0 && Buffer.byteLength(JSON.stringify(Object.fromEntries(entries)), "utf8") > ATTENTION_DETAIL_MAX_BYTES) {
    entries.pop();
  }
  return Object.fromEntries(entries);
}

const attentionOf = (value: unknown): IntegrationProviderItem["attention"] => {
  if (value === false) return false;
  if (!value || typeof value !== "object" || !("reason" in value) || value.reason !== "source_rule") return undefined;
  const detail = "detail" in value ? sanitizeAttentionDetail(value.detail) : undefined;
  return { reason: "source_rule", ...(detail ? { detail } : {}) };
};

/** The provider's item as the integration put it in the raw event's payload; a payload without the fields every item has is not one. */
export function providerItemOf(payload: ConnectorRawEvent["payload"]): IntegrationProviderItem {
  const { externalId, title, summary, kind, priority, tags } = payload;
  if (typeof externalId !== "string" || typeof title !== "string" || typeof summary !== "string") throw listenerErrors.delivery_failed("Connector event lacks required item fields", { key: "common.error.invalid" });
  const body = text(payload.body), url = text(payload.url), occurredAt = text(payload.occurredAt), author = text(payload.author), attention = attentionOf(payload.attention);
  return { externalId, title, summary,
    ...(typeof payload.sourceCreatedAt === "string" ? { sourceCreatedAt: payload.sourceCreatedAt } : {}),
    ...(typeof payload.sourceUpdatedAt === "string" ? { sourceUpdatedAt: payload.sourceUpdatedAt } : {}),
    ...(body === undefined ? {} : { body }), ...(url === undefined ? {} : { url }), ...(occurredAt === undefined ? {} : { occurredAt }), ...(author === undefined ? {} : { author }),
    ...(KINDS.has(kind) ? { kind: kind as IntegrationProviderItem["kind"] } : {}), ...(PRIORITIES.has(priority) ? { priority: priority as IntegrationProviderItem["priority"] } : {}),
    ...(Array.isArray(tags) ? { tags: tags.filter((tag): tag is string => typeof tag === "string") } : {}),
    ...(attention === undefined ? {} : { attention }),
    ...(payload.body_omitted === "too_large" ? { body_omitted: "too_large" as const } : {}),
    ...(Array.isArray(payload.attachments) ? { attachments: payload.attachments.flatMap(attachmentOf) } : {}) };
}

/** A file as the integration lists it; one that does not say which it is or what it is called is left out. Its name is shown and nothing else. */
function attachmentOf(value: unknown): SourceAttachment[] {
  if (!isPlainObject(value)) return [];
  const { attachment_id, name, media_type, byte_length } = value;
  if (typeof attachment_id !== "string" || !attachment_id || attachment_id.length > ATTACHMENT_ID || typeof name !== "string" || !name.trim() || typeof media_type !== "string" || !media_type) return [];
  return [{ attachment_id, name, media_type, byte_length: typeof byte_length === "number" && Number.isSafeInteger(byte_length) && byte_length >= 0 ? byte_length : null }];
}

/** Whether an account source may be read now: the person bound an account to it and it still works. A public source needs none. */
export function authorizeRuntimeSource(connections: PluginConnectionsClient | undefined): FeedInboxActionPorts["authorize"] {
  return async source => {
    const lifecycle = source.config._molis_work_lifecycle as { deleted_at?: string } | undefined;
    if (!source.enabled || source.status !== "active" || lifecycle?.deleted_at) return { authorized: false, reason: "Source is inactive or removed", text_key: "feed.error.source-inactive" };
    if (["manual", "public_source"].includes(source.sync_kind)) return { authorized: true };
    const slot = connectorSlotOf(source);
    if (slot === null || !connections) return { authorized: false, reason: "Source connection service is unavailable", text_key: "common.error.unavailable" };
    const account = await connections.describe(slot, source.source_id);
    if (!account.bound) return { authorized: false, reason: "Source has no account binding", text_key: "feed.sources.choose-account-connection" };
    if (account.state === "connected") return { authorized: true };
    return account.state === "disconnected"
      ? { authorized: false, reason: "Source account is disconnected", text_key: "feed.error.account-disconnected" }
      : { authorized: false, reason: "Source account requires reauthorization", text_key: "feed.error.account-authorization" };
  };
}

/** The Home-wide answer behind `feed.connections.status`: only whether there is an account, never which one. */
export async function runtimeConnectorStatus(connector: PluginConnectorSourceClient): Promise<ConnectorAuthStatus> {
  const [catalog, answer] = await Promise.all([connector.catalog(), connector.accounts()]);
  const others = catalog.filter(entry => !entry.setup && accountSyncKind(entry.service_id, entry.integration_id) === "connector")
    .map(({ service_id, integration_id, plugin_id, label_ref }) => {
      const status = Object.hasOwn(answer, service_id) ? answer[service_id] : undefined;
      return { service_id, integration_id, plugin_id, label_ref, ...(status ? { bound: status.bound } : {}) };
    });
  return { github: { bound: answer.github?.bound === true }, gmail: { bound: answer.gmail?.bound === true }, others };
}

/** Takes the person's account off a record the Feed no longer reads with it (a disconnected source). */
export async function releaseRuntimeAccount(connections: PluginConnectionsClient, source: FeedSourceRecord): Promise<void> {
  const slot = connectorSlotOf(source);
  if (slot !== null) await connections.release(slot, source.source_id);
}
