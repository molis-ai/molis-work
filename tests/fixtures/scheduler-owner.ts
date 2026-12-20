import { randomUUID } from "node:crypto";
import {
  SCHEDULE_LEASE_MS,
  type ScheduleJobRecord,
  type ScheduleRegisterInput,
  type ScheduleTickResult,
  type ScheduleWakeupControl,
  type ScheduleWakeupInput,
  type ScheduleWakeupRecord,
  type ScheduleWakeupReply,
} from "@molis-ai/molis-work-contracts/services/scheduler";
import { createOwnScheduleJobs, type ScheduleTaskDatabase } from "@molis-ai/molis-work-plugin-schedule";

export type WakeupAction = (input: ScheduleWakeupInput, control: ScheduleWakeupControl) => Promise<ScheduleWakeupReply | void>;

/** A unit-test scheduler backed by Schedule's own `schedule_jobs` store (`createOwnScheduleJobs`) plus wakeup dispatch. */
export interface BoundScheduler {
  readonly active: boolean;
  list(pluginId?: string): ScheduleJobRecord[];
  get(jobId: string): ScheduleJobRecord | null;
  isExecuting(jobId: string): boolean;
  register(input: ScheduleRegisterInput, options?: { preserveRunning?: boolean }): ScheduleJobRecord;
  setEnabled(jobId: string, enabled: boolean, owner?: string): ScheduleJobRecord;
  cancel(jobId: string, pluginId?: string): { cancelled: boolean };
  advanceAfterWake(jobId: string, expectedDueAt: string, at: Date): ScheduleJobRecord | null;
  tick(at?: Date): Promise<ScheduleTickResult>;
  disconnect(): void;
  close(): Promise<void>;
}

/**
 * One plugin installation as Schedule's unit tests drive it: wakeup actions registered in memory, jobs kept in Schedule's
 * real `schedule_jobs` table (`createOwnScheduleJobs`), and `tick()` invoking due jobs with lease & cancellation checks.
 */
