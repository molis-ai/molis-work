import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isMaterialProxyConfigurationError } from "@molis-ai/molis-work-contracts/services/materials";
import { SOURCE_PULL_EVIDENCE_KEY_MISSING, type SourcePullResult } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { feedErrors } from "./contract/feed.js";
import type { FeedApplication } from "./application.js";
import type { FeedSourceRecord, FeedSourceRunRecord } from "./projection.js";
import type { FeedSourcePorts, FeedSourceSyncResult, FeedSourceSyncInput } from "./source-ports.js";
import { createFeedSourceSyncGuard } from "./source-sync-guard.js";
import { configurationOf } from "./source-request.js";
import { providerItemOf } from "./runtime-connector.js";
import type { ConnectorRawEvent } from "@molis-ai/molis-work-contracts/services/connector-host";
import { stableId, sha256 } from "./source-input.js";
import { receiptContentRefs, withReceiptContentRefs } from "./source-history.js";
import { resolveSourceFaults, safeErrorCode, interruptedText, cursorForMaterials, terminalErrorCode } from "./source-sync-result.js";
import { journalReason } from "./journal-reason.js";
type PullResult = SourcePullResult & {
  events?: ConnectorRawEvent[];
  cursor?: unknown;
  recovery?: "retry" | "fix_configuration";
  error_code?: string;
  http_status?: number;
};

