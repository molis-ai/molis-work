export const PPT_PLUGIN_ID = "a1be8c16-c50b-45ea-9235-3bc9a4df9e89";
export const PPT_PROJECT_PLUGIN_ID = "ppt";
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

/** A slide without the store's stamps: what a pinned version and an export hold, and a comparison looks at. */
export function slideContent({ added_at_version: _added, changed_at_version: _changed, ...slide }: PptSlide): PptSlide {
  return slide;
}

/** The deck with its slides' stamps left out, for a comparison and the assistant's read. */
export function deckContent<T extends { readonly slides: readonly PptSlide[] }>(deck: T): T {
  return { ...deck, slides: deck.slides.map(slideContent) };
}

/**
 * A pinned version as a comparison reads it: the store's merge stamps are bookkeeping, not content, so they are left out of
 * the version too (a version holds whatever its writer put there); anything else in it is compared as it is.
 */
export function pinnedDeckContent(payload: unknown): unknown {
  const slides = payload && typeof payload === "object" ? (payload as { slides?: unknown }).slides : undefined;
  return Array.isArray(slides) && slides.every(slide => slide && typeof slide === "object") ? deckContent(payload as { slides: PptSlide[] }) : payload;
}

export type PptSlideInput = Partial<PptSlide>;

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
  readonly artifact_id: string;
  readonly artifact_version: number;
  readonly publication_pending?: { readonly version: number; readonly source_version: number };
}
