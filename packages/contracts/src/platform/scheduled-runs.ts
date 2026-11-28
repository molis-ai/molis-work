import { inputSchemaFor } from "./action-input.js";
import { ActionError } from "./action-errors.js";
import type { ActionDefinition } from "./actions.js";

/**
 * Work a Plugin or the Host runs on its own at a set time (a scheduled task, a feed pull, an assistant follow-up), as its owner
 * reports it to the menu-bar panel: what comes next, and what was missed while Molis Work was not running or the computer was
 * asleep (specs/proactive-assistant/resident-runtime-design.md §2). Each owner keeps its own record of what it missed and decides
 * the person's 「现在做」 or 「跳过」 itself; the Host finds the owners by these types and only puts their answers side by side.
 * A project Plugin declares both in project scope, and writes the same runs as `scheduled_run` overview rows, which the Home reads across
 * partitions without opening one (specs/unified-partition-plugins §6.1, V17); a Home-level owner declares them in Home scope and is asked.
 * Either way each run says its project.
 *
 * A missed run waits for the person for seven days from its `due_at` (user 2026-11-18). One nobody decided on by then is skipped on its
 * own: it leaves the list, a decision on it finds it `gone`, and its owner counts it in `expired` so the panel can say once how many were
 * skipped. Expiry is read from `due_at` and the time asked, never from when the owner last looked, so a computer that was off across the
 * seventh day finds the run expired the moment it is back; a run the person decided on is never counted.
 */
export const RUNS_OVERVIEW_INPUT_TYPE = /* @version type.molis.runs.window "molis.runs.window.v{version}" */ "molis.runs.window.v1";
export const RUNS_OVERVIEW_OUTPUT_TYPE = /* @version type.molis.runs.overview "molis.runs.overview.v{version}" */ "molis.runs.overview.v1";
export const RUN_DECISION_INPUT_TYPE = /* @version type.molis.runs.decision "molis.runs.decision.v{version}" */ "molis.runs.decision.v1";
export const RUN_DECISION_OUTPUT_TYPE = /* @version type.molis.runs.decided "molis.runs.decided.v{version}" */ "molis.runs.decided.v1";

/** A run that comes due more than this late is missed: it is recorded and not run on its own. The same number for every owner. */
export const RUN_MISSED_GRACE_MS = 10 * 60 * 1000;
/** How long a missed run waits for 「现在做」 or 「跳过」, counted from its `due_at`; at this age it is skipped on its own. */
export const RUN_MISSED_KEPT_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * `expired_after`: the last moment this owner's summary was told (null: never). An expired run is counted when the person could not
 * have been told about it by then: its seven days ran out after it, or it was written down after it. So a summary is not said twice,
 * and a run an owner writes down late (it was not running) is still said once.
 */
export interface RunsWindow { now: string; upcoming_until: string; expired_after: string | null }
/** What one run needs besides Molis Work running; the platform marks a run as waiting when one of them is not there. */
export type RunNeed = "network" | "model";
export interface ScheduledRun {
  /** Stable for this occurrence: the next time the same task comes due is another id. */
  run_id: string;
  /** What runs, in the person's words. */
  title: string;
  due_at: string;
  /** The project it belongs to, or null for the personal space. */
  project_id: string | null;
  /** Where the person opens it: the owner's surface and item. */
  open: { surface: string; id: string } | null;
  needs: RunNeed[];
}
export interface MissedRun extends ScheduledRun { missed_at: string }
/** `expired`: how many missed runs nobody decided on are expired by `now` and not yet told (`RunsWindow.expired_after`). */
export interface RunsOverview { source: { surface: string; title: string }; upcoming: ScheduledRun[]; missed: MissedRun[]; expired: number }
export type RunDecisionChoice = "run_now" | "skip";
export interface RunDecision { run_id: string; decision: RunDecisionChoice }
/** `started`: the owner took it and runs it the way it runs at its time (it does not wait for the end); `gone`: no longer there. */
export interface RunDecided { state: "started" | "skipped" | "gone" }

export const RUNS_UPCOMING_LIMIT = 20;
export const RUNS_MISSED_LIMIT = 50;

const id = { type: "string", minLength: 1 } as const;
const token = { ...id, pattern: "^[a-zA-Z0-9_-]+$" };
const instant = { ...id, format: "date-time" } as const;
const runId = { ...id, maxLength: 300 } as const;
export const RUNS_WINDOW_SCHEMA = { type: "object", properties: { now: instant, upcoming_until: instant, expired_after: { anyOf: [{ type: "null" }, instant] } },
  required: ["now", "upcoming_until", "expired_after"], additionalProperties: false } as const;
const RUN_PROPERTIES = { run_id: runId, title: { ...id, maxLength: 300 }, due_at: instant, project_id: { type: ["string", "null"], maxLength: 120 },
  open: { anyOf: [{ type: "null" }, { type: "object", properties: { surface: token, id }, required: ["surface", "id"], additionalProperties: false }] },
  needs: { type: "array", maxItems: 2, uniqueItems: true, items: { enum: ["network", "model"] } } } as const;
