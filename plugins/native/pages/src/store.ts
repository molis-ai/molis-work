import type { NewDocument, PagesCreateFolder, PagesImportDocuments, PagesUpdate, PagesUpdateFolder } from "./action-schema.js";
import { extractPagesParagraphs, type PagesVersionChoice } from "./operations.js";
import { PAGES_DATABASE, PAGES_SUBJECT_KIND as PAGES_DOCUMENT_KIND, PagesComments, PagesGenerationStore, allItems, pageSize, pagesDisplayTitle, readPage, readPagesOverview, readPagesPresentation } from "./store-support.js";
import type { PendingGenerationSave, RecordChange } from "./store-support.js";
import { EMPTY_PAGES_BODY, extractFromPagesBody, mergeBody, pagesErrors, parseBlockStamps, parsePagesBody, sameBody, stampBody, unpublishedKnowledgePages } from "./document.js";
import type { StampedBody } from "./document.js";
import { createCreationTokenStore, isActionError, isIsoTimestamp, isRecord, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionError } from "@molis-ai/molis-work-plugin-sdk";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { outwardDocument } from "./outward.js";
import { keepPicture, keepPictures, missingPictures, readPicture, sweepPictures, wholePictures } from "./pictures.js";
import { pagesNodeJSON } from "./schema.js";
import { sameCarriedRecord } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PlacementExport, PlacementRecord } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PagesBatchUndo, PagesBody, PagesCommentThread, PagesFolder, PagesRecord, PagesRemovedFolder } from "./contract.js";
import { pagesTemplateById } from "./templates.js";
import type { PluginRequestWriter, PluginSqlRow } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PresentationValuesInput } from "@molis-ai/molis-work-contracts/platform/presentation";

export { PAGES_DATABASE };

/** The SQL the store runs: its own connection, or the library the Runtime gives the plugin, read or inside one write transaction. */
export type PagesSqlValue = string | number | Uint8Array | null;
type SqlRow = Readonly<Record<string, unknown>>;
export interface PagesSql {
  get(sql: string, parameters?: readonly PagesSqlValue[]): SqlRow | null | undefined;
  all(sql: string, parameters?: readonly PagesSqlValue[]): readonly SqlRow[];
  run(sql: string, parameters?: readonly PagesSqlValue[]): { changes: number | bigint };
  readonly requests: PluginRequestWriter;
}

/** Where the actions read and write: reads run on their own; a write waits for the call's authority first. */
export interface PagesStores {
  readonly pendingSaves?: Map<string, PendingGenerationSave>;
  read<T>(run: (store: PagesStore) => T): T;
  write<T>(run: (store: PagesStore) => T): Promise<T>;
}

const PAGE_CREATION_TOKENS = createCreationTokenStore({
  table: "page_creations",
  idColumn: "page_id",
  versionColumn: "created_version",
  errors: {
    invalidToken: () => pagesErrors.not_found("Invalid or consumed creation token", { key: "pages.error.creation-expired" }),
    edited: () => pagesErrors.conflict("Document changed after creation", { key: "pages.error.discard-conflict" }),
  },
});

const tokenDb = (db: PagesSql) => ({
  get: (sql: string, parameters?: readonly PagesSqlValue[]) => (db.get(sql, parameters) ?? null) as PluginSqlRow | null,
  run: (sql: string, parameters?: readonly PagesSqlValue[]) => db.run(sql, parameters),
});

/** What makes a document: the template it starts from is looked up here, and `template_key` keeps it as a template itself. */
export type DocumentDraft = NewDocument & Pick<PagesRecord, "template_key">;
type DocumentPatch = Omit<PagesUpdate, "id" | "markdown" | "body"> & Partial<Pick<PagesRecord, "body">>;

export interface PagesImportDocumentsInput extends Omit<PagesImportDocuments, "documents"> {
  readonly documents: readonly Omit<DocumentDraft, "folder_id">[];
  /** How a request that was already made is told, and who learns it was: the import dialog keeps `IMPORT_REPLAY`. */
  readonly replay?: PagesReplay;
}

interface PagesReplay {
  /** Said when the same request comes with other content. */
  readonly changed: () => ActionError;
  /** Said when a document the request made has since been deleted. */
  readonly removed: () => ActionError;
  /** Called inside the same transaction when new documents were just created (not replayed). */
  readonly onCreate?: (documents: readonly PagesRecord[]) => void;
}

const IMPORT_REPLAY: PagesReplay = {
  changed: () => pagesErrors.unavailable("Import files, selection or folder changed on replay", { key: "pages.error.import-changed" }),
  removed: () => pagesErrors.unavailable("An imported document was deleted before replay", { key: "pages.error.import-removed" }),
};
const CHANGE_RETENTION_DAYS = 14;
const REMOVAL_RETENTION_DAYS = 30;

