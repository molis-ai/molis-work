import type { MaterialRef } from "../platform/project-materials.js";

// A conversation attachment as its caller holds it and reads it back; the service around it is `services/materials`.

/** How much of a material the platform could read. */
export type MaterialCoverageStatus = "sufficient" | "partial" | "insufficient";

/**
 * The most bytes of one file the platform takes whole: reading it, keeping it in the Shelf (a folder too, its files together) and reading
 * an original again. A memory guard (L5-16); a caller may only lower it.
 */
export const MATERIAL_FILE_MAX_BYTES = 32 * 1024 * 1024;

export const CONVERSATION_ATTACHMENT_LIMITS = {
  /** A picture: what the model providers take in one image. */
  image_bytes: 5 * 1024 * 1024,
  /**
   * A document read for its text (PDF, Office, text, a picture's words). It is written to disk as it arrives and read from there, so its size
   * costs disk, not memory; the bound stops a file of many gigabytes dropped by mistake (the user's decision, 2026-12-23).
   */
  document_bytes: 500 * 1024 * 1024,
  /** A document handed over inside a call, as base64: held whole in memory (L5-16). Also the most text kept of one document. */
  inline_bytes: 25 * 1024 * 1024,
  /** A name as the person sees it. */
  title_chars: 200,
} as const;

/** The pictures a model can be shown, recognised by their bytes, not by a name or a declared type. */
export const CONVERSATION_ATTACHMENT_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export type ConversationAttachmentImageType = (typeof CONVERSATION_ATTACHMENT_IMAGE_TYPES)[number];

/** One attachment as the platform keeps it. `ref.subject.kind` is `CONVERSATION_ATTACHMENT_SUBJECT_KIND`; `ref.pin.mode` is `current`. */
export interface ConversationAttachment {
  ref: MaterialRef;
  title: string;
  kind: "image" | "document";
  media_type: string;
  byte_length: number;
  /** A document's text as the platform read it; absent on a picture. `pages` is null where a format has no pages. */
  text?: { chars: number; truncated: boolean; pages: number | null; coverage: MaterialCoverageStatus; issues: string[] };
}
/** An attachment read back: its text or a picture for the model. */
export interface ConversationAttachmentContent {
  attachment: ConversationAttachment;
  text?: string;
  image?: { media_type: ConversationAttachmentImageType; bytes: Uint8Array };
}
