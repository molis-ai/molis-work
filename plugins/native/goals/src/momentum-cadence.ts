import type { GoalMomentumGoalInput, GoalMomentumCadence, GoalMomentumCadenceBucket } from "./momentum-model.js";
import { addLocalDays, localDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isAppliedGoalCompletion } from "./decision-view.js";

const PROGRESS_EVENT_PREFIXES = ["goal.work_event.", "goal.event_state.", "goal.event_config.", "contract_", "relation."];
const WORK_EVENT_PREFIX = "goal.work_event.";
export function time(value: string | null | undefined): number | null {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

/** Start of the person's local day `days - 1` days before `now`, so the window ends with their today. */
export function windowStart(now: Date, days: 7 | 30): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1).getTime();
}

function isProgressEvent(type: string): boolean {
  return PROGRESS_EVENT_PREFIXES.some((prefix) => type.startsWith(prefix));
}

export function goalActivityTimes(goal: GoalMomentumGoalInput): number[] {
  return [
    ...goal.events.filter((event) => isProgressEvent(event.type)).map((event) => time(event.at)),
  ].filter((value): value is number => value !== null);
}

/** Work on a Goal starts with its first recorded work event. */
function firstWorkStart(goal: GoalMomentumGoalInput): number | null {
  const starts = goal.events
    .filter((event) => event.type.startsWith(WORK_EVENT_PREFIX))
    .map((event) => time(event.at))
    .filter((value): value is number => value !== null)
    .sort((left, right) => left - right);
  return starts[0] ?? null;
}

/** A Goal is satisfied when an explicit closure first applied completion. */
export function firstSatisfiedAt(goal: GoalMomentumGoalInput): number | null {
  const events = goal.events
    .filter(isAppliedGoalCompletion)
    .map((event) => time(event.at))
    .filter((value): value is number => value !== null)
    .sort((left, right) => left - right);
  return events[0] ?? null;
}

export function cadenceFor(
  goals: readonly GoalMomentumGoalInput[],
  now: Date,
  days: 7 | 30,
): GoalMomentumCadence {
  const start = windowStart(now, days);
  const end = now.getTime();
  const firstDate = localDate(new Date(start));
  const bucketMap = new Map<string, GoalMomentumCadenceBucket>();
  for (let index = 0; index < days; index += 1) {
    const date = addLocalDays(firstDate, index);
    bucketMap.set(date, { date, started: 0, completed: 0 });
  }
  const within = (value: number | null): value is number => value !== null && value >= start && value <= end;
  let started = 0;
  let completed = 0;
  let stalled = 0;
  let historyIncomplete = 0;
  for (const goal of goals) {
    const startedAt = firstWorkStart(goal);
    if (within(startedAt)) {
      started += 1;
      const bucket = bucketMap.get(localDate(new Date(startedAt)));
      if (bucket) bucket.started += 1;
    }
    const satisfiedAt = firstSatisfiedAt(goal);
    if (within(satisfiedAt)) {
      completed += 1;
      const bucket = bucketMap.get(localDate(new Date(satisfiedAt)));
      if (bucket) bucket.completed += 1;
    }
    if (goal.completed) continue;
    const activity = goalActivityTimes(goal);
    const createdAt = time(goal.created_at);
    const historySufficient = activity.length > 0 || firstSatisfiedAt(goal) !== null;
    if (!historySufficient) historyIncomplete += 1;
    if (
      historySufficient &&
      createdAt !== null &&
      createdAt < start &&
      activity.every((activityAt) => activityAt < start)
    ) stalled += 1;
  }
  return {
    days,
    started,
    completed,
    stalled,
    history_incomplete: historyIncomplete,
    buckets: [...bucketMap.values()],
  };
}
