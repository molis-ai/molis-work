import { Buffer } from "node:buffer";
import { randomBytes } from "node:crypto";
import { ActionError, type ActionExecutionContext, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PartitionPluginDatabaseDeclaration, PluginDatabase, PluginDatabaseReader, PluginSqlRow, PluginSqlValue, PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginSyncCollectionDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { SyncBlobReference } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { UUID_PATTERN } from "@molis-ai/molis-work-contracts/platform/uuid";
import { createSyncJsonContent, definePluginSyncErrors, objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";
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
  CREATE TABLE issue_creations (token TEXT PRIMARY KEY, issue_id TEXT NOT NULL, submitter_id TEXT NOT NULL, created_version INTEGER NOT NULL, created_at TEXT NOT NULL);`,
};

const MIB = 1024 * 1024;
export const ISSUE_IMAGE_LIMIT = 6;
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
  if (!Array.isArray(images) || images.length > ISSUE_IMAGE_LIMIT) throw new ActionError("actions.input_invalid", "Invalid issue image list or count", {
    text_key: "issues.error.images-limit", text_args: { limit: ISSUE_IMAGE_LIMIT },
  });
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
export const images = { type: "array", maxItems: ISSUE_IMAGE_LIMIT, items: issueImage } as const;
export const cursor = { type: ["string", "null"] } as const;
/** Where the person was when they wrote it, as their page reported it (never proof of what was on screen). */
const page = object({ url: { type: ["string", "null"], maxLength: 500 }, title: { type: ["string", "null"], maxLength: 200 } });

/** The page names its draft, and the record it becomes takes that id. */
const draftId = { type: "string", pattern: UUID_PATTERN } as const;
export const draftInput = object({ draft_id: draftId, description, images, page }, ["draft_id", "description"]);
export type IssueDraft = InferActionInput<typeof draftInput>;
export const namingInput = object({ description, images, page }, ["description"]);
export type IssueNamingInput = InferActionInput<typeof namingInput>;
export const captureInput = object({ draft_id: { ...draftId, title: "录入草稿" }, title: { ...title, title: "标题" }, type: { ...type, title: "问题类型" } });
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

export interface IssueContext {
  recorded_at: string;
  page: { url: string | null; title: string | null; provenance: "host_snapshot" | "client_reported" } | null;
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
    if (input.cursor != null) {
      let key: unknown;
      try { key = JSON.parse(input.cursor); } catch { throw new ActionError("actions.input_invalid", "Issue page cursor is not JSON", { text_key: "common.error.invalid" }); }
      if (!Array.isArray(key) || key.length !== 2 || typeof key[0] !== "string" || !key[0].trim()) throw new ActionError("actions.input_invalid", "Invalid issue page cursor", { text_key: "common.error.invalid" });
      const [createdAt, issueId] = key;
      checkId(issueId, "Invalid issue ID in page cursor");
      clauses.push("(created_at, id) < (?, ?)"); parameters.push(createdAt, issueId);
    }
    const rows = this.db.all(`SELECT id,title,type,description,context_json,submitter_id,entered_via,created_at,updated_at,version,
      json_array_length(images_json) AS image_count FROM issues WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC,id DESC LIMIT ?`, [...parameters, limit + 1]).map(decodeRow);
    const items = rows.slice(0, limit), last = items.at(-1);
    return { items, next_cursor: rows.length > limit && last ? JSON.stringify([last.created_at, last.id]) : null };
  }
  /** `capture.named`: the title and type came from Issue's own model call, so the list says it was named for the person. */
  async create(input: IssueCreate, caller: ActionExecutionContext, capture?: { id: string; validate: () => void; named?: boolean }): Promise<CreatedIssue> {
    checkFields(input);
    return this.db.transaction(caller.beforeEffect, db => {
      capture?.validate();
      if (capture && db.get("SELECT id FROM issues WHERE id=? AND submitter_id=?", [capture.id, this.owner])) return this.read(capture.id, db);
      const now = new Date().toISOString(), issueId = capture?.id ?? crypto.randomUUID();
      const context: IssueContext = { recorded_at: now, page: caller.page_context ? { ...caller.page_context } : null,
        caller: { actor_id: caller.actor_id, audience: caller.audience } };
      const entered = caller.audience === "mcp" ? "mcp" : caller.audience === "agent" || capture?.named ? "assistant" : "manual";
      db.run("INSERT INTO issues (id,title,type,description,context_json,images_json,submitter_id,entered_via,created_at,updated_at,version) VALUES (?,?,?,?,?,?,?,?,?,?,1)",
        [issueId, input.title, input.type, input.description, JSON.stringify(context), JSON.stringify(input.images ?? []), this.owner, entered, now, now]);
      const creation_token = randomBytes(32).toString("base64url");
      db.run("INSERT INTO issue_creations (token, issue_id, submitter_id, created_version, created_at) VALUES (?,?,?,?,?)",
        [creation_token, issueId, this.owner, 1, now]);
      return { ...this.read(issueId, db), creation_token };
    });
  }
  async update(input: IssueUpdate, caller: ActionExecutionContext, validate?: () => void): Promise<Issue> {
    checkId(input.id); checkFields(input);
    if (![input.title, input.type, input.description, input.images].some(value => value !== undefined)) throw new ActionError("actions.input_invalid", "Issue update has no changes", { text_key: "issues.error.update-empty" });
    return this.db.transaction(caller.beforeEffect, db => {
      validate?.();
      const current = this.read(input.id, db);
      db.run("UPDATE issues SET title=?,type=?,description=?,images_json=?,updated_at=?,version=version+1 WHERE id=? AND submitter_id=?",
        [input.title ?? current.title, input.type ?? current.type, input.description ?? current.description, JSON.stringify(input.images ?? current.images), new Date().toISOString(), input.id, this.owner]);
      return this.read(input.id, db);
    });
  }
  /** Takes back a record nobody has changed since it was made using its one-time creation token (C-08, Decision 88 / Ruling 28 D1). */
  async discard(input: IssueDiscard, caller: ActionExecutionContext): Promise<{ id: string; discarded: true }> {
    checkId(input.id);
    return this.db.transaction(caller.beforeEffect, db => {
      const row = db.get("SELECT issue_id, submitter_id, created_version FROM issue_creations WHERE token = ?", [input.creation_token]);
      if (!row || String(row.issue_id) !== input.id || String(row.submitter_id) !== this.owner) {
        throw new ActionError("actions.missing", "Issue creation token is missing or does not match", { text_key: "issues.error.undo-token-invalid" });
      }
      const current = this.read(input.id, db);
      const createdVersion = Number(row.created_version);
      if (current.version !== createdVersion) {
        throw new ActionError("actions.conflict", "Issue changed since creation", { text_key: "issues.error.undo-edited" });
      }
      const consumed = db.run("DELETE FROM issue_creations WHERE token = ? AND issue_id = ? AND submitter_id = ?", [input.creation_token, input.id, this.owner]);
      if (Number(consumed.changes) !== 1) {
        throw new ActionError("actions.missing", "Issue creation token could not be consumed", { text_key: "issues.error.undo-token-invalid" });
      }
      if (Number(db.run("DELETE FROM issues WHERE id=? AND submitter_id=? AND version=?", [input.id, this.owner, createdVersion]).changes) !== 1) {
        throw new ActionError("actions.conflict", "Issue no longer matches its creation version", { text_key: "issues.error.undo-edited" });
      }
      return { id: input.id, discarded: true };
    });
  }
  async delete(input: IssueDelete, caller: ActionExecutionContext): Promise<{ id: string; deleted: true }> {
    checkId(input.id);
    return this.db.transaction(caller.beforeEffect, db => {
      this.read(input.id, db);
      db.run("DELETE FROM issue_creations WHERE issue_id=? AND submitter_id=?", [input.id, this.owner]);
      db.run("DELETE FROM issues WHERE id=? AND submitter_id=?", [input.id, this.owner]);
      return { id: input.id, deleted: true };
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
  if (!value || typeof value !== "object" || Array.isArray(value)) syncInvalid();
  return value as Record<string, unknown>;
}
function syncExact(row: Record<string, unknown>, keys: readonly string[]): void {
  if (Object.keys(row).length !== keys.length || keys.some(key => !Object.hasOwn(row, key))) syncInvalid();
}
function syncParse(value: unknown): unknown {
  if (typeof value !== "string") syncInvalid();
  try { return JSON.parse(value); } catch { return syncInvalid(); }
}
const isStamp = (value: unknown): boolean => typeof value === "string" && Number.isFinite(Date.parse(value));

function validateSyncRow(value: unknown, issueId: string, owner: string, spaceId: string): SyncRow {
  const envelope = syncObject(value);
  syncExact(envelope, ["format", "spaceId", "record"]);
  if (envelope.format !== 1 || envelope.spaceId !== spaceId) syncInvalid("issues.error.sync_scope", "scope");
  const row = syncObject(envelope.record) as SyncRow;
  syncExact(row, SYNC_COLUMNS);
  if (row.id !== issueId || row.submitter_id !== owner || typeof row.title !== "string"
    || !row.title.trim() || typeof row.description !== "string" || !(ISSUE_TYPES as readonly string[]).includes(String(row.type))
    || !(ENTERED_VIA as readonly string[]).includes(String(row.entered_via))
    || !Number.isSafeInteger(row.version) || Number(row.version) < 1
    || !isStamp(row.created_at) || !isStamp(row.updated_at)) syncInvalid();
  const context = syncObject(syncParse(row.context_json));
  syncExact(context, ["recorded_at", "page", "caller"]);
  if (!isStamp(context.recorded_at)) syncInvalid();
  const actor = syncObject(context.caller);
  syncExact(actor, ["actor_id", "audience"]);
  if (typeof actor.actor_id !== "string" || !actor.actor_id || actor.actor_id.length > 200
    || typeof actor.audience !== "string" || actor.audience.length > 40) syncInvalid();
  if (context.page !== null) {
    const reported = syncObject(context.page);
    syncExact(reported, ["url", "title", "provenance"]);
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
          db.prepare("INSERT INTO issues (" + SYNC_COLUMNS.join(",") + ") VALUES (" + SYNC_COLUMNS.map(() => "?").join(",")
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
  }],
};
