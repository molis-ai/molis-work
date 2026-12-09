import { randomUUID } from "node:crypto";
import type { PluginExecutionControl } from "@molis-ai/molis-work-contracts/platform/plugin";
import { actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import type { ShelfItemRecord, ShelfJobOutcome, ShelfJobRecord } from "../contract.js";
import { shelfErrors } from "../errors.js";

export type ShelfRouteJobStatus = "running" | "succeeded" | "failed" | "cancelled";

export interface ShelfRouteJobView {
  readonly job_id: string;
  readonly status: ShelfRouteJobStatus;
  readonly job?: ShelfJobRecord;
  readonly result?: ShelfItemRecord | null;
  readonly error_status?: number;
  readonly error_body?: Readonly<Record<string, unknown>>;
}

interface TrackedJob {
  readonly job_id: string;
  readonly controller: AbortController;
  readonly disposeRetained: () => void;
  readonly recordSettled: () => void;
  status: ShelfRouteJobStatus;
  settled: boolean;
  job?: ShelfJobRecord;
  result?: ShelfItemRecord | null;
  error_status?: number;
  error_body?: Readonly<Record<string, unknown>>;
}

const MAX_SETTLED_JOBS = 64;

/**
 * Tracks browser-initiated Shelf jobs by their own unique `job_id` so `POST /jobs { async: true }` returns the exact
 * `job_id` immediately, `POST /jobs/:job_id/cancel` cancels strictly that job (never a sibling Agent/MCP job), and
 * settlement pushes an `/api/events` SSE invalidation without polling (`data-13`).
 */
export class ShelfRouteJobRegistry {
  private readonly entries = new Map<string, TrackedJob>();
  private readonly settledOrder: string[] = [];

  constructor(private readonly onChanged?: () => void) {}

  start(
    run: (control: PluginExecutionControl) => Promise<ShelfJobOutcome>,
    execution?: PluginExecutionControl,
  ): { readonly job_id: string; readonly status: "running" } {
    const job_id = `sjob_${randomUUID()}`;
    const controller = new AbortController();
    const retained = execution?.retainBackgroundAuthority?.();
    let disposed = false;
    const disposeRetained = () => {
      if (disposed) return;
      disposed = true;
      try { retained?.dispose?.(); } catch { /* already released */ }
    };
    const signal = retained?.signal ? AbortSignal.any([controller.signal, retained.signal]) : controller.signal;
    const bgControl: PluginExecutionControl = {
      signal,
      beforeEffect: async () => {
        signal.throwIfAborted();
        if (retained) await retained();
      },
      assert_authority_current: () => {
        signal.throwIfAborted();
        retained?.assertCurrent();
      },
      ...(execution?.locale ? { locale: execution.locale } : {}),
      ...(execution?.page_context ? { page_context: execution.page_context } : {}),
    };

    const recordSettled = () => {
      if (entry.settled) return;
      entry.settled = true;
      this.settledOrder.push(job_id);
      while (this.settledOrder.length > MAX_SETTLED_JOBS) {
        const oldest = this.settledOrder.shift();
        if (oldest && this.entries.get(oldest)?.status !== "running") this.entries.delete(oldest);
      }
    };

    const entry: TrackedJob = { job_id, controller, disposeRetained, recordSettled, status: "running", settled: false };
    this.entries.set(job_id, entry);

    const markSettled = () => {
      disposeRetained();
      recordSettled();
      this.notify();
    };

    void Promise.resolve().then(() => run(bgControl)).then(
      (outcome) => {
        if (entry.status !== "running") return;
        entry.status = "succeeded";
        entry.job = outcome.job;
        entry.result = outcome.result;
        markSettled();
      },
      (error) => {
        if (entry.status !== "running") return;
        const failure = actionErrorResponse(error);
        const code = typeof failure.body.code === "string" ? failure.body.code : "";
        if (controller.signal.aborted || code === "shelf.cancelled") {
          entry.status = "cancelled";
          entry.error_status = 409;
          entry.error_body = { code: "shelf.cancelled", error: "任务已取消" };
        } else {
          entry.status = "failed";
          entry.error_status = failure.status;
          entry.error_body = { ...failure.body };
        }
        markSettled();
      },
    ).finally(disposeRetained);

    return { job_id, status: "running" };
  }

  read(jobId: string): ShelfRouteJobView | undefined {
    const entry = this.entries.get(jobId);
    if (!entry) return undefined;
    return {
      job_id: entry.job_id,
      status: entry.status,
      ...(entry.job !== undefined ? { job: entry.job } : {}),
      ...(entry.result !== undefined ? { result: entry.result } : {}),
      ...(entry.error_status !== undefined ? { error_status: entry.error_status } : {}),
      ...(entry.error_body !== undefined ? { error_body: entry.error_body } : {}),
    };
  }

  cancel(jobId: string): ShelfRouteJobView | undefined {
    const entry = this.entries.get(jobId);
    if (!entry) return undefined;
    if (entry.status === "running") {
      entry.status = "cancelled";
      entry.error_status = 409;
      entry.error_body = { code: "shelf.cancelled", error: "任务已取消" };
      entry.controller.abort(shelfErrors.cancelled("任务已取消"));
      entry.disposeRetained();
      entry.recordSettled();
      this.notify();
    }
    return this.read(jobId);
  }

  close(): void {
    for (const entry of this.entries.values()) {
      if (entry.status === "running") {
        entry.status = "cancelled";
        entry.controller.abort(shelfErrors.cancelled("任务已取消"));
      }
      entry.disposeRetained();
    }
    this.entries.clear();
    this.settledOrder.length = 0;
  }

  private notify(): void {
    try { this.onChanged?.(); } catch { /* SSE invalidation is best-effort after state commit */ }
  }
}
