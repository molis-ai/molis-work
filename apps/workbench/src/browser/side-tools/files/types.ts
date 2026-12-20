import type { ActionSubject, FileEntry, SearchOpenTarget } from "@molis-ai/molis-work-contracts/platform/actions";
import type { KnowledgeCardRecord } from "@molis-ai/molis-work-contracts/services/knowledge";
import type { UiTextTool } from "@molis-ai/molis-work-contracts/platform/ui";
import type { MaterialsKit } from "../../materials/reader.js";

export interface FilesHost {
  readText: UiTextTool["text"];
  route(path: string): string;
  kit: MaterialsKit;
  openRecord?(surface: string, id: string, title: string): void;
}

export type CardStatus = Pick<KnowledgeCardRecord, "state" | "excluded"> & { changed: boolean };
export type Selection = ActionSubject & { source: string };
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
