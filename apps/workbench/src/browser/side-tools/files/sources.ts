import type {
  ActionSubject,
  FileEntriesPage,
  FileEntry,
  FileSourceKind,
  SearchOpenTarget,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { KnowledgeCardRecord } from "@molis-ai/molis-work-contracts/services/knowledge";
import type { UiTextTool } from "@molis-ai/molis-work-contracts/platform/ui";
import type { MaterialsKit } from "../../materials/reader.js";

export interface FilesHost {
  readText: UiTextTool["text"];
  route(path: string): string;
  kit: MaterialsKit;
  /** True only if this target is now in front, so a temporary reader can give the page its space back. */
  openRecord?(surface: string, id: string, title: string, page?: number): boolean;
}

export type CardStatus = Pick<KnowledgeCardRecord, "state" | "excluded"> & { changed: boolean };
export type Selection = ActionSubject & { source: string; page?: number };
export type Entry = Partial<FileEntry> & { path?: string };
export interface Preview {
  id?: string;
  title?: string;
  meta?: string;
  media_type?: string;
  open?: SearchOpenTarget | null;
  text?: string;
  url?: string;
  truncated?: boolean;
  source_url?: string;
  mark?: { start: number; end: number };
  /** A preview handed over by a local reader is dropped when that reader leaves. */
  origin?: { signal: AbortSignal; back: () => void };
  problem?: string;
}
export interface FilesTarget {
  preview?: Preview;
  origin?: Preview["origin"];
  source?: string;
  subject?: ActionSubject;
  entry?: Entry;
  title?: string;
  open?: SearchOpenTarget | null;
}

export interface FileSource {
  id: string;
  plugin_id: string;
  title: string;
  kinds: FileSourceKind[];
}

type FirstPage = FileSource &
  ({ state: "ready"; page: FileEntriesPage } | { state: "failed"; error: string } | { state: "unavailable" });
export interface FilePage {
  items: FileEntry[];
  next: string | null;
  error: { cause: unknown } | null;
}

/**
 * The one way the workbench reads a project's file sources (N52, specs/batch-06-shared-tools BSH-13): every source the project
 * shows, with its first page, in one request. The side panel's 资料 tab and a Goal's 「加输入」 both use it. A source listed but not
 * set up here is left out; one whose page failed is kept with its reason, and the rest still show. Later pages are read on demand.
 */
export async function readSideFileSources(get: (path: string) => Promise<{ sources: FirstPage[] }>) {
  const answer = await get("/api/side/files/sources?first_pages=1");
  const sources: FileSource[] = [],
    pages = new Map<string, FilePage>();
  for (const source of answer.sources || []) {
    if (source.state === "unavailable") continue;
    sources.push(
      source.plugin_id === "system.materials"
        ? { ...source, title: globalThis.t.text("workbench.side-panel-files.folder") }
        : source,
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
