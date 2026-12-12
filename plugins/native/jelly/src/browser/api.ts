import type { Failure, JellyHost } from "./types.js";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";

const uiText = globalThis.t;
/** The page's own actions. */
const JELLY_ACTIONS = [
  "jelly.calendar.list",
  "jelly.item.get",
  "jelly.note.days",
  "jelly.note.list",
  "jelly.note.get",
  "jelly.item.create",
  "jelly.item.update",
  "jelly.item.delete",
  "jelly.series.create",
  "jelly.series.update",
  "jelly.series.delete",
  "jelly.category.save",
  "jelly.category.delete",
  "jelly.note.save",
  "jelly.note.delete",
  "jelly.restore",
] as const;
export type JellyAction = typeof JELLY_ACTIONS[number];

/** One action call. A refusal for who-may-read reasons is said as the platform says it; a conflict keeps which row and its revision. */
export async function call<O>(host: JellyHost, capability: JellyAction, input: unknown): Promise<O> {
  try {
    return await host.invokeAction<O>({ capability_id: capability }, input);
  } catch (error) {
    const failure = (
      error instanceof Error ? error : new Error(uiText.text("jelly.error.action-failed"))
    ) as Failure & { body?: { details?: Failure["details"] } };
    if (failure.body?.details && !failure.details) failure.details = failure.body.details;
    const refusal = host.readRefusal(failure.status ?? 0, failure.code);
    if (refusal) failure.message = refusal;
    else if (!failure.message) failure.message = uiText.text("jelly.error.action-failed");
    throw failure;
  }
}

/** Calendar grids need every row in their period. The notes list asks for just the portion the person has opened. */
export async function readPages<T>(read: (cursor: string | null) => Promise<Page<T>>, current: () => boolean,
  cursor: string | null = null, minimum = Infinity): Promise<Page<T> | null> {
  const items: T[] = [];
  do {
    if (!current()) return null;
    const page = await read(cursor);
    if (!current()) return null;
    for (const item of page.items) items.push(item);
    cursor = page.next_cursor;
  } while (cursor !== null && items.length < minimum);
  return { items, next_cursor: cursor };
}
export const isConflict = (error: unknown): boolean => {
  const code = (error as Failure | null)?.code;
  return code === "jelly.conflict" || code === "jelly.not_found";
};
export const messageOf = (error: unknown): string =>
  (error instanceof Error && error.message) || uiText.text("jelly.error.action-failed");
