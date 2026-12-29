import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { throwIfCallRefused } from "../out-rules.js";
import type {
  ConnectorHostApi,
  ConnectorRawEvent,
  ConnectorReceipt,
} from "@molis-ai/molis-work-contracts/services/connector-host";
import type {
  ListenerCheckpoint,
  ListenerHostApi,
  ListenerRunReceipt,
  ListenerRunRecord,
  SignalCommands,
  SignalReceipt,
} from "../contract/signals.js";
import {
  acquireListenerLease,
  getListenerRunByOperationId,
  listListenerRuns,
  listenerErrors,
  listenerFailures,
  markDeliveryAccepted,
  markDeliveryFailed,
  missingDeliveries,
  persistListenerDeliveries,
  readDelivery,
  readListenerCheckpoint,
  readPendingDeliveries,
  readSetAsideDeliveries,
  recoverInterruptedListenerRuns,
  releaseListenerLease,
  resetListenerCheckpoint,
  saveListenerRun,
  sha256,
  stillMissing,
  updateListenerCheckpointFailure,
  writeListenerCursor,
  type Delivery,
  type FeedRawEventAdapter,
} from "./listener-records.js";
import type { FeedSql } from "./sql.js";

export {
  LISTENER_SCHEMA_SQL,
  countMissingDeliveries,
  countSetAsideDeliveries,
  deleteListenerSourceState,
  getListenerRunByOperationId,
  listListenerRuns,
  listenerErrors,
  readListenerCheckpoint,
  recoverInterruptedListenerRuns,
  saveListenerRun,
  writeListenerCursor,
  type FeedRawEventAdapter,
} from "./listener-records.js";

/** `ListenerHostApi.run`'s input, with an adapter that may answer later. */
interface ListenerRunInput {
  project_id: string;
  source_id: string;
  connection_id: string;
  operation_id: string;
  adapter: FeedRawEventAdapter;
  intent?: Record<string, unknown>;
  signal?: AbortSignal;
  beforeEffect?(): Promise<void>;
  onStart?(): void;
  /** The person asked to try the messages set aside again, before this pull asks for new ones. */
  retry_set_aside?: boolean;
}

interface ListenerHostOptions {
  /** Only Runtime account listeners can resume local deliveries outside their original operation. */
  account?: {
    scope(): string | undefined;
    verify(scope: string): Promise<void>;
  };
  now?: () => Date;
  leaseMs?: number;
  maxDeliveryAttempts?: number;
  /**
   * True when the caller already holds the single-process `FeedSourceSyncLease` for this source, so any stale
   * DB lease left behind by a cancelled or revoked pull can be taken over immediately without a 60s dead zone.
   */
  ownsSourceLease?: boolean;
  /**
   * The Runtime Feed's commit: a write after an `await` is one commit of the call's own, which re-asks the call's authority first. Absent
   * (the Host), a write is the synchronous statement it always was. With a commit, `afterSignalAccepted` runs inside it and must be synchronous.
   */
  commit?: <T>(operation: () => T) => Promise<T>;
  afterSignalAccepted?: (
    event: ConnectorRawEvent,
    receipt: SignalReceipt,
  ) => void | Promise<void>;
}

export class ListenerHost implements ListenerHostApi {
  constructor(
    private readonly db: FeedSql,
    readonly connector: ConnectorHostApi,
    private readonly signals: SignalCommands,
    private readonly options: ListenerHostOptions = {},
  ) {}

  checkpoint(projectId: string, sourceId: string): ListenerCheckpoint {
    return readListenerCheckpoint(this.db, projectId, sourceId, this.now().toISOString());
  }

  getRunByOperationId(projectId: string, operationId: string): ListenerRunRecord | null {
    return getListenerRunByOperationId(this.db, projectId, operationId);
  }

  listRuns(projectId: string, page?: { source_id?: string; after_id?: string; cursor?: string | null; limit: number; summaries?: boolean }): ListenerRunRecord[] {
    return listListenerRuns(this.db, projectId, page);
  }

  saveRun(run: ListenerRunRecord): ListenerRunRecord {
    return saveListenerRun(this.db, run);
  }

