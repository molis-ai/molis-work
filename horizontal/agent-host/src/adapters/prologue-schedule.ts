import type { QueuedTask, QueueWorkResult, Runtime } from "@prologue/sdk";
import type { AgentScheduledTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PrologueRuntimePort } from "./prologue.js";
import { agentErrors } from "../errors.js";
import type { PrologueEffects } from "./prologue-effects.js";
import type { SessionIndexStore } from "./prologue-session-index.js";

/**
 * Timed work the runtime keeps across restarts. Its runner is attached once, when the runtime is made; the Host registers
 * what each kind does later, so a task that falls due while the Host is still starting waits for its runner, however long,
 * instead of failing; the queue's own cancellation ends that wait.
 */
export function createPrologueSchedule() {
  const runners = new Map<string, (task: AgentScheduledTask) => Promise<void>>();
  /** Due tasks waiting for their kind's runner: told when `handle` registers one (Decision 88 D8: no fixed wait, no timer). */
  const waiting = new Map<string, Set<() => void>>();
  const runnerFor = (kind: string, signal: AbortSignal | undefined) => new Promise<(task: AgentScheduledTask) => Promise<void>>((resolve, reject) => {
    const found = runners.get(kind);
    if (found) { resolve(found); return; }
    if (signal?.aborted) { reject(signal.reason); return; }
    const listeners = waiting.get(kind) ?? new Set<() => void>();
    waiting.set(kind, listeners);
    const stop = () => { listeners.delete(ready); if (!listeners.size && waiting.get(kind) === listeners) waiting.delete(kind); signal?.removeEventListener("abort", cancelled); };
    const ready = () => { const runner = runners.get(kind); if (!runner) return; stop(); resolve(runner); };
    const cancelled = () => { stop(); reject(signal!.reason); };
    listeners.add(ready);
    signal?.addEventListener("abort", cancelled, { once: true });
  });
  const view = (task: QueuedTask): AgentScheduledTask => ({
    task_id: task.ref.id, key: task.key, session_id: task.sessionRef.id, kind: task.work.kind, payload: { ...task.work.payload },
    due_at: new Date(task.dueAtMs).toISOString(), state: task.state, attempts: task.attempts, runs: task.runs, ...(task.lastFailure ? { last_failure: task.lastFailure } : {}) });
  /** A task that falls due before its kind's runner is registered waits for it until the queue cancels this run (`signal`). */
  const run = async (task: QueuedTask, signal?: AbortSignal): Promise<void | QueueWorkResult> => {
    const runner = await runnerFor(task.work.kind, signal);
    try { await runner(view(task)); }
    catch (error) {
      // A task replays its key only while it has attempts left; a caller that wants retries says how many (none by default).
      // Unknown effects stay with SDK reconciliation.
      const code = (error as { code?: unknown } | null)?.code;
      if (task.attempts >= task.maxAttempts || signal?.aborted || code === "EFFECT_RECONCILE_REQUIRED" || code === "STORAGE_RECONCILE_REQUIRED") throw error;
      return { outcome: "retry" };
    }
  };
  /** The schedule port, once the runtime and the session index exist. */
  const port = (runtime: Runtime, index: SessionIndexStore, effects: PrologueEffects): NonNullable<PrologueRuntimePort["schedule"]> => ({
    claim: () => { const claim = runtime.queue.claim(); return { survives_window_close: claim.survivesWindowClose, why: claim.why }; },
    enqueue: async (input, control) => {
      const session = await index.read(input.session_id);
      if (!session) throw agentErrors.session_unknown("Cannot schedule a missing session", { key: "workbench.prologue.error.session-missing" });
      const due = Date.parse(input.due_at);
      if (!Number.isFinite(due)) throw agentErrors.capability_unavailable("Invalid scheduled time", { key: "workbench.prologue.error.schedule-time" });
      return view(await runtime.queue.enqueue({ key: input.key, sessionRef: session.ref, work: { kind: input.kind, payload: { ...input.payload } }, dueAtMs: due,
        maxAttempts: input.max_attempts ?? 1 }, control));
    },
    cancel: async key => {
      await effects.beforeEffect(); effects.assertCurrent();
      const task = runtime.queue.find(key);
      if (!task) return null;
      if (task.state !== "queued") return view(task);
      return view(await effects.detach(() => runtime.queue.cancel(task.ref)));
    },
    find: key => { const task = runtime.queue.find(key); return task ? view(task) : null; },
    list: kind => runtime.queue.list().filter(task => !kind || task.work.kind === kind).map(view),
    handle: (kind, runner) => {
      runners.set(kind, runner);
      for (const ready of [...waiting.get(kind) ?? []]) ready();
      return () => { if (runners.get(kind) === runner) runners.delete(kind); };
    },
  });
  return { run, port };
}
