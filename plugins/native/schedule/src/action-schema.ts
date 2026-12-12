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
export const fields = { title: { type: "string", description: "任务名称" }, instructions: { type: "string", description: "Agent 到点要做的说明" },
  time: { type: "string", maxLength: 16, description: "每天运行的本地时间，HH:MM；repeat 为 daily（缺省）时必填" },
  repeat: { enum: ["daily", "none"], description: "daily 每天运行；none 只在 at 运行一次，跑完就停。新建缺省为 daily；修改时缺省沿用任务原来的（一次性任务不给 at 就保留原时间）" },
  at: { type: "string", maxLength: 64, description: `${OFFSET_TIMESTAMP_FORMAT}；按本轮时区取目标时间的偏移量；一年以内` },
  subject: { ...subject, description: "任务关心的对象（如一条风险），只写进这一轮的说明，不给读它的权限" },
  notify_important: { type: "boolean", description: "重要结果是否标记未读；缺省为 true" } } as const;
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