  recoverInterruptedRuns(): number {
    return recoverInterruptedListenerRuns(this.db, this.now().toISOString());
  }

  /** The platform pins each verified scope until the caller commits. No result for a missing or changed scope. */
  private async verified(deliveries: readonly { delivery_scope: string | null }[]): Promise<Set<string>> {
    const scopes = new Set<string>();
    for (const scope of new Set(deliveries.map(row => row.delivery_scope))) {
      if (!scope || !this.options.account) continue;
      try { await this.options.account.verify(scope); }
      catch (error) {
        if (error instanceof ActionError && error.code === "connector.source_pull.connection_changed") continue;
        throw error;
      }
      scopes.add(scope);
    }
    return scopes;
  }

  /** The caller holds this source's lease. No poll, run or checkpoint write belongs to a retry. */
  async retry(projectId: string, sourceId: string, adapter: FeedRawEventAdapter, beforeEffect: () => Promise<void>) {
    const waiting = missingDeliveries(this.db, sourceId), eligible = waiting.filter(row => !row.resolution);
    const verified = await this.verified(eligible);
    let recovered = 0, blocked = 0, setAside = 0;
    for (const row of eligible) {
      if (!row.delivery_scope || !verified.has(row.delivery_scope)) { blocked++; continue; }
      const delivery = readDelivery(this.db, projectId, sourceId, row.raw_event_id, row.delivery_scope);
      if (await this.acceptDelivery(delivery, adapter, beforeEffect, true)) recovered++;
      else setAside++;
    }
    return { recovered, blocked, conflicts: waiting.length - eligible.length, set_aside: setAside };
  }

