import { randomUUID } from "node:crypto";
import type { PluginExecutionControl } from "@molis-ai/molis-work-contracts/platform/plugin";
import { actionErrorResponse, type ActionErrorBody } from "@molis-ai/molis-work-plugin-sdk";
import type { ShelfItemRecord, ShelfJobOutcome, ShelfJobRecord } from "../contract.js";
import { jobFailureText, shelfErrors } from "../errors.js";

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
  error_body?: Omit<ActionErrorBody, "error">;
}

const MAX_SETTLED_JOBS = 64;

function cancelEntry(entry: TrackedJob) {
  const failure = shelfErrors.cancelled("Shelf job cancelled", { key: "workbench.shelf.error.job-cancelled" });
  entry.status = "cancelled";
  entry.error_status = 409;
  entry.error_body = { code: failure.code, text_key: failure.text_key };
  return failure;
}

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
        const { error: _diagnostic, ...refusal } = failure.body;
        if (controller.signal.aborted || refusal.code === "shelf.cancelled") {
          cancelEntry(entry);
        } else {
          entry.status = "failed";
          entry.error_status = failure.status;
          entry.error_body = refusal;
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
      ...(entry.error_body && { error_body: { ...entry.error_body, error: jobFailureText(entry.error_body) } }),
    };
  }

  cancel(jobId: string): ShelfRouteJobView | undefined {
    const entry = this.entries.get(jobId);
    if (!entry) return undefined;
    if (entry.status === "running") {
      const failure = cancelEntry(entry);
      entry.controller.abort(failure);
      entry.disposeRetained();
      entry.recordSettled();
      this.notify();
    }
    return this.read(jobId);
  }

  close(): void {
    for (const entry of this.entries.values()) {
      if (entry.status === "running") {
        const failure = cancelEntry(entry);
        entry.controller.abort(failure);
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
