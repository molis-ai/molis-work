import type { DeepReadonly, ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PptUpdate } from "./store.js";

export const PPT_PLUGIN_ID = "a1be8c16-c50b-45ea-9235-3bc9a4df9e89";
/** The one kind name of a 演示稿 everywhere it is named: its actions, search, placement, the side panel and its 成果 origin. */
export const PPT_SUBJECT_KIND = "presentation";
export const PPT_ARTIFACT_TYPE_ID = "io.molis.work.ppt.deck";
export const PPT_ARTIFACT_SCHEMA_VERSION = 1;

/** A picture on a slide. Its bytes are kept once beside the deck (`PptPicture`), so saving a slide's words does not carry them. */
export interface PptImage {
  readonly id: string;
  readonly alt: string;
  readonly width: number;
  readonly height: number;
}

/** The formats every presentation app opens. */
export type PptPictureType = "image/png" | "image/jpeg" | "image/gif";
export interface PptPicture {
  readonly media_type: PptPictureType;
  /** Base64. */
  readonly data: string;
}

/** One bar. `rest`: it stands for that many further values together. `value` is an exact decimal, null when there is no number. */
export interface PptChartPoint {
  readonly label: string;
  readonly value: string | null;
  readonly rest?: number;
}

/**
 * What a chart's figures are of: the column the table is grouped by, and the column added up (null counts the rows). `table` is where they
 * are read again; it stays with the deck and does not go into a fixed version or a copy, which may be opened where the table may not.
 */
export interface PptChartSource {
  readonly table?: { readonly provider_id: string; readonly item_id: string; readonly title: string };
  readonly group: { readonly key: string; readonly title: string };
  readonly value: { readonly key: string; readonly title: string } | null;
}

/** A chart holds its own figures. They change only when the person refreshes them, never because the table did. */
export interface PptChart {
  readonly title: string;
  readonly points: readonly PptChartPoint[];
  readonly total: string | null;
  readonly source: PptChartSource;
  /** When these figures were read. */
  readonly taken_at: string;
}

/**
 * Whether a chart still says what its table says. `missing`: the table or one of the two columns is gone. `stopped`: the table's plugin
 * cannot be asked now. `unread`: it was asked and failed. `detached`: it came without its table, from a fixed version or a copy.
 */
export type PptChartState = "current" | "changed" | "missing" | "stopped" | "unread" | "detached";

export interface PptSlide {
  readonly id: string;
  readonly title: string;
  readonly bullets: readonly string[];
  readonly notes: string;
  readonly image?: PptImage;
  readonly chart?: PptChart;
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

/** A deck that stands on its own: a fixed version, a copy or an export. Its pictures are in it. */
export interface PptFixedSlide extends Pick<PptSlide, "title" | "bullets" | "notes" | "chart"> {
  readonly image?: Omit<PptImage, "id"> & PptPicture;
}
export interface PptFixedDeck extends Pick<PptRecord, "title" | "description" | "color_primary" | "color_background" | "color_text"> {
  readonly slides: readonly PptFixedSlide[];
}

/** An item ID belongs to one content reader, including across page boundaries and UI refreshes. */
export interface OutlineDocument {
  readonly id: string;
  readonly title: string;
  readonly updated_at: string | null;
  readonly page_source: ExactActionReference;
  readonly provider_title: string;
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

export const isBlank = (deck: PptRecord) => deck.slides.length === 1 && !deck.slides[0]!.title && !deck.slides[0]!.bullets.length && !deck.slides[0]!.notes && !deck.slides[0]!.image && !deck.slides[0]!.chart;