/**
 * The Pages library of one partition (`databases.partition`): `<partition root>/libraries/<plugin_uuid>.db`, that partition's documents and
 * nothing else, so no row names its project. `partition` is the instance's own partition, which the Host gave it; records say it.
 */
export class PagesStore extends PagesGenerationStore {
  readonly comments: PagesComments;
  /**
   * `attempts` is the memory of the generation calls one plugin instance (or one own-connection store family) started; `atomically`
   * runs one business operation as a unit (the Runtime adapter binds the Store inside its one `database.transaction`, so it is
   * the identity there); `release` closes what the Store opened.
   */
  constructor(db: PagesSql, readonly partition: string, attempts = new Map<string, boolean>(),
    atomically: <T>(run: () => T) => T = run => run(), private readonly release: () => void = () => {}, changed?: RecordChange) {
    super(db, attempts, atomically, changed);
    this.comments = new PagesComments(db, atomically, id => this.get(id), changed);
  }

  /**
   * The newest fixed version of each listed document, by its number: the platform keeps that record (batch 111, `services.fixedVersions`),
   * never the document's row, so the instance hands the store a way to read it. Without one every document reads as never fixed.
   */
  private fixedOrdinals: (ids: readonly string[]) => ReadonlyMap<string, number> = () => new Map();

  withFixedVersions(read: (ids: readonly string[]) => ReadonlyMap<string, number>): this {
    this.fixedOrdinals = read;
    return this;
  }

  close(): void {
    this.release();
  }

  /** Whole-library projections (search, file entries and backlinks) consume every page. */
  list(): PagesRecord[];
  list(request: PageRequest): Page<PagesRecord>;
  list(request?: PageRequest): PagesRecord[] | Page<PagesRecord> {
    if (!request) return allItems(page => this.list(page));
    const page = readPage(this.db, request, "pages", ["-starred", "-unixepoch(updated_at)", "lower(title)", "id"], row => fromPageRow(row, this.partition));
    const fixed = this.fixedOrdinals(page.items.map(item => item.id)), keys = this.templateKeys();
    return { ...page, items: page.items.map(item => ({ ...item, fixed_ordinal: fixed.get(item.id) ?? 0, ...templateKey(keys.get(item.id)) })) };
  }

  private templateKeys(): ReadonlyMap<string, string> {
    return new Map(this.db.all("SELECT page_id, template_key FROM page_templates").map(row => [String(row.page_id), String(row.template_key)]));
  }

  /** The documents kept as templates here, the last changed first. */
  templates(): PagesRecord[] {
    return this.db.all("SELECT pages.id FROM page_templates JOIN pages ON pages.id = page_templates.page_id ORDER BY unixepoch(pages.updated_at) DESC, pages.id")
      .map(row => this.get(String(row.id)));
  }

  private keepTemplate(id: string, key: string): void {
    this.db.run("INSERT INTO page_templates (page_id, template_key) VALUES (?, ?)", [id, key]);
  }

  /**
   * What a document says now, as a template of its own under `title`. The words and their formatting come along (`outwardDocument`):
   * comments, block notes and addresses inside this space would mean nothing where the template is used.
   */
  templateDraft(id: string, title: string): DocumentDraft {
    return { title, body: pagesNodeJSON(outwardDocument(this.get(id).body)) as unknown as PagesBody, template_key: crypto.randomUUID() };
  }

  listFolders(): PagesFolder[];
  listFolders(request: PageRequest): Page<PagesFolder>;
  listFolders(request?: PageRequest): PagesFolder[] | Page<PagesFolder> {
    if (!request) return allItems(page => this.listFolders(page));
    return readPage(this.db, request, "folders", ["lower(title)", "id"], row => fromFolderRow(row, this.partition));
  }

  /** The cursor follows the version when a newly synced version changes every display ordinal. */
  versions(id: string, request: PageRequest, readable: readonly PagesVersionChoice[]): Page<PagesVersionChoice> {
    this.get(id);
    const size = pageSize(request);
    const start = request.cursor == null ? 0 : readable.findIndex(row => row.version_uuid === request.cursor) + 1;
    if (request.cursor != null && start === 0) throw pagesErrors.invalid("Invalid fixed version cursor", { key: "common.error.invalid" });
    const items = readable.slice(start, start + size);
    return { items, next_cursor: start + size < readable.length ? items.at(-1)!.version_uuid : null };
  }

  presentationValues(input: PresentationValuesInput) {
    return readPagesPresentation(this.db, input);
  }

