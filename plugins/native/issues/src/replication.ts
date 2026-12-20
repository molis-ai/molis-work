import { ISSUES_PLUGIN_ID } from "./actions.js";
import { exceedsCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { syncError } from './sync-errors.js';
import type { PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginSyncCollectionDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import { validateIssueImages, type IssueImage } from "./images.js";


const columns = [
  "id", "title", "type", "description", "context_json", "images_json",
  "submitter_id", "entered_via", "created_at", "updated_at", "version",
] as const;
type Row = Record<string, string | number | null>;

export const issuesTracking: PluginSyncCollectionDefinition["tracking"] = [{table:"issues", key:[{literal:"issue"},{column:"id"}],
  where:[{column:"submitter_id",op:"eq",value:{actorId:true}}],
  revision:{table:"issue_editor_versions",key:[{column:"id",rowColumn:"id"}],column:"version",rowColumn:"version"}}];

export function issuesCollection(projectId: string): PluginSyncCollectionDefinition {
 return {
  statusScope: "library",
  tracking: issuesTracking,
  create(db, context) {
  const owner=context.actorId;
  const decode = (key: string): string => {
    let parts: unknown;
    try { parts = JSON.parse(key); } catch { return invalid(); }
    if (!Array.isArray(parts) || parts.length !== 2 || parts[0] !== "issue" ||
      typeof parts[1] !== "string" || !parts[1].trim() || exceedsCharacters(parts[1], 100)) invalid();
    return parts[1] as string;
  };
  return {
    authorizeKey(key){decode(key);context.authorize();context.project(projectId);},
    canUpload(key){decode(key);return context.canUploadProject(projectId)!==false;},
    belongsToProject(key, target) { decode(key); return target === projectId; },
    read(key) {
      const id = decode(key);
      const row = db.prepare("SELECT * FROM issues WHERE id=? AND submitter_id=?").get(id, owner) as Row | undefined;
      if (!row) return null;
      const value = { format: 1, spaceId: context.spaceId, record: row };
      validate(value, id, owner, context.spaceId);
      return value;
    },
    apply(key, value) {
      const id = decode(key);
      if (value === null) {
        db.prepare("DELETE FROM issue_creations WHERE issue_id=? AND submitter_id=?").run(id, owner);
        db.prepare("DELETE FROM issues WHERE id=? AND submitter_id=?").run(id, owner);
        return;
      }
      const row = validate(value, id, owner, context.spaceId);
      const current = db.prepare("SELECT submitter_id,version FROM issues WHERE id=?").get(id) as { submitter_id: string; version: number } | undefined;
      if (current && current.submitter_id !== owner) invalid("issues.error.scope_other_user", "scope");
      const high = db.prepare("SELECT version FROM issue_editor_versions WHERE id=?").get(id) as { version: number } | undefined;
      row.version = Math.max(Number(row.version), current?.version ?? 0, high?.version ?? 0) + 1;
      db.prepare("INSERT INTO issues (" + columns.join(",") + ") VALUES (" + columns.map(() => "?").join(",") +
        ") ON CONFLICT(id) DO UPDATE SET " + columns.filter(column => column !== "id").map(column => column + "=excluded." + column).join(","))
        .run(...columns.map(column => row[column] as string | number | null));
    },
  };
 } };
}

function validate(value: unknown, id: string, owner: string, spaceId: string): Row {
  const envelope = object(value);
  exact(envelope, ["format", "spaceId", "record"]);
  if (envelope.format !== 1 || envelope.spaceId !== spaceId) invalid("issues.error.sync_scope", "scope");
  const row = object(envelope.record) as Row;
  exact(row, columns);
  if (row.id !== id || row.submitter_id !== owner || typeof row.title !== "string" ||
    !row.title.trim() || typeof row.description !== "string" || !["bug", "experience", "feature"].includes(String(row.type)) ||
    !["manual", "assistant", "mcp"].includes(String(row.entered_via)) ||
    !Number.isSafeInteger(row.version) || Number(row.version) < 1 ||
    !stamp(row.created_at) || !stamp(row.updated_at)) invalid();
  const context = object(parse(row.context_json));
  exact(context, ["recorded_at", "page", "caller"]);
  if (!stamp(context.recorded_at)) invalid();
  const actor = object(context.caller);
  exact(actor, ["actor_id", "audience"]);
  if (typeof actor.actor_id !== "string" || !actor.actor_id || actor.actor_id.length > 200 ||
    typeof actor.audience !== "string" || actor.audience.length > 40) invalid();
  if (context.page !== null) {
    const page = object(context.page);
    exact(page, ["url", "title", "provenance"]);
    if ((page.url !== null && (typeof page.url !== "string" || exceedsCharacters(page.url, 2048))) ||
      (page.title !== null && (typeof page.title !== "string" || exceedsCharacters(page.title, 500))) ||
      !["host_snapshot", "client_reported"].includes(String(page.provenance))) invalid();
  }
  const images = parse(row.images_json);
  try { validateIssueImages(images as IssueImage[]); } catch { invalid("issues.error.sync_images_invalid"); }
  return row;
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}
function exact(row: Record<string, unknown>, keys: readonly string[]): void {
  if (Object.keys(row).length !== keys.length || keys.some(key => !Object.hasOwn(row, key))) invalid();
}
function parse(value: unknown): unknown {
  if (typeof value !== "string") invalid();
  try { return JSON.parse(value); } catch { return invalid(); }
}
function stamp(value: unknown): boolean { return typeof value === "string" && Number.isFinite(Date.parse(value)); }
function invalid(reason: Parameters<typeof syncError>[1] = "issues.error.sync_invalid", code: Parameters<typeof syncError>[0] = "invalid"): never {
  throw syncError(code, reason);
}

export const issuesSync: PluginSyncDeclaration = {
  protocol_version: 1,
  // R8 owner catalog. The collection declares its keys, conflict rule and supported activation here.
  collections: [{ id: "issues",
      adapter: { projection: "owner", conflict: "keep-both", location: { surface: ISSUES_PLUGIN_ID, project: false, record: 1 } },
      title: "Issue 记录", schema_version: 1, requires: [], tracking: issuesTracking }],
};
