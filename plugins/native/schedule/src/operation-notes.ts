// A leaf module: the action schemas (actions.ts) read this list while the manifest is still being built, so it imports nothing.
/**
 * What a scheduled operation or one of its runs says about itself, as a code the page puts into words in the reader's language
 * (`schedule.operation.note.<code>`); `result` is the operation's own answer (another plugin's text, kept as it came), never Schedule's words.
 * `result` alone: the run's answer. A stored record carries no sentence of Schedule's own (plugins-10).
 */
export const SCHEDULED_OPERATION_NOTES = ["result", "interrupted", "result_unknown", "unknown_remaining", "skipped_done", "missed_skipped",
  "retry_chosen", "skip_chosen"] as const;
export type ScheduledOperationNoteCode = (typeof SCHEDULED_OPERATION_NOTES)[number];
export interface ScheduledOperationNote { code: ScheduledOperationNoteCode; result?: string }
