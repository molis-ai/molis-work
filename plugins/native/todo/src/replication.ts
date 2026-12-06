import { exceedsCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { syncError } from './sync-errors.js';
import type { ProjectCopyReference } from "@molis-ai/molis-work-contracts/services/placement";
import type { PluginSyncCollectionCopy, PluginSyncCollectionDefinition, PluginSyncBusinessDatabase } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import { TODO_PLUGIN_ID, TODO_STATUSES, type TodoSource, type TodoLink } from "./contract.js";
import { removeTodoOverview, writeTodoOverview } from "./overview.js";
import { fromRow, isTodoMarks, itemRows } from "./store-support.js";
import type { PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isTodoDate, isTodoInstant, isTodoTime } from "./dates.js";



type Row = Record<string, string | number | null>;
const itemColumns = [
  "id", "title", "notes", "status", "due_date", "due_time",
  "planned_date", "remind_at", "important", "waiting_json", "sources_json", "links_json",
  "edited_fields_json", "archived_at", "completed_at", "created_at", "updated_at", "revision",
  "reminder_acknowledged_at", "other_title", "notes_marks_json",
] as const;
const changeColumns = [
  "change_id", "item_id", "batch_id", "kind", "actor", "at", "before_json",
  "after_json", "revision_after", "reverted_by",
] as const;
const requestColumns = ["request_id", "item_id", "created_at"] as const;

const todoTracking: PluginSyncCollectionDefinition["tracking"] = [{table:"todo_items",key:[{scope:"projectId"},{literal:"todo"},{column:"id"}],
  revision:{table:"todo_editor_versions",key:[{column:"id",rowColumn:"id"}],column:"revision",rowColumn:"revision"}}];

/**
 * Todo's one collection in one partition (batch 108). Every partition's Todo shares the plugin's sync namespace, so a key names the
 * partition its todo is in (`[partition, "todo", id]`, as Pages' do) and a key of another partition is refused here.
 */
export function todoCollection(projectId: string): PluginSyncCollectionDefinition {
 return {
 statusScope: "library",
  tracking:todoTracking,copy:todoCopy,
 create(db,context){
  const decode = (key: string): string => {
    let parts: unknown;
    try { parts = JSON.parse(key); } catch { return invalid(); }
    if (!Array.isArray(parts) || parts.length !== 3 || typeof parts[0] !== "string" || parts[1] !== "todo" ||
      typeof parts[2] !== "string" || !parts[2] || parts[2].length > 100) invalid();
    if (parts[0] !== projectId) throw syncError("scope", "待办同步标识不属于这个位置");
    return parts[2] as string;
  };
  // The overview row is written beside the todo, as the store writes it, so a synced reminder rings here too.
  const overview={get:(sql:string,parameters:readonly (string|number|null)[]=[])=>db.prepare(sql).get(...parameters),run:(sql:string,parameters:readonly (string|number|null)[]=[])=>db.prepare(sql).run(...parameters)};
  return {
    authorizeKey(key) {
      decode(key);
      context.authorize();
      context.project(projectId);
    },
    belongsToProject: (key, target) => {
      decode(key);
      return target === projectId;
    },
    canUpload: key => {
      decode(key);
      return context.canUploadProject(projectId) !== false;
    },
    read(key) {
      const id = decode(key);
      const item = db.prepare("SELECT * FROM todo_items WHERE id=?").get(id) as Row | undefined;
      if (!item) return null;
      const changes = db.prepare("SELECT * FROM todo_changes WHERE item_id=? ORDER BY revision_after,at,change_id").all(id) as Row[];
      const requests = db.prepare("SELECT * FROM todo_requests WHERE item_id=? ORDER BY request_id").all(id) as Row[];
      const value = { format: 1, spaceId: context.spaceId, item, changes, requests };
      validate(value, id, context.spaceId);
      return value;
    },
    apply(key, value) {
      const id = decode(key);
      if (value === null) {
        db.prepare("DELETE FROM todo_changes WHERE item_id=?").run(id);
        db.prepare("DELETE FROM todo_requests WHERE item_id=?").run(id);
        db.prepare("DELETE FROM todo_items WHERE id=?").run(id);
        removeTodoOverview(overview, id);
        return;
      }
      const wire = validate(value, id, context.spaceId);
      const old = db.prepare("SELECT revision FROM todo_items WHERE id=?").get(id) as { revision: number } | undefined;
      const high = db.prepare("SELECT revision FROM todo_editor_versions WHERE id=?").get(id) as { revision: number } | undefined;
      const sourceRevision = Number(wire.item.revision);
      const revision = Math.max(sourceRevision, old?.revision ?? 0, high?.revision ?? 0) + 1;
      if (!Number.isSafeInteger(revision)) invalid("待办编辑版本超出安全范围");
      // Rebase history with the item: preserve undo eligibility and gaps, while invalidating stale editors.
      const offset = revision - sourceRevision;
      db.prepare("DELETE FROM todo_changes WHERE item_id=?").run(id);
      db.prepare("DELETE FROM todo_requests WHERE item_id=?").run(id);
      upsert(db, "todo_items", itemColumns, "id", { ...wire.item, revision });
      for (const change of wire.changes) insert(db, "todo_changes", changeColumns, { ...change, revision_after: Number(change.revision_after) + offset });
      const insertRequest = db.prepare("INSERT OR IGNORE INTO todo_requests (" + requestColumns.join(",") + ") VALUES (" + requestColumns.map(() => "?").join(",") + ")");
      for (const request of wire.requests) insertRequest.run(...requestColumns.map(column => request[column] as string | number | null));
      for (const row of itemRows([db.prepare("SELECT * FROM todo_items WHERE id=?").get(id)])) writeTodoOverview(overview, fromRow(row));
    },
  };
 }
 };
}

function validate(value: unknown, id: string, spaceId: string): { item: Row; changes: Row[]; requests: Row[] } {
  const wire = object(value);
  exact(wire, ["format", "spaceId", "item", "changes", "requests"]);
  if (wire.format !== 1 || wire.spaceId !== spaceId) invalid("同步空间不匹配", "scope");
  const item = object(wire.item) as Row;
  exact(item, itemColumns);
  if (item.id !== id || typeof item.title !== "string" || !item.title.trim() || exceedsCharacters(item.title, 200) ||
    typeof item.notes !== "string" || !TODO_STATUSES.includes(item.status as typeof TODO_STATUSES[number]) ||
    ![0, 1].includes(item.important as number) || !Number.isSafeInteger(item.revision) ||
    Number(item.revision) < 1 || !stamp(item.created_at) || !stamp(item.updated_at) ||
    !optionalDate(item.due_date) || !optionalDate(item.planned_date) ||
    !optionalTime(item.due_time) || !optionalInstant(item.remind_at) ||
    !optionalInstant(item.reminder_acknowledged_at) || !optionalInstant(item.archived_at) ||
    !optionalInstant(item.completed_at) ||
    (item.other_title !== null && (typeof item.other_title !== "string" || exceedsCharacters(item.other_title, 200)))) invalid();
  if (item.due_time && !item.due_date) invalid();
  const waiting = item.waiting_json === null ? null : parse(item.waiting_json);
  if (waiting !== null && (!waiting || typeof waiting !== "object" || Array.isArray(waiting))) invalid();
  for (const field of ["sources_json", "links_json", "edited_fields_json"] as const) {
    if (!Array.isArray(parse(item[field]))) invalid();
  }
  if (!isTodoMarks(parse(item.notes_marks_json))) invalid();
  if (!Array.isArray(wire.changes) || !Array.isArray(wire.requests)) invalid();
  const changes = wire.changes.map(row => object(row) as Row);
  const requests = wire.requests.map(row => object(row) as Row);
  const seenChanges = new Set<string>(), seenRequests = new Set<string>();
  for (const change of changes) {
    exact(change, changeColumns);
    if (typeof change.change_id !== "string" || !change.change_id || change.change_id.length > 100 ||
      seenChanges.has(change.change_id) || change.item_id !== id ||
      !["create", "update", "status", "archive", "unarchive", "link", "source", "revert"].includes(String(change.kind)) ||
      !["user", "assistant", "other"].includes(String(change.actor)) || !stamp(change.at) ||
      !Number.isSafeInteger(change.revision_after) || Number(change.revision_after) < 1 ||
      Number(change.revision_after) > Number(item.revision) ||
      (change.batch_id !== null && typeof change.batch_id !== "string") ||
      (change.reverted_by !== null && typeof change.reverted_by !== "string") ||
      (change.before_json !== null && !plain(parse(change.before_json))) ||
      !plain(parse(change.after_json))) invalid();
    seenChanges.add(change.change_id);
  }
  for (const request of requests) {
    exact(request, requestColumns);
    if (typeof request.request_id !== "string" || !request.request_id ||
      request.request_id.length > 500 || seenRequests.has(request.request_id) ||
      request.item_id !== id || !stamp(request.created_at)) invalid();
    seenRequests.add(request.request_id);
  }
  return { item, changes, requests };
}

const todoKind=TODO_PLUGIN_ID+':todo';
const goalKind='1bb0edb2-133e-4ec8-a8aa-f6461b1ba891:goal';
const todoKey=(projectId:string,id:string)=>JSON.stringify([projectId,'todo',id]);
function copyRecord(asset:Parameters<PluginSyncCollectionCopy['validate']>[0],spaceId:string){
  const [projectId,kind,id]=JSON.parse(asset.key) as [string,string,string];
  if(!projectId||kind!=='todo'||!id)invalid();
  return {projectId,id,...validate(asset.value,id,spaceId)};
}
function copyLink(value:unknown):TodoLink {
  if(!plain(value)||typeof value.link_id!=='string'||!plain(value.subject)||
    typeof value.subject.id!=='string'||typeof value.subject.kind!=='string'||
    typeof value.title!=='string'||typeof value.added_at!=='string')invalid();
  let open:TodoLink['open']=null;
  if(value.open!==null){
    if(!plain(value.open)||typeof value.open.surface!=='string'||typeof value.open.id!=='string')invalid();
    open={surface:value.open.surface,id:value.open.id};
  }
  const {kind,relation,outcome}=value;
  if(kind!=='goal'&&kind!=='material'&&kind!=='todo'&&kind!=='outcome'&&kind!=='work')invalid();
  if(relation!==null&&relation!=='blocked_by'&&relation!=='blocks'&&relation!=='split_from'&&relation!=='merged'&&relation!=='related')invalid();
  if(outcome!==null&&outcome!=='draft'&&outcome!=='done')invalid();
  return {link_id:value.link_id,kind,relation,outcome,subject:{id:value.subject.id,kind:value.subject.kind},
    title:value.title,added_at:value.added_at,open};
}
function linkKind(link:TodoLink){
  if(link.kind==='todo')return todoKind;
  if(link.kind==='goal')return goalKind;
  if(link.kind==='material'&&link.subject.kind==='artifact')return 'system.artifacts:artifact';
  return null;
}

const todoCopy:PluginSyncCollectionCopy={
  kind:todoKind,
  keys(db,projectId){return db.prepare('SELECT id FROM todo_items ORDER BY id').all().map(row=>todoKey(projectId,String(row.id)));},
  key(reference){if(reference.kind!==todoKind||!reference.projectId)invalid();return todoKey(reference.projectId,reference.id);},
  validate(asset,context){context.project(copyRecord(asset,context.spaceId).projectId);},
  references(asset){
    const scope=object(asset.value).spaceId;
    if(typeof scope!=='string')return invalid();
    const {projectId,item}=copyRecord(asset,scope);
    return (parse(item.links_json) as TodoLink[]).flatMap((link):ProjectCopyReference[]=>{
      const kind=linkKind(link);
      return kind?[{kind,projectId,id:link.subject.id}]:[];
    });
  },
  fork(asset,identity){
    const original=copyRecord(asset,identity.sourceSpaceId);
    const target=identity.targetProjectId;
    if(!target||original.projectId!==identity.sourceProjectId)invalid();
    const id=identity.id(todoKind,original.id);
    const link=(row:TodoLink):TodoLink=>{
      const kind=linkKind(row);
      const subjectId=kind?identity.id(kind,row.subject.id):row.subject.id;
      return {...row,link_id:identity.id(todoKind+'.link',row.link_id),subject:{...row.subject,id:subjectId},
        open:kind&&row.open?{...row.open,id:subjectId}:null};
    };
    const source=(row:TodoSource):TodoSource=>({...row,source_id:identity.id(todoKind+'.source',row.source_id),subject:null,open:null});
    const rebase=(state:unknown):unknown=>{
      if(Array.isArray(state))return state.map(rebase);
      if(!plain(state))return state;
      return Object.fromEntries(Object.entries(state).map(([name,value])=>{
        if(name==='link_added'&&plain(value))return [name,link(copyLink(value))];
        if(name==='links'&&Array.isArray(value))return [name,value.map(link)];
        if(name==='sources'&&Array.isArray(value))return [name,value.map(source)];
        return [name,rebase(value)];
      }));
    };
    const item={...original.item,id,links_json:JSON.stringify((parse(original.item.links_json) as TodoLink[]).map(link)),
      sources_json:JSON.stringify((parse(original.item.sources_json) as TodoSource[]).map(source))};
    const changes=original.changes.map(row=>({...row,change_id:identity.id(todoKind+'.change',String(row.change_id)),item_id:id,
      batch_id:row.batch_id===null?null:identity.id(todoKind+'.batch',String(row.batch_id)),
      reverted_by:row.reverted_by===null?null:identity.id(todoKind+'.change',String(row.reverted_by)),
      before_json:row.before_json===null?null:JSON.stringify(rebase(parse(row.before_json))),after_json:JSON.stringify(rebase(parse(row.after_json))),
    }));
    return {key:todoKey(target,id),value:{format:1,spaceId:identity.targetSpaceId,item,changes,requests:[]}};
  },
  equivalent(left,right){
    const compare=(value:unknown)=>{
      const wire=object(value),item=object(wire.item);
      const columns=Object.keys(item).sort().filter(name=>name!=='revision').map(name=>[name,item[name]]);
      const changes=(wire.changes as Row[]).map(row=>Object.keys(row).sort().map(name=>[name,name==='revision_after'?Number(row[name])-Number(item.revision):row[name]]));
      return JSON.stringify({columns,changes,requests:wire.requests});
    };
    return compare(left)===compare(right);
  },
};

function insert(db: PluginSyncBusinessDatabase, table: string, columns: readonly string[], row: Row): void {
  db.prepare("INSERT INTO " + table + " (" + columns.join(",") + ") VALUES (" + columns.map(() => "?").join(",") + ")")
    .run(...columns.map(column => row[column] as string | number | null));
}
function upsert(db: PluginSyncBusinessDatabase, table: string, columns: readonly string[], identity: string, row: Row): void {
  db.prepare("INSERT INTO " + table + " (" + columns.join(",") + ") VALUES (" + columns.map(() => "?").join(",") +
    ") ON CONFLICT(" + identity + ") DO UPDATE SET " + columns.filter(column => column !== identity).map(column => column + "=excluded." + column).join(","))
    .run(...columns.map(column => row[column] as string | number | null));
}
function object(value: unknown): Record<string, unknown> {
  if (!plain(value)) invalid();
  return value as Record<string, unknown>;
}
function plain(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function exact(row: Record<string, unknown>, columns: readonly string[]): void {
  if (Object.keys(row).length !== columns.length || columns.some(column => !Object.hasOwn(row, column))) invalid();
}
function parse(value: unknown): unknown {
  if (typeof value !== "string") invalid();
  try { return JSON.parse(value); } catch { return invalid(); }
}
function stamp(value: unknown): boolean { return typeof value === "string" && Number.isFinite(Date.parse(value)); }
function optionalInstant(value: unknown): boolean { return value === null || typeof value === "string" && isTodoInstant(value); }
function optionalDate(value: unknown): boolean { return value === null || typeof value === "string" && isTodoDate(value); }
function optionalTime(value: unknown): boolean { return value === null || typeof value === "string" && isTodoTime(value); }
function invalid(message = "待办同步数据不合法", code: Parameters<typeof syncError>[0] = "invalid"): never {
  throw syncError(code, message);
}

export const todoSync: PluginSyncDeclaration = {
  protocol_version: 1,
  collections: [{ id: "todo_items", title: "待办与修改历史", schema_version: 1, requires: [], tracking: todoTracking }],
};
