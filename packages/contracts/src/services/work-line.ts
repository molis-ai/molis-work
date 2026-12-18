import { STATE_RING_FAMILIES } from "../platform/ui-state-rings.js";
import type { BackgroundTaskRow, BackgroundTasksReadResult, WorkLineEvent } from "./mainline.js";

// Shared by the service and partial refreshes in the browser without loading the service's action schemas.
export const WORK_LINE_UNDER_WAY_STATES = STATE_RING_FAMILIES.filter(family => ["running", "waiting", "syncing", "retrying"].includes(family.key)).flatMap(family => [...family.states]);

/** Task rows indexed by the exact object they serve, including tasks reported by a different provider. */
export function workLineTasksBySubject(table: BackgroundTasksReadResult): Map<string, BackgroundTaskRow[]> {
  const bySubject = new Map<string, BackgroundTaskRow[]>();
  for (const task of table.tasks) for (const served of task.serves) {
    const key = JSON.stringify([served.kind, served.id]);
    const rows = bySubject.get(key) ?? [];
    rows.push(task);
    bySubject.set(key, rows);
  }
  return bySubject;
}

/** Project one event against its subject's tasks in the current table. */
export function placedWorkLineEvent(event: WorkLineEvent, bySubject: ReadonlyMap<string, BackgroundTaskRow[]>, underway: readonly string[]): WorkLineEvent {
  if (event.suggestion) return event;
  const tasks = bySubject.get(JSON.stringify([event.subject.kind, event.subject.id])) ?? [];
  const waiting = tasks.filter(task => task.waiting).length;
  const running = tasks.filter(task => !task.waiting && underway.includes(task.state)).length;
  const wing = { occurred: "done", active: "now", today: "next" } as const;
  const { line_state: _prior, ...source } = event;
  const state = waiting ? "answer" : running ? "running" : event.state;
  return { ...source, wing: waiting || running ? "now" : wing[event.placement], ...(state ? { line_state: state } : {}),
    waiting: event.needs_attention || waiting > 0, tasks: { running, waiting, refs: tasks.map(task => task.subject) } };
}

/** Keep a partial line in the same order as a complete read. */
export function rankWorkLineEvents(events: WorkLineEvent[]): WorkLineEvent[] {
  const compareCodeUnits = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
  const ahead = (event: WorkLineEvent) => event.scheduled_at ?? event.occurred_at;
  const order: Record<WorkLineEvent["wing"], (a: WorkLineEvent, b: WorkLineEvent) => number> = {
    done: (a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at),
    now: (a, b) => Number(b.waiting) - Number(a.waiting) || Date.parse(b.occurred_at) - Date.parse(a.occurred_at),
    next: (a, b) => Date.parse(ahead(a)) - Date.parse(ahead(b)),
  };
  for (const wing of ["done", "now", "next"] as const) {
    events.filter(event => event.wing === wing).sort((a, b) => Number(!!b.suggestion) - Number(!!a.suggestion) || order[wing](a, b) || compareCodeUnits(a.id, b.id)).forEach((event, rank) => { event.rank = rank; });
  }
  const WINGS = ["done", "now", "next"];
  return events.sort((a, b) => WINGS.indexOf(a.wing) - WINGS.indexOf(b.wing) || a.rank - b.rank);
}
