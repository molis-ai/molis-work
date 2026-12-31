import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { ConversationAttachment } from "@molis-ai/molis-work-contracts/services/conversation-attachments";

// What the person hands to a draft (batch 114-2): a file, a picture, or what they drew. The platform keeps it as an attachment of the draft's
// conversation and reads it; the Studio holds only its reference. It goes with the draft.

export interface StudioTableCell { readonly kind: "text" | "number" | "date" | "boolean" | "error"; readonly text: string }
export interface StudioTableSheet { readonly name: string; readonly rows: readonly { readonly row: number; readonly cells: readonly (StudioTableCell | null)[] }[] }

/** What the person gave a draft, as its team names it. */
export interface StudioGivenFile { readonly name: string; readonly kind: ConversationAttachment["kind"] }

/** The attachments of one draft and of no other: every call names the draft, and the Host keeps each draft's apart. */
export interface StudioAttachmentPort {
  attach(buildUuid: string, file: { readonly file_name: string; readonly data_base64: string }, signal?: AbortSignal): Promise<ConversationAttachment>;
  /** Everything the person handed over for this draft, in the order they did. */
  given(buildUuid: string): readonly ConversationAttachment[];
  /** What is kept under this reference with its text, read where it was attached; refused for one the draft does not have. */
  read(buildUuid: string, ref: MaterialRef, signal?: AbortSignal): Promise<{ readonly attachment: ConversationAttachment; readonly text?: string }>;
  /** Its sheets cell by cell; null when it is no table. */
  tables(buildUuid: string, ref: MaterialRef, signal?: AbortSignal): Promise<readonly StudioTableSheet[] | null>;
  /** The draft is gone. */
  forget(buildUuid: string): Promise<void>;
}

/** A file as a round takes it: its words, or the picture itself for a model that sees pictures. */
export interface StudioRoundFile { readonly attachment: ConversationAttachment; readonly text?: string }
