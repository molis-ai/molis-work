import { syncError } from './sync-errors.js';
import { compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import { exceedsCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { PagesBody } from "./contract.js";
import { parsePagesBody } from "./document.js";
interface Folder { id: string; title: string; created_at: string; updated_at: string }
interface Document extends Folder {
  body: PagesBody; folder_id: string; starred: boolean; goal_id: string;
  artifact_id: string; artifact_version: number;
}
interface Payload { folders: Folder[]; documents: Document[] }
const PORTABLE_URL = /^(https?:\/\/|mailto:|#|data:image\/(png|jpeg|gif|webp);base64,)/i;
const CONTROL_OR_SPACE = /[\u0000-\u001f\u007f\s\\]/u;

export function parsePayload(input: unknown, projectId?: string): Payload {
  let encoded: string;
  try { encoded = JSON.stringify(input); } catch { invalid("pages.error.sync_snapshot_json_invalid"); }
  if (!encoded) invalid("pages.error.sync_snapshot_missing");
  const object = record(JSON.parse(encoded), ["folders", "documents"]);
  if (!Array.isArray(object.folders) || !Array.isArray(object.documents)) invalid("pages.error.sync_snapshot_collections_invalid");
  const base = (row: Record<string, unknown>): Folder => ({ id: text(row.id, 80), title: text(row.title, undefined, true),
    created_at: date(row.created_at), updated_at: date(row.updated_at) });
  const folders = object.folders.map(value => base(record(value, ["id", "title", "created_at", "updated_at"])));
  unique(folders);
  const folderIds = new Set(folders.map(row => row.id));
  const documents = object.documents.map((value): Document => {
    const row = record(value, ["id", "title", "created_at", "updated_at", "body", "folder_id", "starred", "goal_id", "artifact_id", "artifact_version"]);
    const folder_id = text(row.folder_id, 80, true);
    if (folder_id && !folderIds.has(folder_id)) missing("pages.error.sync_snapshot_folder_missing");
    const artifact_id = text(row.artifact_id, 80, true);
    if (typeof row.starred !== "boolean" || !Number.isSafeInteger(row.artifact_version)
      || Number(row.artifact_version) < 0 || (artifact_id ? Number(row.artifact_version) < 1 : row.artifact_version !== 0)) invalid("pages.error.sync_metadata_invalid");
    if (!row.body) invalid("pages.error.sync_body_missing");
    portable(row.body, 0, projectId);
    let body: PagesBody;
    try { body = parsePagesBody(row.body); } catch { invalid("pages.error.sync_body_invalid"); }
    return { ...base(row), body, folder_id, starred: row.starred, goal_id: text(row.goal_id, 80, true), artifact_id, artifact_version: Number(row.artifact_version) };
  });
  unique(documents);
  const sort = (a: Folder, b: Folder) => compareCodeUnits(a.id, b.id);
  return { folders: folders.sort(sort), documents: documents.sort(sort) };
}

function isSameProjectObjectLink(value: string, projectId?: string): boolean {
  if (!projectId || projectId === "." || projectId === ".." || CONTROL_OR_SPACE.test(value)) return false;
  const path = `/projects/${encodeURIComponent(projectId)}/`;
  const prefix = `${path}?`;
  if (!value.startsWith(prefix)) return false;
  const rest = value.slice(prefix.length);
  if (!/^(?:openPlugin|openObject)=/u.test(rest)) return false;
  let parsed: URL;
  try { parsed = new URL(value, "https://molis.invalid"); } catch { return false; }
  if (parsed.origin !== "https://molis.invalid" || parsed.pathname !== path) return false;
  const openPlugin = parsed.searchParams.get("openPlugin");
  const openObject = parsed.searchParams.get("openObject");
  const openItem = parsed.searchParams.get("openItem");
  if (openPlugin !== null) return Boolean(openPlugin.trim()) && !/[/\\]|\.\./u.test(openPlugin);
  return Boolean(openObject?.trim() && openItem?.trim());
}

function portable(value: unknown, depth: number, projectId?: string): void {
  if (depth > 64) invalid("pages.error.sync_body_depth_limit");
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if ((key === "src" || key === "href") && typeof child === "string" && child
      && !PORTABLE_URL.test(child)
      && !(key === "href" && isSameProjectObjectLink(child, projectId))) {
      throw syncError("dependencies", "pages.error.sync_local_link");
    }
    portable(child, depth + 1, projectId);
  }
}
function record(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("pages.error.sync_snapshot_object_required");
  const row = value as Record<string, unknown>;
  if (Object.keys(row).some(key => !keys.includes(key)) || keys.some(key => !(key in row))) invalid("pages.error.sync_snapshot_fields_mismatch");
  return row;
}
/** Without `max`, any length: a document title is kept as the person wrote it. */
function text(value: unknown, max?: number, empty = false): string {
  if (typeof value !== "string" || (!empty && !value.trim()) || (max !== undefined && exceedsCharacters(value, max)) || value !== value.trim()) invalid("pages.error.sync_snapshot_text_invalid");
  return value;
}
function date(value: unknown): string {
  const result = text(value, 40);
  if (!Number.isFinite(Date.parse(result)) || !/(Z|[+-]\d{2}:\d{2})$/.test(result)) invalid("pages.error.sync_snapshot_time_invalid");
  return result;
}
function unique(rows: Folder[]): void { if (new Set(rows.map(row => row.id)).size !== rows.length) invalid("pages.error.sync_snapshot_duplicate"); }
function invalid(reason: Parameters<typeof syncError>[1]): never { throw syncError("invalid", reason); }
function missing(reason: Parameters<typeof syncError>[1]): never { throw syncError("dependencies", reason); }
