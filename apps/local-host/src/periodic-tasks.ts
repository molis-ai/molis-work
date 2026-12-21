import type { WebPeriodicTask as PeriodicTaskView } from "@molis-ai/molis-work-app-workbench";
import { savedRefusal } from "./saved-refusal.js";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { resolveActionErrorText, readErrorWord, readWorkbenchRef } from "@molis-ai/molis-work-host-base";
import { workbenchPlatformText } from "./ui-text-provider.js";

type RunState = Pick<PeriodicTaskView, "runs" | "running" | "last_finished_at"> & { failure: ReturnType<typeof savedRefusal> | null };

export interface PeriodicTask {
  readonly id: string;
  /** What it does, as a key of the workbench's words: the diagnostics page reads it in its reader's language (decision 97). */
  readonly title: Extract<TextRef, { readonly key: string }>;
  readonly owner: string;
  readonly intervalMs: number;
  /** Runs one cycle; `signal` aborts when this task is removed or `PeriodicTasks.stop()` begins (`C-09`). */
  run(signal: AbortSignal): unknown;
  /** Called with a failed run's error, after it is recorded; the next run is tried at the next interval as usual. */
  onError?(error: unknown): void;
  /** Called once by `stop()` after the timers are cleared; `stop()` waits for what it returns. For work the task started that outlives a run. */
  onStop?(): unknown;
}

/**
 * The Host's periodic tasks, registered in one place (W4-09) instead of each owner holding its own `setInterval`. A run that
 * is still going when the next one is due is skipped, so a slow round never piles up behind itself. `stop()` clears every
 * timer, aborts every active task's `AbortSignal`, and waits for the runs in flight and for what a task's `onStop` returns;
 * nothing is started after it.
 */
export interface PeriodicTasks {
  /** Starts the task; the returned function stops it alone and aborts its in-flight run. */
  every(task: PeriodicTask): () => void;
  list(): PeriodicTaskView[];
  /** Runs every task now (one already running is left to finish): the computer woke up, and what fell due while it slept is looked at at once. */
  wake(): void;
  stop(): Promise<void>;
}

export function createPeriodicTasks(): PeriodicTasks {
  const tasks = new Map<string, { task: PeriodicTask; timer: NodeJS.Timeout; controller: AbortController; view: RunState }>();
  // An unregistered task can still be unwinding after its signal was aborted.
  const runs = new Set<Promise<void>>();
  let stopped = false;
  let stopping: Promise<void> | undefined;
  const tick = (id: string) => {
    const entry = tasks.get(id);
    if (!entry || entry.view.running || stopped || entry.controller.signal.aborted) return;
    entry.view = { ...entry.view, running: true };
    const run = (async () => {
      let failure: unknown, failed = false;
      try { await entry.task.run(entry.controller.signal); } catch (error) { failure = error; failed = true; }
      entry.view = { runs: entry.view.runs + 1, running: false, last_finished_at: new Date().toISOString(),
        failure: failed ? savedRefusal(failure) : null };
      if (failed && !entry.controller.signal.aborted) entry.task.onError?.(failure);
    })().finally(() => { runs.delete(run); });
    runs.add(run);
  };
  const remove = (id: string, reason: Error) => {
    const entry = tasks.get(id);
    if (entry) {
      clearInterval(entry.timer);
      tasks.delete(id);
      if (!entry.controller.signal.aborted) entry.controller.abort(reason);
    }
    return entry;
  };
  return {
    every(task) {
      if (stopped) throw new Error("The Host's periodic tasks are stopped: " + task.id);
      if (tasks.has(task.id)) throw new Error("Periodic task registered twice: " + task.id);
      const timer = setInterval(() => tick(task.id), task.intervalMs);
      timer.unref();
      const entry = { task, timer, controller: new AbortController(), view: { runs: 0, running: false, last_finished_at: null, failure: null } };
      tasks.set(task.id, entry);
      return () => { if (tasks.get(task.id) === entry) remove(task.id, new Error("Periodic task removed: " + task.id)); };
    },
    wake: () => { for (const id of tasks.keys()) tick(id); },
    list: () => [...tasks.values()].map(({ task, view: { failure, ...run } }) => ({
      id: task.id, title: readWorkbenchRef({ owner: workbenchPlatformText.owner, ...task.title }), owner: task.owner, interval_ms: task.intervalMs, ...run,
      last_error: failure ? resolveActionErrorText(failure) ?? readErrorWord("common.error.internal") : null,
    })),
    stop() {
      stopped = true;
      return stopping ??= (async () => {
        const reason = new Error("Periodic tasks stopped");
        const removed = [...tasks.keys()].map(id => remove(id, reason));
        await Promise.all([...runs, ...removed.map(entry => entry?.task.onStop?.())]);
      })().catch(error => { stopping = undefined; throw error; });
    },
  };
}
