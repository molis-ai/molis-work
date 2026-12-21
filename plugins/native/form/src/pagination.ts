import type { FormQuestion, FormQuestionType, FormSubmissionSource } from "./contract.js";
import type { ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import { finishCursorPage, PAGE_REQUEST_PROPERTIES, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";

export const pageFields = PAGE_REQUEST_PROPERTIES;
export const pageResult = { next_cursor: pageFields.cursor };
export const DEFAULT_PAGE_SIZE = 50;

export const QUESTION_TYPES: readonly FormQuestionType[] = ["text", "singleChoice", "multiChoice", "dropdown", "rating", "date"];
export const SUBMISSION_SOURCES: readonly FormSubmissionSource[] = ["preview", "fill", "file", "agent", "mcp", "workflow", "plugin"];

export function usesOptions(type: string | undefined): boolean {
  return type === "singleChoice" || type === "multiChoice" || type === "dropdown";
}

export function isValidCalendarDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString().slice(0, 10) === value;
}

export function comparePageKeys([time, id]: readonly [string, string], [otherTime, otherId]: readonly [string, string]): number {
  if (time !== otherTime) return time > otherTime ? -1 : 1;
  if (id === otherId) return 0;
  return id > otherId ? -1 : 1;
}

export function pageWindow(request: PageRequest, invalid: (message: string, text: ActionErrorText) => Error) {
  const size = request.page_size ?? DEFAULT_PAGE_SIZE;
  if (!Number.isSafeInteger(size) || size < 1) throw invalid("Page size must be a positive safe integer", { key: "common.error.invalid" });
  let after: [string, string] | null = null;
  if (request.cursor != null) {
    let key: unknown;
    try { key = JSON.parse(request.cursor); } catch { /* Reject through the same input error below. */ }
    if (!Array.isArray(key) || key.length !== 2 || typeof key[0] !== "string" || typeof key[1] !== "string")
      throw invalid("Page cursor is not valid", { key: "common.error.invalid" });
    after = [key[0], key[1]];
  }
  return { size: Math.min(size, Number.MAX_SAFE_INTEGER - 1), after };
}

export function finishPage<T>(items: T[], size: number, key: (item: T) => readonly [string, string]): Page<T> {
  return finishCursorPage(items, size, last => JSON.stringify(key(last)));
}

/** An answer belongs to the question as asked. Moving it within the form keeps its answers together. */
export function answerColumn(question: Pick<FormQuestion, "id" | "type" | "title">): string {
  return JSON.stringify([question.id, question.type, question.title]);
}

export interface ResultAnalysis {
  readonly form_id: string;
  readonly submission_count: number;
  /** First page only. Counts span every response while individual text answers are paged. */
  readonly statistics?: {
    sources: { source: string; count: number }[];
    answers: { question_id: string; type: FormQuestionType; title: string; value: string; count: number }[];
  };
}