  presentationOverview() {
    return readPagesOverview(this.db);
  }

  get(id: string): PagesRecord {
    const row = this.db.get("SELECT * FROM pages WHERE id = ?", [id]);
    if (!row) throw pagesErrors.not_found("Document not found", { key: "pages.error.not-found" });
    const kept = this.db.get("SELECT template_key FROM page_templates WHERE page_id = ?", [id]);
    return { ...fromPageRow(row, this.partition, this.fixedOrdinals([id]).get(id) ?? 0), ...templateKey(kept && String(kept.template_key)) };
  }

  /**
   * A document as it leaves this library: its pictures carried whole instead of referred to. While a teammate's picture is still on its way
   * here the document is not handed over without it, unless `partial` only looks at what is here.
   */
  whole(id: string, { partial = false } = {}): PagesRecord {
    const record = this.get(id);
    return { ...record, body: wholePictures(this.db, record.body, partial ? undefined : () => {
      throw pagesErrors.unavailable("A picture of the document has not arrived in this library", { key: "pages.error.picture-pending" });
    }) };
  }

  keepPicture(src: string): string { return this.atomically(() => keepPicture(this.db, src)); }

  /** One kept picture, by its reference in a body. */
  picture(ref: string): { readonly media_type: string; readonly bytes: Uint8Array } {
    const found = readPicture(this.db, ref);
    if (!found) throw pagesErrors.not_found("Picture not found in this library", { key: "pages.error.picture-missing" });
    return found;
  }

  /** As an action answers it. */
  pictureContent(ref: string): { readonly media_type: string; readonly base64: string } {
    const { media_type, bytes } = this.picture(ref);
    return { media_type, base64: Buffer.from(bytes).toString("base64") };
  }

  missingPictures(refs: readonly string[]): string[] { return missingPictures(this.db, refs); }

  /** Once per start: deleted documents past their time go for good, and then the pictures nothing shows any more. */
  sweep(): void { this.atomically(() => { sweepRemovals(this.db); sweepPictures(this.db); }); }

  /** A template by the id `pages.templates` gives it: a built-in one, or a document kept as one here. */
  private template(id: string): Pick<PagesRecord, "title" | "body"> | undefined {
    return pagesTemplateById(id) ?? (this.db.get("SELECT 1 FROM page_templates WHERE page_id = ?", [id]) ? this.get(id) : undefined);
  }

  /** Whether `template` finds it here; a version published into this project is read by the action first (`readPublishedTemplate`). */
  hasTemplate(id: string): boolean { return this.template(id) !== undefined; }

