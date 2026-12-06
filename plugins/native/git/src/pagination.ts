import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";

/** Resume after an immutable row key, even if a newer row was inserted or the previous row disappeared. */
export function pageByKey<T>(rows: readonly T[], request: PageRequest, keyOf: (row: T) => string, order: "ascending" | "descending"): Page<T> {
  const { cursor, page_size = 30 } = request;
  const direction = order === "ascending" ? 1 : -1;
  const entries = rows.map(row => ({ row, key: keyOf(row) }))
    .filter(({ key }) => cursor == null || (direction === 1 ? key > cursor : key < cursor))
    .sort((a, b) => a.key < b.key ? -direction : a.key > b.key ? direction : 0);
  const page = entries.slice(0, page_size);
  return { items: page.map(entry => entry.row), next_cursor: page.length < entries.length ? page.at(-1)!.key : null };
}
