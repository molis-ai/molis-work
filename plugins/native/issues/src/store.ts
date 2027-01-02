import { hasExactOwnKeys } from "@molis-ai/molis-work-contracts/platform/json";
import { Buffer } from "node:buffer";
import { randomBytes } from "node:crypto";
import { ActionError, type ActionExecutionContext, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PartitionPluginDatabaseDeclaration, PluginDatabase, PluginDatabaseReader, PluginDatabaseTransaction, PluginSqlRow, PluginSqlValue, PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginContextValue } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import type { PluginSyncCollectionDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { SyncBlobReference } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { UUID_PATTERN } from "@molis-ai/molis-work-contracts/platform/uuid";
import { createCreationTokenStore, createSyncJsonContent, definePluginSyncErrors, finishMappedPage, isIsoTimestamp, isRecord, objectSchema as object, parseJsonTupleCursor, sha256Json, sqlPlaceholders } from "@molis-ai/molis-work-plugin-sdk";
import { exceedsCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";

export const ISSUES_PLUGIN_ID = "1af96624-4c5a-46a1-a53e-e5e5c6fdb973";

/** One partition's issue records (`<partition>/libraries/<plugin_uuid>.db`): deleting a project takes its whole library. */
export const ISSUES_DATABASE: PartitionPluginDatabaseDeclaration = {
  version: 1, read_permission: "issues:read", write_permission: "issues:write",
  schema: `CREATE TABLE issues (
    id TEXT PRIMARY KEY, title TEXT NOT NULL CHECK(length(trim(title)) >= 1),
    type TEXT NOT NULL CHECK(type IN ('bug','experience','feature')), description TEXT NOT NULL,
    context_json TEXT NOT NULL, images_json TEXT NOT NULL, submitter_id TEXT NOT NULL,
    entered_via TEXT NOT NULL CHECK(entered_via IN ('manual','assistant','mcp')),
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL CHECK(version >= 1)
  ); CREATE INDEX issues_by_submitter_created ON issues(submitter_id,created_at DESC,id DESC); CREATE TABLE issue_editor_versions(id TEXT PRIMARY KEY,version INTEGER NOT NULL);
  -- One-time creation tokens for issues.discard (C-08, Decision 88 / Ruling 28 D1): binds discard to the exact creation call, owner, and version.
  CREATE TABLE issue_creations (token TEXT PRIMARY KEY, issue_id TEXT NOT NULL, submitter_id TEXT NOT NULL, created_version INTEGER NOT NULL, created_at TEXT NOT NULL);
  -- What an update or a delete replaced, for issues.restore: the fields as they were (the whole row after a delete), and a digest of what the update left.
  CREATE TABLE issue_earlier (token TEXT PRIMARY KEY, issue_id TEXT NOT NULL, submitter_id TEXT NOT NULL, was_json TEXT NOT NULL, left_digest TEXT, created_at TEXT NOT NULL);`,
};

const MIB = 1024 * 1024;
const ISSUE_IMAGE_BYTES = 2 * MIB;
const ISSUE_IMAGES_BYTES = 8 * MIB;
const DATA_URL_LENGTH = Math.ceil(ISSUE_IMAGE_BYTES / 3) * 4 + 32;
const IMAGE_DATA_URL_PREFIX_RE = /^(data:image\/(?:png|jpeg|webp);base64,)([A-Za-z0-9+/]+={0,2})$/;
const IMAGE_DATA_URL_FORMAT_RE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/u;
const IMAGE_PREFIX_ONLY_RE = /^data:image\/(png|jpeg|webp);base64,$/;

export const issueImage = object({
  name: { type: "string", minLength: 1 },
  data_url: { type: "string", maxLength: DATA_URL_LENGTH, pattern: "^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$" },
});
export type IssueImage = InferActionInput<typeof issueImage>;

/**
 * A request that carries an issue's pictures: all of them as base64, plus the text beside them. Declared on the routes that take pictures,
 * since a partition's plugin routes otherwise read at most the Host's small default (batch 108: Issues left the Home, whose routes read more).
 */
export const ISSUE_BODY_BYTES = Math.ceil(ISSUE_IMAGES_BYTES / 3) * 4 + 512 * 1024;

/** Images are owned by the issue, never external URLs or executable SVG/HTML. */
export function validateIssueImages(images: IssueImage[]): void {
  if (!Array.isArray(images)) throw new ActionError("actions.input_invalid", "Invalid issue image list", { text_key: "common.error.invalid" });
  let total = 0;
  for (const image of images) {
    if (!image || typeof image.name !== "string" || !image.name.trim()
      || Object.keys(image).some(key => key !== "name" && key !== "data_url")
      || typeof image.data_url !== "string" || image.data_url.length > DATA_URL_LENGTH) throw new ActionError("actions.input_invalid", "Invalid issue image fields or size", {
        text_key: "issues.error.image-name-size", text_args: { limit: ISSUE_IMAGE_BYTES / MIB },
      });
    const match = IMAGE_DATA_URL_FORMAT_RE.exec(image.data_url);
    if (!match) throw new ActionError("actions.input_invalid", "Unsupported issue image data URL", { text_key: "issues.error.image-type" });
    const bytes = Buffer.from(match[2]!, "base64");
    const valid = match[1] === "png" ? bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
      && bytes.toString("ascii", 12, 16) === "IHDR" && bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0
      : match[1] === "jpeg" ? bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
        && bytes.at(-2) === 255 && bytes.at(-1) === 217
        : bytes.length >= 20 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP" && bytes.readUInt32LE(4) === bytes.length - 8;
    if (!valid || bytes.toString("base64") !== match[2] || bytes.length > ISSUE_IMAGE_BYTES) throw new ActionError("actions.input_invalid", "Invalid or oversized issue image data", {
      text_key: "issues.error.image-content", text_args: { limit: ISSUE_IMAGE_BYTES / MIB },
    });
    total += bytes.length;
  }
  if (total > ISSUE_IMAGES_BYTES) throw new ActionError("actions.input_invalid", "Issue images exceed the combined size limit", {
    text_key: "issues.error.images-total", text_args: { limit: ISSUE_IMAGES_BYTES / MIB },
  });
}

// What an action takes is written here once. The Kernel checks calls against these schemas; the handlers and the store read their types from them.
export const ISSUE_TYPES = ["bug", "experience", "feature"] as const;
export const ENTERED_VIA = ["manual", "assistant", "mcp"] as const;
export type IssueType = typeof ISSUE_TYPES[number];

export const text = { type: "string" } as const, id = { type: "string", minLength: 1, maxLength: 100 } as const, version = { type: "integer", minimum: 1 } as const;
export const creationToken = { type: "string", minLength: 1, maxLength: 160, pattern: "\\S" } as const;
export const title = { type: "string", minLength: 1, pattern: "\\S" } as const, type = { enum: ISSUE_TYPES } as const;
export const description = { type: "string" } as const;
export const images = { type: "array", items: issueImage } as const;
export const cursor = { type: ["string", "null"] } as const;
/** Where the person was when they wrote it, as their page reported it (never proof of what was on screen). */
const page = object({ url: { type: ["string", "null"], maxLength: 500 }, title: { type: ["string", "null"], maxLength: 200 } });

/** The page names its draft, and the record it becomes takes that id. */
const draftId = { type: "string", pattern: UUID_PATTERN } as const;
export const draftInput = object({ draft_id: draftId, description, images, page }, ["draft_id", "description"]);
export type IssueDraft = InferActionInput<typeof draftInput>;
/** `id`: the saved record being edited. */
export const namingInput = object({ id, description, images, page }, ["description"]);
export type IssueNamingInput = InferActionInput<typeof namingInput>;
export const captureInput = object({ draft_id: { ...draftId, title: "问题草稿" }, title: { ...title, title: "标题" }, type: { ...type, title: "问题类型" } });
export type IssueCapture = InferActionInput<typeof captureInput>;
export const listInput = object({ type, id, page_size: { type: "integer", minimum: 1, maximum: 100 }, cursor }, []);
export type IssueList = InferActionInput<typeof listInput>;
export const createInput = object({ title, type, description, images }, ["title", "type", "description"]);
export type IssueCreate = InferActionInput<typeof createInput>;
export const updateInput = object({ id, title, type, description, images }, ["id"]);
export type IssueUpdate = InferActionInput<typeof updateInput>;
export const deleteInput = object({ id });
export type IssueDelete = InferActionInput<typeof deleteInput>;
export const discardInput = object({ id, creation_token: creationToken });
export type IssueDiscard = InferActionInput<typeof discardInput>;
export const restoreInput = object({ id, restore_token: creationToken });
export type IssueRestore = InferActionInput<typeof restoreInput>;

export type IssuePage = PluginContextValue<"page">;
export interface IssueContext {
  recorded_at: string;
  /** Where the person was, when the platform or the page could say and the person leaves it readable to Issues. */
  page: IssuePage | null;
  caller: { actor_id: string; audience: string };
}
export interface IssueSummary {
  id: string; title: string; type: IssueType; description: string; context: IssueContext;
  submitter_id: string; entered_via: typeof ENTERED_VIA[number]; created_at: string; updated_at: string; version: number;
  image_count: number;
}
export interface Issue extends IssueSummary { images: IssueImage[] }
/** Returned by creation paths (`issues.create`, `issues.capture`, `issues.name_draft`); `creation_token` is present only on fresh creation, never on replay/read/list. */
export interface CreatedIssue extends Issue { creation_token?: string }
/** `restore_token` takes this very change back (`issues.restore`); reads and lists never return it. */
export interface UpdatedIssue extends Issue { restore_token: string }
export type IssueListResult = Page<IssueSummary>;

function decodeRow(row: PluginSqlRow): IssueSummary {
  return { id: String(row.id), title: String(row.title), type: row.type as IssueType, description: String(row.description),
    context: JSON.parse(String(row.context_json)) as IssueContext, submitter_id: String(row.submitter_id), entered_via: row.entered_via as Issue["entered_via"],
    created_at: String(row.created_at), updated_at: String(row.updated_at), version: Number(row.version), image_count: Number(row.image_count) };
}
function checkId(value: unknown, message = "Invalid issue ID"): asserts value is string {
  if (typeof value !== "string" || [...value].length > 100 || !value.trim()) throw new ActionError("actions.input_invalid", message, { text_key: "common.error.invalid" });
}
/** What the person writes is taken whole, however long; only a missing or (for a title) blank one is refused. */
function checkFields(input: Partial<IssueCreate>): void {
  if (input.title !== undefined && !input.title.trim()) throw new ActionError("actions.input_invalid", "Issue title is blank", { text_key: "issues.error.title-invalid" });
  if (input.images !== undefined) validateIssueImages(input.images);
}

const ISSUE_CREATION_TOKENS = createCreationTokenStore({
  table: "issue_creations",
  idColumn: "issue_id",
  versionColumn: "created_version",
  scopeColumn: "submitter_id",
  errors: {
    invalidToken: () => new ActionError("actions.missing", "Issue creation token is missing or does not match", { text_key: "issues.error.undo-token-invalid" }),
    edited: () => new ActionError("actions.conflict", "Issue changed since creation", { text_key: "issues.error.undo-edited" }),
  },
});

/** What an update or a delete replaced can be put back this long. */
const EARLIER_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
const EDITED_COLUMNS = ["title", "type", "description", "images_json"] as const;
const fieldsOf = (row: PluginSqlRow, columns: readonly string[]) => Object.fromEntries(columns.map(column => [column, row[column] ?? null]));

/** Business SQL stays with Issue; this object cannot select a Home or open a database. */
export class IssueStore {
  constructor(private readonly db: PluginDatabase, private readonly owner: string) {
    if (!owner) throw new ActionError("actions.input_invalid", "Issue has no trusted personal owner", { text_key: "common.error.invalid" });
  }
  read(issueId: string, db: PluginDatabaseReader = this.db): Issue {
    checkId(issueId);
    const row = db.get("SELECT *, json_array_length(images_json) AS image_count FROM issues WHERE id = ? AND submitter_id = ?", [issueId, this.owner]);
    if (!row) throw new ActionError("actions.missing", "Issue not found", { text_key: "issues.error.issue-missing" });
    return { ...decodeRow(row), images: JSON.parse(String(row.images_json)) as IssueImage[] };
  }
  list(input: IssueList): IssueListResult {
    const limit = input.page_size ?? 50;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new ActionError("actions.input_invalid", "Issue page size must be an integer from 1 to 100", { text_key: "common.error.invalid" });
    const clauses = ["submitter_id = ?"], parameters: PluginSqlValue[] = [this.owner];
    if (input.type) { clauses.push("type = ?"); parameters.push(input.type); }
    if (input.id !== undefined) { checkId(input.id); clauses.push("id = ?"); parameters.push(input.id); }
    const after = parseJsonTupleCursor(
      input.cursor,
      raw => {
        if (!Array.isArray(raw) || raw.length !== 2 || typeof raw[0] !== "string" || !raw[0].trim()) return null;
        checkId(raw[1], "Invalid issue ID in page cursor");
        return [raw[0], raw[1]] as const;
      },
      () => { throw new ActionError("actions.input_invalid", "Invalid issue page cursor", { text_key: "common.error.invalid" }); },
    );
    if (after) { clauses.push("(created_at, id) < (?, ?)"); parameters.push(after[0], after[1]); }
    const rows = this.db.all(`SELECT id,title,type,description,context_json,submitter_id,entered_via,created_at,updated_at,version,
      json_array_length(images_json) AS image_count FROM issues WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC,id DESC LIMIT ?`, [...parameters, limit + 1]);
    return finishMappedPage(rows, limit, row => [String(row.created_at), String(row.id)], decodeRow);
  }
  /** `capture.named`: the title and type came from Issue's own model call, so the list says it was named for the person. */
  async create(input: IssueCreate, caller: ActionExecutionContext, page: IssuePage | null = null, capture?: { id: string; validate: () => void; named?: boolean }): Promise<CreatedIssue> {
    checkFields(input);
    return this.db.transaction(db => {
      capture?.validate();
      if (capture && db.get("SELECT id FROM issues WHERE id=? AND submitter_id=?", [capture.id, this.owner])) return this.read(capture.id, db);
      const now = new Date().toISOString(), issueId = capture?.id ?? crypto.randomUUID();
      const context: IssueContext = { recorded_at: now, page,
        caller: { actor_id: caller.actor_id, audience: caller.audience } };
      const entered = caller.audience === "mcp" ? "mcp" : caller.audience === "agent" || capture?.named ? "assistant" : "manual";
      db.run("INSERT INTO issues (id,title,type,description,context_json,images_json,submitter_id,entered_via,created_at,updated_at,version) VALUES (?,?,?,?,?,?,?,?,?,?,1)",
        [issueId, input.title, input.type, input.description, JSON.stringify(context), JSON.stringify(input.images ?? []), this.owner, entered, now, now]);
      const creation_token = ISSUE_CREATION_TOKENS.keep(db, issueId, 1, { scope: this.owner, createdAt: now });
      return { ...this.read(issueId, db), creation_token };
    }, { before: caller.beforeEffect });
  }
  async update(input: IssueUpdate, validate?: () => void): Promise<UpdatedIssue> {
    checkId(input.id); checkFields(input);
    if (![input.title, input.type, input.description, input.images].some(value => value !== undefined)) throw new ActionError("actions.input_invalid", "Issue update has no changes", { text_key: "issues.error.update-empty" });
    return this.db.transaction(db => {
      validate?.();
      const current = this.row(input.id, db);
      const next = { title: input.title, type: input.type, description: input.description, images_json: input.images && JSON.stringify(input.images) };
      const columns = EDITED_COLUMNS.filter(column => next[column] !== undefined);
      this.write(db, input.id, columns, next as PluginSqlRow);
      const restore_token = this.keepEarlier(db, input.id, fieldsOf(current, columns), sha256Json(fieldsOf(next as PluginSqlRow, columns)));
      return { ...this.read(input.id, db), restore_token };
    });
  }
  private row(issueId: string, db: PluginDatabaseReader): PluginSqlRow {
    this.read(issueId, db);
    return db.get(`SELECT ${SYNC_COLUMNS.join(",")} FROM issues WHERE id=? AND submitter_id=?`, [issueId, this.owner])!;
  }
  private write(db: PluginDatabaseTransaction, issueId: string, columns: readonly string[], values: PluginSqlRow): void {
    db.run(`UPDATE issues SET ${columns.map(column => `${column}=?`).join(",")},updated_at=?,version=version+1 WHERE id=? AND submitter_id=?`,
      [...columns.map(column => values[column] as PluginSqlValue), new Date().toISOString(), issueId, this.owner]);
  }
  private keepEarlier(db: PluginDatabaseTransaction, issueId: string, was: PluginSqlRow, left: string | null): string {
    const now = Date.now(), token = randomBytes(32).toString("base64url");
    db.run("DELETE FROM issue_earlier WHERE created_at < ?", [new Date(now - EARLIER_KEPT_MS).toISOString()]);
    db.run("INSERT INTO issue_earlier (token,issue_id,submitter_id,was_json,left_digest,created_at) VALUES (?,?,?,?,?,?)",
      [token, issueId, this.owner, JSON.stringify(was), left, new Date(now).toISOString()]);
    return token;
  }
  /** Puts back what one update or delete replaced, once, and only while the fields it changed (or the absence it left) still stand. */
  async restore(input: IssueRestore): Promise<Issue> {
    checkId(input.id);
    return this.db.transaction(db => {
      const kept = db.get("SELECT was_json,left_digest FROM issue_earlier WHERE token=? AND issue_id=? AND submitter_id=?", [input.restore_token, input.id, this.owner]);
      if (!kept) throw new ActionError("actions.missing", "Issue restore token is missing or does not match", { text_key: "issues.error.undo-token-invalid" });
      const was = JSON.parse(String(kept.was_json)) as PluginSqlRow;
      const changed = () => new ActionError("actions.conflict", "Issue changed since", { text_key: "issues.error.restore-changed" });
      if (kept.left_digest === null) {
        if (db.get("SELECT id FROM issues WHERE id=?", [input.id])) throw changed();
        const high = db.get("SELECT version FROM issue_editor_versions WHERE id=?", [input.id]);
        const back: PluginSqlRow = { ...was, version: Math.max(Number(was.version), Number(high?.version ?? 0)) + 1 };
        db.run(`INSERT INTO issues (${SYNC_COLUMNS.join(",")}) VALUES (${sqlPlaceholders(SYNC_COLUMNS.length)})`, SYNC_COLUMNS.map(column => back[column] as PluginSqlValue));
      } else {
        const columns = Object.keys(was);
        if (sha256Json(fieldsOf(this.row(input.id, db), columns)) !== kept.left_digest) throw changed();
        this.write(db, input.id, columns, was);
      }
      db.run("DELETE FROM issue_earlier WHERE token=?", [input.restore_token]);
      return this.read(input.id, db);
    });
  }
  /** Takes back a record nobody has changed since it was made using its one-time creation token (C-08, Decision 88 / Ruling 28 D1). */
  async discard(input: IssueDiscard): Promise<{ id: string; discarded: true }> {
    checkId(input.id);
    return this.db.transaction(db => {
      const createdVersion = ISSUE_CREATION_TOKENS.consume(db, input.id, input.creation_token, {
        scope: this.owner,
        readCurrentVersion: () => this.read(input.id, db).version,
      });
      if (Number(db.run("DELETE FROM issues WHERE id=? AND submitter_id=? AND version=?", [input.id, this.owner, createdVersion]).changes) !== 1) {
        throw new ActionError("actions.conflict", "Issue no longer matches its creation version", { text_key: "issues.error.undo-edited" });
      }
      return { id: input.id, discarded: true };
    });
  }
  async delete(input: IssueDelete): Promise<{ id: string; deleted: true; restore_token: string; title: string }> {
    checkId(input.id);
    return this.db.transaction(db => {
      const kept = this.row(input.id, db), restore_token = this.keepEarlier(db, input.id, kept, null);
      ISSUE_CREATION_TOKENS.clear(db, input.id, this.owner);
      db.run("DELETE FROM issues WHERE id=? AND submitter_id=?", [input.id, this.owner]);
      return { id: input.id, deleted: true, restore_token, title: String(kept.title) };
    });
  }
}

const syncError = definePluginSyncErrors("issues", {
  "issues.error.scope_other_user": "issues.error.scope-other-user",
  "issues.error.sync_image_encoding": "issues.error.sync-image-encoding",
  "issues.error.sync_image_format": "issues.error.sync-image-format",
  "issues.error.sync_image_ref": "issues.error.sync-image-ref",
  "issues.error.sync_images_invalid": "issues.error.sync-images-invalid",
  "issues.error.sync_invalid": "issues.error.sync-invalid",
  "issues.error.sync_scope": "issues.error.sync-scope",
} as const);

const SYNC_COLUMNS = [
  "id", "title", "type", "description", "context_json", "images_json",
  "submitter_id", "entered_via", "created_at", "updated_at", "version",
] as const;
type SyncRow = Record<string, string | number | null>;

function syncInvalid(reason: Parameters<typeof syncError>[1] = "issues.error.sync_invalid", code: Parameters<typeof syncError>[0] = "invalid"): never {
  throw syncError(code, reason);
}
function syncObject(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) syncInvalid();
  return value;
}
function syncParse(value: unknown): unknown {
  if (typeof value !== "string") syncInvalid();
  try { return JSON.parse(value); } catch { return syncInvalid(); }
}

function validateSyncRow(value: unknown, issueId: string, owner: string, spaceId: string): SyncRow {
  const envelope = syncObject(value);
  if (!hasExactOwnKeys(envelope, ["format", "spaceId", "record"])) syncInvalid();
  if (envelope.format !== 1 || envelope.spaceId !== spaceId) syncInvalid("issues.error.sync_scope", "scope");
  const row = syncObject(envelope.record) as SyncRow;
  if (!hasExactOwnKeys(row, SYNC_COLUMNS)) syncInvalid();
  if (row.id !== issueId || row.submitter_id !== owner || typeof row.title !== "string"
    || !row.title.trim() || typeof row.description !== "string" || !(ISSUE_TYPES as readonly string[]).includes(String(row.type))
    || !(ENTERED_VIA as readonly string[]).includes(String(row.entered_via))
    || !Number.isSafeInteger(row.version) || Number(row.version) < 1
    || !isIsoTimestamp(row.created_at) || !isIsoTimestamp(row.updated_at)) syncInvalid();
  const context = syncObject(syncParse(row.context_json));
  if (!hasExactOwnKeys(context, ["recorded_at", "page", "caller"])) syncInvalid();
  if (!isIsoTimestamp(context.recorded_at)) syncInvalid();
  const actor = syncObject(context.caller);
  if (!hasExactOwnKeys(actor, ["actor_id", "audience"])) syncInvalid();
  if (typeof actor.actor_id !== "string" || !actor.actor_id || actor.actor_id.length > 200
    || typeof actor.audience !== "string" || actor.audience.length > 40) syncInvalid();
  if (context.page !== null) {
    const reported = syncObject(context.page);
    if (!hasExactOwnKeys(reported, ["url", "title", "provenance"])) syncInvalid();
    if ((reported.url !== null && (typeof reported.url !== "string" || exceedsCharacters(reported.url, 2048)))
      || (reported.title !== null && (typeof reported.title !== "string" || exceedsCharacters(reported.title, 500)))
      || !["host_snapshot", "client_reported"].includes(String(reported.provenance))) syncInvalid();
  }
  try { validateIssueImages(syncParse(row.images_json) as IssueImage[]); } catch { syncInvalid("issues.error.sync_images_invalid"); }
  return row;
}

export const issuesTracking: PluginSyncCollectionDefinition["tracking"] = [{
  table: "issues", key: [{ literal: "issue" }, { column: "id" }],
  where: [{ column: "submitter_id", op: "eq", value: { actorId: true } }],
  revision: { table: "issue_editor_versions", key: [{ column: "id", rowColumn: "id" }], column: "version", rowColumn: "version" },
}];

export function issuesCollection(projectId: string): PluginSyncCollectionDefinition {
  return {
    statusScope: "library",
    tracking: issuesTracking,
    create(db, context) {
      const owner = context.actorId;
      const decodeKey = (key: string): string => {
        let parts: unknown;
        try { parts = JSON.parse(key); } catch { return syncInvalid(); }
        if (!Array.isArray(parts) || parts.length !== 2 || parts[0] !== "issue"
          || typeof parts[1] !== "string" || !parts[1].trim() || exceedsCharacters(parts[1], 100)) syncInvalid();
        return parts[1] as string;
      };
      return {
        authorizeKey(key) { decodeKey(key); context.authorize(); context.project(projectId); },
        canUpload(key) { decodeKey(key); return context.canUploadProject(projectId) !== false; },
        belongsToProject(key, target) { decodeKey(key); return target === projectId; },
        read(key) {
          const issueId = decodeKey(key);
          const row = db.prepare("SELECT * FROM issues WHERE id=? AND submitter_id=?").get(issueId, owner) as SyncRow | undefined;
          if (!row) return null;
          const value = { format: 1, spaceId: context.spaceId, record: row };
          validateSyncRow(value, issueId, owner, context.spaceId);
          return value;
        },
        apply(key, value) {
          const issueId = decodeKey(key);
          if (value === null) {
            db.prepare("DELETE FROM issue_creations WHERE issue_id=? AND submitter_id=?").run(issueId, owner);
            db.prepare("DELETE FROM issues WHERE id=? AND submitter_id=?").run(issueId, owner);
            return;
          }
          const row = validateSyncRow(value, issueId, owner, context.spaceId);
          const current = db.prepare("SELECT submitter_id,version FROM issues WHERE id=?").get(issueId) as { submitter_id: string; version: number } | undefined;
          if (current && current.submitter_id !== owner) syncInvalid("issues.error.scope_other_user", "scope");
          const high = db.prepare("SELECT version FROM issue_editor_versions WHERE id=?").get(issueId) as { version: number } | undefined;
          row.version = Math.max(Number(row.version), current?.version ?? 0, high?.version ?? 0) + 1;
          db.prepare("INSERT INTO issues (" + SYNC_COLUMNS.join(",") + ") VALUES (" + sqlPlaceholders(SYNC_COLUMNS.length)
            + ") ON CONFLICT(id) DO UPDATE SET " + SYNC_COLUMNS.filter(column => column !== "id").map(column => column + "=excluded." + column).join(","))
            .run(...SYNC_COLUMNS.map(column => row[column] as string | number | null));
        },
      };
    },
  };
}

/** Only the Issue owner's declared image column is projected; unrelated JSON is never searched for files. */
export function createIssueSyncContent(context: { spaceId: string; authorize(): void }) {
  return createSyncJsonContent({
    ...context,
    project(_key, input, put) {
      const value = input as { spaceId?: unknown; record?: { images_json?: unknown } };
      if (value.spaceId !== context.spaceId || typeof value.record?.images_json !== "string") throw syncError("invalid", "issues.error.sync_image_format");
      const imgs = JSON.parse(value.record.images_json) as { name: string; data_url: string }[];
      value.record.images_json = imgs.map(image => {
        const match = IMAGE_DATA_URL_PREFIX_RE.exec(image.data_url);
        if (!match) throw syncError("invalid", "issues.error.sync_image_encoding");
        const bytes = Buffer.from(match[2]!, "base64");
        if (bytes.toString("base64") !== match[2]) throw syncError("invalid", "issues.error.sync_image_encoding");
        return { name: image.name, prefix: match[1], file: put(bytes) };
      });
      return value;
    },
    async restore(_key, input, read) {
      const value = input as { spaceId?: unknown; record?: { images_json?: unknown } };
      if (value.spaceId !== context.spaceId || !value.record || !Array.isArray(value.record.images_json)) throw syncError("invalid", "issues.error.sync_image_format");
      const imgs = [];
      for (const row of value.record.images_json as { name: string; prefix: string; file: SyncBlobReference }[]) {
        if (Object.keys(row).sort().join(",") !== "file,name,prefix" || typeof row.name !== "string" || !IMAGE_PREFIX_ONLY_RE.test(row.prefix)) throw syncError("invalid", "issues.error.sync_image_ref");
        imgs.push({ name: row.name, data_url: row.prefix + Buffer.from(await read(row.file)).toString("base64") });
      }
      value.record.images_json = JSON.stringify(imgs);
      return value;
    },
  });
}

export const issuesSync: PluginSyncDeclaration = {
  protocol_version: 1,
  // R8 owner catalog. The collection declares its keys, conflict rule and supported activation here.
  collections: [{
    id: "issues",
    adapter: { projection: "owner", conflict: "keep-both", location: { surface: ISSUES_PLUGIN_ID, project: false, record: 1 } },
    title: "Issue 记录", schema_version: 1, requires: [], tracking: issuesTracking,
    subjects: [{ kind: "issue", table: "issues", id: "id", revision: "version" }],
  }],
};
