import { inputSchemaFor } from "./action-input.js";
import { ActionError } from "./action-errors.js";
import type { ActionDefinition } from "./actions.js";
import type { PartitionId } from "./partition-scope.js";

/**
 * Work a Plugin or the Host runs on its own at a set time (a scheduled task, a feed pull, an assistant follow-up), as its owner
 * reports it to the menu-bar panel: what comes next, and what was missed while Molis Work was not running or the computer was
 * asleep (specs/proactive-assistant/resident-runtime-design.md §2). Each owner keeps its own record of what it missed and decides
 * the person's 「现在做」 or 「跳过」 itself; the Host finds the owners by these types and only puts their answers side by side.
 * A project Plugin declares both in project scope, and writes the same runs as `scheduled_run` overview rows, which the Home reads across
 * partitions without opening one (specs/unified-partition-plugins §6.1, V17); a Home-level owner declares them in Home scope and is asked.
 * Either way each run says its project.
 *
 * Missed scheduled runs are never caught up after sleep/shutdown (User 12-06 §5.3).
 */
export const RUNS_OVERVIEW_INPUT_TYPE = "molis.runs.window.v1";
export const RUNS_OVERVIEW_OUTPUT_TYPE = "molis.runs.overview.v1";
export const RUN_DECISION_INPUT_TYPE = "molis.runs.decision.v1";
export const RUN_DECISION_OUTPUT_TYPE = "molis.runs.decided.v1";

/** A run that comes due more than this late is missed: it is recorded and not run on its own. The same number for every owner. */
export const RUN_MISSED_GRACE_MS = 10 * 60 * 1000;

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
  /** The partition it belongs to: a project id, or `PERSONAL_SPACE_PROJECT_ID` for the personal space. */
  project_id: PartitionId;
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


const id = { type: "string", minLength: 1 } as const;
const token = { ...id, pattern: "^[a-zA-Z0-9_-]+$" };
const instant = { ...id, format: "date-time" } as const;
const runId = id;
export const RUNS_WINDOW_SCHEMA = { type: "object", properties: { now: instant, upcoming_until: instant, expired_after: { anyOf: [{ type: "null" }, instant] } },
  required: ["now", "upcoming_until", "expired_after"] } as const;
const RUN_PROPERTIES = { run_id: runId, title: id, due_at: instant, project_id: id,
  open: { anyOf: [{ type: "null" }, { type: "object", properties: { surface: token, id }, required: ["surface", "id"] }] },
  needs: { type: "array", maxItems: 2, uniqueItems: true, items: { enum: ["network", "model"] } } } as const;
const RUN_REQUIRED = ["run_id", "title", "due_at", "project_id", "open", "needs"];
export const SCHEDULED_RUN_SCHEMA = { type: "object", properties: RUN_PROPERTIES, required: RUN_REQUIRED } as const;
export const MISSED_RUN_SCHEMA = { type: "object", properties: { ...RUN_PROPERTIES, missed_at: instant }, required: [...RUN_REQUIRED, "missed_at"] } as const;
export const RUNS_OVERVIEW_SCHEMA = { type: "object", properties: {
  source: { type: "object", properties: { surface: token, title: id }, required: ["surface", "title"] },
  upcoming: { type: "array", items: SCHEDULED_RUN_SCHEMA },
  missed: { type: "array", items: MISSED_RUN_SCHEMA }, expired: { type: "integer", minimum: 0 } },
  required: ["source", "upcoming", "missed", "expired"] } as const;
export const RUN_DECISION_SCHEMA = { type: "object", properties: { run_id: runId, decision: { enum: ["run_now", "skip"] } }, required: ["run_id", "decision"] } as const;
export const RUN_DECIDED_SCHEMA = { type: "object", properties: { state: { enum: ["started", "skipped", "gone"] } }, required: ["state"] } as const;

/** Where an owner lives: a project Plugin's own instance (`project`), or the Home (`home`: a Home-level Plugin or the Host). */
export type RunsOwnerScope = "project" | "home";

export function defineRunsOverviewAction(capabilityId: string, title: string, permissions: string[], scope: RunsOwnerScope): ActionDefinition<RunsWindow, RunsOverview> {
  return { capability_id: capabilityId, operation: "query", action: { title, description: "List upcoming automatic runs and missed runs that still need a decision. Read only.", kind: "query", effect: "read", scope, scheduling: "concurrent",
    audiences: ["user"], permissions, subject_kinds: [],
    input_type: RUNS_OVERVIEW_INPUT_TYPE, output_type: RUNS_OVERVIEW_OUTPUT_TYPE, input_schema: inputSchemaFor<RunsWindow>()(RUNS_WINDOW_SCHEMA), output_schema: RUNS_OVERVIEW_SCHEMA } };
}

export function defineRunDecisionAction(capabilityId: string, title: string, permissions: string[], scope: RunsOwnerScope): ActionDefinition<RunDecision, RunDecided> {
  return { capability_id: capabilityId, operation: "command", action: { title, description: "Run a missed item once now or skip it.", kind: "operation", scope, effect: "local_write",
    audiences: ["user"], permissions, subject_kinds: [],
    input_type: RUN_DECISION_INPUT_TYPE, output_type: RUN_DECISION_OUTPUT_TYPE, input_schema: inputSchemaFor<RunDecision>()(RUN_DECISION_SCHEMA), output_schema: RUN_DECIDED_SCHEMA } };
}

/** Owners list runs with `now <= due_at < upcoming_until`; the window itself is checked here. */
export function assertRunsWindow(window: RunsWindow): void {
  const [now, until] = [window.now, window.upcoming_until].map(Date.parse);
  const after = window.expired_after === null ? null : Date.parse(window.expired_after);
  if (!Number.isFinite(now) || !Number.isFinite(until) || now! > until! || (after !== null && !Number.isFinite(after))) throw new ActionError("actions.input_invalid", "Invalid scheduled run time window", { text_key: "common.error.invalid" });
}
export function withinRunsWindow(value: string, window: RunsWindow): boolean {
  const instant = Date.parse(value); return instant >= Date.parse(window.now) && instant < Date.parse(window.upcoming_until);
}
/** Whether a run that was due at `dueAt` and comes up at `now` is missed (more than the grace late). */
export function runIsMissed(dueAt: string | number, now: number): boolean {
  const due = typeof dueAt === "number" ? dueAt : Date.parse(dueAt);
  return Number.isFinite(due) && now - due > RUN_MISSED_GRACE_MS;
}