export function wakeupInstallation(pluginId: string, _installId = `install-${pluginId}`, _generation = "generation-1") {
  const actions = new Map<string, WakeupAction>();
  const sharedJobs = new WeakMap<object, { jobs: ReturnType<typeof createOwnScheduleJobs>; runningDue: Map<string, string> }>();
  return {
    /** Offers `action` as the installation's wakeup action for `capabilityId`, replacing one offered before; the returned function withdraws it. */
    action(capabilityId: string, action: WakeupAction): () => void {
      actions.set(capabilityId, action);
      return () => { if (actions.get(capabilityId) === action) actions.delete(capabilityId); };
    },
    /** A scheduler harness over `db` backed by Schedule's real `createOwnScheduleJobs` store. */
    scheduler(db: ScheduleTaskDatabase, options: { now?: () => Date } = {}): BoundScheduler {
      const now = options.now ?? (() => new Date());
      let shared = sharedJobs.get(db);
      if (!shared) {
        shared = { jobs: createOwnScheduleJobs(db, { now, hasCapability: id => actions.has(id) }), runningDue: new Map() };
        sharedJobs.set(db, shared);
      }
      const { jobs, runningDue } = shared;
      const lastWakeups = new Map<string, ScheduleWakeupRecord>();
      const inFlight = new Set<Promise<void>>();
      let active = true;

      const enrich = (record: ScheduleJobRecord): ScheduleJobRecord => ({
        ...record,
        last_wakeup: lastWakeups.get(record.job_id) ?? record.last_wakeup,
      });

      const disconnect = () => {
        active = false;
        jobs.abortAll(new Error("Schedule disconnected"));
      };

      return {
        get active() { return active; },
        list(filterPluginId?: string) {
          return jobs.list()
            .filter(job => !filterPluginId || job.plugin_id === filterPluginId)
            .map(enrich);
        },
        get(jobId: string) {
          const found = jobs.get(jobId);
          return found ? enrich(found) : null;
        },
        isExecuting(jobId: string) {
          return jobs.isExecuting(jobId);
        },
        register(input: ScheduleRegisterInput, options?: { preserveRunning?: boolean }) {
          const registered = jobs.register(input, options);
          if (options?.preserveRunning && runningDue.has(registered.job_id)) {
            runningDue.set(registered.job_id, registered.next_due_at);
          }
          return enrich(registered);
        },
        setEnabled(jobId: string, enabled: boolean) {
          return enrich(jobs.setEnabled(jobId, enabled));
        },
        cancel(jobId: string) {
          return jobs.cancel(jobId);
        },
        advanceAfterWake(jobId: string, expectedDueAt: string, at: Date) {
          const updated = jobs.advanceAfterWake(jobId, expectedDueAt, at);
          return updated ? enrich(updated) : null;
        },
        async tick(at?: Date): Promise<ScheduleTickResult> {
          const tickTime = at ?? now();
          const result: ScheduleTickResult = { invoked: 0, failed: 0, skipped: 0 };
          const due = jobs.list().filter(job => job.enabled && Date.parse(job.next_due_at) <= tickTime.getTime());
          for (const job of due) {
            const handler = actions.get(job.capability_id);
            if (!active || !handler) {
              result.skipped += 1;
              continue;
            }
            const execution = jobs.beginExecution(job.job_id);
            if (!execution) {
              result.skipped += 1;
              continue;
            }
            const startedAt = tickTime.toISOString();
            const leaseExpiresAt = tickTime.getTime() + SCHEDULE_LEASE_MS;
            let leaseExpired = false;
            const checkLease = () => {
              if (now().getTime() >= leaseExpiresAt) {
                leaseExpired = true;
                return false;
              }
              return true;
            };
            const control: ScheduleWakeupControl = {
              signal: execution.signal,
              beforeEffect() {
                if (!checkLease()) throw new Error("Schedule lease expired");
                if (execution.signal.aborted) throw execution.signal.reason ?? new Error("Schedule aborted");
                if (!active || !actions.has(job.capability_id)) throw new Error("Schedule disconnected");
                const current = jobs.get(job.job_id);
                const expectedDue = runningDue.get(job.job_id) ?? job.next_due_at;
                if (!current || !current.enabled || Date.parse(current.next_due_at) !== Date.parse(expectedDue)) {
                  throw new Error("Schedule job is no longer current");
                }
              },
            };
            const input: ScheduleWakeupInput = {
              job_id: job.job_id,
              plugin_id: job.plugin_id,
              capability_id: job.capability_id,
              object_ref: job.object_ref,
              due_at: job.next_due_at,
            };
            runningDue.set(job.job_id, job.next_due_at);
            const run = (async () => {
              try {
                control.beforeEffect();
                const reply = await handler(input, control);
                checkLease();
                if (leaseExpired || execution.signal.aborted) return;
                const status = reply?.status ?? "ok";
                const detail = reply?.detail ?? null;
                lastWakeups.set(job.job_id, {
                  wakeup_id: randomUUID(),
                  job_id: job.job_id,
                  due_at: job.next_due_at,
                  started_at: startedAt,
                  finished_at: now().toISOString(),
                  status,
                  detail,
                });
                result.invoked += 1;
                if (status === "failed") result.failed += 1;
                if (status !== "plugin_unavailable") {
                  jobs.advanceAfterWake(job.job_id, job.next_due_at, tickTime);
                }
              } catch (error) {
                checkLease();
                if (leaseExpired || execution.signal.aborted) return;
                result.invoked += 1;
                result.failed += 1;
                lastWakeups.set(job.job_id, {
                  wakeup_id: randomUUID(),
                  job_id: job.job_id,
                  due_at: job.next_due_at,
                  started_at: startedAt,
                  finished_at: now().toISOString(),
                  status: "failed",
                  detail: error instanceof Error ? error.message : String(error),
                });
                jobs.advanceAfterWake(job.job_id, job.next_due_at, tickTime);
              } finally {
                runningDue.delete(job.job_id);
                execution.finish();
              }
            })();
            inFlight.add(run);
            try { await run; } finally { inFlight.delete(run); }
          }
          return result;
        },
        disconnect,
        async close() {
          disconnect();
          await Promise.allSettled([...inFlight]);
        },
      };
    },
  };
}
