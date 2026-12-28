import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { SOURCE_PULL_EVIDENCE_KEY_MISSING, type SourcePullResult } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { isProxyConfigurationError } from "@molis-ai/molis-work-contracts/platform/public-address";
import type { ConnectorRawEvent } from "@molis-ai/molis-work-contracts/services/connector-host";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { FeedApplication } from "./application.js";
import { feedErrors } from "./contract/feed.js";
import { journalReason } from "./helpers.js";
import type { FeedSourceRecord, FeedSourceRunRecord } from "./projection.js";
import { providerItemOf } from "./runtime-connector.js";
import { receiptContentRefs, withReceiptContentRefs } from "./source-history.js";
import {
  createFeedSourceSyncGuard,
  cursorForMaterials,
  interruptedText,
  recordSourceFault,
  resolveSourceFaults,
  safeErrorCode,
  sha256,
  stableId,
  terminalErrorCode,
  type FeedSourcePorts,
  type FeedSourceSyncInput,
  type FeedSourceSyncResult,
} from "./source-sync-support.js";
import type { PluginConnectorSourceClient, SourceConfiguration, SourceValues } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";

type PullResult = SourcePullResult & {
  events?: ConnectorRawEvent[];
  cursor?: unknown;
  recovery?: "retry" | "fix_configuration";
  error_code?: string;
  http_status?: number;
};

function configurationOf(source: FeedSourceRecord): SourceConfiguration {
  const { values, preset_id } = source.config;
  return { integration_id: source.definition_id!, values: values as SourceValues, ...(typeof preset_id === "string" ? { preset_id } : {}) };
}

export async function syncPublicSource(
  ports: FeedSourcePorts,
  projectId: string,
  source: FeedSourceRecord,
  input: FeedSourceSyncInput,
): Promise<FeedSourceSyncResult> {
  const feed = ports.feed;
  const sourceId = source.source_id;
  if (source.sync_kind !== "public_source") {
    throw feedErrors.source_wrong_sync_kind("Public pull requires a public source", { key: "common.error.invalid" });
  }
  if (!source.enabled || source.status === "paused" || source.status === "disconnected") {
    throw feedErrors.source_paused("Source is paused", { key: "feed.error.source-paused" });
  }
  const beforeEffect = createFeedSourceSyncGuard(feed, source, input);
  const commit = async <T>(operation: () => T): Promise<T> => (ports.commit ? await ports.commit(operation) : ports.transaction(operation));
  const write = <T>(operation: () => T): Promise<T> => commit(() => { beforeEffect.check(); return operation(); });
  await beforeEffect();
  const operationId = stableId("feed-operation", `${source.source_id}\u0000${input.idempotencyKey}`);
  const pull = ports.sourcePull;
  if (!pull) throw new ActionError("actions.dependency_missing", "Feed lacks source pull access", { text_key: "feed.error.source-permission" });
  const query = source.kind === "web_query" ? {
    kind: "web_query" as const, operation_id: operationId, source_name: source.name, query: String(source.config.query), read_pages: 3,
  } : undefined;
  const config = configurationOf(source);
  const planFingerprint = query ? (await pull.plan!(query)).intent_fingerprint : stableId("source", JSON.stringify(config));
  await beforeEffect();
  if (ports.reclaimContent) {
    const abandoned = feed.reads.interruptedBodies(sourceId);
    if (abandoned.length) await ports.reclaimContent(source, abandoned);
    await write(() => feed.sources.clearInterrupted(sourceId));
  }
  const prior = feed.sources.runByOperationId(projectId, operationId);
  if (prior?.phase === "terminal") {
    const storedFingerprint = prior.receipt?.intent_fingerprint;
    if (storedFingerprint && storedFingerprint !== planFingerprint) {
      throw feedErrors.source_idempotency_conflict("Source configuration differs from the original pull", { key: "feed.error.pull-source-changed" });
    }
    return { source: feed.sources.get(projectId, sourceId), run: prior, created: 0, deduped: 0, replayed: true };
  }

  const startedAt = new Date().toISOString();
  let running: FeedSourceRunRecord = {
    project_id: projectId, run_id: prior?.run_id ?? stableId("feed-run", operationId), operation_id: operationId,
    source_id: source.source_id, phase: "running", outcome: null, empty: false, error_code: null,
    receipt: withReceiptContentRefs({ intent_fingerprint: planFingerprint }, receiptContentRefs(prior?.receipt)),
    created_count: 0, deduped_count: 0, recovery_count: prior ? prior.recovery_count + 1 : 0,
    started_at: startedAt, completed_at: null, updated_at: startedAt,
  };
  const started = running;
  await write(() => {
    feed.sources.upsertRun(started);
    ports.appendEvent(projectId, sourceId, "feed_source.sync_started", journalReason("feed.journal.sync-started"), { operation_id: operationId });
  });

  const hold = async (contentRefs: readonly string[]) => {
    await beforeEffect();
    running = { ...running, receipt: withReceiptContentRefs(running.receipt, contentRefs) };
    const named = running;
    await write(() => { feed.sources.upsertRun(named); });
    await ports.holdContent?.(source, contentRefs);
    await beforeEffect();
  };
  try {
    const options = { hold, signal: input.signal };
    const result = query ? await pull.pull!(query, options) : await pullConnector(pull.connector, config, sourceId, source.cursor, operationId, planFingerprint, options);
    await beforeEffect();
    return await commitPublicResult(ports, projectId, source, running, result, write);
  } catch (error) {
    const current = feed.sources.runByOperationId(projectId, operationId);
    if (current?.phase === "terminal") throw error;
    await beforeEffect();
    const updatedAt = new Date().toISOString();
    const errorCode = safeErrorCode(error);
    const interrupted: FeedSourceRunRecord = { ...running, phase: "interrupted", error_code: errorCode, updated_at: updatedAt };
    await write(() => {
      feed.sources.upsertRun(interrupted);
      const latest = feed.sources.get(projectId, sourceId);
      const keyMissing = errorCode === SOURCE_PULL_EVIDENCE_KEY_MISSING;
      feed.sources.upsert({
        ...latest, status: latest.enabled ? keyMissing ? "active" : "error" : "paused", last_error_code: errorCode, updated_at: updatedAt,
      });
      ports.appendEvent(projectId, sourceId, "feed_source.sync_interrupted", journalReason("feed.journal.sync-interrupted"), { operation_id: operationId, error_code: errorCode });
    });
    if (isProxyConfigurationError(error)) throw error;
    throw feedErrors.source_sync_interrupted(`Public source pull interrupted (${errorCode})`, interruptedText(errorCode));
  }
}

