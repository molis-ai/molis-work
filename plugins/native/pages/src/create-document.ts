import { createHash } from "node:crypto";
import type { PagesRecord } from "./contract.js";
import type { NewDocument } from "./action-schema.js";
import type { PagesStore } from "./store.js";
import { pagesErrors } from "./error.js";

/** What `pages.create` answers: the document, and the one-time creation token only when this call made it. */
export interface CreatedPagesDocument {
  readonly document: PagesRecord;
  /** Absent when the request had already made the document: this call made nothing, so it has nothing to take back. */
  readonly creation_token?: string;
}

/**
 * The one way `pages.create` writes a document. With a `request_id` the same request makes one document: a retry returns it as it is
 * now, and other content under the same request is refused. That is the import ledger (`page_imports`) the import dialog already
 * keeps, so a request id here shares its namespace.
 *
 * `creation_token` is the one-time ledger token `pages.discard` requires (Decision 88 / Ruling 28 D1, C-08): a retry returns the
 * document as it is now, possibly edited since, so a retry issues no token and offers no undo.
 */
export function createPagesDocument(store: PagesStore, fields: NewDocument, requestId: string | undefined): CreatedPagesDocument {
  if (requestId === undefined) return store.createTracked(fields);
  const { folder_id, ...document } = fields;
  const request_hash = createHash("sha256").update(JSON.stringify(fields)).digest("hex");
  let creation_token: string | undefined;
  const replay = {
    changed: () => pagesErrors.unavailable("Document content changed on creation replay", { key: "pages.error.creation-changed" }),
    removed: () => pagesErrors.unavailable("Created document was deleted before replay", { key: "pages.error.creation-removed" }),
    onCreate: (made: readonly PagesRecord[]) => { creation_token = store.keepCreation(made[0]!); },
  };
  const [made] = store.importDocuments({ request_id: requestId, request_hash, ...(folder_id === undefined ? {} : { folder_id }), documents: [document], replay });
  return creation_token === undefined ? { document: made! } : { document: made!, creation_token };
}
