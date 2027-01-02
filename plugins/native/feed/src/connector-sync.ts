import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { IntegrationAccountPresentation } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { FeedApplication } from "./application.js";
import { toFeedPublicError } from "./application-support.js";
import { feedErrors } from "./contract/feed.js";
import type { ListenerRunReceipt } from "./contract/signals.js";
import { isAccountConnectorSyncKind } from "./contract/sources.js";
import { journalReason } from "./helpers.js";
import type { FeedSourceRecord } from "./projection.js";
import { createFeedSourceSyncGuard, recordSourceFault, resolveSourceFaults, safeErrorCode, stableId, type ConnectorSyncMode, type FeedConnectorListener, type FeedConnectorSyncPorts, type FeedRetryResult, type FeedSourceSyncGuard, type FeedSyncExecution, type FeedSourceSyncInput, type FeedSourceSyncResult } from "./source-sync-support.js";
import { listenerErrors } from "./store/listener.js";

type AfterAccepted = Parameters<FeedConnectorSyncPorts["createListener"]>[1];

export class FeedConnectorSync {
  private readonly feed: FeedApplication;
  constructor(private readonly ports: FeedConnectorSyncPorts, private readonly projectId: string) {
    this.feed = ports.feed;
  }
  async sync(
    sourceId: string,
    input: FeedSourceSyncInput & { mode?: ConnectorSyncMode; retry_set_aside?: boolean },
  ): Promise<FeedSourceSyncResult> {
    const release = this.ports.acquireSync?.(this.projectId, sourceId);
    try { return await this.run(sourceId, input); } finally { release?.(); }
  }
  private async start(sourceId: string, input: FeedSyncExecution) {
    const source = this.feed.sources.get(this.projectId, sourceId);
    assertConnectorPullable(source);
    const connectionAuthority = this.ports.connectionAuthority?.(source);
    const beforeEffect = createFeedSourceSyncGuard(this.feed, source, { ...input, beforeEffect: async () => {
      await input.beforeEffect?.();
      await connectionAuthority?.();
    } });
    // Every write of this pull checks the source again inside its transaction: one changed while the commit waited gets nothing (FI-C-05).
    const write = <T>(operation: () => T): Promise<T> => this.commit(() => { beforeEffect.check(); return operation(); });
    await beforeEffect();
    return { source, beforeEffect, write };
  }

  private async open(source: FeedSourceRecord, beforeEffect: FeedSourceSyncGuard, write: <T>(operation: () => T) => Promise<T>, retried?: Set<string>) {
    // The listener commits one message at a time. A failed commit must not claim a judgment
    // that was already waiting for an older version of the same item.
    let changed: string | undefined;
    const recordCommit = async <T>(operation: () => T) => {
      changed = undefined;
      const result = await write(operation);
      if (changed) retried?.add(changed);
      return result;
    };
    const ingest: AfterAccepted = (item, signal, occurredAt) => {
      // Delivered inside the commit of its signal: the item lands only on the source this pull checked.
      beforeEffect.check();
      const latest = this.feed.sources.get(this.projectId, source.source_id);
      const stored = this.feed.ingestItem({
        source: latest,
        externalId: `${latest.source_id}:${item.externalId}`,
        signal: {
          signal_id: signal.signal_id,
          revision: signal.revision,
        },
        title: item.title,
        summary: item.summary,
        body: item.body,
        url: item.url,
        kind: item.kind,
        priority: item.priority,
        tags: item.tags,
        author: item.author,
        occurredAt,
        ...(item.sourceCreatedAt !== undefined || item.sourceUpdatedAt !== undefined ? {
          sourceCreatedAt: item.sourceCreatedAt ?? null,
          sourceUpdatedAt: item.sourceUpdatedAt ?? null,
        } : {}),
        attention: item.attention,
        attachments: item.attachments,
        bodyOmitted: item.body_omitted === "too_large",
      });
      changed = stored.created || stored.updated ? stored.item.item_id : undefined;
      // Mail that came after the source was added is kept with its files. What was in the mailbox before is only listed: a first pull
      // reads all of it, and its files are fetched one by one when the person opens them.
      if (stored.created && item.attachments?.length && occurredAt !== null && Date.parse(occurredAt) >= Date.parse(latest.imported_at)) this.ports.wantAttachments?.(stored.item.item_id);
    };
    // With a commit the listener runs this inside the commit of the signal, which has asked the caller's authority already.
    return await this.ports.createListener(source, this.ports.commit ? ingest : async (item, signal, occurredAt) => {
      await beforeEffect();
      ingest(item, signal, occurredAt);
      if (changed) retried?.add(changed);
    }, this.ports.commit ? (retried ? recordCommit : write) : undefined);
  }