async function pullConnector(
  connector: PluginConnectorSourceClient | undefined,
  config: SourceConfiguration,
  sourceId: string,
  cursor: unknown,
  operationId: string,
  planFingerprint: string,
  options: { hold(refs: readonly string[]): Promise<void>; signal?: AbortSignal },
): Promise<PullResult> {
  if (!connector) throw new ActionError("actions.dependency_missing", "Source connector service is unavailable", { text_key: "common.error.unavailable" });
  const receipt = await connector.pull({ ...config, operation_id: operationId, record_key: sourceId, cursor }, options);
  const poll = receipt.result;
  const details = poll.details;
  return {
    operation_id: operationId, intent_fingerprint: planFingerprint, cursor: poll.cursor_after,
    outcome: details?.outcome ?? (poll.ok ? "completed" : "failed"), requirement_met: details?.requirement_met ?? poll.ok,
    error_code: details?.error_code, recovery: details?.recovery, http_status: !poll.ok ? poll.http_status : undefined,
    receipts: details?.receipts ?? [], budget: details?.budget ?? {}, warnings: details?.warnings ?? [],
    events: poll.ok ? poll.events.filter(event => !event.evidence) : [],
    materials: poll.ok ? poll.events.flatMap(event => event.evidence ? [event.evidence] : []) : [],
  };
}

