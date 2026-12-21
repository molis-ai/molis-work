import type { FormQuestion, FormQuestionType, FormSubmissionSource } from "./contract.js";
import { PAGE_REQUEST_PROPERTIES } from "@molis-ai/molis-work-contracts/platform/refresh";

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
