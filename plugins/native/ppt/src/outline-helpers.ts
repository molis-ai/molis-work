import type { OutlineDocument } from "./contract.js";

export const DEFAULT_PAGE_SIZE = 50;

export function outlineDocumentKey({ id, page_source }: OutlineDocument): string {
  return JSON.stringify([id, page_source.provider_id, page_source.capability_id]);
}