async function commitPublicResult(
  ports: FeedSourcePorts,
  projectId: string,
  entrySource: FeedSourceRecord,
  running: FeedSourceRunRecord,
  result: PullResult,
  write: <T>(operation: () => T) => Promise<T>,
): Promise<FeedSourceSyncResult> {
  const feed = ports.feed;
  const completedAt = new Date().toISOString();
  const consumable = result.outcome === "completed" || (result.outcome === "partial" && result.requirement_met);
  let created = 0, deduped = 0, durableSource = entrySource;
  let terminal!: FeedSourceRunRecord;
  await write(() => {
    const latest = feed.sources.get(projectId, entrySource.source_id);
    if (consumable) {
      for (const { version, ...item } of itemsOf(latest, result)) {
        if (version && feed.reads.hasVersion(latest.source_id, item.externalId, version)) { deduped++; continue; }
        const ingested = feed.ingestItem({ source: latest, ...item, refresh: Boolean(version) });
        if (ingested.created) created += 1;
        else deduped += 1;
      }
    }
    const errorCode = result.error_code ?? terminalErrorCode(result);
    const cursor = result.cursor ?? latest.cursor;
    terminal = {
      ...running, phase: "terminal", outcome: result.outcome, empty: !result.materials.length && !result.events?.length,
      error_code: errorCode,
      receipt: withReceiptContentRefs({
        schema: "molis-work-feed-collection-receipt-v1", intent_fingerprint: result.intent_fingerprint,
        requirement_met: result.requirement_met, receipts: structuredClone(result.receipts),
        budget: structuredClone(result.budget), warnings: [...result.warnings],
        ...(result.http_status ? { http_status: result.http_status } : {}),
        ...(result.search ? { search: { ...result.search } } : {}),
      }, [...receiptContentRefs(running.receipt), ...result.materials.map(material => material.content_ref)]),
      created_count: created, deduped_count: deduped, completed_at: completedAt, updated_at: completedAt,
    };
    durableSource = feed.sources.upsert({
      ...latest,
      status: !latest.enabled ? "paused" : !consumable && (result.recovery || latest.kind === "web_query") ? "error" : "active",
      item_count: latest.item_count + created,
      cursor: consumable ? cursorForMaterials(cursor, result.materials) : cursor,
      last_sync_at: consumable ? completedAt : latest.last_sync_at,
      last_outcome: result.outcome, last_error_code: errorCode, updated_at: completedAt,
    });
    feed.sources.upsertRun(terminal);
    const reason = consumable
      ? journalReason(result.outcome === "completed" ? "feed.journal.sync-finished" : "feed.journal.sync-partial", { created, deduped })
      : journalReason(result.outcome === "cancelled" ? "feed.journal.sync-cancelled"
        : result.outcome === "failed" ? "feed.journal.sync-failed" : "feed.journal.sync-incomplete");
    ports.appendEvent(projectId, latest.source_id, "feed_source.sync_completed", reason,
      { operation_id: running.operation_id, outcome: result.outcome, created, deduped });
    if (consumable) resolveSourceFaults(feed, projectId, entrySource.source_id);
    else if (result.recovery && errorCode) recordSourceFault(feed, projectId, durableSource.source_id, {
      error_code: errorCode, user_action: result.recovery, retryable: result.recovery === "retry",
      category: result.recovery === "retry" ? "provider" : "configuration",
    }, completedAt);
  });
  await feed.flushPendingJudgments(ports.caller);
  return { source: durableSource, run: terminal, created, deduped, replayed: false };
}

type Item = Omit<Parameters<FeedApplication["ingestItem"]>[0], "source"> & { version?: string };

function* itemsOf(source: FeedSourceRecord, result: PullResult): Generator<Item> {
  for (const material of result.materials) {
    yield {
      externalId: `${source.source_id}:${material.candidate_id}`, title: material.title,
      summary: cutHead(material.preview.replace(/\s+/gu, " ").trim(), 320), body: null,
      url: material.canonical_url, kind: "update", priority: "medium", tags: source.kind === "web_query" ? [] : [source.kind], author: material.source_name,
      occurredAt: material.captured_at,
      material: {
        material_id: material.id, canonical_url: material.canonical_url, title: material.title, source_name: material.source_name,
        published_at: material.published_at ?? null, preview: material.preview, content_hash: material.content_hash,
        content_ref: material.content_ref, content_available: material.content_available, content_type: material.content_type,
        character_count: material.character_count, captured_at: material.captured_at, provenance: { ...material.provenance },
      },
    };
  }
  for (const event of result.events ?? []) {
    const item = providerItemOf(event.payload);
    const { material, version } = event;
    const externalId = event.provider_dedupe_id;
    yield {
      ...item, externalId, version, occurredAt: event.occurred_at,
      material: material ? {
        material_id: stableId("material", JSON.stringify([source.source_id, externalId])),
        canonical_url: item.url ?? null, title: item.title, source_name: source.name, published_at: material.published_at ?? null,
        preview: material.text, content_hash: sha256(material.text), content_ref: null, content_available: false,
        content_type: material.content_type, character_count: material.text.length, captured_at: event.observed_at,
        provenance: { ...material.provenance, version },
      } : undefined,
    };
  }
}
