import { isAbsolute, relative } from "node:path";
import type { WebPeriodicTask as PeriodicTaskView } from "@molis-ai/molis-work-app-workbench";
import type { ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import { ACTION_ERROR_TEXT_KEYS } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  HOST_CONNECTION_CHANGED_EVENT, HOST_REVIEW_SETTLED_EVENT, HOST_WORKSPACE_CHANGED_EVENT,
  type HostReviewSettledPayload, type HostWorkspaceChangedPayload,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AgentReviewKind, AgentReviewRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { hostLog, readErrorWord, readWorkbenchRef, resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import type { HostEventRecipient, PluginHostEvents } from "@molis-ai/molis-work-plugin-runtime";
import { actionErrorBody, actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import { pluginOperationOf, type AgentReviewQueue } from "@molis-ai/molis-work-service-agent-host";
import { workbenchPlatformText } from "./ui-text-provider.js";

/** A receipt keeps the cause and its words, never the diagnostic, stack or request details. */
export function savedRefusal(error: unknown, fallback?: { text_key: string }) {
  const body = actionErrorBody(error);
  return {
    code: body.code,
    text_key: body.text_key ?? fallback?.text_key ?? ACTION_ERROR_TEXT_KEYS[actionErrorKind(error)],
    ...(body.text_args ? { text_args: body.text_args } : {}),
  };
}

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
      entry.view = {
        runs: entry.view.runs + 1,
        running: false,
        last_finished_at: new Date().toISOString(),
        failure: failed ? savedRefusal(failure) : null,
      };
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
      id: task.id,
      title: readWorkbenchRef({ owner: workbenchPlatformText.owner, ...task.title }),
      owner: task.owner,
      interval_ms: task.intervalMs,
      ...run,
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

/** What an announcement needs of a running platform: to broadcast a host event to its installations, or address the owner of a kind or one plugin. */
export interface AnnouncedPlatform {
  readonly hostEvents: {
    broadcast(input: { event_type_id: string; type_version: number; payload: unknown }): number;
    notifySubjectOwner(subjectKind: string, input: { event_type_id: string; type_version: number; payload: unknown; correlation_id?: string }): number;
    notifyPlugin(pluginId: string, input: { event_type_id: string; type_version: number; payload: unknown; correlation_id?: string }): boolean;
  };
}

/** A project platform as it is opened: its Home and project, and the state it settles in (no platform: it failed or was refused). */
export interface OpenedProject {
  readonly ports: { readonly homeDirectory?: string | undefined; readonly projectId: string };
  readonly ready: Promise<{ readonly partitions?: { platforms(): AnnouncedPlatform[] } }>;
}

/** Weak, so the registry keeps no platform alive; `opened` is how a Home-wide event finds the projects that run. */
const opened = new Set<WeakRef<OpenedProject>>();

export function noteProjectOpened(project: OpenedProject): void { opened.add(new WeakRef(project)); }

export function noteProjectReleased(project: OpenedProject): void {
  for (const reference of opened) if (reference.deref() === project) opened.delete(reference);
}

/** The platforms of this Home's projects that are running now, with their project ids. Never starts one; one still opening is waited for. */
export async function runningProjectPlatforms(homeDirectory: string): Promise<{ projectId: string; platform: AnnouncedPlatform }[]> {
  const running: { projectId: string; platform: AnnouncedPlatform }[] = [];
  for (const reference of [...opened]) {
    const project = reference.deref();
    if (!project) { opened.delete(reference); continue; }
    if (project.ports.homeDirectory !== homeDirectory) continue;
    const state = await project.ready.catch(() => null);
    for (const platform of state?.partitions?.platforms() ?? []) running.push({ projectId: project.ports.projectId, platform });
  }
  return running;
}

/**
 * A connection of this Home changed (connected, enabled, disabled, disconnected, removed, or its token replaced): it goes out as
 * `host.connection.changed@1` to the installations of every project whose platform runs now that subscribe and hold
 * `connections:observe`. The payload names the connection and nothing else; a subscriber reads whether it is usable itself
 * (`connectors.connection.availability`). Nothing is stored and no platform or plugin is started for it: a project that is not running
 * hears nothing, and a plugin that starts later reads the connections it cares about when it starts. A failed announcement is logged,
 * not the connection change's failure: the change is already committed.
 */
export async function announceConnectionChanged(homeDirectory: string, connectionId: string): Promise<void> {
  try {
    for (const { projectId, platform } of await runningProjectPlatforms(homeDirectory)) {
      try { platform.hostEvents.broadcast({ event_type_id: HOST_CONNECTION_CHANGED_EVENT, type_version: 1, payload: { connection_id: connectionId } }); }
      catch (error) { hostLog.warn("connections", "announce_failed", error, { project_id: projectId, connection_id: connectionId }); }
    }
  } catch (error) { hostLog.warn("connections", "announce_failed", error, { connection_id: connectionId }); }
}

/**
 * What the Host does when a connection changes: it announces it. Feed's saved source statuses follow the account in each project's Feed
 * instance, which hears the event (and reads on start).
 */
export function connectionChanged(homeDirectory: string, connectionId: string): void {
  void announceConnectionChanged(homeDirectory, connectionId);
}

/**
 * A person-reviewed operation that ran. A plugin's names the installation that asked for it while that activation still runs, and
 * the workspace it changed only when its kind declared `writes_workspace` (batch 109-2); an Agent's own write (BL-366) has nobody to
 * answer and carries only the workspace it changed.
 */
export type ReviewSettlement =
  /** `recipient` is null when the activation that asked has since stopped: the operation ran all the same. */
  | { recipient: HostEventRecipient | null; payload: HostReviewSettledPayload; changed: HostWorkspaceChangedPayload | null }
  | { recipient: null; payload?: never; changed: HostWorkspaceChangedPayload };

/** What an Agent's approved write is placed with: the directory its round ran in, and the project's workspaces. */
export interface AgentWritePlaces {
  /** The round's frozen directory, as a canonical path; null when the round is gone or has none. */
  runDirectory(run: NonNullable<AgentReviewRequest["run"]>): Promise<string | null>;
  workspaces(): Promise<readonly ProjectWorkspaceRef[]>;
}

/** The kinds of an Agent's own review whose effect writes into a directory. */
const AGENT_WRITES: ReadonlySet<AgentReviewKind> = new Set(["text-edit", "command", "rewind"]);

/**
 * The project workspace an Agent's approved write landed in: the directory the review names (a subtask's own root), else the
 * round's, matched to the deepest workspace that holds it. Null when none does: a subtask's separate worktree is no project
 * workspace, and no subscriber reads it.
 */
async function agentWriteWorkspace(request: AgentReviewRequest, places: AgentWritePlaces): Promise<string | null> {
  const document = request.document;
  const named = document.kind === "text-edit" || document.kind === "command" ? document.workspace_path : undefined;
  const directory = named ?? (request.run ? await places.runDirectory(request.run) : null);
  if (!directory) return null;
  const holding = (await places.workspaces()).filter(workspace => {
    const inner = relative(workspace.canonical_path, directory);
    return inner === "" || (!inner.startsWith("..") && !isAbsolute(inner));
  }).sort((a, b) => b.canonical_path.length - a.canonical_path.length);
  return holding[0]?.workspace_id ?? null;
}

export type ObserveReviewSettlements = (listener: (settlement: ReviewSettlement) => void) => () => void;

/**
 * Settled plugin operations of one project asked for in this process (X-6): each may have written to a workspace, whoever asked.
 * The recipient is the review's trusted authority, recorded when the installation asked for it, never a plugin or project read
 * from request input. It is null once the asking activation has stopped, been disabled, upgraded or reinstalled (its `holds()` is
 * false): a reinstall keeps the `install_id`, so the id alone cannot tell the new installation from the one that asked. A review
 * restored from history has no authority and sends nothing: it ran in an earlier process, before anything running now started.
 */
export function observeReviewSettlements(
  queue: AgentReviewQueue,
  projectId: string,
  listener: (settlement: ReviewSettlement) => void,
  places?: AgentWritePlaces,
): () => void {
  let observing = true;
  // A round's directory is frozen as it starts, and reading a round copies all of it. One that wrote two hundred files settles each of them again
  // after a restart, so its directory is read once, and only the path of it is kept.
  const directories = new Map<string, Promise<string | null>>();
  const placedOnce: AgentWritePlaces | undefined = places && { workspaces: () => places.workspaces(), runDirectory(run) {
    const id = `${run.session_id}/${run.run_id}`, known = directories.get(id);
    if (known) return known;
    const reading = places.runDirectory(run);
    directories.set(id, reading);
    // One that was not there may be there later.
    void reading.then(found => { if (found === null) directories.delete(id); }, () => { directories.delete(id); });
    return reading;
  } };
  const stop = queue.observeSettlement((request, receipt, origin) => {
    const operation = pluginOperationOf(request);
    if (request.project_id !== projectId) return;
    // An Agent's own write, whatever its outcome: a failed or unknown one may have written part of its change (BL-366).
    if (!request.operation && placedOnce && AGENT_WRITES.has(request.kind)) {
      void agentWriteWorkspace(request, placedOnce).then(workspace_id => {
        if (workspace_id && observing) listener({ recipient: null, changed: { workspace_id, cause: "agent-change" } });
      }, () => undefined);
      return;
    }
    if (!origin || !operation) return;
    // Only a kind that declared it writes the workspace changes it: the workspace the platform resolved and recorded when it was asked
    // (its canonical folder), never a folder the plugin named. Derived folders (a separate worktree, the quiet ones) are never broadcast (S-54).
    listener({
      recipient: origin.holds() ? { plugin_id: origin.plugin_id, install_id: origin.install_id } : null,
      payload: {
        review_id: request.review_id,
        kind: operation.kind,
        operation_id: operation.operation_id,
        workspace_id: operation.workspace_id,
        outcome: receipt.effect_uncertain ? "unknown" : receipt.effect_settled ? "succeeded" : "failed",
      },
      changed: operation.writes_workspace ? { workspace_id: operation.workspace_id, cause: "plugin-operation" } : null,
    });
  });
  return () => { observing = false; stop(); };
}

/**
 * One subscription to whichever settlement port the latest entry point brought. Each settlement goes as `host.review.settled@1`
 * to the installation that asked for it, while it still holds, and as `host.workspace.changed@1` to every installation of the
 * project that subscribes and holds `workspace:read`, whatever the outcome: a failed or unknown operation may have written part
 * of its change. Host-event delivery decides who can take each one now (S-54).
 */
export function reviewSettlementForwarder(hostEvents: Pick<PluginHostEvents, "notify" | "broadcast">) {
  let current: ObserveReviewSettlements | undefined, unsubscribe: (() => void) | undefined;
  return {
    update(next: ObserveReviewSettlements | undefined): void {
      if (next === current) return;
      unsubscribe?.(); current = next;
      unsubscribe = next?.(settlement => {
        const { recipient, payload, changed } = settlement;
        if (payload && recipient) hostEvents.notify(recipient, { event_type_id: HOST_REVIEW_SETTLED_EVENT, type_version: 1, payload, correlation_id: payload.review_id });
        if (changed) hostEvents.broadcast({ event_type_id: HOST_WORKSPACE_CHANGED_EVENT, type_version: 1, payload: changed });
      });
    },
    stop(): void {
      unsubscribe?.(); unsubscribe = undefined; current = undefined;
    },
  };
}
