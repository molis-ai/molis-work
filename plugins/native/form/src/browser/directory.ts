import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { FormRecord } from "../contract.js";
import { comparePageKeys, DEFAULT_PAGE_SIZE } from "../pagination.js";

export function pagePath(path: string, size: number, cursor: string | null) {
  return path + "?page_size=" + size + (cursor === null ? "" : "&cursor=" + encodeURIComponent(cursor));
}

/** Only the directory holds the ordinal. Editing the draft leaves its current directory label in place. */
export type DirectoryEntry = FormRecord & { fixed_ordinal?: number };
const keyOf = (row: FormRecord) => [row.updated_at, row.id] as const;

/** The visible prefix and its continuation. Serialize page reads with targeted updates so neither can undo the other. */
export class Directory {
  records: DirectoryEntry[] = [];
  depth = DEFAULT_PAGE_SIZE;
  next: string | null = null;
  private pending = Promise.resolve();

  read(run: () => Promise<void>) {
    const result = this.pending.then(run);
    this.pending = result.catch(() => { /* The caller reports the failure. The next read can retry. */ });
    return result;
  }

  applyPage(page: Page<DirectoryEntry>, more: boolean): void {
    if (more) {
      const records = new Map(this.records.map(row => [row.id, row]));
      for (const row of page.items) records.set(row.id, row);
      this.records = [...records.values()].sort((a, b) => comparePageKeys(keyOf(a), keyOf(b)));
      this.depth += DEFAULT_PAGE_SIZE;
    } else this.records = [...page.items];
    this.next = page.next_cursor;
  }

  applyChanges(changes: ReadonlyMap<string, DirectoryEntry | null>): void {
    const records = new Map(this.records.map(row => [row.id, row]));
    const boundary: [string, string] | null = this.next === null ? null : JSON.parse(this.next);
    for (const [id, row] of changes) {
      if (row && (!boundary || comparePageKeys(keyOf(row), boundary) <= 0)) records.set(id, { ...records.get(id), ...row });
      else records.delete(id);
    }
    this.records = [...records.values()].sort((a, b) => comparePageKeys(keyOf(a), keyOf(b)));
    if (this.records.length > this.depth) {
      this.records.length = this.depth;
      this.next = JSON.stringify(keyOf(this.records[this.depth - 1]!));
    }
  }
}