export class PublicSourceSync {
  private readonly feed: FeedApplication;
  constructor(private readonly ports: FeedSourcePorts, private readonly projectId: string) { this.feed = ports.feed; }
  async sync(
    source: FeedSourceRecord,
    input: FeedSourceSyncInput,
  ): Promise<FeedSourceSyncResult> {
    const sourceId = source.source_id;
    if (source.sync_kind !== "public_source") {
      throw feedErrors.source_wrong_sync_kind("Public pull requires a public source", { key: "common.error.invalid" });
    }
    if (!source.enabled || source.status === "paused" || source.status === "disconnected") {
      throw feedErrors.source_paused("Source is paused", { key: "feed.error.source-paused" });
    }
    const beforeEffect = createFeedSourceSyncGuard(this.feed, source, input);
    // Every write of this pull checks the source again inside its transaction: one changed while the commit waited gets nothing (FI-C-05).
    const write = <T>(operation: () => T): Promise<T> => this.commit(() => { beforeEffect.check(); return operation(); });
    await beforeEffect();
    const operationId = stableId("feed-operation", `${source.source_id}\u0000${input.idempotencyKey}`);
    const pull = this.ports.sourcePull;
    if (!pull) throw new ActionError("actions.dependency_missing", "Feed lacks source pull access", { text_key: "feed.error.source-permission" });
    // R8 single web-query pull page count.
    const query = source.kind === "web_query" ? { kind: "web_query" as const, operation_id: operationId, source_name: source.name,
      query: String(source.config.query), read_pages: 3 } : undefined;
    const config = configurationOf(source);
    const planFingerprint = query ? (await pull.plan!(query)).intent_fingerprint : stableId("source", JSON.stringify(config));
    await beforeEffect();
    // Under this source's lease a running receipt belongs to a stopped invocation. Reclaim only bodies no kept row names.
    if (this.ports.reclaimContent) {
      const abandoned = this.feed.reads.interruptedBodies(sourceId);
      if (abandoned.length) await this.ports.reclaimContent(source, abandoned);
      await write(() => this.feed.sources.clearInterrupted(sourceId));
    }
    const prior = this.feed.sources.runByOperationId(this.projectId, operationId);
    if (prior?.phase === "terminal") {
      const storedFingerprint = prior.receipt?.intent_fingerprint;
      if (storedFingerprint && storedFingerprint !== planFingerprint) {
        throw feedErrors.source_idempotency_conflict("Source configuration differs from the original pull", { key: "feed.error.pull-source-changed" });
      }
      return {
        source: this.feed.sources.get(this.projectId, sourceId),
        run: prior,
        created: 0,
        deduped: 0,
        replayed: true,
      };
    }

    const startedAt = new Date().toISOString();
    let running: FeedSourceRunRecord = {
      project_id: this.projectId,
      run_id: prior?.run_id ?? stableId("feed-run", operationId),
      operation_id: operationId,
      source_id: source.source_id,
      phase: "running",
      outcome: null,
      empty: false,
      error_code: null,
      receipt: withReceiptContentRefs({ intent_fingerprint: planFingerprint }, receiptContentRefs(prior?.receipt)),
      created_count: 0,
      deduped_count: 0,
      recovery_count: prior ? prior.recovery_count + 1 : 0,
      started_at: startedAt,
      completed_at: null,
      updated_at: startedAt,
    };
    const started = running;
    await write(() => {
      this.feed.sources.upsertRun(started);
      this.ports.appendEvent(this.projectId, sourceId, "feed_source.sync_started", journalReason("feed.journal.sync-started"), {
        operation_id: operationId,
      });
    });

    // The run names a body before the Home's ledger is told of it and before it is written, so a pull that is cut off at any point
    // leaves every body it may have written named by a run: retrying it, or deleting the source, finds them.
    const hold = async (contentRefs: readonly string[]) => {
      await beforeEffect();
      running = { ...running, receipt: withReceiptContentRefs(running.receipt, contentRefs) };
      const named = running;
      await write(() => { this.feed.sources.upsertRun(named); });
      await this.ports.holdContent?.(source, contentRefs);
      await beforeEffect();
    };
    try {
      const options = { hold, signal: input.signal };
      let result: PullResult;
      if (query) result = await pull.pull!(query, options);
      else {
        if (!pull.connector) throw new ActionError("actions.dependency_missing", "Source connector service is unavailable", { text_key: "common.error.unavailable" });
        const receipt = await pull.connector.pull({ ...config, operation_id: operationId, record_key: sourceId, cursor: source.cursor }, options);
        const poll = receipt.result;
        const details = poll.details;
        result = { operation_id: operationId, intent_fingerprint: planFingerprint, cursor: poll.cursor_after,
          outcome: details?.outcome ?? (poll.ok ? "completed" : "failed"), requirement_met: details?.requirement_met ?? poll.ok,
          error_code: details?.error_code, recovery: details?.recovery,
          http_status: !poll.ok ? poll.http_status : undefined,
          receipts: details?.receipts ?? [], budget: details?.budget ?? {}, warnings: details?.warnings ?? [],
          events: poll.ok ? poll.events.filter(event => !event.evidence) : [],
          materials: poll.ok ? poll.events.flatMap(event => event.evidence ? [event.evidence] : []) : [] };
      }
      await beforeEffect();
      return await this.commitPublicResult(source, running, result, write);
    } catch (error) {
      // A pull that has already committed is done, whatever a judgment made of it afterwards: report that failure as it is. The guard below
      // counts the pull's own source write as one person's edit of another (it keeps the revision the source had when the pull started), so it
      // must not be asked once the terminal run is there; the scheduler can replay it for the same planned time.
      const current = this.feed.sources.runByOperationId(this.projectId, operationId);
      if (current?.phase === "terminal") throw error;
      await beforeEffect();
      const updatedAt = new Date().toISOString();
      const errorCode = safeErrorCode(error);
      const interrupted: FeedSourceRunRecord = {
        ...running,
        phase: "interrupted",
        error_code: errorCode,
        updated_at: updatedAt,
      };
      await write(() => {
        this.feed.sources.upsertRun(interrupted);
        const latest = this.feed.sources.get(this.projectId, sourceId);
        // A pull paused because the Home's evidence key is lost (BL-1065) says nothing of the source: it is not counted as the
        // source's failure, so it never turns into a fault that asks the person to fix or retry the source.
        const keyMissing = errorCode === SOURCE_PULL_EVIDENCE_KEY_MISSING;
        this.feed.sources.upsert({
          ...latest,
          status: latest.enabled ? keyMissing ? "active" : "error" : "paused",
          last_error_code: errorCode,
          updated_at: updatedAt,
        });
        this.ports.appendEvent(this.projectId, sourceId, "feed_source.sync_interrupted", journalReason("feed.journal.sync-interrupted"), {
          operation_id: operationId,
          error_code: errorCode,
        });
      });
      if (isMaterialProxyConfigurationError(error)) throw error;
      throw feedErrors.source_sync_interrupted(`Public source pull interrupted (${errorCode})`, interruptedText(errorCode));
    }
  }