  /** A local retry shares the source's pull lease and write checks. Only messages recovered by this click need judging. */
  async retry(sourceId: string, input: FeedSyncExecution): Promise<FeedRetryResult> {
    const release = this.ports.acquireSync?.(this.projectId, sourceId);
    try {
      const { source, beforeEffect, write } = await this.start(sourceId, input);
      const retried = new Set<string>();
      const listener = await this.open(source, beforeEffect, write, retried);
      await beforeEffect();
      if (!listener.retry) throw feedErrors.source_connection_changed("Account recovery unavailable", { key: "feed.error.delivery-scope" });
      const judgeRecovered = async () => {
        if (!retried.size) return;
        await beforeEffect();
        await this.feed.flushPendingJudgments(this.ports.caller, retried);
      };
      const result = await listener.retry(beforeEffect).catch(async error => {
        // A later delivery can fail independently. A cancellation or refusal stops the whole action.
        if (error instanceof ActionError && error.code === "listener.delivery_failed") await judgeRecovered();
        throw error;
      });
      await judgeRecovered();
      return result;
    } finally { release?.(); }
  }

  private async run(sourceId: string, input: FeedSourceSyncInput & { mode?: ConnectorSyncMode; retry_set_aside?: boolean }): Promise<FeedSourceSyncResult> {
    const { source, beforeEffect, write } = await this.start(sourceId, input);
    const operationId = stableId("connector-operation", `${source.source_id}\u0000${input.idempotencyKey}\u0000${input.mode ?? "normal"}`);
    const prior = this.feed.sources.runByOperationId(this.projectId, operationId);
    if (prior?.phase === "terminal") {
      return { source: this.feed.sources.get(this.projectId, sourceId), run: prior, created: 0, deduped: 0, replayed: true };
    }
    let checkingRecovery = false;
    let listener!: FeedConnectorListener;
    let listenerResult: ListenerRunReceipt;
    try {
      listener = await this.open(source, beforeEffect, write);
      await beforeEffect();
      checkingRecovery = true;
      listenerResult = await listener.run(operationId, input.mode ?? "normal", { signal: input.signal, beforeEffect, retry_set_aside: input.retry_set_aside,
        // A recovery that cannot verify its old scope changes neither the source nor its run.
        onStart: () => { this.feed.sources.clearInterrupted(sourceId); checkingRecovery = false; },
      });
    } catch (error) {
      if (checkingRecovery) throw error;
      const current = this.feed.sources.runByOperationId(this.projectId, operationId);
      if (current?.phase === "terminal") throw error;
      await beforeEffect();
      const updatedAt = new Date().toISOString();
      const errorCode = error instanceof ActionError && error.code.startsWith("listener.")
        && Object.hasOwn(listenerErrors, error.code.slice("listener.".length)) ? error.code : safeErrorCode(error);
      // A source's failure is that source's: it is recorded on the source below and never stops the plugin for the others.
      await write(() => {
        const latest = this.feed.sources.get(this.projectId, sourceId);
        this.feed.sources.upsert({
          ...latest,
          status: latest.enabled ? "error" : "paused",
          last_error_code: errorCode,
          updated_at: updatedAt,
        });
        this.ports.appendEvent(
          this.projectId,
          source.source_id,
          "feed_connector.sync_interrupted",
          journalReason("feed.journal.connector-interrupted", { name: source.name }),
          { operation_id: operationId, error_code: errorCode },
        );
      });
      throw feedErrors.source_sync_interrupted("Connector pull ended without a confirmed result", { key: "feed.error.pull-interrupted" });
    }
    await beforeEffect();
    const completedAt = new Date().toISOString();
    const connectorReceipt = listenerResult.connector_receipt ?? {};
    if (listenerResult.outcome === "failed") {
      const failure = String(connectorReceipt.failure ?? "provider");
      const retryAfterAt = typeof connectorReceipt.retry_after_at === "string"
        ? connectorReceipt.retry_after_at
        : undefined;
      const action = typeof connectorReceipt.recovery_action === "string"
        ? connectorReceipt.recovery_action
        : undefined;
      await write(() => {
        const latest = this.feed.sources.get(this.projectId, source.source_id);
        const retrySchedule = failure === "rate_limited"
          && retryAfterAt
          && latest.schedule.mode === "interval"
          ? { ...latest.schedule, next_pull_at: retryAfterAt }
          : latest.schedule;
        this.feed.sources.upsert({
          ...latest,
          status: failure === "rate_limited" ? "active" : "error",
          schedule: retrySchedule,
          last_outcome: "failed",
          last_error_code: listenerResult.error_code,
          updated_at: completedAt,
        });
        this.ports.appendEvent(this.projectId, latest.source_id, "feed_connector.sync_failed", journalReason(connectorFailureKey(failure), { name: latest.name }), {
          failure,
          ...(action ? { action } : {}),
          ...(retryAfterAt ? { retry_after_at: retryAfterAt } : {}),
        });
        this.recordActionableSourceFault(latest, listenerResult.error_code!, completedAt);
      });
      await this.feed.flushPendingJudgments(this.ports.caller);
      throw feedErrors.connector_failed("Account source pull failed", connectorFailureText(failure, source.name), { error_code: listenerResult.error_code! },
        failure === "needs_auth" ? "reconnect" : undefined);
    }
    const mode = connectorReceipt.mode === "fixture" ? "fixture" : "live";
    const cursor = listener.checkpoint().cursor;
    const durableSource = await write(() => {
      const latest = this.feed.sources.get(this.projectId, source.source_id);
      const durable = this.feed.sources.upsert({
        ...latest,
        status: mode === "live" ? "active" : "error",
        cursor,
        ...(this.ports.sourceMetadata ? this.ports.sourceMetadata(latest, cursor) : accountFields(latest, listener.account?.(cursor) ?? null)),
        last_sync_at: completedAt,
        last_outcome: "completed",
        last_error_code: mode === "live" ? null : "feed.fixture_not_live",
        updated_at: completedAt,
      });
      this.ports.appendEvent(this.projectId, source.source_id, "feed_connector.sync_completed", journalReason("feed.journal.connector-completed", { name: source.name, created: listenerResult.created_count, deduped: listenerResult.deduped_count }), {
        created: listenerResult.created_count,
        deduped: listenerResult.deduped_count,
      });
      if (mode === "live") resolveSourceFaults(this.feed, this.projectId, source.source_id);
      return durable;
    });
    await this.feed.flushPendingJudgments(this.ports.caller);
    return {
      source: durableSource,
      run: this.feed.sources.runByOperationId(this.projectId, operationId)!,
      created: listenerResult.created_count,
      deduped: listenerResult.deduped_count,
      replayed: listenerResult.replayed,
    };
  }