  create(input: DocumentDraft): PagesRecord {
    const now = new Date().toISOString();
    const template = input.template_id ? this.template(input.template_id) : undefined;
    if (input.template_id && !template) throw pagesErrors.invalid("Document template not found", { key: "pages.error.template-not-found" });
    const folder_id = normalizeFolderId(input.folder_id, this);
    const rawBody = input.body ?? template?.body ?? { type: "doc", content: [...(EMPTY_PAGES_BODY.content ?? [])] };
    const written = stampBody(null, keepPictures(this.db, parsePagesBody(JSON.parse(JSON.stringify(rawBody)))), 1);
    const record: PagesRecord = {
      id: crypto.randomUUID(),
      project_id: this.partition,
      title: (input.title ?? template?.title ?? "").trim(),
      body: written.body,
      folder_id,
      starred: Boolean(input.starred),
      goal_id: normalizeGoalId(input.goal_id),
      fixed_ordinal: 0,
      ...templateKey(input.template_key),
      created_at: now,
      updated_at: now,
      version: 1,
    };
    this.db.run(
      "INSERT INTO pages (id, title, body_json, block_stamps_json, folder_id, starred, goal_id, created_at, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [record.id, record.title, JSON.stringify(record.body), JSON.stringify(written.stamps),
        record.folder_id, record.starred ? 1 : 0, record.goal_id,
        record.created_at, record.updated_at, record.version],
    );
    if (input.template_key) this.keepTemplate(record.id, input.template_key);
    this.changed?.("document", record.id);
    return record;
  }

  /** Create a selected batch once; a retry returns current records without overwriting edits. */
  importDocuments(input: PagesImportDocumentsInput): PagesRecord[] {
    if (!input.documents.length) throw pagesErrors.invalid("No documents selected for import", { key: "pages.error.import-selection-empty" });
    const { changed, removed, onCreate } = input.replay ?? IMPORT_REPLAY;
    return this.atomically(() => {
      let made: PagesRecord[] | undefined;
      const { value } = this.db.requests.once({ operation: "documents", key: input.request_id, input: input.request_hash, reused: changed }, () => {
        const folder_id = normalizeFolderId(input.folder_id, this);
        made = input.documents.map((document) => this.create({ folder_id, ...document }));
        onCreate?.(made);
        return made.map(({ id }) => id);
      });
      return made ?? value.map((id) => {
        try { return this.get(id); }
        catch (error) { throw isActionError(error, "pages.not_found") ? removed() : error; }
      });
    });
  }

  /** The same, and what takes the new documents back; a retry made none, so it carries nothing. */
  importUndoable(input: Omit<PagesImportDocumentsInput, "replay">): { documents: PagesRecord[]; undo?: PagesBatchUndo } {
    let undo: PagesBatchUndo | undefined;
    const documents = this.importDocuments({ ...input, replay: { ...IMPORT_REPLAY, onCreate: made => { undo = { created: this.keepCreations(made) }; } } });
    return { documents, ...(undo ? { undo } : {}) };
  }

  private keepCreations(made: readonly PagesRecord[]): PagesBatchUndo["created"] {
    return made.map(document => ({ id: document.id, creation_token: this.keepCreation(document) }));
  }

  /** Takes back what one request made and changed: all of it, or nothing when any of it was touched since. */
  revertBatch({ change_id, created }: PagesBatchUndo): void {
    this.atomically(() => {
      for (const { id, creation_token } of created) this.discard(id, creation_token);
      if (change_id) this.revertChange(change_id);
    });
  }

  update(id: string, patch: DocumentPatch): PagesRecord {
    const current = this.get(id);
    const version = current.version + 1;
    const stored = this.stampedBody(id, current.body);
    const body = patch.body === undefined ? stored : mergeBody(stored, keepPictures(this.db, parsePagesBody(patch.body)), patch.read_version, patch.edited_blocks, version);
    const next: PagesRecord = {
      ...current,
      title: patch.title !== undefined ? patch.title.trim() : current.title,
      body: !body.body.room_checkpoint && current.body.room_checkpoint
        ? { ...body.body, room_checkpoint: current.body.room_checkpoint } : body.body,
      folder_id: patch.folder_id !== undefined
        ? normalizeFolderId(patch.folder_id, this)
        : current.folder_id,
      starred: patch.starred !== undefined ? Boolean(patch.starred) : current.starred,
      goal_id: patch.goal_id !== undefined ? normalizeGoalId(patch.goal_id) : current.goal_id,
      updated_at: new Date().toISOString(),
      version,
    };
    if (next.title === current.title && next.folder_id === current.folder_id && next.starred === current.starred
      && next.goal_id === current.goal_id
      && (patch.body === undefined || (next.body.room_checkpoint === current.body.room_checkpoint && sameBody(next.body, current.body)))) return current;
    const result = this.db.run(
      "UPDATE pages SET title = ?, body_json = ?, block_stamps_json = ?, folder_id = ?, starred = ?, goal_id = ?, updated_at = ?, version = ? WHERE id = ? AND version = ?",
      [next.title, JSON.stringify(next.body), JSON.stringify(body.stamps), next.folder_id, next.starred ? 1 : 0,
        next.goal_id,
        next.updated_at, next.version, id, current.version],
    );
    // Two writers on one Home at once (C-12): the later finds the row moved under it.
    if (result.changes !== 1) throw pagesErrors.conflict("Document changed before save", { key: "pages.error.save-conflict" });
    this.changed?.("document", id);
    return next;
  }

  /** A document's body with when each of its blocks was added and last changed. */
  private stampedBody(id: string, body: PagesBody): StampedBody {
    return { body, stamps: parseBlockStamps(this.db.get("SELECT block_stamps_json FROM pages WHERE id = ?", [id])?.block_stamps_json) };
  }

  /**
   * One document as the record placement carries to another partition (`placement.export`): what it says and its comments. Its folder,
   * Goal and pinned versions only mean something here, so the record does not carry them.
   */
  exportRecord(id: string): PlacementExport {
    const current = this.whole(id);
    const { comments, revision } = this.placementState(id, current.version);
    return { subject: { kind: PAGES_DOCUMENT_KIND, id }, revision,
      record: { title: current.title, body: current.body, starred: current.starred, created_at: current.created_at, updated_at: current.updated_at,
        version: current.version, comments, ...templateKey(current.template_key) } };
  }

  /** Replies are independent of the editor version. Thread order must be stable across a move and its compensation. */
  placementState(id: string, version: number) {
    const comments = this.db.all("SELECT body FROM page_comments WHERE page_id = ? ORDER BY created_at, thread_id", [id]).map(row => String(row.body));
    return { comments, revision: sha256Json([version, [...comments].sort()]) };
  }

  /**
   * Writes a carried document here (`placement.put`). With `targetId` (a move) it keeps its id and version, so every link and recorded
   * version still finds it; finding it already there, it accepts only the same record again (a retried move) and refuses anything else; without (a copy) it is a new document, and the same
   * request makes the same one. It arrives at the top level, with no Goal and no pinned versions: those belonged to where it came from.
   */
  putRecord(record: PlacementRecord, requestId: string, targetId?: string): PagesRecord {
    const carried = carriedDocument(record);
    if (targetId === undefined) {
      return this.importDocuments({ request_id: "copy:" + requestId, request_hash: "copy:" + sha256Json(record),
        documents: [{ title: carried.title, body: carried.body, starred: carried.starred, ...(carried.template_key ? { template_key: crypto.randomUUID() } : {}) }] })[0]!;
    }
    return this.atomically(() => {
      // An earlier attempt of the same move already put it here: only that exact record is a replay; anything written since is kept (conflict).
      if (this.db.get("SELECT 1 FROM pages WHERE id = ?", [targetId])) {
        // Compared with what this put would write (its own normalizing included), so a retry of the same move is found the same.
        if (sameCarriedRecord(this.exportRecord(targetId).record, { ...record, title: carried.title.trim(), body: carried.body },
          { rows: { comments: [] } })) return this.get(targetId);
        throw pagesErrors.conflict("Destination already has a different copy of this document", { key: "pages.error.destination-conflict" });
      }
      this.db.run("DELETE FROM page_comments WHERE page_id = ?", [targetId]);
      const written = stampBody(null, keepPictures(this.db, carried.body), carried.version);
      this.db.run("INSERT INTO pages (id, title, body_json, block_stamps_json, folder_id, starred, goal_id, created_at, updated_at, version) VALUES (?, ?, ?, ?, '', ?, '', ?, ?, ?)",
        [targetId, carried.title.trim(), JSON.stringify(written.body), JSON.stringify(written.stamps), carried.starred ? 1 : 0, carried.created_at, carried.updated_at, carried.version]);
      if (carried.template_key) this.keepTemplate(targetId, carried.template_key);
      for (const thread of carried.comments) {
        this.db.run("INSERT INTO page_comments (page_id, thread_id, body, created_at) VALUES (?, ?, ?, ?)",
          [targetId, thread.thread_id, JSON.stringify({ ...thread, page_id: targetId }), thread.messages.find(message => message.author === "user")!.created_at]);
      }
      this.changed?.("document", targetId);
      return this.get(targetId);
    });
  }

  /** Lets a document that went to another partition go from here (`placement.remove`), only while it is still the version carried. */
  removeCarried(id: string, revision: string): boolean {
    return this.atomically(() => {
      const row = this.db.get("SELECT version FROM pages WHERE id = ?", [id]);
      if (!row) return false;
      if (this.placementState(id, Number(row.version)).revision !== revision) throw pagesErrors.conflict("Document or comments changed before move", { key: "pages.error.move-conflict" });
      clearPageLedgers(this.db, id, true);
      const removed = this.db.run("DELETE FROM pages WHERE id = ? AND version = ?", [id, row.version as number]).changes === 1;
      if (removed) this.changed?.("document", id);
      return removed;
    });
  }

  /** Taken out of every list and reader with its comments, and kept to be put back by the id answered. */
  delete(id: string): string {
    return this.atomically(() => {
      const { template_key } = this.get(id), removalId = crypto.randomUUID();
      sweepRemovals(this.db);
      this.db.run("INSERT INTO page_removals (removal_id, page_id, row_json, comments_json, template_key, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        [removalId, id, JSON.stringify(this.db.get("SELECT * FROM pages WHERE id = ?", [id])),
          JSON.stringify(this.db.all("SELECT thread_id, body, created_at FROM page_comments WHERE page_id = ?", [id])), template_key ?? null, new Date().toISOString()]);
      clearPageLedgers(this.db, id, false);
      this.db.run("DELETE FROM pages WHERE id = ?", [id]);
      this.changed?.("document", id);
      return removalId;
    });
  }

  /** A deleted document as it was, at its next version. Its folder may have gone since: then it is at the top level. */
  restore(removalId: string): PagesRecord {
    return this.atomically(() => {
      const removed = this.db.get("SELECT * FROM page_removals WHERE removal_id = ?", [removalId]);
      if (!removed) throw pagesErrors.not_found("Deleted document is no longer kept", { key: "pages.error.removal-gone", args: { days: REMOVAL_RETENTION_DAYS } });
      const id = String(removed.page_id), row = JSON.parse(String(removed.row_json)) as Record<string, string | number>;
      if (this.db.get("SELECT 1 FROM pages WHERE id = ?", [id])) throw pagesErrors.conflict("Document is there again", { key: "common.error.conflict" });
      this.db.run("INSERT INTO pages (id, title, body_json, block_stamps_json, folder_id, starred, goal_id, created_at, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [id, row.title!, row.body_json!, row.block_stamps_json!, this.db.get("SELECT 1 FROM folders WHERE id = ?", [row.folder_id!]) ? row.folder_id! : "", row.starred!, row.goal_id!, row.created_at!, row.updated_at!, Number(row.version) + 1]);
      if (removed.template_key) this.keepTemplate(id, String(removed.template_key));
      for (const thread of JSON.parse(String(removed.comments_json)) as { thread_id: string; body: string; created_at: string }[])
        this.db.run("INSERT INTO page_comments (page_id, thread_id, body, created_at) VALUES (?, ?, ?, ?)", [id, thread.thread_id, thread.body, thread.created_at]);
      this.db.run("DELETE FROM page_removals WHERE removal_id = ?", [removalId]);
      this.changed?.("document", id);
      return this.get(id);
    });
  }

  /** Create a document and record a one-time creation token atomically in the ledger (C-08, Decision 88 / Ruling 28 D1). */
  createTracked(input: NewDocument): { document: PagesRecord; creation_token: string } {
    return this.atomically(() => {
      const document = this.create(input);
      return { document, creation_token: this.keepCreation(document) };
    });
  }

  /** Record a one-time creation token so only the call that made this document can discard it while unchanged (C-08, Decision 88 / Ruling 28 D1). */
  keepCreation(document: Pick<PagesRecord, "id" | "version">): string {
    return PAGE_CREATION_TOKENS.keep(this.db, document.id, document.version);
  }

  /** Keep what an edit replaced, so it can be taken back while nothing changed since; returns the change's id. */
  keepChange(before: PagesRecord, after: PagesRecord): string {
    return keepPagesChange(this.db, before, after);
  }

  /** What one kept edit did, as Markdown before and after it. It is gone once the edit was taken back, or after a while. */
  readChange(changeId: string): { title: string; before: string; after: string } {
    const row = this.db.get("SELECT page_id, before_text, after_text FROM page_changes WHERE change_id = ?", [changeId]);
    if (!row) throw pagesErrors.not_found("Edit to show was reverted or expired", { key: "pages.error.edit-expired", args: { days: CHANGE_RETENTION_DAYS } });
    return { title: pagesDisplayTitle(this.get(String(row.page_id))), before: String(row.before_text), after: String(row.after_text) };
  }

  /** Take one kept edit back: the document returns to what it was before, only if no one changed it since. */
  revertChange(changeId: string): PagesRecord {
    const row = this.db.get("SELECT page_id, to_version, before_json FROM page_changes WHERE change_id = ?", [changeId]);
    if (!row) throw pagesErrors.not_found("Edit to revert was already reverted or expired", { key: "pages.error.edit-expired", args: { days: CHANGE_RETENTION_DAYS } });
    const current = this.get(String(row.page_id));
    if (current.version !== Number(row.to_version)) throw pagesErrors.conflict("Document changed after the edit to revert", {
      key: "pages.error.revert-changed", args: { title: pagesDisplayTitle(current), version: current.version },
    });
    const before = JSON.parse(String(row.before_json)) as Pick<PagesRecord, "title" | "body" | "folder_id" | "starred" | "goal_id">;
    const restored = this.update(String(row.page_id), before);
    this.db.run("DELETE FROM page_changes WHERE change_id = ?", [changeId]);
    return restored;
  }

  /** Take back a document just created: requires the one-time creation token and deletes only while unchanged (C-08, Decision 88 / Ruling 28 D1). */
  discard(id: string, creationToken: string): void {
    this.atomically(() => {
      const createdVersion = PAGE_CREATION_TOKENS.consume(tokenDb(this.db), id, creationToken, { readCurrentVersion: created => this.untouched(id, created) });
      this.db.run("DELETE FROM page_changes WHERE page_id = ?", [id]);
      const result = this.db.run("DELETE FROM pages WHERE id = ? AND version = ?", [id, createdVersion]);
      if (result.changes !== 1) throw pagesErrors.conflict("Document changed during discard", { key: "pages.error.discard-conflict" });
      this.changed?.("document", id);
    });
  }

  /** Take back a document whose maker was only told its id: only one still at its first version, without comments. */
  discardUntouched(id: string): void {
    this.atomically(() => {
      this.untouched(id, 1);
      clearPageLedgers(this.db, id, false);
      this.db.run("DELETE FROM pages WHERE id = ?", [id]);
      this.changed?.("document", id);
    });
  }

  private untouched(id: string, created: number): number {
    const current = this.get(id);
    if (this.db.get("SELECT 1 FROM page_comments WHERE page_id = ? LIMIT 1", [id])) {
      throw pagesErrors.conflict("Cannot discard a document with comments", { key: "pages.error.discard-comments" });
    }
    if (current.version !== created) {
      throw pagesErrors.conflict("Document changed after creation", {
        key: "pages.error.discard-changed", args: { title: pagesDisplayTitle(current), version: current.version },
      });
    }
    return current.version;
  }

  extract(id: string): { document: PagesRecord; cards: number; created: PagesRecord[]; undo?: PagesBatchUndo } {
    return this.atomically(() => {
      const current = this.get(id);
      const extracted = extractFromPagesBody(current.title, current.body);
      const document = this.update(id, { body: extracted.body });
      const created = unpublishedKnowledgePages(this.db.all("SELECT title FROM pages").map(row => String(row.title)), extracted.knowledge)
        .map(page => this.create({ ...page, folder_id: current.folder_id }));
      const change = document.version === current.version ? {} : { change_id: this.keepChange(current, document) };
      return { document, cards: extracted.cards, created, ...(change.change_id || created.length ? { undo: { ...change, created: this.keepCreations(created) } } : {}) };
    });
  }

  createFolder(input: PagesCreateFolder): PagesFolder {
    const now = new Date().toISOString();
    const folder: PagesFolder = {
      id: crypto.randomUUID(),
      project_id: this.partition,
      title: (input.title ?? "").trim(),
      created_at: now,
      updated_at: now,
    };
    this.db.run("INSERT INTO folders (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
      [folder.id, folder.title, folder.created_at, folder.updated_at]);
    return folder;
  }

  getFolder(id: string): PagesFolder {
    const row = this.db.get("SELECT * FROM folders WHERE id = ?", [id]);
    if (!row) throw pagesErrors.not_found("Folder not found", { key: "pages.error.folder-not-found" });
    return fromFolderRow(row, this.partition);
  }

  updateFolder(id: string, patch: Omit<PagesUpdateFolder, "id">): PagesFolder {
    const current = this.getFolder(id);
    const next: PagesFolder = {
      ...current,
      title: patch.title !== undefined ? patch.title.trim() : current.title,
      updated_at: new Date().toISOString(),
    };
    if (next.title === current.title) return current;
    this.db.run("UPDATE folders SET title = ?, updated_at = ? WHERE id = ?", [next.title, next.updated_at, id]);
    this.changed?.("folder", id);
    return next;
  }

  /** With `made`, only the folder just made then: neither renamed nor used since. */
  deleteFolder(id: string, made?: string): PagesRemovedFolder {
    return this.atomically(() => {
      const { title, updated_at } = this.getFolder(id);
      const moved = this.db.all("SELECT id FROM pages WHERE folder_id = ?", [id]);
      if (made !== undefined && (updated_at !== made || moved.length)) throw folderChanged();
      this.db.run("UPDATE pages SET folder_id = '', version = version + 1, updated_at = ? WHERE folder_id = ?", [new Date().toISOString(), id]);
      this.db.run("DELETE FROM folders WHERE id = ?", [id]);
      for (const row of moved) this.changed?.("document", String(row.id));
      this.changed?.("folder", id);
      return { id, title, document_ids: moved.map(row => String(row.id)) };
    });
  }

  /** Takes a folder's deletion back: the same folder, holding those of its documents nobody filed elsewhere since. With `renamed`, only its name, last given then. */
  restoreFolder(removed: PagesRemovedFolder, renamed?: string): PagesFolder {
    return this.atomically(() => {
      if (renamed !== undefined) {
        if (this.getFolder(removed.id).updated_at !== renamed) throw folderChanged();
        return this.updateFolder(removed.id, { title: removed.title });
      }
      if (this.db.get("SELECT 1 FROM folders WHERE id = ?", [removed.id])) throw pagesErrors.conflict("Folder is already there", { key: "common.error.conflict" });
      const now = new Date().toISOString();
      this.db.run("INSERT INTO folders (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)", [removed.id, removed.title, now, now]);
      for (const id of removed.document_ids) {
        const moved = this.db.run("UPDATE pages SET folder_id = ?, version = version + 1, updated_at = ? WHERE id = ? AND folder_id = ''", [removed.id, now, id]);
        if (moved.changes) this.changed?.("document", id);
      }
      this.changed?.("folder", removed.id);
      return this.getFolder(removed.id);
    });
  }
}