  private async commitPublicResult(
    entrySource: FeedSourceRecord,
    running: FeedSourceRunRecord,
    result: PullResult,
    write: <T>(operation: () => T) => Promise<T>,
  ): Promise<FeedSourceSyncResult> {
    const completedAt = new Date().toISOString();
    const consumable = result.outcome === "completed" || (result.outcome === "partial" && result.requirement_met);
    let created = 0;
    let deduped = 0;
    let durableSource = entrySource;
    let terminal!: FeedSourceRunRecord;
    await write(() => {
      const latest = this.feed.sources.get(this.projectId, entrySource.source_id);
      if (consumable) {
        for (const { version, ...item } of itemsOf(latest, result)) {
          if (version && this.feed.reads.hasVersion(latest.source_id, item.externalId, version)) { deduped++; continue; }
          const ingested = this.feed.ingestItem({ source: latest, ...item, refresh: Boolean(version) });
          if (ingested.created) created += 1;
          else deduped += 1;
        }
      }
      const errorCode = result.error_code ?? terminalErrorCode(result);
      const cursor = result.cursor ?? latest.cursor;
      terminal = {
        ...running,
        phase: "terminal",
        outcome: result.outcome,
        empty: !result.materials.length && !result.events?.length,
        error_code: errorCode,
        receipt: withReceiptContentRefs({
          schema: "molis-work-feed-collection-receipt-v1",
          intent_fingerprint: result.intent_fingerprint,
          requirement_met: result.requirement_met,
          receipts: structuredClone(result.receipts),
          budget: structuredClone(result.budget),
          warnings: [...result.warnings],
          ...(result.http_status ? { http_status: result.http_status } : {}),
        }, [
          ...receiptContentRefs(running.receipt),
          ...result.materials.map((material) => material.content_ref),
        ]),
        created_count: created,
        deduped_count: deduped,
        completed_at: completedAt,
        updated_at: completedAt,
      };
      durableSource = this.feed.sources.upsert({
        ...latest,
        status: !latest.enabled ? "paused" : !consumable && (result.recovery || latest.kind === "web_query") ? "error" : "active",
        item_count: latest.item_count + created,
        cursor: consumable ? cursorForMaterials(cursor, result.materials) : cursor,
        last_sync_at: consumable ? completedAt : latest.last_sync_at,
        last_outcome: result.outcome,
        last_error_code: errorCode,
        updated_at: completedAt,
      });
      this.feed.sources.upsertRun(terminal);
      this.ports.appendEvent(this.projectId, latest.source_id, "feed_source.sync_completed", journalReason("feed.journal.sync-finished", { outcome: result.outcome, created, deduped }), {
        operation_id: running.operation_id,
        outcome: result.outcome,
        created,
        deduped,
      });
      // The faults a good pull ends, or the one a failed pull of a feed raises, are part of the same write.
      if (consumable) resolveSourceFaults(this.feed, this.projectId, entrySource.source_id);
      else if (result.recovery && errorCode) this.recordSourceFault(durableSource, errorCode, {
        user_action: result.recovery, retryable: result.recovery === "retry", category: result.recovery === "retry" ? "provider" : "configuration",
      }, completedAt);
    });
    await this.feed.flushPendingJudgments();
    return { source: durableSource, run: terminal, created, deduped, replayed: false };
  }

  /** A write after the sync has awaited: the Runtime's commit when the Feed has one, otherwise the transaction it always used. */
  private async commit<T>(operation: () => T): Promise<T> {
    return this.ports.commit ? await this.ports.commit(operation) : this.ports.transaction(operation);
  }

  private recordSourceFault(
    source: FeedSourceRecord,
    errorCode: string,
    action: { category: "configuration" | "provider"; retryable: boolean; user_action: "fix_configuration" | "retry" },
    at: string,
  ): void {
    const stored = this.feed.createInboxEntry({
      projectId: this.projectId,
      subjectType: "source_fault",
      subjectId: source.source_id,
      reason: "source_fault",
      detail: {
        error_code: errorCode,
        category: action.category,
        retryable: action.retryable,
        user_action: action.user_action,
        detected_at: at,
      },
      at,
    });
    if (stored.entry.status === "done" || stored.entry.status === "dismissed") {
      this.feed.setInboxEntryStatus(this.projectId, stored.entry.entry_id, "open");
    }
  }
}

type Item = Omit<Parameters<FeedApplication["ingestItem"]>[0], "source"> & { version?: string };

/** Evidence-backed and inline items enter the same transaction. A provider version identifies a republished item. */
function* itemsOf(source: FeedSourceRecord, result: PullResult): Generator<Item> {
  for (const material of result.materials) {
    yield { externalId: source.source_id + ":" + material.candidate_id, title: material.title,
      // R8 list snippet only; full preview stays stored on `material.preview`.
      summary: cutHead(material.preview.replace(/\s+/gu, " ").trim(), 320), body: null,
      url: material.canonical_url, kind: "update", priority: "medium", tags: [source.kind], author: material.source_name,
      occurredAt: material.captured_at, material: {
        material_id: material.id, canonical_url: material.canonical_url, title: material.title, source_name: material.source_name,
        published_at: material.published_at ?? null, preview: material.preview, content_hash: material.content_hash, content_ref: material.content_ref,
        content_available: material.content_available, content_type: material.content_type, character_count: material.character_count,
        captured_at: material.captured_at, provenance: { ...material.provenance },
      } };
  }
  for (const event of result.events ?? []) {
    const item = providerItemOf(event.payload);
    const { material, version } = event;
    const externalId = event.provider_dedupe_id;
    yield { ...item, externalId, version, occurredAt: event.occurred_at,
      material: material ? {
        material_id: stableId("material", JSON.stringify([source.source_id, externalId])),
        canonical_url: item.url ?? null, title: item.title, source_name: source.name, published_at: material.published_at ?? null,
        preview: material.text, content_hash: sha256(material.text), content_ref: null, content_available: false, content_type: material.content_type,
        character_count: material.text.length, captured_at: event.observed_at, provenance: { ...material.provenance, version },
      } : undefined };
  }
}
