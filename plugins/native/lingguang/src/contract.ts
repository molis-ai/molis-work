import { cutCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { firstSparkLine } from "./first-line.js";

export const LINGGUANG_PLUGIN_ID = "1664eed4-14e6-4a1d-816d-0583cff24bab";

export type LingguangSourceKind = "manual";
export type LingguangStatus = "inbox" | "discarded";
export type LingguangMessageRole = "user" | "assistant";

export interface LingguangSource {
  readonly kind: string;
  readonly id: string;
  readonly title?: string;
}

export interface LingguangSpark {
  readonly id: string;
  readonly project_id: string;
  readonly title: string;
  readonly body: string;
  readonly source_kind: LingguangSourceKind;
  readonly source?: LingguangSource;
  readonly status: LingguangStatus;
  readonly created_at: string;
  readonly updated_at: string;
}

/** Reading a spark must not create a conversation or include a discussion about other sparks. */
export interface LingguangSparkDetail {
  readonly spark: LingguangSpark;
  readonly discussion?: Pick<LingguangConversation, "id" | "updated_at"> & { readonly count: number };
}

/** How much of the body a list row carries: its first line, cut to this many characters. The whole body is read with `get`. */
export const LINGGUANG_SUMMARY_CHARS = 200;

/** One spark as the list shows it: the body's first line in place of the body. */
export interface LingguangSparkSummary extends Omit<LingguangSpark, "body"> {
  readonly summary: string;
}

/** The first line of a body with text on it, cut to `LINGGUANG_SUMMARY_CHARS` characters. */
export function sparkSummaryText(body: string): string {
  return firstSparkLine(cutCharacters(body.trimStart(), LINGGUANG_SUMMARY_CHARS));
}

export interface LingguangConversation {
  readonly id: string;
  readonly project_id: string;
  readonly spark_ids: readonly string[];
  readonly created_at: string;
  readonly updated_at: string;
}

export interface LingguangMessage {
  readonly id: string;
  readonly conversation_id: string;
  readonly role: LingguangMessageRole;
  readonly body: string;
  readonly truncated?: true;
  readonly created_at: string;
}