  async run(input: ListenerRunInput): Promise<ListenerRunReceipt> {
    const beforeEffect = async () => { await input.beforeEffect?.(); input.signal?.throwIfAborted(); };
    await beforeEffect();
    const prior = this.getRunByOperationId(input.project_id, input.operation_id);
    if (prior?.phase === "terminal") return { ...prior, replayed: true, accepted: [] };

    // Check the original account and range before even restarting the run. A refusal cannot turn into a fresh poll.
    const held = input.retry_set_aside ? readSetAsideDeliveries(this.db, input.project_id, input.source_id) : [];
    const pending = this.options.account ? missingDeliveries(this.db, input.source_id, input.operation_id)
      : readPendingDeliveries(this.db, input.project_id, input.source_id, input.operation_id);
    const all = [...held, ...pending];
    if (all.some(row => row.resolution === "conflict")) {
      throw listenerErrors.delivery_failed("Message id already received in another scope", { key: "feed.error.delivery-conflict" });
    }
    const verified = await this.verified(all);
    if (this.options.account && all.length) {
      if (all.some(row => !row.delivery_scope || !verified.has(row.delivery_scope))) {
        throw listenerErrors.delivery_failed("Cannot verify the original account or delivery scope", { key: "feed.error.delivery-scope" });
      }
      await beforeEffect();
    }

    const startedAt = prior?.started_at ?? this.now().toISOString();
    let run: ListenerRunRecord = {
      run_id: prior?.run_id ?? `listener-run-${sha256(`${input.project_id}\u0000${input.operation_id}`).slice(0, 32)}`,
      operation_id: input.operation_id,
      project_id: input.project_id,
      source_id: input.source_id,
      phase: "running",
      outcome: null,
      created_count: prior?.created_count ?? 0,
      deduped_count: prior?.deduped_count ?? 0,
      recovery_count: prior ? prior.recovery_count + 1 : 0,
      empty: false,
      error_code: null,
      connector_receipt: prior?.connector_receipt ?? null,
      started_at: startedAt,
      completed_at: null,
      updated_at: this.now().toISOString(),
    };
    // The lease and the running record are one write: a lease without a run, or a run without its lease, is not a state anyone reads.
    run = await this.write(() => {
      input.onStart?.();
      acquireListenerLease(this.db, input.source_id, input.operation_id, this.now(), this.options);
      return this.saveRun(run);
    });
    let leased = true;
    const accepted: ListenerRunReceipt["accepted"] = [];

    /** Reads one delivery in; one that has now failed too often is set aside and the pull goes on. */
    const take = async (delivery: Delivery, keepCursor = false): Promise<void> => {
      const processed = await this.acceptDelivery(delivery, input.adapter, beforeEffect, keepCursor);
      if (!processed) return;
      accepted.push(processed);
      if (processed.receipt.created) run.created_count += 1;
      else run.deduped_count += 1;
    };

    try {
      for (const delivery of held) await take(delivery, true);
      for (const row of pending) {
        if ("event" in row) await take(row);
        else await take(readDelivery(this.db, input.project_id, input.source_id, row.raw_event_id, row.delivery_scope), true);
      }

      // A provider that stops at its batch limit says `more`. The next batch is read in this run, after this one is committed with its
      // cursor, so a failure or a cancel between batches keeps what was read.
      let connectorReceipt: Awaited<ReturnType<ConnectorHostApi["invoke"]>>, cursorAfter: unknown, read = 0;
      let first: boolean | undefined;
      const seen = new Set<string>();
      const cursorKey = (value: unknown) => sha256(canonicalJsonText(value ?? {}, "literal")!);
      for (let intent = input.intent; ; intent = first ? { sync_mode: "first_read" } : input.intent?.sync_mode === "rebuild_cursor" ? { sync_mode: "catch_up" } : undefined) {
        await beforeEffect();
        const checkpoint = this.checkpoint(input.project_id, input.source_id);
        first ??= !checkpoint.cursor || Object.keys(checkpoint.cursor).length === 0;
        connectorReceipt = await this.connector.invoke({
          connection_id: input.connection_id,
          cursor: checkpoint.cursor,
          intent,
        }, { signal: input.signal ?? AbortSignal.any([]), beforeEffect, current: () => input.signal?.throwIfAborted() });
        await beforeEffect();
        run.connector_receipt = summarizeConnectorReceipt(connectorReceipt);
        if (!connectorReceipt.result.ok) {
          const failed = await this.recordConnectorFailure(input, run, connectorReceipt, () => { leased = false; });
          return { ...failed, replayed: false, accepted };
        }

        const { events, cursor_after, more } = connectorReceipt.result;
        cursorAfter = cursor_after;
        read += events.length;
        const scope = this.options.account?.scope();
        const added = await this.write(() => persistListenerDeliveries(this.db, () => this.now(), input, events, scope));
        for (const event of events) {
          const delivery = readDelivery(this.db, input.project_id, input.source_id, event.raw_event_id, scope);
          // Read in already, or set aside: a pull tries neither again, and the cursor passes both.
          if (delivery.state === "accepted" || delivery.state === "quarantined" || delivery.resolution) {
            if (delivery.state === "accepted") run.deduped_count += 1;
            if (event.cursor_after !== undefined) await this.write(() => this.advanceCursor(input.project_id, input.source_id, event.cursor_after));
            continue;
          }
          if (this.options.account && !added.has(event.raw_event_id)) {
            // A genuine provider redelivery uses this response only, never the saved body of an earlier pull.
            if (!scope || delivery.delivery_scope !== scope || delivery.event.provider_dedupe_id !== event.provider_dedupe_id
              || !stillMissing(this.db, delivery)) continue;
            if (!verified.has(scope)) {
              await this.options.account.verify(scope);
              verified.add(scope);
            }
            await take({ ...delivery, event });
          } else await take(delivery);
        }
        if (!more) break;
        if (!seen.size) seen.add(cursorKey(checkpoint.cursor));
        const next = cursorKey(cursor_after);
        if (seen.has(next)) throw listenerErrors.connector_failed("Connector repeated a cursor while reporting more results", { key: "feed.error.pull-interrupted" });
        seen.add(next);
        await this.write(() => this.advanceCursor(input.project_id, input.source_id, cursor_after));
      }
      await beforeEffect();
      const completedAt = this.now().toISOString();
      const completed = await this.write(() => {
        this.advanceCursor(input.project_id, input.source_id, cursorAfter);
        const saved = this.saveRun({
          ...run,
          phase: "terminal",
          outcome: "completed",
          empty: read === 0 && run.created_count === 0 && run.deduped_count === 0,
          connector_receipt: { ...summarizeConnectorReceipt(connectorReceipt), event_count: read },
          completed_at: completedAt,
          updated_at: completedAt,
        });
        resetListenerCheckpoint(this.db, input.source_id, completedAt);
        releaseListenerLease(this.db, input.source_id, input.operation_id);
        leased = false;
        return saved;
      });
      return { ...completed, replayed: false, accepted };
    } catch (error) {
      await beforeEffect();
      const code = error instanceof ActionError && Object.hasOwn(listenerFailures, error.code) ? error.code : "listener.connector_failed";
      const interruptedAt = this.now().toISOString();
      await this.write(() => {
        this.saveRun({
          ...run,
          phase: "interrupted",
          outcome: null,
          error_code: code,
          updated_at: interruptedAt,
        });
        updateListenerCheckpointFailure(this.db, input.project_id, input.source_id, code, null, "retry_wait", this.now());
        releaseListenerLease(this.db, input.source_id, input.operation_id);
        leased = false;
      });
      throw listenerFailures[code === "listener.delivery_failed" ? code : "listener.connector_failed"](
        "Listener ended without a confirmed result", { key: "feed.error.pull-interrupted" });
    } finally {
      // The terminal writes release the lease themselves. A run that never reached one lost its authority, and a commit would need it:
      // there the lease expires by itself, and this operation can take it again.
      if (leased && !this.options.commit) releaseListenerLease(this.db, input.source_id, input.operation_id);
    }
  }

