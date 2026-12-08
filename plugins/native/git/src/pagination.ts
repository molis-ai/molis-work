import { pageSize, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";

/** Resume after an immutable row key, even if a newer row was inserted or the previous row disappeared. */
export function pageByKey<T>(rows: readonly T[], request: PageRequest, keyOf: (row: T) => string, order: "ascending" | "descending"): Page<T> {
  const { cursor } = request;
  const size = pageSize(request.page_size, 30);
  const direction = order === "ascending" ? 1 : -1;
  const entries = rows.map(row => ({ row, key: keyOf(row) }))
    .filter(({ key }) => cursor == null || (direction === 1 ? key > cursor : key < cursor))
    .sort((a, b) => a.key < b.key ? -direction : a.key > b.key ? direction : 0);
  const page = entries.slice(0, size);
  const last = page.at(-1);
  return { items: page.map(entry => entry.row), next_cursor: last && page.length < entries.length ? last.key : null };
}
