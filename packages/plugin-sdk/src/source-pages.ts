import { ActionError, bindActionHandler, searchRevisionOf, type ActionCallContext, type ActionDefinition, type ActionHandlerBinding,
  type FileEntriesInput, type FileEntriesPage, type FileEntry, type SearchEntriesInput, type SearchEntriesPage, type SearchEntry } from "@molis-ai/molis-work-contracts/platform/actions";
import { pageSize } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageCaller, pageCursor } from "./page-cursor.js";
import { compareCodeUnits } from "./json-value.js";

function sourcePage<T extends SearchEntry | FileEntry>(entries: readonly T[], input: SearchEntriesInput, reader: string, source: "search" | "files") {
  const cursor = pageCursor(["text"], reader, [source]);
  const after = cursor.decode(input.cursor)?.[0];
  const size = pageSize(input.limit, entries.length || 1);
  const key = (entry: T) => `${entry.subject.kind}\u0000${entry.subject.id}`;
  const sorted = [...entries].sort((a, b) => compareCodeUnits(key(a), key(b)));
  for (let n = 1; n < sorted.length; n++) {
    if (key(sorted[n - 1]!) === key(sorted[n]!)) throw new ActionError(source === "search" ? "search.entry_duplicate" : "files.entry_duplicate", "Duplicate source entry identity", { text_key: "common.error.invalid" });
  }
  const revision = searchRevisionOf(sorted.map(entry => `${key(entry)}\u0000${entry.revision}`));
  const start = after === undefined ? 0 : sorted.findIndex(entry => key(entry) > after);
  const page = start < 0 ? [] : sorted.slice(start, start + size);
  return { entries: page, next_cursor: start >= 0 && start + page.length < sorted.length ? cursor.encode(key(page.at(-1)!)) : null, collection_revision: revision };
}

export function searchEntriesPage(entries: readonly SearchEntry[], input: SearchEntriesInput, reader: string): SearchEntriesPage & { collection_revision: string } {
  return sourcePage(entries, input, reader, "search");
}
export function fileEntriesPage(entries: readonly FileEntry[], input: FileEntriesInput, reader: string): FileEntriesPage {
  return sourcePage(entries, input, reader, "files");
}
export function bindSearchEntriesHandler(definition: ActionDefinition<SearchEntriesInput, SearchEntriesPage>,
  list: (caller: ActionCallContext) => readonly SearchEntry[] | Promise<readonly SearchEntry[]>, availability?: ActionHandlerBinding["availability"]): ActionHandlerBinding {
  return bindActionHandler(definition, async (input, caller) => searchEntriesPage(await list(caller), input, pageCaller(caller)), availability ? { availability } : undefined);
}
export function bindFileEntriesHandler(definition: ActionDefinition<FileEntriesInput, FileEntriesPage>,
  list: (caller: ActionCallContext) => readonly FileEntry[] | Promise<readonly FileEntry[]>, availability?: ActionHandlerBinding["availability"]): ActionHandlerBinding {
  return bindActionHandler(definition, async (input, caller) => fileEntriesPage(await list(caller), input, pageCaller(caller)), availability ? { availability } : undefined);
}
