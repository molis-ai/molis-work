import type { ScheduleJobRecord, ScheduleRegisterInput, ScheduleWakeupControl } from "@molis-ai/molis-work-contracts/services/scheduler";
import type { PluginAgentRunResult } from "@molis-ai/molis-work-contracts/platform/plugin";

import { isScheduleJobNotFound, nextDailyLocalDue, SCHEDULE_PLUGIN_ID, scheduleErrors } from "./shared.js";
import { SCHEDULE_TASK_WAKEUP_CAPABILITY, type ScheduleRoundReport } from "./action-schema.js";
import {
  appendScheduleConversationTurn,
  bindScheduleConversationJob,
  getScheduleConversationTask,
  listScheduleConversationTasks,
  setScheduleConversationTaskEnabled,
  type ScheduleConversationTaskRecord,
  type ScheduleConversationTurnRecord,
  type ScheduleTaskDatabase,
} from "./tasks.js";

export interface ScheduledTaskRunner {
  run(input: {
    task_id: string;
    title: string;
    instructions: string;
    history: readonly { kind: string; text: string }[];
    /** The object the task is about, named in the round's words. */
    subject?: { kind: string; id: string } | null;
  }, control?: ScheduleWakeupControl): Promise<({ text: string } & ScheduleRoundReport) | Exclude<PluginAgentRunResult, { phase: "completed" }>>;
}

export interface ScheduleJobPort {
  list(): readonly ScheduleJobRecord[];
  get(jobId: string): ScheduleJobRecord | null;
  isExecuting?(jobId: string): boolean;
  setEnabled(jobId: string, enabled: boolean): ScheduleJobRecord;
  cancel(jobId: string): { cancelled: boolean };
  register(input: ScheduleRegisterInput, options?: { preserveRunning?: boolean }): ScheduleJobRecord;
}

export function isScheduleConversationJob(job: Pick<ScheduleJobRecord, "plugin_id" | "capability_id">): boolean {
  return job.plugin_id === SCHEDULE_PLUGIN_ID && job.capability_id === SCHEDULE_TASK_WAKEUP_CAPABILITY;
}

export function ownedScheduleJobs(jobs: readonly ScheduleJobRecord[]): ScheduleJobRecord[] {
  return jobs.filter((job) => !isScheduleConversationJob(job));
}

export async function handleScheduleTaskWakeup(
  db: ScheduleTaskDatabase,
  objectRef: string,
  runner: ScheduledTaskRunner,
  now = () => new Date(),
  control?: ScheduleWakeupControl,
  write = async (operation: () => void) => { db.transaction(operation).immediate(); },
  onSaved?: (turn: ScheduleConversationTurnRecord) => Promise<void>,
): Promise<{ detail?: string }> {
  const task = getScheduleConversationTask(db, objectRef);
  if (!task || !task.enabled) return { detail: "task_stopped" };
  const history = task.turns.map((turn) => ({ kind: turn.kind, text: turn.text }));
  // Only a pause or a deleted task stops the round's answer from being saved (C-09). An edit made while the round ran (its
  // title, instructions, time, subject) does not: the answer was paid for and is kept, and the edit applies from the next round on
  // (113-6 ③ C3).
  const assertCurrent = () => {
    control?.beforeEffect();
    const current = getScheduleConversationTask(db, objectRef);
    if (!current || !current.enabled) throw scheduleErrors.task_invalid("Task stopped before the round could be saved", { key: "schedule.error.task-stopped" });
    return current;
  };
  const writeTurn = async (operation: () => ScheduleConversationTurnRecord | undefined) => {
    let turn: ScheduleConversationTurnRecord | undefined;
    await write(() => { turn = operation(); });
    // The transaction (including disabling a one-off job) has committed. Reporting cannot change its outcome.
    if (turn && onSaved) {
      try { await onSaved(turn); } catch { /* observation is best-effort */ }
    }
  };
  try {
    assertCurrent();
    const raw = await runner.run({
      task_id: task.task_id,
      title: task.title,
      instructions: task.instructions,
      history,
      subject: task.subject,
    }, control);
    const important = "important" in raw && raw.important;
    await writeTurn(() => {
      const current = assertCurrent();
      const turn = appendScheduleConversationTurn(db, {
        task_id: task.task_id,
        ...("phase" in raw ? { kind: raw.phase, session: raw.session, run: raw.run } : { kind: "assistant" }),
        text: "text" in raw ? raw.text : "questions" in raw ? raw.questions.map(item => item.prompt).join("\n") : "",
        important,
        ...("why" in raw ? { why: raw.why } : {}),
        mark_unread: important && current.notify_important,
      }, now);
      // A one-off task has run its one time; it stops in the same write as its answer unless it was rescheduled to a future time while the round ran.
      if (current.repeat === "none" && (current.run_at === task.run_at || Date.parse(current.run_at ?? "") <= now().getTime())) {
        setScheduleConversationTaskEnabled(db, task.task_id, false, now);
      }
      return turn;
    });
    return { detail: "phase" in raw ? raw.phase : important ? "important" : "ok" };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // A lost lease writes nothing; it is asked inside the write, so it cannot be lost between the check and the write. A pause
    // or delete writes nothing. A task that is still on keeps a system turn holding why the round did not finish; the page puts the
    // sentence around it in the reader's language (plugins-10).
    await writeTurn(() => {
      try { control?.beforeEffect(); } catch { return; }
      const latest = getScheduleConversationTask(db, objectRef);
      if (!latest?.enabled) return;
      return appendScheduleConversationTurn(db, {
        task_id: task.task_id,
        kind: "system",
        text: message,
        error: message,
      }, now);
    });
    throw error;
  }
}

