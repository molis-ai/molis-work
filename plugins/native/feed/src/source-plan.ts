import { runIsMissed } from "@molis-ai/molis-work-contracts/platform/actions";
import { sourceDeletedAt, type SourceRecord, type SourceSchedule } from "./contract/sources.js";

type IntervalSchedule = Extract<SourceSchedule, { mode: "interval" }> & { readonly next_pull_at: string };
/** How a source is pulled on its own, or null when it is not: by hand only, off, paused, deleted, or without its account. */
export function pullSchedule(source: Pick<SourceRecord, "config" | "enabled" | "status" | "schedule">): IntervalSchedule | null {
  const { schedule } = source;
  if (sourceDeletedAt(source) || !source.enabled || source.status === "paused" || source.status === "disconnected") return null;
  return schedule.mode === "interval" && schedule.enabled && schedule.next_pull_at !== null && Number.isFinite(Date.parse(schedule.next_pull_at)) ? schedule as IntervalSchedule : null;
}
/** When it is pulled next. The platform passes over the times nothing was running for, so one long gone stands for the next of its interval. */
export function nextPullAt(source: Parameters<typeof pullSchedule>[0], now: number): string | null {
  const schedule = pullSchedule(source);
  if (!schedule || !runIsMissed(schedule.next_pull_at, now)) return schedule?.next_pull_at ?? null;
  const at = Date.parse(schedule.next_pull_at), step = schedule.interval_minutes * 60_000;
  return new Date(at + (Math.floor((now - at) / step) + 1) * step).toISOString();
}
