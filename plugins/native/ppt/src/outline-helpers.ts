import type { OutlineDocument, PptRecord } from "./contract.js";

export const DEFAULT_PAGE_SIZE = 50;

export function outlineDocumentKey({ id, page_source }: OutlineDocument): string {
  return JSON.stringify([id, page_source.provider_id, page_source.capability_id]);
}

/** A deck with nothing on it yet: an outline goes in without leaving an empty first slide. */
export const isBlank = (deck: PptRecord) => deck.slides.length === 1 && !deck.slides[0]!.title && !deck.slides[0]!.bullets.length && !deck.slides[0]!.notes && !deck.slides[0]!.image && !deck.slides[0]!.chart;