  /** A write after the sync has awaited: the Runtime's commit when the Feed has one, otherwise the transaction it always used. */
  private async commit<T>(operation: () => T): Promise<T> {
    return this.ports.commit ? await this.ports.commit(operation) : this.ports.transaction(operation);
  }

  private recordActionableSourceFault(source: FeedSourceRecord, errorCode: string, at: string): void {
    const publicError = toFeedPublicError({ code: errorCode });
    if (publicError.retryable || !["auth", "configuration", "stale_cursor"].includes(publicError.category)) return;
    recordSourceFault(this.feed, this.projectId, source.source_id, {
      error_code: publicError.code, category: publicError.category, retryable: publicError.retryable, user_action: publicError.user_action,
    }, at);
  }

}

/** The provider's prose stays in the pull receipt. The project journal names the source and the next step. */
function connectorFailureKey(failure: string) {
  if (failure === "needs_auth") return "feed.journal.connector-reauthorize";
  if (failure === "configuration") return "feed.journal.connector-configuration";
  if (failure === "rate_limited") return "feed.journal.connector-limited";
  if (failure === "stale_history") return "feed.journal.connector-expired";
  return "feed.journal.connector-failed";
}

function connectorFailureText(failure: string, name: string) {
  if (failure === "needs_auth") return { key: "feed.error.source-reauthorize", args: { name } };
  if (failure === "configuration") return { key: "feed.error.pull-configuration" };
  if (failure === "rate_limited") return { key: "feed.error.pull-rate-limited" };
  if (failure === "stale_history") return { key: "feed.error.pull-history-expired" };
  return { key: "feed.run.source-unavailable" };
}

/** Refuses a source a connector pull cannot run on: not an account connector, disconnected, or paused. */
function assertConnectorPullable(source: FeedSourceRecord): void {
  if (!isAccountConnectorSyncKind(source.sync_kind)) {
    throw feedErrors.connector_wrong_sync_kind("Connector pull requires an account source", { key: "common.error.invalid" });
  }
  if (source.status === "disconnected") {
    throw feedErrors.connector_needs_auth("Source account is disconnected", { key: "feed.error.account-disconnected" });
  }
  if (!source.enabled || source.status === "paused") {
    throw feedErrors.source_paused("Source is paused", { key: "feed.error.source-paused" });
  }
}

/** The source's account label and configuration after a pull, from what its integration said; nothing said keeps both. */
function accountFields(source: FeedSourceRecord, presentation: IntegrationAccountPresentation | null): Pick<FeedSourceRecord, "account_label" | "config"> | Record<string, never> {
  if (!presentation) return {};
  const { account_label, ...configuration } = presentation;
  return { account_label, config: { ...source.config, ...configuration } };
}
