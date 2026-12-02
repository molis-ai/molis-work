export const LINGGUANG_PLUGIN_ID = "1664eed4-14e6-4a1d-816d-0583cff24bab";
export const LINGGUANG_PROJECT_PLUGIN_ID = "lingguang";
/** A spark may hold text read from a file or page, not only a line typed in. */
export const LINGGUANG_BODY_LIMIT = 200_000;

export type LingguangSourceKind = "manual";
export type LingguangStatus = "inbox" | "discarded";
export type LingguangMessageRole = "user" | "assistant" | "stub";

export interface LingguangSpark {
  readonly id: string;
  readonly project_id: string;
  readonly title: string;
  readonly body: string;
  readonly source_kind: LingguangSourceKind;
  readonly status: LingguangStatus;
  readonly created_at: string;
  readonly updated_at: string;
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
  readonly created_at: string;
}