/** Sets each task that is on for its next time, or stops it; says whether any task changed (its page then shows it again). */
export function rescheduleEnabledConversationTasks(
  db: ScheduleTaskDatabase,
  schedule: ScheduleJobPort,
  now = () => new Date(),
): boolean {
  let changed = false;
  const nowMs = now().getTime();
  for (const task of listScheduleConversationTasks(db)) {
    if (!task.enabled) continue;
    const job = task.job_id ? schedule.get(task.job_id) : null;
    if (job && (job.enabled || schedule.isExecuting?.(job.job_id))) continue;
    // A one-off task whose job is gone after its time has run (or was missed — missed runs are not caught up, §5.3): stop it.
    if (task.repeat === "none" && Date.parse(task.run_at ?? "") <= nowMs) {
      setScheduleConversationTaskEnabled(db, task.task_id, false, now);
      changed = true;
      continue;
    }
    changed = true;
    const registered = registerConversationJob(schedule, task, now());
    if (job?.job_id !== registered.job_id) bindScheduleConversationJob(db, task.task_id, registered.job_id, now);
  }
  return changed;
}

export function registerConversationJob(
  schedule: ScheduleJobPort,
  task: Pick<ScheduleConversationTaskRecord, "task_id" | "title" | "hour" | "minute" | "repeat" | "run_at">,
  from: Date,
  options?: { preserveRunning?: boolean },
): ScheduleJobRecord {
  const due = task.repeat === "none" && task.run_at ? new Date(task.run_at) : nextDailyLocalDue(task.hour, task.minute, from);
  return schedule.register({
    plugin_id: SCHEDULE_PLUGIN_ID,
    capability_id: SCHEDULE_TASK_WAKEUP_CAPABILITY,
    object_ref: task.task_id,
    title: task.title,
    due_at: due.toISOString(),
    recurrence: { kind: "once" },
  }, options);
}

export function composeScheduledTaskPrompt(input: {
  title: string;
  instructions: string;
  history: readonly { kind: string; text: string }[];
  /** The object the task is about, named in the round's words; the round reads it like any other project data. */
  subject?: { kind: string; id: string } | null;
}): string {
  const history = input.history.length === 0
    ? "（还没有历史回合）"
    : input.history.map((turn) => `${turn.kind}: ${turn.text}`).join("\n\n");
  return [
    `任务标题：${input.title}`,
    "任务说明：",
    input.instructions,
    ...(input.subject ? [`任务关心的对象：${input.subject.kind} ${input.subject.id}`] : []),
    "历史对话：",
    history,
  ].join("\n");
}

export function pauseOrResumeConversationTask(
  db: ScheduleTaskDatabase,
  schedule: ScheduleJobPort,
  taskId: string,
  enabled: boolean,
  now = () => new Date(),
): ScheduleConversationTaskRecord {
  const task = setScheduleConversationTaskEnabled(db, taskId, enabled, now);
  if (!enabled) {
    if (task.job_id) {
      try {
        schedule.setEnabled(task.job_id, false);
      } catch (error) {
        if (!isScheduleJobNotFound(error)) throw error;
      }
    }
    return getScheduleConversationTask(db, task.task_id) ?? task;
  }
  const registered = registerConversationJob(schedule, task, now());
  return bindScheduleConversationJob(db, task.task_id, registered.job_id, now);
}
