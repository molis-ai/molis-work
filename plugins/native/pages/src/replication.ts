import { compareCodeUnits, createSyncJsonContent, definePluginSyncErrors, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { exceedsCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { PAGES_PLUGIN_ID } from "./contract.js";
import type { PagesBody } from "./contract.js";
import { parseBlockStamps, parsePagesBody, stampBody } from "./document.js";
import { keepPictures, wholePictures } from "./pictures.js";
import type { PagesSql } from "./store.js";
import type { SyncBlobReference } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import type { PluginSyncBusinessDatabase, PluginSyncCollectionDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import { isGenerationLeaseActive } from "./store-support.js";
import type { PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";

export const syncError = definePluginSyncErrors("pages", {
  "pages.error.sync_body_depth_limit": "pages.error.sync-body-depth-limit",
  "pages.error.sync_body_invalid": "pages.error.sync-body-invalid",
  "pages.error.sync_body_missing": "pages.error.sync-body-missing",
  "pages.error.sync_envelope_invalid": "pages.error.sync-envelope-invalid",
  "pages.error.sync_folder_documents_pending": "pages.error.sync-folder-documents-pending",
  "pages.error.sync_folder_id_invalid": "pages.error.sync-folder-id-invalid",
  "pages.error.sync_folder_pending": "pages.error.sync-folder-pending",
  "pages.error.sync_generation_busy": "pages.error.sync-generation-busy",
  "pages.error.sync_image_depth_limit": "pages.error.sync-image-depth-limit",
  "pages.error.sync_image_encoding_invalid": "pages.error.sync-image-encoding-invalid",
  "pages.error.sync_image_reference_invalid": "pages.error.sync-image-reference-invalid",
  "pages.error.sync_key_invalid": "pages.error.sync-key-invalid",
  "pages.error.sync_key_scope": "pages.error.sync-key-scope",
  "pages.error.sync_local_link": "pages.error.sync-local-link",
  "pages.error.sync_metadata_invalid": "pages.error.sync-metadata-invalid",
  "pages.error.sync_picture_pending": "pages.error.sync-picture-pending",
  "pages.error.sync_record_mismatch": "pages.error.sync-record-mismatch",
  "pages.error.sync_reserved_field": "pages.error.sync-reserved-field",
  "pages.error.sync_snapshot_collections_invalid": "pages.error.sync-snapshot-collections-invalid",
  "pages.error.sync_snapshot_duplicate": "pages.error.sync-snapshot-duplicate",
  "pages.error.sync_snapshot_fields_mismatch": "pages.error.sync-snapshot-fields-mismatch",
  "pages.error.sync_snapshot_folder_missing": "pages.error.sync-snapshot-folder-missing",
  "pages.error.sync_snapshot_json_invalid": "pages.error.sync-snapshot-json-invalid",
  "pages.error.sync_snapshot_missing": "pages.error.sync-snapshot-missing",
  "pages.error.sync_snapshot_object_required": "pages.error.sync-snapshot-object-required",
  "pages.error.sync_snapshot_text_invalid": "pages.error.sync-snapshot-text-invalid",
  "pages.error.sync_snapshot_time_invalid": "pages.error.sync-snapshot-time-invalid",
} as const);

interface Folder { id: string; title: string; created_at: string; updated_at: string }
interface Document extends Folder {
  body: PagesBody; folder_id: string; starred: boolean; goal_id: string;
  /** Only on a template. A record without it says nothing about one, so an ordinary document travels as it always did (additive only). */
  template_key?: string;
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
    const { template_key, ...fields } = value && typeof value === "object" ? value as Record<string, unknown> : {};
    const row = record(fields, ["id", "title", "created_at", "updated_at", "body", "folder_id", "starred", "goal_id"]);
    const folder_id = text(row.folder_id, 80, true);
    if (folder_id && !folderIds.has(folder_id)) missing("pages.error.sync_snapshot_folder_missing");
    if (typeof row.starred !== "boolean") invalid("pages.error.sync_metadata_invalid");
    if (template_key !== undefined && !isUuid(template_key)) invalid("pages.error.sync_metadata_invalid");
    if (!row.body) invalid("pages.error.sync_body_missing");
    portable(row.body, 0, projectId);
    let body: PagesBody;
    try { body = parsePagesBody(row.body); } catch { invalid("pages.error.sync_body_invalid"); }
    return { ...base(row), body, folder_id, starred: row.starred, goal_id: text(row.goal_id, 80, true), ...(template_key === undefined ? {} : { template_key: template_key as string }) };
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
  if (!isRecord(value)) invalid("pages.error.sync_snapshot_object_required");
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

const DATA_IMAGE = /^(data:image\/(?:png|jpeg|gif|webp);base64,)([A-Za-z0-9+/]+={0,2})$/i;
const DATA_IMAGE_PREFIX = /^data:image\/(?:png|jpeg|gif|webp);base64,$/i;

/** Transform `image.attrs.src` recursively through a Pages body, sharing the depth/reserved-field checks between sync `project` and async `restore`. */
function isImageAttrs(node: Record<string, unknown>, key: string, child: unknown): child is Record<string, unknown> {
  return node.type === 'image' && key === 'attrs' && isRecord(child);
}

function assertNoReservedSyncImage(obj: Record<string, unknown>, reason: "pages.error.sync_reserved_field" | "pages.error.sync_image_reference_invalid"): void {
  if (Object.hasOwn(obj, 'sync_image')) throw syncError('invalid', reason);
}

function projectBodySync(node: unknown, put: (bytes: Uint8Array) => SyncBlobReference, depth = 0): unknown {
  if (depth > 100) throw syncError('invalid', 'pages.error.sync_image_depth_limit');
  if (Array.isArray(node)) return node.map(child => projectBodySync(child, put, depth + 1));
  if (!isRecord(node)) return node;
  assertNoReservedSyncImage(node, 'pages.error.sync_reserved_field');
  const next: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(node)) {
    if (!isImageAttrs(node, key, child)) { next[key] = projectBodySync(child, put, depth + 1); continue; }
    assertNoReservedSyncImage(child, 'pages.error.sync_reserved_field');
    next[key] = Object.fromEntries(Object.entries(child).map(([k, v]) => {
      if (k !== 'src') return [k, projectBodySync(v, put, depth + 2)];
      if (isRecord(v) && Object.hasOwn(v, 'sync_image')) throw syncError('invalid', 'pages.error.sync_reserved_field');
      const match = typeof v === 'string' ? DATA_IMAGE.exec(v) : null;
      if (!match) return [k, v];
      const bytes = Buffer.from(match[2]!, 'base64');
      if (bytes.toString('base64') !== match[2]) throw syncError('invalid', 'pages.error.sync_image_encoding_invalid');
      return [k, { sync_image: put(bytes), prefix: match[1] }];
    }));
  }
  return next;
}

async function restoreBodyAsync(node: unknown, read: (ref: SyncBlobReference) => Promise<Uint8Array>, depth = 0): Promise<unknown> {
  if (depth > 100) throw syncError('invalid', 'pages.error.sync_image_depth_limit');
  if (Array.isArray(node)) return Promise.all(node.map(child => restoreBodyAsync(child, read, depth + 1)));
  if (!isRecord(node)) return node;
  assertNoReservedSyncImage(node, 'pages.error.sync_image_reference_invalid');
  const next: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(node)) {
    if (!isImageAttrs(node, key, child)) { next[key] = await restoreBodyAsync(child, read, depth + 1); continue; }
    assertNoReservedSyncImage(child, 'pages.error.sync_image_reference_invalid');
    const attrs: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(child)) {
      if (k !== 'src') { attrs[k] = await restoreBodyAsync(v, read, depth + 2); continue; }
      if (!isRecord(v) || !Object.hasOwn(v, 'sync_image')) { attrs[k] = v; continue; }
      if (Object.keys(v).sort().join(',') !== 'prefix,sync_image' || typeof v.prefix !== 'string' || !DATA_IMAGE_PREFIX.test(v.prefix)) {
        throw syncError('invalid', 'pages.error.sync_image_reference_invalid');
      }
      attrs[k] = v.prefix + Buffer.from(await read(v.sync_image as SyncBlobReference)).toString('base64');
    }
    next[key] = attrs;
  }
  return next;
}

export function createPagesSyncContent(context: { spaceId: string; authorize(): void }) {
  return createSyncJsonContent({
    ...context,
    project(_key, input, put) {
      return isRecord(input) && isRecord(input.record) && Object.hasOwn(input.record, 'body')
        ? { ...input, record: { ...input.record, body: projectBodySync(input.record.body, put) } }
        : input;
    },
    async restore(_key, input, read) {
      return isRecord(input) && isRecord(input.record) && Object.hasOwn(input.record, 'body')
        ? { ...input, record: { ...input.record, body: await restoreBodyAsync(input.record.body, read) } }
        : input;
    },
  });
}

/** A document or folder is keyed by the partition its library belongs to (bound by the Host, never a column), its kind and its id. */
export const pagesTracking: PluginSyncCollectionDefinition["tracking"] = [
  {table:"folders",key:[{scope:'projectId'},{literal:"folder"},{column:"id"}]},
  {table:"pages",key:[{scope:'projectId'},{literal:"document"},{column:"id"}],
   revision:{table:"pages_editor_versions",key:[{column:"id",rowColumn:"id"}],column:"version",rowColumn:"version"}},
];

/** The documents and folders of one partition's library: every key names that partition, and nothing in it names another. */
// Only the authored prose travels. Embedded resources, link targets, room metadata and
// previews of referenced objects require separate permissions and are never expanded here.
function authoredProse(node: unknown): string {
  if (!isRecord(node)) return "";
  if (node.type === "text" && typeof node.text === "string") return node.text;
  if (node.type === "hardBreak") return "\n";
  if (!["doc", "paragraph", "heading", "blockquote", "bulletList", "orderedList", "listItem", "codeBlock", "table", "tableRow", "tableCell", "tableHeader"].includes(String(node.type)) || !Array.isArray(node.content)) return "";
  return node.content.map(authoredProse).join(node.type === "paragraph" || node.type === "heading" || node.type === "codeBlock" ? "" : "\n");
}

export function pagesCollection(projectId: string): PluginSyncCollectionDefinition {
 return {statusScope: "library", tracking:pagesTracking,
  workProduct(value) {
    if (!isRecord(value) || !isRecord(value.record) || !value.record.body || typeof value.record.title !== "string") return null;
    return { kind: "document", title: value.record.title, content: authoredProse(value.record.body) };
  },
  create(db,caller) {
  const decode=(key:string):['folder'|'document',string]=>{
    let parts:unknown;
    try{parts=JSON.parse(key);}catch{throw syncError("invalid",'pages.error.sync_key_invalid');}
    if(!Array.isArray(parts)||parts.length!==3||!parts.every(p=>typeof p==='string'&&p.length>0&&p.length<=80)||!['folder','document'].includes(parts[1]))throw syncError("invalid",'pages.error.sync_key_invalid');
    if(parts[0]!==projectId)throw syncError('scope','pages.error.sync_key_scope');
    return [parts[1],parts[2]] as ['folder'|'document',string];
  };
  return {
    authorizeKey(key){
      decode(key);
      caller.project(projectId);
    },
    belongsToProject:(key,target)=>{
      decode(key);
      return target===projectId;
    },
    canUpload:key=>{
      decode(key);
      return caller.canUploadProject?.(projectId)!==false;
    },
    read(key){
      const [kind,id]=decode(key),project=caller.project(projectId);
      const record=readRecord(db,projectId,kind,id);
      if(!record)return null;
      const value={project:{id:projectId,title:project.title},record};
      return value;
    },
    apply(key,value){
      const [kind,id]=decode(key);
      caller.project(projectId); caller.authorize();
      const table=kind==='folder'?'folders':'pages';
      if(hasActiveRunningGeneration(db))throw syncError('busy','pages.error.sync_generation_busy');
      if(value===null){
        if(kind==='folder'&&db.prepare('SELECT 1 FROM pages WHERE folder_id=? LIMIT 1').get(id))throw syncError('dependencies','pages.error.sync_folder_documents_pending');
        if(kind==='document'){
          db.prepare('DELETE FROM page_changes WHERE page_id=?').run(id);
          db.prepare('DELETE FROM page_creations WHERE page_id=?').run(id);
        }
        db.prepare('DELETE FROM '+table+' WHERE id=?').run(id);
        return;
      }
      if(typeof value!=='object'||Array.isArray(value)||!value||Object.keys(value).sort().join(',')!=='project,record')throw syncError('invalid','pages.error.sync_envelope_invalid');
      const envelope=value as {project?:{id:string;title:string};record?:{id:string;folder_id?:string}};
      if(envelope.project?.id!==projectId||typeof envelope.project.title!=='string'||!envelope.project.title.trim()||envelope.record?.id!==id)throw syncError('invalid','pages.error.sync_record_mismatch');
      const folders=kind==='folder'?[envelope.record]:dependencyFolder(db,envelope.record.folder_id);
      const parsed=parsePayload({folders,documents:kind==='document'?[envelope.record]:[]},projectId);
      if(kind==='folder'){
        const row=parsed.folders[0]!;
        db.prepare('INSERT INTO folders(id,title,created_at,updated_at) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,created_at=excluded.created_at,updated_at=excluded.updated_at').run(id,row.title,row.created_at,row.updated_at);
      }else{
        const row=parsed.documents[0]!;
        // The goal it is linked to may come later, or not be synced here at all: the document is readable either way, and the link works once the goal is here.
        const high=Number(db.prepare('SELECT version FROM pages_editor_versions WHERE id=?').get(id)?.version??0);
        // The version is worked out here, not in the upsert, so the blocks that arrived are stamped with it (roadmap item 75).
        const here=db.prepare('SELECT version,body_json,block_stamps_json FROM pages WHERE id=?').get(id);
        const version=here?Math.max(Number(here.version)+1,high+1):high+1;
        const written=stampBody(here?{body:parsePagesBody(JSON.parse(String(here.body_json))),stamps:parseBlockStamps(here.block_stamps_json)}:null,keepPictures(pictureSql(db),row.body),version);
        db.prepare(`INSERT INTO pages(id,title,body_json,block_stamps_json,folder_id,starred,goal_id,created_at,updated_at,version) VALUES (?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET title=excluded.title,body_json=excluded.body_json,block_stamps_json=excluded.block_stamps_json,folder_id=excluded.folder_id,starred=excluded.starred,goal_id=excluded.goal_id,created_at=excluded.created_at,updated_at=excluded.updated_at,version=excluded.version`)
          .run(id,row.title,JSON.stringify(written.body),JSON.stringify(written.stamps),row.folder_id,row.starred?1:0,row.goal_id,row.created_at,row.updated_at,version);
        if(row.template_key)db.prepare('INSERT INTO page_templates(page_id,template_key) VALUES (?,?) ON CONFLICT(page_id) DO UPDATE SET template_key=excluded.template_key').run(id,row.template_key);
      }
      caller.authorize();
    },
  };
 }};
}

function hasActiveRunningGeneration(db:PluginSyncBusinessDatabase):boolean{
 const rows=db.prepare("SELECT updated_at, record_json FROM page_generations WHERE json_extract(record_json,'$.status')='running'").all();
 return rows.some(row=>{
  try{
   const parsed=JSON.parse(String(row.record_json)) as {updated_at?:unknown};
   return isGenerationLeaseActive(typeof parsed.updated_at==='string'?parsed.updated_at:String(row.updated_at));
  }catch{
   return isGenerationLeaseActive(String(row.updated_at));
  }
 });
}

/** The picture rows of the library sync reads and writes, through its own connection. A record carries its pictures whole. */
const pictureSql=(db:PluginSyncBusinessDatabase):Pick<PagesSql,"get"|"all"|"run">=>({
 get:(sql,parameters=[])=>db.prepare(sql).get(...parameters),
 all:(sql,parameters=[])=>db.prepare(sql).all(...parameters),
 run:(sql,parameters=[])=>db.prepare(sql).run(...parameters) as {changes:number|bigint},
});

function dependencyFolder(db:PluginSyncBusinessDatabase,folderId:unknown){
 if(!folderId)return [];
 if(typeof folderId!=='string')throw syncError('invalid','pages.error.sync_folder_id_invalid');
 const folder=db.prepare('SELECT id,title,created_at,updated_at FROM folders WHERE id=?').get(folderId);
 if(!folder)throw syncError('dependencies','pages.error.sync_folder_pending');
 return [folder];
}
function readRecord(db:PluginSyncBusinessDatabase,projectId:string,kind:'folder'|'document',id:string){
 if(kind==='folder'){
  const folder=db.prepare('SELECT id,title,created_at,updated_at FROM folders WHERE id=?').get(id);
  return folder?parsePayload({folders:[folder],documents:[]},projectId).folders[0]:null;
 }
 const row=db.prepare('SELECT id,title,body_json,folder_id,starred,goal_id,created_at,updated_at FROM pages WHERE id=?').get(id);
 if(!row)return null;
 const {body_json,starred,...record}=row;
 const template=db.prepare('SELECT template_key FROM page_templates WHERE page_id=?').get(id);
 return parsePayload({folders:dependencyFolder(db,row.folder_id),documents:[{...record,...(template?{template_key:template.template_key}:{}),body:wholePictures(pictureSql(db),JSON.parse(String(body_json)) as PagesBody,()=>{throw syncError('dependencies','pages.error.sync_picture_pending');}),starred:!!starred}]},projectId).documents[0];
}

/** Folders are structural dependencies of documents, not an independently switchable option. */
export const pagesSyncDeclaration: PluginSyncDeclaration = Object.freeze({
  protocol_version: 1,
  collections: Object.freeze([
    // R8 owner catalog. The collection declares its keys, conflict rule and supported activation here.
    Object.freeze({ id: "documents", history_preview: "document" as const,
      adapter: { projection: "owner", conflict: "keep-both", availability: "active", location: { surface: PAGES_PLUGIN_ID, project: true, record: 2, item: true } } as const,
      title: "文档与文件夹", schema_version: 1, requires: Object.freeze([]), tracking: pagesTracking,
      subjects: Object.freeze([{ kind: "pages_document", table: "pages", id: "id", revision: "version" }]) }),
  ]),
});
