import { randomBytes } from "node:crypto";
import { ActionError, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabase, PluginDatabaseReader, PluginSqlRow, PluginSqlValue } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginContextValue } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { IssueCreate, IssueDelete, IssueDiscard, IssueList, IssueType, IssueUpdate } from "./action-schema.js";
import { validateIssueImages, type IssueImage } from "./images.js";
export { ISSUES_DATABASE } from "./database.js";
export type { IssueImage } from "./images.js";

export type IssuePage = PluginContextValue<"page">;
export interface IssueContext {
  recorded_at: string;
  /** Where the person was, when the platform or the page could say and the person leaves it readable to Issues. */
  page: IssuePage | null;
  caller: { actor_id: string; audience: string };
}
export interface IssueSummary {
  id: string; title: string; type: IssueType; description: string; context: IssueContext;
  submitter_id: string; entered_via: "manual" | "assistant" | "mcp"; created_at: string; updated_at: string; version: number;
  image_count: number;
}
export interface Issue extends IssueSummary { images: IssueImage[] }
/** Returned by creation paths (`issues.create`, `issues.capture`, `issues.name_draft`); `creation_token` is present only on fresh creation, never on replay/read/list. */
export interface CreatedIssue extends Issue { creation_token?: string }
export type IssueListResult = Page<IssueSummary>;

function decode(row: PluginSqlRow): IssueSummary {
  return { id: String(row.id), title: String(row.title), type: row.type as IssueType, description: String(row.description),
    context: JSON.parse(String(row.context_json)) as IssueContext, submitter_id: String(row.submitter_id), entered_via: row.entered_via as Issue["entered_via"],
    created_at: String(row.created_at), updated_at: String(row.updated_at), version: Number(row.version), image_count: Number(row.image_count) };
}
function checkId(value: unknown, message = "Invalid issue ID"): asserts value is string {
  if (typeof value !== "string" || [...value].length > 100 || !value.trim()) throw new ActionError("actions.input_invalid", message, { text_key: "common.error.invalid" });
}
/** What the person writes is taken whole, however long; only a missing or (for a title) blank one is refused. */
function fields(input: Partial<IssueCreate>): void {
  if (input.title !== undefined && !input.title.trim()) throw new ActionError("actions.input_invalid", "Issue title is blank", { text_key: "issues.error.title-invalid" });
  if (input.images !== undefined) validateIssueImages(input.images);
}

/** Business SQL stays with Issue; this object cannot select a Home or open a database. */
export class IssueStore {
  constructor(private readonly db: PluginDatabase, private readonly owner: string) {
    if (!owner) throw new Error("Issue has no trusted personal owner");
  }
  read(id: string, db: PluginDatabaseReader = this.db): Issue {
    checkId(id);
    const row = db.get("SELECT *, json_array_length(images_json) AS image_count FROM issues WHERE id = ? AND submitter_id = ?", [id, this.owner]);
    if (!row) throw new ActionError("actions.missing", "Issue not found", { text_key: "issues.error.issue-missing" });
    return { ...decode(row), images: JSON.parse(String(row.images_json)) as IssueImage[] };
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
      json_array_length(images_json) AS image_count FROM issues WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC,id DESC LIMIT ?`, [...parameters, limit + 1]).map(decode);
    const items = rows.slice(0, limit), last = items.at(-1);
    return { items, next_cursor: rows.length > limit && last ? JSON.stringify([last.created_at, last.id]) : null };
  }
  /** `capture.named`: the title and type came from Issue's own model call, so the list says it was named for the person. */
  async create(input: IssueCreate, caller: ActionExecutionContext, page: IssuePage | null = null, capture?: { id: string; validate: () => void; named?: boolean }): Promise<CreatedIssue> {
    fields(input);
    return this.db.transaction(caller.beforeEffect, db => {
      capture?.validate();
      if (capture && db.get("SELECT id FROM issues WHERE id=? AND submitter_id=?", [capture.id, this.owner])) return this.read(capture.id, db);
      const now = new Date().toISOString(), id = capture?.id ?? crypto.randomUUID();
      const context: IssueContext = { recorded_at: now, page,
        caller: { actor_id: caller.actor_id, audience: caller.audience } };
      const entered = caller.audience === "mcp" ? "mcp" : caller.audience === "agent" || capture?.named ? "assistant" : "manual";
      db.run("INSERT INTO issues (id,title,type,description,context_json,images_json,submitter_id,entered_via,created_at,updated_at,version) VALUES (?,?,?,?,?,?,?,?,?,?,1)",
        [id, input.title, input.type, input.description, JSON.stringify(context), JSON.stringify(input.images ?? []), this.owner, entered, now, now]);
      const creation_token = randomBytes(32).toString("base64url");
      db.run("INSERT INTO issue_creations (token, issue_id, submitter_id, created_version, created_at) VALUES (?,?,?,?,?)",
        [creation_token, id, this.owner, 1, now]);
      return { ...this.read(id, db), creation_token };
    });
  }
  async update(input: IssueUpdate, caller: ActionExecutionContext, validate?: () => void): Promise<Issue> {
    checkId(input.id); fields(input);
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
