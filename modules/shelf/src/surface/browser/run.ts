import { isAbort, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { failureCode, failureSnapshot, post, read, setText } from "./dom.js";
import { aiLabel, batch, confirmRecipe, isLocalRecipe, releaseRun, renderBar, type ConfirmRecipe, type ShelfFailure, type ShelfPage, type Snapshot, type SnapshotAnswer } from "./model.js";
import type { ShelfRunProgress } from "../../contract.js";
import { paintPreview } from "./preview.js";
import { applySnapshot, paintLists } from "./rows.js";

const uiText = globalThis.t;
const jobChecks = new WeakMap<ShelfPage, (jobId: string) => void>();

interface StartedJobResponse extends SnapshotAnswer {
  readonly job_id: string;
  readonly status: "running";
}

interface TrackedJobResponse extends SnapshotAnswer {
  readonly job_id: string;
  readonly status: "running" | "succeeded" | "failed" | "cancelled";
  readonly progress?: ShelfRunProgress;
  readonly result?: { readonly item_id: string } | null;
  readonly error_status?: number;
  readonly error_body?: Readonly<Record<string, unknown>>;
}

type ShellEventReader = {
  frame(frame: { kind: string; plugin_uuid?: string }): void;
  status?(status: "open" | "lost" | "gone"): void;
};
type ShellSubscribe = (reader: ShellEventReader) => { close(): void };

/** Which material it is on while several are read; then the model has them all, and the line says who is at work. */
function runLine(page: ShelfPage, recipe: ConfirmRecipe, progress?: ShelfRunProgress): string {
  if (progress?.phase === "reading" && progress.total > 1) return uiText.text("shelf.run.reading-count", { at: progress.at, total: progress.total });
  if (isLocalRecipe(recipe)) return page.selected?.kind === "image" ? uiText.text("shelf.run.reading-the-text-in-this") : uiText.text("shelf.run.extracting-selectable-text-from-the");
  return uiText.text("shelf.run.agent-is-running-recipe-on", { agent: aiLabel(page), recipe: recipe.short_title || recipe.label });
}

/** The Host's answers to a request it has already taken: the browser may send one again by itself when a connection breaks. */
const ALREADY_SENT: readonly string[] = ["request.in_flight", "actions.conflict"];

/** The job could not be done: the stage says why, or goes back when the person cancelled it. */
function showRunFailure(page: ShelfPage, error: unknown, line: HTMLElement | null, tracking?: string): void {
  const snapshot = failureSnapshot(error);
  if (snapshot) page.snapshot = snapshot;
  if (isAbort(error) || failureCode(error) === "shelf.cancelled") {
    page.pending = null;
    paintLists(page);
    paintPreview(page);
    return;
  }
  page.stage.classList.remove("is-run");
  page.stage.classList.add("is-fail");
  // A run under way is looked up, whatever kept its state from being read.
  if (tracking) Object.assign(error as object, { recovery: "check_result" });
  if (line) {
    line.hidden = false;
    const back = page.bench.querySelector<HTMLElement>("[data-shelf-back]");
    if (back) back.hidden = stepOf(error) === "adjust_materials";
    molisWorkRequest.show(line, error, uiText.text("shelf.panes.the-job-failed"), {
      adjust_materials: () => back?.click(),
      check_result: tracking ? () => { if (!page.runningJob) void runJob(page, tracking); } : undefined,
    });
  }
  // Only a run known to have ended may be started again: one still under way, one whose answer got lost, or one the Host says it already has would be paid for twice.
  page.stage.classList.toggle("can-retry", stepOf(error) !== "check_result" && !ALREADY_SENT.includes(failureCode(error)));
  setText(page.bench, "[data-shelf-run]", uiText.text("shelf.panes.try-again"));
  setText(page.bench, "[data-shelf-back]", uiText.text("shelf.panes.another-action"));
  paintLists(page);
  renderBar(page, page.lastBarKind);
}

function jobFailureError(payload: TrackedJobResponse): ShelfFailure {
  const body: Record<string, unknown> = { ...(payload.error_body ?? {}), snapshot: payload.snapshot };
  const message = typeof body.error === "string" && body.error
    ? body.error
    : uiText.text("shelf.panes.the-job-failed");
  return Object.assign(new Error(message), {
    code: typeof body.code === "string" ? body.code : (payload.status === "cancelled" ? "shelf.cancelled" : "shelf.job_failed"),
    callId: body.call_id, recovery: body.recovery,
    status: payload.error_status ?? (payload.status === "cancelled" ? 409 : 500),
    body,
  }) as ShelfFailure;
}

/**
 * Waits for `jobId` to settle by reacting to `/api/events` SSE invalidations (via `host.onRefresh` inside a plugin frame
 * or `molisWorkSubscribeShellEvents` on a top-level Shelf page, plus `molis:shelf-refresh` and `visibilitychange`) — zero polling.
 */
function waitForTrackedJob(page: ShelfPage, jobId: string, onProgress: (progress: ShelfRunProgress) => void): Promise<TrackedJobResponse> {
  return new Promise<TrackedJobResponse>((resolve, reject) => {
    const controller = new AbortController();
    let settled = false;
    let inFlight = false;
    let queued = false;
    let streamLost = false;
    const cleanups: Array<() => void> = [];

    const finish = (outcome: { ok: true; value: TrackedJobResponse } | { ok: false; error: unknown }) => {
      if (settled) return;
      settled = true;
      controller.abort();
      for (const stop of cleanups.splice(0)) {
        try { stop(); } catch { /* ignore */ }
      }
      if (jobChecks.get(page) === onCancelNudge) jobChecks.delete(page);
      if (page.runWatch === cancelWait) page.runWatch = null;
      if (outcome.ok) resolve(outcome.value);
      else reject(outcome.error);
    };

    const cancelWait = () => {
      finish({ ok: false, error: new DOMException("Shelf run closed", "AbortError") });
    };

    const check = async () => {
      if (settled || !page.lifetime.alive) return;
      if (inFlight) { queued = true; return; }
      inFlight = true;
      try {
        const next = await read<TrackedJobResponse>(
          page,
          "/jobs/" + encodeURIComponent(jobId),
          uiText.text("shelf.directory.could-not-read-the-shelf"),
          controller.signal,
        );
        if (settled || !page.lifetime.alive) return;
        if (next.status !== "running") {
          finish({ ok: true, value: next });
          return;
        }
        if (next.progress) onProgress(next.progress);
      } catch (error) {
        if (!settled && page.lifetime.alive && !controller.signal.aborted) {
          finish({ ok: false, error });
          return;
        }
      } finally {
        inFlight = false;
        if (queued && !settled && page.lifetime.alive) {
          queued = false;
          void check();
        }
      }
    };

    const onCancelNudge = (nudgedId: string) => {
      if (nudgedId === jobId) void check();
    };
    const onLifetimeAbort = () => cancelWait();
    if (page.lifetime.signal.aborted) { cancelWait(); return; }
    page.lifetime.signal.addEventListener("abort", onLifetimeAbort, { once: true });
    cleanups.push(() => page.lifetime.signal.removeEventListener("abort", onLifetimeAbort));

    if (typeof page.host.onRefresh === "function") {
      cleanups.push(page.host.onRefresh(() => { void check(); }));
    }
    const subscribe = (globalThis as { molisWorkSubscribeShellEvents?: ShellSubscribe }).molisWorkSubscribeShellEvents;
    if (typeof subscribe === "function") {
      const stream = subscribe({
        frame(frame) {
          if (frame.kind === "reset" || (frame.kind === "invalidate" && frame.plugin_uuid === page.host.pluginId)) {
            void check();
          }
        },
        status(state) {
          if (state === "lost") streamLost = true;
          else if (state === "open" && streamLost) { streamLost = false; void check(); }
        },
      });
      cleanups.push(() => stream.close());
    }
    cleanups.push(page.lifetime.listen(window, "molis:shelf-refresh", () => { void check(); }));
    cleanups.push(page.lifetime.listen(document, "visibilitychange", () => { if (!document.hidden) void check(); }));

    jobChecks.set(page, onCancelNudge);

    page.runWatch?.();
    page.runWatch = cancelWait;

    // One immediate check after subscribing so a fast job that settled before SSE listeners attached never stalls.
    void check();
  });
}

/** Runs the confirmed action on the chosen materials. */
export async function runJob(page: ShelfPage, tracking?: string): Promise<void> {
  const recipe = confirmRecipe(page);
  const { selected, pending } = page;
  if (!recipe || !selected || !pending || page.stage.classList.contains("is-run")) return;
  const active = () => page.lifetime.alive && page.pending === pending;
  const picked = batch(page);
  if (!picked.length) return;
  const ran = picked.map((item) => item.item_id);
  const anchor = selected.item_id;
  page.stage.classList.remove("is-fail", "can-retry");
  page.stage.classList.add("is-run");
  paintLists(page);
  const line = page.bench.querySelector<HTMLElement>("[data-shelf-run-line]");
  if (line) {
    line.hidden = false;
    line.textContent = runLine(page, recipe);
  }
  const cancel = page.bench.querySelector<HTMLElement>("[data-shelf-cancel]");
  const choices = page.bench.querySelectorAll<HTMLButtonElement | HTMLSelectElement>("[data-shelf-choice-id], [data-shelf-ocr-language]");
  for (const choice of choices) choice.disabled = true;
  try {
    const started = tracking ? { job_id: tracking } : await post<StartedJobResponse>(page, "/jobs", {
      recipe: recipe.recipe,
      item_ids: ran,
      option_id: pending.option || "",
      shortcut_id: pending.shortcut ? pending.shortcut.id : "",
      async: true,
    });
    if (!active()) return;
    // Bind this stage strictly to the exact job_id we started — never guess from running_jobs[0].
    tracking = page.runningJob = started.job_id;
    if (cancel) cancel.hidden = false;
    const settled = await waitForTrackedJob(page, started.job_id, (progress) => { if (line) line.textContent = runLine(page, recipe, progress); });
    if (!active()) return;
    tracking = undefined;
    if (settled.status !== "succeeded") {
      throw jobFailureError(settled);
    }
    page.pending = null;
    // Only follow the result when the person is still standing on this job's materials.
    const stayed = !page.editing && !page.selClip && page.selected?.item_id === anchor && ran.includes(anchor);
    applySnapshot(page, settled.snapshot, stayed ? settled.result?.item_id : undefined);
  } catch (error) {
    if (!active()) return;
    // The Host no longer knows this run: it ended with an earlier Host. What it may have filed is shown before anyone starts it again.
    const forgotten = Boolean(tracking) && failureCode(error) === "shelf.item_not_found";
    if (forgotten) {
      const shelf = await read<Snapshot>(page, "/", uiText.text("shelf.directory.could-not-read-the-shelf")).catch(() => null);
      if (!active()) return;
      if (shelf) page.snapshot = shelf;
    }
    showRunFailure(page, error, line, forgotten ? undefined : tracking);
  } finally {
    if (active()) releaseRun(page);
  }
}

export async function cancelJob(page: ShelfPage): Promise<void> {
  const jobId = page.runningJob;
  if (!jobId) return;
  try { await post(page, "/jobs/" + encodeURIComponent(jobId) + "/cancel"); }
  catch (error) {
    if (page.lifetime.alive && page.runningJob === jobId && !isAbort(error)) {
      page.stickyHint = { error };
      renderBar(page, page.lastBarKind);
    }
  }
  jobChecks.get(page)?.(jobId);
}
