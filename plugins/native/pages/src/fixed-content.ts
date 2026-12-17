import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PagesBody } from "./contract.js";
import { parsePagesBody } from "./document.js";

/** What a fixed version of a document holds: its title and body as they were (batch 111, kept by Pages itself). */
export interface PagesFixedContent { readonly title: string; readonly body: PagesBody }

/** A fixed Pages version's content, checked: what anything reading a version back (preview, compare, continue, diff) works from. */
export function pagesContentOf(value: unknown): PagesFixedContent {
  const content = value as { title?: unknown; body?: unknown } | null;
  if (!content || typeof content.title !== "string" || !content.body) throw new ActionError("actions.subject_unavailable", "Fixed version has no valid title or body", { text_key: "common.error.not-found" });
  return { title: content.title, body: parsePagesBody(content.body) };
}
