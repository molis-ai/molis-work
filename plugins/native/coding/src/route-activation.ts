import { type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { createInFlightCoalescer, type InFlightCoalescer } from "@molis-ai/molis-work-plugin-sdk";
import { isCancelledOrDenied } from "./errors.js";
import { codingSubtaskFollow } from "./delegation.js";
import type { PluginKeptJob, PluginRouteRequest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentSessionMessage } from "@molis-ai/molis-work-contracts/services/agent-host";
import { delegationViewOf } from "./delegation-view.js";
import { codingActionControl, codingRouteEntry, type CodingBeforeWrite } from "./route-entry.js";
import type { CodingExecution } from "./routes.js";
import { summaryCache } from "./session-window.js";
import { writeCheckCache } from "./writers.js";
import type { CodingEnvironmentReadiness } from "./git-actions.js";
import type { WorkspaceEntry } from "./materials.js";
import { roleForIntent, startRound } from "./start-round.js";
import { codingWaits } from "./waits.js";
import { codingText } from "./words.js";
import { goalsGiven } from "./goal-context.js";
import type { CodingSavedReport } from "./report.js";

export type Capabilities = NonNullable<NonNullable<PluginStartContext["services"]>["actions"]>;

/**
 * One started Coding activation: what its routes share. The routes of each resource (routes-*.ts) take it; nothing
 * else keeps per-activation state. What runs on after a request (a round's follower) is a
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
  readonly waits: ReturnType<typeof codingWaits<CodingExecution>>;
  /** The waits the person was told of that only they can have it go on from. */
  readonly heldTold: Set<string>;
  readonly goals: ReturnType<typeof goalsGiven>;
  /** The followers of subagents a person set going again (subtask-follow.ts). */
  readonly subtasks: ReturnType<typeof codingSubtaskFollow>;
}

/** `failure` turns a route's error into its answer (routes.ts). */
export function startCodingActivation(context: PluginStartContext, execution: CodingExecution, actions: ActionHandlerBinding[],
  failure: (error: unknown) => { status: number; body: unknown }): CodingActivation {
  const projectId = context.project_id ?? "";
  const busy = new Set<string>();
  const waits = codingWaits<CodingExecution>({ context, busy, execution, of: (runtimeId, runtimeSession) => execution.sessions.list(projectId).find(record => record.runtime_id === runtimeId && record.runtime_session_id === runtimeSession),
    carries: (role, body, from, beforeWrite) => from.characters.carries(role, roleForIntent(body.intent), codingActionControl(beforeWrite)),
    startRound: (record, body, api, from, beforeWrite) => startRound(activation, record, body, api, from, beforeWrite) });
  const activation: CodingActivation = { context, execution, projectId, busy, summaries: summaryCache(), writeChecks: writeCheckCache(),
    fileIndexes: createInFlightCoalescer(), environmentChecks: createInFlightCoalescer(), reports: createInFlightCoalescer(), following: new Map(), heldTold: new Set(), goals: goalsGiven(),
    state: { coalescer: createInFlightCoalescer(), gates: { current: null, next: null }, running: null }, route: codingRouteEntry(context, execution, actions, failure), waits, subtasks: codingSubtaskFollow(context) };
  // The subagents' followers are kept while the activation starts, the one place outside a command or a job they may be kept from: a later
  // subagent route only wakes them. Idle, they ask the Agent runtime nothing.
  activation.subtasks.keep();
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
      if (!isCancelledOrDenied(error)) throw error;
    }
  }
}
