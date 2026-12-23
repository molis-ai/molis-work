import { toFeedPublicError } from "./application-support.js";
import { feedRunFailure } from "./constants.js";
import { pullSchedule } from "./source-plan.js";
import type { FeedSourceRecord } from "./projection.js";
import type { FeedSourceService } from "./source-service.js";
import { createFeedSourceSyncGuard, recordSourceFault, stableId, type FeedSourceSyncAuthority, type FeedSourceSyncGuard, type FeedSourceSyncResult } from "./source-sync-support.js";

/** `skipped`: it is no longer pulled on its own, or its plan was moved past this time. */
export type FeedDuePullOutcome = "completed" | "failed" | "skipped";
export type FeedDuePullDispatch = (
  source: FeedSourceRecord,
  idempotencyKey: string,
  authority: FeedSourceSyncAuthority & { beforeEffect(): Promise<void> },
) => Promise<FeedSourceSyncResult | void>;
type PullService = Pick<FeedSourceService, "advanceSchedule" | "feed" | "ports" | "projectId">;

/**
 * Pulls one source at the time the platform woke Feed for it (`services.due`, one entry a source), and moves its plan to the next interval
 * whatever came of it: a source that fails is not tried again every round. The time itself, and passing over those nothing was running
 * for, are the platform's. A failure is recorded on the source; one that lost its authority or found the source changed is thrown.
 */
export async function pullDueSource(service: PullService, dispatch: FeedDuePullDispatch, sourceId: string, dueAt: string, authority: FeedSourceSyncAuthority = {}, at: Date = new Date()): Promise<FeedDuePullOutcome> {
  const { feed, projectId } = service;
  const source = feed.sources.list(projectId).find(entry => entry.source_id === sourceId), schedule = source && pullSchedule(source);
  if (!source || !schedule || Date.parse(schedule.next_pull_at) > Math.max(Date.parse(dueAt), at.getTime())) return "skipped";
  const plannedAt = schedule.next_pull_at, key = stableId("scheduled", `${sourceId}\u0000${dueAt}`);
  let guard: FeedSourceSyncGuard = createFeedSourceSyncGuard(feed, source, authority), outcome: FeedDuePullOutcome;
  try {
    await guard();
    const pulled = await dispatch(source, key, { ...authority, beforeEffect: guard });
    guard = createFeedSourceSyncGuard(feed, pulled?.source ?? source, authority);
    await guard();
    outcome = pulled && feedRunFailure(pulled.run) ? "failed" : "completed";
  } catch (error) {
    outcome = "failed";
    if (!guard.refused) guard = createFeedSourceSyncGuard(feed, ownRateLimitBackoff(feed, projectId, source, key, error), authority, { afterOwnFailure: true });
    await guard();
    await recordActionableFault(service, source, error, at, guard);
  }
  await guard();
  const last = guard;
  await write(service, () => { last.check(); return service.advanceSchedule(sourceId, plannedAt, at); });
  return outcome;
}

function write<T>(service: PullService, operation: () => T): Promise<T> {
  return service.ports.commit ? service.ports.commit(operation) : Promise.resolve(operation());
}

async function recordActionableFault(service: PullService, source: FeedSourceRecord, error: unknown, at: Date, guard: FeedSourceSyncGuard): Promise<void> {
  const publicError = toFeedPublicError(error);
  if (publicError.retryable || !["auth", "configuration", "stale_cursor"].includes(publicError.category)) return;
  await write(service, () => {
    guard.check();
    recordSourceFault(service.feed, service.projectId, source.source_id, {
      error_code: publicError.code, category: publicError.category, retryable: publicError.retryable, user_action: publicError.user_action,
    }, at.toISOString());
  });
  await service.feed.flushPendingJudgments(service.ports.caller);
}

function ownRateLimitBackoff(feed: FeedSourceService["feed"], projectId: string, source: FeedSourceRecord, key: string, error: unknown): FeedSourceRecord {
  if (source.schedule.mode !== "interval" || toFeedPublicError(error).code !== "connector.rate_limited") return source;
  const operationId = stableId("connector-operation", `${source.source_id}\u0000${key}\u0000normal`);
  const retryAfterAt = feed.sources.runByOperationId(projectId, operationId)?.receipt?.retry_after_at;
  if (typeof retryAfterAt !== "string" || !Number.isFinite(Date.parse(retryAfterAt))) return source;
  return { ...source, schedule: { ...source.schedule, next_pull_at: retryAfterAt } };
}
