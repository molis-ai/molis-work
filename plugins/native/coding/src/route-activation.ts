import { ActionError, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { createInFlightCoalescer, type InFlightCoalescer } from "@molis-ai/molis-work-plugin-sdk";
import { codingSubtaskFollow } from "./subtask-follow.js";
import type { PluginKeptJob, PluginRouteRequest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentSessionMessage } from "@molis-ai/molis-work-contracts/services/agent-host";
import { delegationViewOf } from "./delegation-view.js";
import { codingRouteEntry, type CodingBeforeWrite } from "./route-entry.js";
import type { CodingExecution } from "./routes.js";
import { summaryCache } from "./session-window.js";
import { writeCheckCache } from "./write-checks.js";
import type { CodingEnvironmentReadiness } from "./environment-prep.js";
import type { WorkspaceEntry } from "./mentions.js";
import { startRound } from "./start-round.js";
import { codingWakeLoop } from "./wake-loop.js";
import { codingText } from "./words.js";
import type { CodingSavedReport } from "./report.js";

export type Capabilities = NonNullable<NonNullable<PluginStartContext["services"]>["actions"]>;

/**
 * One started Coding activation: what its routes share. The routes of each resource (routes-*.ts) take it; nothing
 * else keeps per-activation state. What runs on after a request (a round's follower, the loop taking up fired waits) is a
 * job the platform keeps for this activation (PG-038), and stops with it.
 */
export interface CodingActivation {
  readonly context: PluginStartContext;
  /** What this activation runs with: the session store it opened and the platform services and public actions Coding reads models, Goal titles and Characters through. */
  readonly execution: CodingExecution;
  readonly projectId: string;
  /** Sessions with a send (or a delivery being taken) under way. */
  readonly busy: Set<string>;
  readonly summaries: ReturnType<typeof summaryCache>;
  /** The after-write checks of the rounds the timeline shows, each receipt read once. */
  readonly writeChecks: ReturnType<typeof writeCheckCache>;
  readonly fileIndexes: InFlightCoalescer<{ entries: WorkspaceEntry[]; truncated: boolean }>;
  readonly environmentChecks: InFlightCoalescer<CodingEnvironmentReadiness | null>;
  /** The save of a round's report under way, by session and round. */
  readonly reports: InFlightCoalescer<CodingSavedReport>;
  /** The follower of each session's latest round, by session (start-round.ts). */
  readonly following: Map<string, PluginKeptJob>;
  /** The directory read under way and at most one queued behind it (coding.state), coalesced per caller without TTL caching. */
  readonly state: {
    readonly coalescer: InFlightCoalescer<unknown, "current" | "next">;
    readonly gates: { current: Promise<void> | null; next: Promise<void> | null };
    running: "current" | "next" | null;
  };
  readonly route: ReturnType<typeof codingRouteEntry>;
  readonly waits: ReturnType<typeof codingWakeLoop<CodingExecution>>;
  /** The followers of subagents a person set going again (subtask-follow.ts). */
  readonly subtasks: ReturnType<typeof codingSubtaskFollow>;
}

/** `failure` turns a route's error into its answer (routes.ts). */
export function startCodingActivation(context: PluginStartContext, execution: CodingExecution, actions: ActionHandlerBinding[],
  failure: (error: unknown) => { status: number; body: unknown }): CodingActivation {
  const projectId = context.project_id ?? "";
  const busy = new Set<string>();
  // A session's step that waits, and the loop that takes up its continuation once the wait is over (wake-loop.ts). The
  // loop belongs to this activation: it reads and starts with the activation's own capabilities and execution (the store is
  // the activation's too, so a loop a request set off never reads through that request's execution).
  const waits = codingWakeLoop<CodingExecution>({ context, projectId, busy, records: from => from.sessions.list(projectId),
    record: (from, id) => from.sessions.get(projectId, id),
    startRound: (record, body, api, from, beforeWrite) => startRound(activation, record, body, api, from, beforeWrite) });
  const activation: CodingActivation = { context, execution, projectId, busy, summaries: summaryCache(), writeChecks: writeCheckCache(),
    fileIndexes: createInFlightCoalescer(), environmentChecks: createInFlightCoalescer(), reports: createInFlightCoalescer(), following: new Map(),
    state: { coalescer: createInFlightCoalescer(), gates: { current: null, next: null }, running: null }, route: codingRouteEntry(context, execution, actions, failure), waits, subtasks: codingSubtaskFollow(context) };
  // The loops' job and the subagents' followers are kept while the activation starts, the one place outside a command they may be
  // kept from: a later `coding.state` read or subagent route only wakes them. Idle, they ask the Agent runtime nothing.
  waits.keep();
  activation.subtasks.keep();
  // Recovery after a restart: only a project with sessions tied to an Agent run starts the Agent runtime here. Starting the
  // plugin (or discovering its actions) must not initialize the runtime's storage when there is nothing to wake. Coding does not
  // wait for the runtime to be ready first: the Agent capability handlers initialize it themselves (agent-host-composition.ts),
  // so the loop's first read does that. If that first read fails, the loop ends instead of retrying (wake-loop.ts, `recovery`);
  // the next `coding.state` read or round starts it again.
  const resumed = new Set(execution.sessions.list(projectId).filter(record => record.runtime_session_id).map(record => record.runtime_id));
  if (context.services?.actions && resumed.size) for (const runtimeId of resumed) waits.wakeLoop(context.services.actions, execution, runtimeId, true);
  return activation;
}

/** The session a route names (`:sessionId`). */
export const selected = (a: CodingActivation, request: PluginRouteRequest, execution: CodingExecution) =>
  execution.sessions.get(a.projectId, request.params.sessionId ?? "");

const sideOf = (a: CodingActivation, execution: CodingExecution, id: string | null) => {
  if (!id) return null;
  try { const record = execution.sessions.get(a.projectId, id); return { session_id: id, title: record.title, untitled: record.untitled, delegated: record.delegated, state: record.state, updated_at: record.updated_at }; }
  catch { return { session_id: id, title: null, state: null, updated_at: null }; }
};

/** The page's view of one delegation letter; the two ends are named as this project's Coding sessions. */
export const delegationView = (a: CodingActivation, execution: CodingExecution, letter: AgentSessionMessage, letters: AgentSessionMessage[]) =>
  delegationViewOf(letter, letters, { codingOf: runtime => execution.sessions.byRuntimeSession(a.projectId, runtime)?.session_id ?? null, sideOf: id => sideOf(a, execution, id) }, codingText);

export const savedBudget = (a: CodingActivation, sessionId: string): { tokens: number } | null => {
  const saved = a.context.services?.storage?.get(`budget:${sessionId}`);
  return typeof saved === "string" ? JSON.parse(saved) as { tokens: number } : null;
};

/** Marked the priority by the person (kept with the plugin: a mark on the directory, not an execution state). */
export const priorityOf = (a: CodingActivation, sessionId: string) => Boolean(a.context.services?.storage?.get(`priority:${sessionId}`));

const sharedReadFence = (signal: AbortSignal): CodingBeforeWrite => {
  const assert_current = () => { signal.throwIfAborted(); };
  return Object.assign(async () => { assert_current(); }, { assert_current, signal });
};

function isPeerScopedEnd(error: unknown): boolean {
  if (error instanceof Error && error.name === "AbortError") return true;
  return error instanceof ActionError && (
    error.code === "actions.cancelled"
    || error.code === "actions.forbidden"
    || error.code === "actions.plugin_permission"
    || error.code === "actions.provider_stopped"
    || error.code === "actions.authority_revoked"
  );
}

/**
 * Joins an in-flight read through `createInFlightCoalescer` with per-caller abort & authority isolation (`C-09` / `C-11`).
 * Because plugin action invokes inherit the starting call's Host action scope, if a peer leader is cancelled or revoked while
 * this caller remains live and authorized, this caller retries under its own scope.
 */
export async function runCoalescedRead<Result, Key extends string = string>(
  coalescer: InFlightCoalescer<Result, Key>,
  key: Key | (() => Key),
  work: (fence: CodingBeforeWrite, chosenKey: Key) => Promise<Result>,
  beforeWrite: CodingBeforeWrite,
): Promise<Result> {
  for (;;) {
    let led = false;
    const chosenKey = typeof key === "function" ? key() : key;
    try {
      return await coalescer.run(
        chosenKey,
        signal => {
          led = true;
          return work(sharedReadFence(signal), chosenKey);
        },
        {
          signal: beforeWrite.signal,
          assertCurrent: () => {
            beforeWrite.signal?.throwIfAborted();
            beforeWrite.assert_current();
          },
          beforeReturn: () => beforeWrite(),
        },
      );
    } catch (error) {
      if (led || beforeWrite.signal?.aborted) throw error;
      beforeWrite.assert_current();
      await beforeWrite();
      if (!isPeerScopedEnd(error)) throw error;
    }
  }
}