  /** One write: the Runtime's commit when the Feed has one, otherwise the synchronous statement it always was. */
  private async write<T>(operation: () => T): Promise<T> {
    return this.options.commit ? await this.options.commit(operation) : operation();
  }

  private async recordConnectorFailure(
    input: Pick<ListenerRunInput, "project_id" | "source_id" | "operation_id">,
    run: ListenerRunRecord,
    connectorReceipt: ConnectorReceipt,
    onLeaseReleased: () => void,
  ): Promise<ListenerRunRecord> {
    if (connectorReceipt.result.ok) return run;
    const failure = connectorReceipt.result;
    const completedAt = this.now().toISOString();
    return this.write(() => {
      const saved = this.saveRun({
        ...run,
        phase: "terminal",
        outcome: "failed",
        error_code: `connector.${failure.failure}`,
        connector_receipt: summarizeConnectorReceipt(connectorReceipt),
        completed_at: completedAt,
        updated_at: completedAt,
      });
      updateListenerCheckpointFailure(
        this.db,
        input.project_id,
        input.source_id,
        saved.error_code!,
        failure.retry_after_at ?? null,
        failure.failure === "rate_limited" ? "retry_wait" : "idle",
        this.now(),
      );
      releaseListenerLease(this.db, input.source_id, input.operation_id);
      onLeaseReleased();
      return saved;
    });
  }

  private acceptDelivery(
    delivery: Delivery,
    adapter: FeedRawEventAdapter,
    beforeEffect: () => Promise<void>,
    keepCursor = false,
  ): Promise<{ event: ConnectorRawEvent; receipt: SignalReceipt } | null> {
    return acceptListenerDelivery({
      db: this.db,
      signals: this.signals,
      options: this.options,
      now: () => this.now(),
      write: operation => this.write(operation),
      advanceCursor: (projectId, sourceId, cursor) => { if (!keepCursor) this.advanceCursor(projectId, sourceId, cursor); },
    }, delivery, adapter, beforeEffect);
  }

  private advanceCursor(projectId: string, sourceId: string, cursor: unknown): void {
    writeListenerCursor(this.db, projectId, sourceId, cursor, this.now().toISOString());
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }
}

function summarizeConnectorReceipt(receipt: ConnectorReceipt): Record<string, unknown> {
  const common = {
    schema: "molis-work-connector-receipt-v1",
    receipt_id: receipt.receipt_id,
    connection_id: receipt.connection_id,
    driver_id: receipt.driver_id,
    started_at: receipt.started_at,
    completed_at: receipt.completed_at,
    mode: receipt.result.mode,
  };
  if (receipt.result.ok) {
    return { ...common, event_count: receipt.result.events.length };
  }
  return {
    ...common,
    failure: receipt.result.failure,
    message: receipt.result.message,
    ...(receipt.result.action ? { recovery_action: receipt.result.action } : {}),
    ...(receipt.result.http_status == null ? {} : { http_status: receipt.result.http_status }),
    ...(receipt.result.retry_after_at ? { retry_after_at: receipt.result.retry_after_at } : {}),
  };
}

