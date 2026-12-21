import type { DeepReadonly, ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PptUpdate } from "./store.js";

export const PPT_PLUGIN_ID = "a1be8c16-c50b-45ea-9235-3bc9a4df9e89";
/** The one kind name of a 演示稿 everywhere it is named: its actions, search, placement, the side panel and its 成果 origin. */
export const PPT_SUBJECT_KIND = "presentation";
export const PPT_ARTIFACT_TYPE_ID = "io.molis.work.ppt.deck";
export const PPT_ARTIFACT_SCHEMA_VERSION = 1;

export interface PptSlide {
  readonly id: string;
  readonly title: string;
  readonly bullets: readonly string[];
  readonly notes: string;
  readonly order: number;
  /** The deck version whose save first held this slide, and the one that last changed it; the store's, a caller's values are replaced. */
  readonly added_at_version?: number;
  readonly changed_at_version?: number;
  /** On a copy a save kept because the person and another writer both changed one slide: the id of the slide it copies. */
  readonly copy_of?: string;
}

/** An exported slide keeps its local identity without the store's stamps. */
export function slideContent({ added_at_version: _added, changed_at_version: _changed, ...slide }: PptSlide): PptSlide {
  return slide;
}

/** The deck with its slides' stamps left out, for export and the assistant's read. */
export function deckContent<T extends { readonly slides: readonly PptSlide[] }>(deck: T): T {
  return { ...deck, slides: deck.slides.map(slideContent) };
}


/** A slide as a save sends it; one read back from storage or a carried deck also has the store's stamps and copy marker. */
export type PptSlideInput = NonNullable<DeepReadonly<PptUpdate>["slides"]>[number] & Partial<Pick<PptSlide, "added_at_version" | "changed_at_version" | "copy_of">>;

/** An item ID belongs to one content reader, including across page boundaries and UI refreshes. */
export interface OutlineDocument {
  readonly id: string;
  readonly title: string;
  readonly updated_at: string | null;
  readonly page_source: ExactActionReference;
  readonly provider_title: string;
}

export const DEFAULT_PAGE_SIZE = 50;

export function outlineDocumentKey({ id, page_source }: OutlineDocument): string {
  return JSON.stringify([id, page_source.provider_id, page_source.capability_id]);
}

export interface PptOutline {
  readonly title: string;
  readonly slides: readonly Pick<PptSlide, "title" | "bullets" | "notes">[];
}

export interface PptRecord {
  readonly id: string;
  readonly project_id: string;
  readonly title: string;
  readonly description: string;
  readonly color_primary: string;
  readonly color_background: string;
  readonly color_text: string;
  readonly slides: readonly PptSlide[];
  readonly created_at: string;
  readonly updated_at: string;
  readonly version: number;
}
