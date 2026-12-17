import type { FileEntriesPage, FileEntry, FileSourceKind } from "@molis-ai/molis-work-contracts/platform/actions";

export interface FileSource {
  id: string;
  plugin_id: string;
  title: string;
  kinds: FileSourceKind[];
}

type FirstPage = FileSource & ({ state: "ready"; page: FileEntriesPage } | { state: "failed"; error: string } | { state: "unavailable" });
export interface FilePage {
  items: FileEntry[];
  next: string | null;
  error: { cause: unknown } | null;
}

/**
 * The one way the workbench reads a project's file sources (N52, specs/batch-06-shared-tools BSH-13): every source the project
 * shows, with its first page, in one request. The side panel's 资料 tab and a Goal's 「加输入」 both use it. A source listed but not
 * set up here is left out; one whose page failed is kept with its reason, and the rest still show. Later pages are read on demand.
 * The platform's own source is named in the person's language; a plugin's keeps the title its action gives.
 * `get` is the caller's own request helper, which answers the route's JSON.
 */
export async function readSideFileSources(get: (path: string) => Promise<{ sources: FirstPage[] }>) {
  const answer = await get("/api/side/files/sources?first_pages=1");
  const sources: FileSource[] = [],
    pages = new Map<string, FilePage>();
  for (const source of answer.sources || []) {
    if (source.state === "unavailable") continue;
    sources.push(
      source.plugin_id === "system.materials" ? { ...source, title: globalThis.t.text("workbench.side-panel-files.folder") } : source,
    );
    pages.set(
      source.id,
      source.state === "ready"
        ? { items: source.page.entries, next: source.page.next_cursor, error: null }
        : { items: [], next: null, error: { cause: source } },
    );
  }
  return { sources, pages };
}
