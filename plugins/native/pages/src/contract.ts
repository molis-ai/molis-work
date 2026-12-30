import type { DocumentGenerationMode } from "@molis-ai/molis-work-contracts/platform/actions";
export const PAGES_PLUGIN_ID = "94020ba8-1177-4976-a21a-f2ee58b702e2";
export const PAGES_ARTIFACT_TYPE_ID = "io.molis.work.pages.document";
export const PAGES_ARTIFACT_SCHEMA_VERSION = 1;

/** ProseMirror document JSON. The plugin store does not interpret node types. */
export interface PagesBody {
  readonly type: "doc";
  /** Last room operation known to the editor that saved this body. */
  readonly room_checkpoint?: string;
  readonly content?: readonly unknown[];
}

/**
 * A body as content: without the blocks' `id` and `copy_of` (roadmap item 75), which say which block is which for a merging
 * save and are not what the document says. A node left with no attributes loses its empty `attrs`.
 */
export function pagesBodyContent<T>(body: T): T {
  const strip = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(strip);
    if (!node || typeof node !== "object") return node;
    const { attrs, content, ...rest } = node as { attrs?: Record<string, unknown>; content?: unknown };
    const { id: _id, copy_of: _copy, ...kept } = attrs ?? {};
    return { ...rest, ...(attrs && Object.keys(kept).length ? { attrs: kept } : {}), ...(content === undefined ? {} : { content: strip(content) }) };
  };
  const content = strip(body);
  if (content && typeof content === "object" && "room_checkpoint" in content) delete content.room_checkpoint;
  return content as T;
}

/** What one request made, each with its one-time token, and the edit it made beside them: what `pages.batch.revert` takes back. */
export interface PagesBatchUndo { change_id?: string; created: { id: string; creation_token: string }[] }

/** What a folder's deletion took apart, as `pages.folders.delete` answers it and `pages.folders.restore` takes it back. */
export interface PagesRemovedFolder { id: string; title: string; document_ids: string[] }

export interface PagesFolder {
  readonly id: string;
  readonly project_id: string;
  readonly title: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface PagesRecord {
  readonly id: string;
  readonly project_id: string;
  readonly title: string;
  readonly body: PagesBody;
  readonly folder_id: string;
  readonly starred: boolean;
  readonly goal_id: string;
  /**
   * The number of the newest version this document was fixed as, 0 when never (batch 111): read from the platform's record of Pages' fixed
   * versions when the document is read, never stored on the row.
   */
  readonly fixed_ordinal: number;
  /**
   * Only on a template, a document kept to start others from. It names the template wherever it goes: moving it to another space, or
   * publishing it into a project, keeps the key while ids and versions differ; a copy gets its own.
   */
  readonly template_key?: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly version: number;
}

/** Exact material adopted for one local draft; source truth remains with its owner. */
export interface PagesInputSnapshot {
  readonly entry_plugin_uuid: string;
  readonly entry_id: string;
  readonly item_id: string;
  readonly revision: number;
  readonly title: string;
  readonly body: string;
  readonly url: string | null;
  readonly source_label: string;
  readonly captured_at: string;
  readonly provenance: readonly Record<string, unknown>[];
}

export interface PagesGenerationRecord {
  readonly request_id: string;
  readonly project_id: string;
  readonly request_hash: string;
  readonly status: "running" | "failed" | "completed";
  readonly document_id: string | null;
  readonly inputs: readonly PagesInputSnapshot[];
  /** Only for a request that used an unedited preset. */
  readonly mode?: DocumentGenerationMode;
  readonly instructions: string;
  readonly title: string;
  readonly error: string | null;
  readonly updated_at: string;
  /** The model's answer stopped at its output limit; the document holds what came back. */
  readonly truncated?: true;
}

/** A text anchor follows its stable comment mark through ProseMirror transactions. */
export interface PagesCommentAnchor {
  readonly kind: "document" | "text";
  readonly mark_id?: string;
  readonly excerpt: string;
}
export interface PagesCommentMessage {
  readonly message_id: string;
  readonly author: "user" | "assistant" | "annotation";
  readonly body: string;
  readonly reply_to?: string;
  readonly created_at: string;
  readonly request_id: string;
  readonly work_id?: string;
  readonly run_id?: string;
}
export interface PagesCommentThread {
  readonly thread_id: string;
  readonly page_id: string;
  readonly revision: number;
  readonly anchor: PagesCommentAnchor;
  readonly detached: boolean;
  readonly messages: readonly PagesCommentMessage[];
}
