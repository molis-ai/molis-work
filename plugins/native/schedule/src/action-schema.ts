import { objectSchema as object, OFFSET_TIMESTAMP_FORMAT, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";

export const text = { type: "string" } as const;
export const id = { type: "string", minLength: 1 } as const;

/** A page request as a read takes it. The stage passes its request parameters as text, so `page_size` may be a decimal string. */
export const pageFields = {
  cursor: { type: ["string", "null"] },
  page_size: { anyOf: [{ type: "integer", minimum: 1 }, { type: "string", pattern: "^[1-9][0-9]*$" }] },
} as const;
export const pageInput = object(pageFields, []);
export type SchedulePageRequest = InferActionInput<typeof pageInput>;

export const subject = object({ kind: { type: "string", minLength: 1, maxLength: 100 }, id: { type: "string", minLength: 1, maxLength: 400 } });
export const fields = { title: { type: "string", description: "Task title" }, instructions: { type: "string", description: "The person’s instructions for the agent to follow when the task runs." },
  time: { type: "string", maxLength: 16, description: "Local clock time in HH:MM. Required for daily tasks." },
  repeat: { enum: ["daily", "none"], description: "daily runs every day. none runs once at the specified timestamp and stops. Defaults to daily on creation. Omit it on update to keep the current recurrence. Omit at on an existing one-time task to keep its time." },
  at: { type: "string", maxLength: 64, description: `Use ${OFFSET_TIMESTAMP_FORMAT} with the offset for the target moment in the current time zone. Choose a future time within one year.` },
  subject: { ...subject, description: "An object to reference in the task, such as a risk. The reference does not grant read access." },
  notify_important: { type: "boolean", description: "Mark important results as unread. Defaults to true." } } as const;
export const taskInput = object(fields, ["title", "instructions"]);
export type ScheduleTaskInput = InferActionInput<typeof taskInput>;

export const reportSchema = { type: "object", properties: { important: { type: "boolean" }, why: { type: "string" } },
  required: ["important"], additionalProperties: false } as const;
export type ScheduleRoundReport = InferActionInput<typeof reportSchema>;

export const reminderInput = object({ at: { type: "string", format: "date-time" }, text: { type: "string", minLength: 1 }, repeat: { enum: ["none", "daily", "weekly"] } }, ["at", "text"]);
export type ReminderInput = InferActionInput<typeof reminderInput>;
export const cancelReminderInput = object({ reminderId: { type: "string", minLength: 1, maxLength: 100 } });
export type CancelReminderInput = InferActionInput<typeof cancelReminderInput>;
/** A new time for a skipped one-time reminder: an instant with its time zone, not past, within a year. */
export const rescheduleReminderInput = object({ job_id: id, at: { type: "string", maxLength: 64 } });
export type RescheduleScheduleReminderInput = InferActionInput<typeof rescheduleReminderInput>;
export const deleteReminderInput = object({ job_id: id });
export type DeleteReminderInput = InferActionInput<typeof deleteReminderInput>;

export const operationInput = object({ operation: { type: "string", minLength: 1, maxLength: 120 }, at: { type: "string", format: "date-time" },
  repeat: { type: "string", enum: ["none", "daily", "weekly"] }, input: { type: "object" }, inbox: { type: "boolean" } }, ["operation", "at"]);
export type ScheduledOperationInput = InferActionInput<typeof operationInput>;
export const cancelOperationInput = object({ scheduleId: { type: "string", minLength: 1, maxLength: 100 } });
export type CancelOperationInput = InferActionInput<typeof cancelOperationInput>;
export const recoverOperationInput = object({ operation_id: id, decision: { enum: ["retry", "skip"] },
  /** For retry and skip: the due time of the unknown run the person reviewed, when the caller saw one. It names what the decision is about, not a
   * version; left out, the decision is about the run waiting for review now. */
  occurrence_due_at: text }, ["operation_id", "decision"]);
export type RecoverScheduledOperationInput = InferActionInput<typeof recoverOperationInput>;