const RUN_REQUIRED = ["run_id", "title", "due_at", "project_id", "open", "needs"];
export const SCHEDULED_RUN_SCHEMA = { type: "object", properties: RUN_PROPERTIES, required: RUN_REQUIRED, additionalProperties: false } as const;
export const MISSED_RUN_SCHEMA = { type: "object", properties: { ...RUN_PROPERTIES, missed_at: instant }, required: [...RUN_REQUIRED, "missed_at"], additionalProperties: false } as const;
export const RUNS_OVERVIEW_SCHEMA = { type: "object", properties: {
  source: { type: "object", properties: { surface: token, title: id }, required: ["surface", "title"], additionalProperties: false },
  upcoming: { type: "array", maxItems: RUNS_UPCOMING_LIMIT, items: SCHEDULED_RUN_SCHEMA },
  missed: { type: "array", maxItems: RUNS_MISSED_LIMIT, items: MISSED_RUN_SCHEMA }, expired: { type: "integer", minimum: 0 } },
  required: ["source", "upcoming", "missed", "expired"], additionalProperties: false } as const;
export const RUN_DECISION_SCHEMA = { type: "object", properties: { run_id: runId, decision: { enum: ["run_now", "skip"] } }, required: ["run_id", "decision"], additionalProperties: false } as const;
export const RUN_DECIDED_SCHEMA = { type: "object", properties: { state: { enum: ["started", "skipped", "gone"] } }, required: ["state"], additionalProperties: false } as const;

/** Where an owner lives: a project Plugin's own instance (`project`), or the Home (`home`: a Home-level Plugin or the Host). */
export type RunsOwnerScope = "project" | "home";

export function defineRunsOverviewAction(capabilityId: string, version: number, title: string, permissions: string[], scope: RunsOwnerScope): ActionDefinition<RunsWindow, RunsOverview> {
  return { capability_id: capabilityId, version, operation: "query", action: { title, description: "列出接下来要自动运行的事和还没处理的错过的事；只读。", kind: "query", scope, scheduling: "concurrent",
    audiences: ["user"], permissions, subject_kinds: [],
    input_type: RUNS_OVERVIEW_INPUT_TYPE, output_type: RUNS_OVERVIEW_OUTPUT_TYPE, input_schema: inputSchemaFor<RunsWindow>()(RUNS_WINDOW_SCHEMA), output_schema: RUNS_OVERVIEW_SCHEMA } };
}

export function defineRunDecisionAction(capabilityId: string, version: number, title: string, permissions: string[], scope: RunsOwnerScope): ActionDefinition<RunDecision, RunDecided> {
  return { capability_id: capabilityId, version, operation: "command", action: { title, description: "对一件错过的事：现在做一次，或跳过。", kind: "operation", scope, effect: "write",
    audiences: ["user"], permissions, subject_kinds: [],
    input_type: RUN_DECISION_INPUT_TYPE, output_type: RUN_DECISION_OUTPUT_TYPE, input_schema: inputSchemaFor<RunDecision>()(RUN_DECISION_SCHEMA), output_schema: RUN_DECIDED_SCHEMA } };
}

/** Owners list runs with `now <= due_at < upcoming_until`; the window itself is checked here. */
export function assertRunsWindow(window: RunsWindow): void {
  const [now, until] = [window.now, window.upcoming_until].map(Date.parse);
  const after = window.expired_after === null ? null : Date.parse(window.expired_after);
  if (!Number.isFinite(now) || !Number.isFinite(until) || now! > until! || (after !== null && !Number.isFinite(after))) throw new ActionError("actions.input_invalid", "运行时间窗口无效");
}
export function withinRunsWindow(value: string, window: RunsWindow): boolean {
  const instant = Date.parse(value); return instant >= Date.parse(window.now) && instant < Date.parse(window.upcoming_until);
}
/** Whether a run that was due at `dueAt` and comes up at `now` is missed (more than the grace late). */
export function runIsMissed(dueAt: string | number, now: number): boolean {
  const due = typeof dueAt === "number" ? dueAt : Date.parse(dueAt);
  return Number.isFinite(due) && now - due > RUN_MISSED_GRACE_MS;
}
/** Whether a missed run that was due at `dueAt` has had its seven days run out at `now` (exactly seven days counts). */
export function runHasExpired(dueAt: string | number, now: number): boolean {
  const due = typeof dueAt === "number" ? dueAt : Date.parse(dueAt);
  return Number.isFinite(due) && now - due >= RUN_MISSED_KEPT_MS;
}
/**
 * The bounds an owner keeps in its own query, all ISO instants (owners that keep `due_at` and `missed_at` as ISO text compare them as
 * text): a run is still listed when `due_at > listed_after`; it is counted in `expired` when `due_at <= listed_after` and either
 * `told_at` is null, `due_at > counted_after`, or `missed_at > told_at` (`runExpiredUntold`).
 */
export interface RunsExpiryBounds { listed_after: string; counted_after: string | null; told_at: string | null }
export function runsExpiryBounds(window: RunsWindow): RunsExpiryBounds {
  const now = Date.parse(window.now), told = window.expired_after === null ? null : Date.parse(window.expired_after);
  return { listed_after: new Date(now - RUN_MISSED_KEPT_MS).toISOString(),
    counted_after: told === null ? null : new Date(told - RUN_MISSED_KEPT_MS).toISOString(), told_at: told === null ? null : new Date(told).toISOString() };
}
/** The same rule for an owner that keeps its missed runs in memory: expired by now, and not yet told. */
export function runExpiredUntold(run: { due_at: string; missed_at: string }, bounds: RunsExpiryBounds): boolean {
  const due = Date.parse(run.due_at), told = bounds.told_at === null ? null : Date.parse(bounds.told_at);
  return due <= Date.parse(bounds.listed_after) && (told === null || due > told - RUN_MISSED_KEPT_MS || Date.parse(run.missed_at) > told);
}
