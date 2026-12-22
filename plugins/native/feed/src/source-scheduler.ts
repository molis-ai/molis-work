import { runIsMissed } from "@molis-ai/molis-work-contracts/platform/actions";
import { toFeedPublicError } from "./application-support.js";
import { feedRunFailure } from "./constants.js";
import type { FeedSourceRecord } from "./projection.js";
import type { FeedSourceService } from "./source-service.js";
import { createFeedSourceSyncGuard, recordSourceFault, stableId, type FeedSourceSyncAuthority, type FeedSourceSyncGuard, type FeedSourceSyncResult } from "./source-sync-support.js";

export interface FeedSourceSchedulerResult {
  due: number;
  completed: number;
  failed: number;
  skipped: number;
}

export type FeedSourceSchedulerDispatch = (
  source: FeedSourceRecord,
  idempotencyKey: string,
  authority: FeedSourceSyncAuthority & { beforeEffect(): Promise<void> },
) => Promise<FeedSourceSyncResult | void>;

export class FeedSourceScheduler {
  constructor(
    readonly projectId: string,
    private readonly createService: () => Pick<FeedSourceService, "dueSources" | "advanceSchedule" | "feed" | "ports">,
    private readonly dispatch: FeedSourceSchedulerDispatch,
    private readonly now: () => Date = () => new Date(),
    private readonly inFlight = new Set<string>(),
  ) {}

  async tick(at: Date = this.now(), authority: FeedSourceSyncAuthority = {}): Promise<FeedSourceSchedulerResult> {
    const service = this.createService();
    const due = service.dueSources(at);
    const result: FeedSourceSchedulerResult = { due: due.length, completed: 0, failed: 0, skipped: 0 };
    const attempts = await Promise.allSettled(due.map(async (source) => {
      const schedule = source.schedule;
      if (schedule.mode !== "interval" || !schedule.next_pull_at) return;
      const dueMs = Date.parse(schedule.next_pull_at), dueAt = Number.isFinite(dueMs) ? new Date(dueMs).toISOString() : schedule.next_pull_at;
      if (runIsMissed(dueAt, at.getTime())) {
        const plannedAt = schedule.next_pull_at, guard = createFeedSourceSyncGuard(service.feed, source, authority);
        await guard();
        await this.write(service, () => { guard.check(); return service.advanceSchedule(source.source_id, plannedAt, at); });
        result.skipped += 1;
        return;
      }
      if (this.inFlight.has(source.source_id)) { result.skipped += 1; return; }
      this.inFlight.add(source.source_id);
      const plannedAt = schedule.next_pull_at;
      const key = stableId("scheduled", `${source.source_id}\u0000${plannedAt}`);
      let beforeEffect: FeedSourceSyncGuard = createFeedSourceSyncGuard(service.feed, source, authority);
      try {
        try {
          await beforeEffect();
          const pulled = await this.dispatch(source, key, { ...authority, beforeEffect });
          beforeEffect = createFeedSourceSyncGuard(service.feed, pulled?.source ?? source, authority);
          await beforeEffect();
          if (pulled && feedRunFailure(pulled.run)) result.failed += 1;
          else result.completed += 1;
        } catch (error) {
          result.failed += 1;
          if (!beforeEffect.refused) {
            const expected = ownRateLimitBackoff(service.feed, this.projectId, source, key, error);
            beforeEffect = createFeedSourceSyncGuard(service.feed, expected, authority, { afterOwnFailure: true });
          }
          await beforeEffect();
          await this.recordActionableFault(service, source, error, at, beforeEffect);
        }
        await beforeEffect();
        const guard = beforeEffect;
        await this.write(service, () => { guard.check(); return service.advanceSchedule(source.source_id, plannedAt, at); });
      } finally {
        this.inFlight.delete(source.source_id);
      }
    }));
    const refused = attempts.find((attempt): attempt is PromiseRejectedResult => attempt.status === "rejected");
    if (refused) throw refused.reason;
    return result;
  }

  isRunning(sourceId: string): boolean {
    return this.inFlight.has(sourceId);
  }

  private write<T>(service: Pick<FeedSourceService, "ports">, operation: () => T): Promise<T> {
    return service.ports.commit ? service.ports.commit(operation) : Promise.resolve(operation());
  }

  private async recordActionableFault(service: Pick<FeedSourceService, "feed" | "ports">, source: FeedSourceRecord, error: unknown, at: Date, guard: FeedSourceSyncGuard): Promise<void> {
    const publicError = toFeedPublicError(error);
    if (publicError.retryable || !["auth", "configuration", "stale_cursor"].includes(publicError.category)) return;
    await this.write(service, () => {
      guard.check();
      recordSourceFault(service.feed, this.projectId, source.source_id, {
        error_code: publicError.code, category: publicError.category, retryable: publicError.retryable, user_action: publicError.user_action,
      }, at.toISOString());
    });
    await service.feed.flushPendingJudgments();
  }
}

function ownRateLimitBackoff(feed: FeedSourceService["feed"], projectId: string, source: FeedSourceRecord, key: string, error: unknown): FeedSourceRecord {
  if (source.schedule.mode !== "interval" || toFeedPublicError(error).code !== "connector.rate_limited") return source;
  const operationId = stableId("connector-operation", `${source.source_id}\u0000${key}\u0000normal`);
  const retryAfterAt = feed.sources.runByOperationId(projectId, operationId)?.receipt?.retry_after_at;
  if (typeof retryAfterAt !== "string" || !Number.isFinite(Date.parse(retryAfterAt))) return source;
  return { ...source, schedule: { ...source.schedule, next_pull_at: retryAfterAt } };
}