/**
 * An item's text is kept once, on the message. The signal, its revisions and the delivery that brought it keep its digest: enough to tell a
 * changed text from the same one, and no further copy to store and to sync each time a label changes.
 */
function withoutText(payload: Record<string, unknown>): Record<string, unknown> {
  const { body, ...rest } = payload;
  return typeof body === "string" && body ? { ...rest, body_sha256: sha256(body) } : payload;
}

async function acceptListenerDelivery(
  dependencies: {
    db: FeedSql;
    signals: SignalCommands;
    options: ListenerHostOptions;
    now: () => Date;
    write: <T>(operation: () => T) => Promise<T>;
    advanceCursor: (projectId: string, sourceId: string, cursor: unknown) => void;
  },
  delivery: Delivery,
  adapter: FeedRawEventAdapter,
  beforeEffect: () => Promise<void>,
): Promise<{ event: ConnectorRawEvent; receipt: SignalReceipt } | null> {
  const { db, signals, options, now, write, advanceCursor } = dependencies;
  try {
    await beforeEffect();
    const partial = await adapter.toSignalDraft(delivery.event, {
      project_id: delivery.project_id,
      source_id: delivery.source_id,
    });
    const kept = withoutText(partial.payload);
    const submit = () => signals.submitDraft({
      ...partial,
      payload: kept,
      project_id: delivery.project_id,
      source_id: delivery.source_id,
      provider_dedupe_id: delivery.event.provider_dedupe_id,
      raw_event_id: delivery.event.raw_event_id,
      adapter: adapter.adapter,
      provenance: {
        ...partial.provenance,
        listener_operation_id: delivery.operation_id,
        raw_event_id: delivery.event.raw_event_id,
      },
    });
    const read = { ...delivery.event, payload: withoutText(delivery.event.payload) };
    const accepted = (receipt: SignalReceipt) => {
      const at = now().toISOString();
      markDeliveryAccepted(db, delivery, receipt.signal.signal_id, read, at);
      if (delivery.event.cursor_after !== undefined) {
        advanceCursor(delivery.project_id, delivery.source_id, delivery.event.cursor_after);
      }
      return { event: read, receipt };
    };
    if (options.commit) {
      // The signal, what the Feed makes of it, the delivery's state and the cursor are one commit, so a signal without its item is not a state.
      return await options.commit(() => {
        const receipt = submit();
        if (isThenable(options.afterSignalAccepted?.(delivery.event, receipt))) throw listenerErrors.delivery_failed("afterSignalAccepted must be synchronous in a commit", { key: "common.error.invalid" });
        return accepted(receipt);
      });
    }
    const receipt = submit();
    await options.afterSignalAccepted?.(delivery.event, receipt);
    await beforeEffect();
    return accepted(receipt);
  } catch (error) {
    await beforeEffect();
    // Refusing or cancelling this call is not a bad delivery. Do not spend a retry or start further work.
    throwIfCallRefused(error);
    const nextAttempt = delivery.attempt + 1;
    const quarantined = nextAttempt >= (options.maxDeliveryAttempts ?? 5);
    const at = now().toISOString();
    await write(() => {
      markDeliveryFailed(db, delivery, quarantined, nextAttempt, at);
      // Set aside (its raw event kept), it holds the source no longer: the cursor passes it and the messages after it come in.
      if (quarantined && delivery.event.cursor_after !== undefined) advanceCursor(delivery.project_id, delivery.source_id, delivery.event.cursor_after);
    });
    if (quarantined) return null;
    throw listenerErrors.delivery_failed("No signal receipt for the raw event", { key: "feed.run.existing-kept-retry-later" });
  }
}

const isThenable = (value: unknown): boolean => typeof value === "object" && value !== null && typeof (value as { then?: unknown }).then === "function";
