import { scheduleErrors } from "./error.js";
import type { ScheduleActionPorts } from "./actions.js";
import type { ScheduleReminderManagement } from "./reminder-management.js";
import type { ScheduledOperationManagement } from "./operation-management.js";
import { setScheduledOperationEnabled } from "./operations.js";
import {
  bindScheduleConversationJob,
  deleteScheduleConversationTask,
  createScheduleConversationTask,
  getScheduleConversationTask,
  listScheduleConversationTasks,
  openScheduleConversationTask,
  pageScheduleConversationTasks,
  toScheduleConversationTaskView,
  updateScheduleConversationTask,
  type ScheduleConversationTaskRecord,
  type ScheduleConversationTaskView,
  type ScheduleTaskDatabase,
} from "./tasks.js";
import {
  isScheduleConversationJob,
  ownedScheduleJobs,
  pauseOrResumeConversationTask,
  registerConversationJob,
  type ScheduleJobPort,
} from "./wakeup.js";

/** The task owner: the project database holds the tasks, the scheduler service their wakeups. */
export function createScheduleActionPorts(options: {
  db: ScheduleTaskDatabase;
  schedule: ScheduleJobPort;
  reminders?: ScheduleReminderManagement;
  operations?: ScheduledOperationManagement;
  readiness?: ScheduleActionPorts["readiness"];
  now?: () => Date;
}): ScheduleActionPorts {
  const now = options.now ?? (() => new Date());
  const viewOf = (task: ScheduleConversationTaskRecord): ScheduleConversationTaskView => {
    const job = task.job_id ? options.schedule.get(task.job_id) : null;
    return toScheduleConversationTaskView(task, job?.next_due_at ?? null);
  };
  const asView = (taskId: string): ScheduleConversationTaskView => {
    const task = getScheduleConversationTask(options.db, taskId);
    if (!task) throw scheduleErrors.task_not_found("Scheduled task not found", { key: "schedule.error.task-missing" });
    return viewOf(task);
  };
  return {
    listJobs: () => ownedScheduleJobs(options.schedule.list()).map(job => options.reminders?.view(job) ?? job),
    setEnabled: (jobId, enabled) => {
      const job = options.schedule.get(jobId);
      if (job && isScheduleConversationJob(job)) {
        throw scheduleErrors.task_invalid("A conversation task cannot be toggled as a job", { key: "schedule.error.conversation-task-switch" });
      }
      if (job && enabled) options.reminders?.assertCanEnable(job);
      const operation = setScheduledOperationEnabled(options.db, options.schedule, jobId, enabled);
      if (operation) return operation;
      return options.schedule.setEnabled(jobId, enabled);
    },
    rescheduleReminder: input => {
      if (!options.reminders) throw scheduleErrors.task_invalid("Reminder rescheduling is unavailable", { key: "common.error.invalid" });
      return options.reminders.reschedule(input);
    },
    deleteReminder: input => {
      if (!options.reminders) throw scheduleErrors.task_invalid("Reminder deletion is unavailable", { key: "common.error.invalid" });
      return options.reminders.remove(input);
    },
    listOperations: () => options.operations?.list() ?? [],
    recoverOperation: input => {
      if (!options.operations) throw scheduleErrors.task_invalid("Scheduled operation recovery is unavailable", { key: "common.error.invalid" });
      return options.operations.recover(input);
    },
    listTasks: subject => listScheduleConversationTasks(options.db, subject).map(viewOf),
    pageTasks: (after, limit) => pageScheduleConversationTasks(options.db, after, limit).map(viewOf),
    getTask: taskId => {
      const task = getScheduleConversationTask(options.db, taskId);
      return task ? viewOf(task) : null;
    },
    ...(options.readiness ? { readiness: options.readiness } : {}),
    createTask(input) {
      const created = createScheduleConversationTask(options.db, input, now);
      const job = registerConversationJob(options.schedule, created, now());
      bindScheduleConversationJob(options.db, created.task_id, job.job_id, now);
      return asView(created.task_id);
    },
    updateTask(taskId, input) {
      options.db.transaction(() => {
        const task = updateScheduleConversationTask(options.db, taskId, input, now);
        if (task.enabled) {
          const job = registerConversationJob(options.schedule, task, now(), { preserveRunning: true });
          bindScheduleConversationJob(options.db, task.task_id, job.job_id, now);
        }
      }).immediate();
      return asView(taskId);
    },
    deleteTask(taskId) {
      options.db.transaction(() => {
        const task = getScheduleConversationTask(options.db, taskId);
        if (!task) throw scheduleErrors.task_not_found("Scheduled task not found", { key: "schedule.error.task-missing" });
        deleteScheduleConversationTask(options.db, taskId);
        if (task.job_id && options.schedule.get(task.job_id)) options.schedule.cancel(task.job_id);
      }).immediate();
    },
    setTaskEnabled: (taskId, enabled) => {
      pauseOrResumeConversationTask(options.db, options.schedule, taskId, enabled, now);
      return asView(taskId);
    },
    openTask: (taskId) => {
      openScheduleConversationTask(options.db, taskId, now);
      return asView(taskId);
    },
  };
}