const folderChanged = () => pagesErrors.conflict("Folder changed since", { key: "pages.error.folder-changed" });
function sweepRemovals(db: PagesSql): void {
  db.run("DELETE FROM page_removals WHERE created_at < ?", [new Date(Date.now() - REMOVAL_RETENTION_DAYS * 24 * 3600_000).toISOString()]);
}

function clearPageLedgers(db: PagesSql, id: string, includeEditorVersion: boolean): void {
  db.run("DELETE FROM page_changes WHERE page_id = ?", [id]);
  PAGE_CREATION_TOKENS.clear(db, id);
  if (includeEditorVersion) db.run("DELETE FROM pages_editor_versions WHERE id = ?", [id]);
}

function keepPagesChange(db: PagesSql, before: PagesRecord, after: PagesRecord): string {
  const changeId = crypto.randomUUID();
  const now = new Date();
  db.run("DELETE FROM page_changes WHERE created_at < ?", [new Date(now.getTime() - CHANGE_RETENTION_DAYS * 24 * 3600_000).toISOString()]);
  const text = (record: PagesRecord) => `# ${pagesDisplayTitle(record)}\n\n${extractPagesParagraphs(record.body).map(block => block.text).join("\n\n")}\n`;
  db.run("INSERT INTO page_changes(change_id, page_id, to_version, before_json, before_text, after_text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [changeId, after.id, after.version, JSON.stringify({ title: before.title, body: before.body, folder_id: before.folder_id, starred: before.starred, goal_id: before.goal_id }), text(before), text(after), now.toISOString()]);
  return changeId;
}

const templateKey = (key: string | null | undefined) => key ? { template_key: key } : {};

export function fromPageRow(row: SqlRow, partition: string, fixedOrdinal = 0): PagesRecord {
  return {
    id: String(row.id),
    project_id: partition,
    title: String(row.title),
    body: parsePagesBody(JSON.parse(String(row.body_json))),
    folder_id: String(row.folder_id ?? ""),
    starred: Boolean(row.starred),
    goal_id: String(row.goal_id ?? ""),
    fixed_ordinal: fixedOrdinal,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    version: Number(row.version),
  };
}

function fromFolderRow(row: SqlRow, partition: string): PagesFolder {
  return {
    id: String(row.id),
    project_id: partition,
    title: String(row.title),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export function normalizeGoalId(value: string | undefined): string {
  return value?.trim() ?? "";
}

function normalizeFolderId(value: string | undefined, store: PagesStore): string {
  const id = value?.trim() ?? "";
  if (!id) return "";
  store.getFolder(id);
  return id;
}

/** A carried document's record, as `exportRecord` wrote it; anything else is refused before a row is written. */
function carriedDocument(record: PlacementRecord): { title: string; body: PagesBody; starred: boolean; created_at: string; updated_at: string; version: number;
  comments: Array<Omit<PagesCommentThread, "detached">>; template_key?: string } {
  const { title, body, starred, created_at, updated_at, version, comments, template_key } = record;
  const invalid = () => pagesErrors.invalid("Invalid carried document or comment data", { key: "common.error.invalid" });
  if (typeof title !== "string" || typeof starred !== "boolean" || typeof created_at !== "string" || typeof updated_at !== "string"
    || !Number.isSafeInteger(version) || (version as number) < 1 || !Array.isArray(comments) || comments.some(comment => typeof comment !== "string")
    || (template_key !== undefined && !isUuid(template_key))) throw invalid();
  const seen = new Set<string>();
  const threads = (comments as string[]).map(comment => {
    let thread: unknown;
    try { thread = JSON.parse(comment); } catch { throw invalid(); }
    if (!isRecord(thread) || !thread.thread_id || typeof thread.thread_id !== "string" || seen.has(thread.thread_id)
      || !Number.isSafeInteger(thread.revision) || Number(thread.revision) < 1
      || !isRecord(thread.anchor) || (thread.anchor.kind !== "document" && thread.anchor.kind !== "text") || typeof thread.anchor.excerpt !== "string"
      || !Array.isArray(thread.messages) || thread.messages.some(message => !isRecord(message)
        || (message.author !== "user" && message.author !== "assistant" && message.author !== "annotation")
        || typeof message.body !== "string" || !isIsoTimestamp(message.created_at) || typeof message.request_id !== "string" || typeof message.message_id !== "string")
      || !thread.messages.some(message => message.author === "user")) throw invalid();
    seen.add(thread.thread_id);
    return thread as unknown as Omit<PagesCommentThread, "detached">;
  });
  return { title, body: parsePagesBody(body), starred, created_at, updated_at, version: version as number, comments: threads, ...templateKey(template_key as string | undefined) };
}
