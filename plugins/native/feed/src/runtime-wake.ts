import { createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionDefinition, InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDueClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ScheduleWakeupInput, ScheduleWakeupReply } from "@molis-ai/molis-work-contracts/services/scheduler";
import type { FeedApplication } from "./application.js";
import { sourceDeletedAt } from "./contract/sources.js";

const text = { type: "string", minLength: 1 } as const;
const wakeInput = { type: "object", properties: { job_id: text, plugin_id: text, capability_id: text, object_ref: text, due_at: text },
  required: ["job_id", "plugin_id", "capability_id", "object_ref", "due_at"] } as const;
/** Key of Feed's single due-registry entry in each partition (`services.due`, 113-4). */
export const FEED_WAKE_OBJECT = "sources";

/**
 * What Feed's `onDue` invokes as the plugin audience (`feed.sources.wake@1`): it does what a tick does, under Feed's own
 * declared pull permissions and recorded in the Host call log. Another plugin or the person calling it is refused.
 */
export function feedWakeAction(tick: ActionDefinition) {
  return createActionDefinition<InferActionInput<typeof wakeInput>, ScheduleWakeupReply>("feed.sources.wake", "local_write", {
    title: "拉取到期来源", description: "平台的定时器叫醒 Feed：拉取已到期的来源，并更新各来源的下次拉取时间",
    audiences: ["plugin"], scheduling: "concurrent", invalidates: [], permissions: tick.action.permissions,
    ...(tick.action.explicit_plugin_permissions ? { explicit_plugin_permissions: tick.action.explicit_plugin_permissions } : {}),
    subject_kinds: [],
    execution: { timeout_ms: 660_000 },
    input_schema: wakeInput,
    output_schema: { type: "object", properties: { status: { enum: ["ok", "failed", "plugin_unavailable"] }, detail: { type: "string" } } },
  });
}

/**
 * Earliest scheduled auto-pull instant across the project's active Feed sources, normalized to UTC ISO-8601,
 * or `null` when no source currently needs automatic pulling. Matches `FeedSourceService.dueSources` eligibility.
 */
export function earliestFeedWakeAt(feed: Pick<FeedApplication, "sources">, projectId: string): string | null {
  let earliestMs = Number.POSITIVE_INFINITY;
  for (const source of feed.sources.list(projectId)) {
    if (sourceDeletedAt(source) !== null) continue;
    if (!source.enabled || source.status === "paused" || source.status === "disconnected") continue;
    const schedule = source.schedule;
    if (schedule.mode !== "interval" || !schedule.enabled || !schedule.next_pull_at) continue;
    const parsed = Date.parse(schedule.next_pull_at);
    if (Number.isFinite(parsed) && parsed < earliestMs) earliestMs = parsed;
  }
  return Number.isFinite(earliestMs) ? new Date(earliestMs).toISOString() : null;
}

/**
 * Effective wall clock for a `feed.sources.wake` run: in production `now >= due_at` holds so real wall clock is used;
 * when a deterministic test advances the due clock to a future `due_at`, that trusted `due_at` lets the due source be pulled.
 */
export function wakeTimeForInput(input: ScheduleWakeupInput, now: () => Date = () => new Date()): Date {
  const current = now();
  const dueMs = Date.parse(input.due_at);
  return Number.isFinite(dueMs) && dueMs > current.getTime() ? new Date(dueMs) : current;
}

/**
 * Synchronizes Feed's single `services.due` entry (`"sources"`) to the exact earliest active auto-pull instant,
 * or cancels it when no source currently needs automatic pulling so the partition can idle-sleep.
 */
export function syncFeedDue(due: PluginDueClient | undefined, feed: Pick<FeedApplication, "sources">, projectId: string): void {
  if (!due) return;
  const dueAt = earliestFeedWakeAt(feed, projectId);
  if (dueAt !== null) {
    due.register({ entry_key: FEED_WAKE_OBJECT, due_at: dueAt });
  } else {
    due.cancel(FEED_WAKE_OBJECT);
  }
}
