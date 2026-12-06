import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";

export const pageFields = { cursor: { type: ["string", "null"] }, page_size: { type: "integer", minimum: 1 } } as const;
export const pageResult = { next_cursor: pageFields.cursor };
export const DEFAULT_PAGE_SIZE = 50;

export function comparePageKeys([time, id]: readonly [string, string], [otherTime, otherId]: readonly [string, string]): number {
  if (time !== otherTime) return time > otherTime ? -1 : 1;
  if (id === otherId) return 0;
  return id > otherId ? -1 : 1;
}

export function pageWindow(request: PageRequest, invalid: (message: string) => Error) {
  const size = request.page_size ?? DEFAULT_PAGE_SIZE;
  if (!Number.isSafeInteger(size) || size < 1) throw invalid(t.text("form.list.invalid-size"));
  let after: [string, string] | null = null;
  if (request.cursor != null) {
    let key: unknown;
    try { key = JSON.parse(request.cursor); } catch { /* Reject through the same input error below. */ }
    if (!Array.isArray(key) || key.length !== 2 || typeof key[0] !== "string" || typeof key[1] !== "string")
      throw invalid(t.text("form.list.invalid-cursor"));
    after = [key[0], key[1]];
  }
  return { size, after };
}

export function finishPage<T>(items: T[], size: number, key: (item: T) => readonly [string, string]): Page<T> {
  if (items.length <= size) return { items, next_cursor: null };
  return { items: items.slice(0, size), next_cursor: JSON.stringify(key(items[size - 1]!)) };
}

export interface ResultAnalysis {
  readonly form_id: string;
  readonly submission_count: number;
  /** First page only. Counts span every response while individual text answers are paged. */
  readonly statistics?: {
    sources: { source: string; count: number }[];
    answers: { question_id: string; value: string; count: number }[];
  };
}
