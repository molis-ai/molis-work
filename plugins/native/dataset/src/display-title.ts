import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";

export function datasetDisplayTitle(record: { title: string }): string {
  return record.title || tryUiText("dataset.table.untitled") || "Dataset";
}

export interface DatasetDraftRow {
  readonly id: string;
  readonly cells?: Readonly<Record<string, string>>;
}

/**
 * Merge the rows on screen with the rows that are not: rows hidden by the filter, and rows past the part of a long table drawn so far.
 * `renderedIds` must be the rows the last drawing put on screen (not a newer filter's): a drawn row missing from the screen was
 * removed; a row never drawn is kept as it was.
 */
export function mergeDatasetDraftRows<Row extends DatasetDraftRow>(
  selectedRows: readonly Row[] | undefined,
  visibleRows: readonly Row[] | undefined,
  renderedIds: ReadonlySet<string>,
): Row[] {
  const visible = new Map((visibleRows || []).map((row) => [row.id, row]));
  const rows: Row[] = [];
  const seen = new Set<string>();
  for (const row of selectedRows || []) {
    seen.add(row.id);
    const fromDom = visible.get(row.id);
    if (fromDom) rows.push(fromDom);
    else if (!renderedIds.has(row.id)) rows.push(row);
  }
  for (const [id, row] of visible) if (!seen.has(id)) rows.push(row);
  return rows;
}
