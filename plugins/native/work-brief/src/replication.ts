import { overviewRows } from "@molis-ai/molis-work-plugin-sdk";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginSyncCollectionDefinition, SyncPortableRow, SyncTrackedTable } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import { workBriefErrors } from "./error.js";
import { WORK_BRIEF_PLUGIN_ID } from "./identity.js";
import { briefSyncId, writeBriefOverview } from "./store.js";
import { checkProducer, id, list, object, parse, portableBody, requireBriefSync, splitObject, stamp, text, version } from "./replication-content.js";

const collection = "briefs";
const root = ["id", "scope", "title", "current_version", "created_at", "updated_at"];
const children = {
  brief_versions: ["version", "edition_id", "base_version", "as_of", "created_at", "produced_by_json", "body_json"],
  brief_edits: ["id", "claim_id", "text", "base_version", "actor_id", "at"],
  brief_proposals: ["id", "base_version", "created_at", "produced_by_json", "body_json", "conflicts_json"],
  brief_next_marks: ["option_id", "state", "actor_id", "at"],
} as const;
const childTables = Object.keys(children) as (keyof typeof children)[];
// The partition is the one the platform bound the library to (`{ scope: "projectId" }`): no row names it.
const key: SyncTrackedTable["key"] = [{ scope: "projectId" }, { literal: "brief" }, { column: "sync_id" }];
const tracking: SyncTrackedTable[] = [{ table: "briefs", key,
  revision: { table: "brief_editor_versions", key: [{ column: "id", rowColumn: "id" }], column: "version", rowColumn: "version" } },
...childTables.map(table => ({ table, key, lookup: { table: "briefs", match: [{ column: "id", rowColumn: "brief_id" }] } }))];

export const workBriefSync: PluginSyncDeclaration = { protocol_version: 1, collections: [
  // R8 owner catalog. The collection declares its keys, conflict rule and supported activation here.
  { id: collection,
    adapter: { projection: "owner", conflict: "keep-both", availability: "active", location: { surface: WORK_BRIEF_PLUGIN_ID, project: true, record: 2 } },
    title: "简报", schema_version: 1, requires: [], tracking },
] };

type BriefKey = { projectId: string; briefId: string };
function decodeKey(key: string): BriefKey {
  const value = parse(key);
  requireBriefSync(Array.isArray(value) && value.length === 3 && id(value[0]) && value[1] === "brief" && id(value[2]));
  return { projectId: value[0], briefId: value[2] };
}

/** The sentences of a version body `portableBody` already checked. */
const briefClaims = (raw: unknown): { text: string }[] => (object(parse(raw)).claims as { text: string }[]);

const inScope = (row: Record<string, unknown>): boolean => row.scope === "topic" || row.scope === "home";

const childIdentity = {
  brief_versions: "edition_id",
  brief_edits: "id",
  brief_proposals: "id",
  brief_next_marks: "option_id",
} as const satisfies Record<keyof typeof children, string>;
type BriefExtras = {
  envelope?: Record<string, unknown>;
  brief?: Record<string, unknown>;
  children?: Record<string, unknown>;
  rows?: Partial<Record<keyof typeof children, Record<string, Record<string, unknown>>>>;
};
function put(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}
function mergeOwn(extras: Record<string, unknown> | undefined, known: Record<string, unknown>): Record<string, unknown> {
  if (!extras) return known;
  const out: Record<string, unknown> = {};
  for (const [entryKey, value] of Object.entries(extras)) put(out, entryKey, value);
  for (const [entryKey, value] of Object.entries(known)) put(out, entryKey, value);
  return out;
}
function withExtras(
  value: { spaceId: string; brief: Record<string, unknown>; children: Record<keyof typeof children, Record<string, unknown>[]> },
  extras: BriefExtras | undefined,
) {
  if (!extras) return value;
  const mergedChildren: Record<string, unknown> = {};
  if (extras.children) for (const [name, extraTable] of Object.entries(extras.children)) put(mergedChildren, name, extraTable);
  for (const table of childTables) {
    const kept = extras.rows && Object.hasOwn(extras.rows, table) ? extras.rows[table] : undefined;
    const identityColumn = childIdentity[table];
    put(mergedChildren, table, value.children[table].map(row => {
      const rowId = String(row[identityColumn]);
      return mergeOwn(kept && Object.hasOwn(kept, rowId) ? kept[rowId] : undefined, row);
    }));
  }
  return mergeOwn(extras.envelope, {
    spaceId: value.spaceId,
    brief: mergeOwn(extras.brief, value.brief),
    children: mergedChildren,
  });
}

function portableRoot(value: unknown, key: BriefKey) {
  const { fields: row, rest } = splitObject(value, root);
  requireBriefSync(id(row.id) && row.id !== "home" && inScope(row) && text(row.title)
    && briefSyncId(String(row.scope), row.id) === key.briefId
    && version(row.current_version, 0) && stamp(row.created_at) && stamp(row.updated_at));
  return { row: row as SyncPortableRow, rest };
}

function portableChildren(value: unknown, fromLocal: boolean) {
  const dataSplit = splitObject(value, childTables);
  const data = dataSplit.fields;
  const rowExtras: NonNullable<BriefExtras["rows"]> = {};
  const recordExtra = (table: keyof typeof children, rowId: string, rest: Record<string, unknown>) => {
    if (!Object.keys(rest).length) return;
    const bucket = rowExtras[table] ?? (rowExtras[table] = {});
    put(bucket, rowId, rest);
  };
  const versions = list(data.brief_versions).map(entry => {
    const { fields: row, rest } = splitObject(entry, children.brief_versions);
    requireBriefSync(version(row.version) && isUuid(row.edition_id) && (row.base_version === null || (version(row.base_version) && Number(row.base_version) < Number(row.version)))
      && stamp(row.created_at) && stamp(row.as_of));
    checkProducer(parse(row.produced_by_json));
    recordExtra("brief_versions", String(row.edition_id), rest);
    return { ...row, body_json: portableBody(row.body_json, fromLocal) } as SyncPortableRow;
  });
  const edits = list(data.brief_edits).map(entry => {
    const { fields: row, rest } = splitObject(entry, children.brief_edits);
    requireBriefSync(id(row.id) && id(row.claim_id) && id(row.actor_id) && stamp(row.at) && version(row.base_version)
      && (row.text === null || text(row.text)));
    recordExtra("brief_edits", String(row.id), rest);
    return row as SyncPortableRow;
  });
  const proposals = list(data.brief_proposals, 1).map(entry => {
    const { fields: row, rest } = splitObject(entry, children.brief_proposals);
    requireBriefSync(id(row.id) && version(row.base_version) && stamp(row.created_at));
    checkProducer(parse(row.produced_by_json));
    for (const conflict of list(parse(row.conflicts_json))) {
      const { claim_id, mine, theirs } = object(conflict, ["claim_id", "mine", "theirs"]);
      requireBriefSync(id(claim_id) && (mine === null || text(mine)) && (theirs === null || text(theirs)));
    }
    recordExtra("brief_proposals", String(row.id), rest);
    return { ...row, body_json: portableBody(row.body_json, fromLocal) } as SyncPortableRow;
  });
  const marks = list(data.brief_next_marks).map(entry => {
    const { fields: row, rest } = splitObject(entry, children.brief_next_marks);
    requireBriefSync(id(row.option_id) && id(row.actor_id) && stamp(row.at) && ["later", "handed", "done", "failed", "stale"].includes(String(row.state)));
    recordExtra("brief_next_marks", String(row.option_id), rest);
    return row as SyncPortableRow;
  });
  return {
    rows: { brief_versions: versions, brief_edits: edits, brief_proposals: proposals, brief_next_marks: marks },
    tableExtras: dataSplit.rest,
    rowExtras,
  };
}

function portable(value: unknown, key: BriefKey, spaceId: string, fromLocal = false) {
  const wireSplit = splitObject(value, ["spaceId", "brief", "children"]);
  const wire = wireSplit.fields;
  requireBriefSync(wire.spaceId === spaceId);
  const { row: record, rest: briefRest } = portableRoot(wire.brief, key);
  const { rows, tableExtras, rowExtras } = portableChildren(wire.children, fromLocal);
  const kept = new Set(rows.brief_versions.map(row => row.version));
  requireBriefSync(new Set(rows.brief_versions.map(row => row.edition_id)).size === rows.brief_versions.length);
  requireBriefSync(kept.size === rows.brief_versions.length && (record.current_version === 0 ? !kept.size : kept.has(record.current_version!)));
  const extras: BriefExtras = {};
  if (Object.keys(wireSplit.rest).length) extras.envelope = wireSplit.rest;
  if (Object.keys(briefRest).length) extras.brief = briefRest;
  if (Object.keys(tableExtras).length) extras.children = tableExtras;
  if (Object.keys(rowExtras).length) extras.rows = rowExtras;
  return { record, rows, extras: Object.keys(extras).length ? extras : undefined };
}

/** The briefs of one partition's library: a key naming another partition is refused before anything is read or written. */
export const briefCollection = (partition: string): PluginSyncCollectionDefinition => ({ statusScope: "library", tracking, create(db, context) {
  const decode = (key: string): BriefKey => {
    const selected = decodeKey(key);
    requireBriefSync(selected.projectId === partition);
    return selected;
  };
  // The overview row is written beside the brief, as the store writes it, so a synced brief shows on the partition's overview too.
  const overview = { get: (sql: string, parameters: readonly (string | number | null)[] = []) => db.prepare(sql).get(...parameters),
    run: (sql: string, parameters: readonly (string | number | null)[] = []) => db.prepare(sql).run(...parameters) };
  const owner = (key: BriefKey) => {
    const row = db.prepare(`SELECT ${root.join(", ")}, version FROM briefs WHERE sync_id = ?`).get(key.briefId);
    const high = db.prepare("SELECT version FROM brief_editor_versions WHERE id = ?").get(row?.id ?? key.briefId);
    requireBriefSync(!row || inScope(row));
    return { row, high };
  };
  return {
    authorizeKey(key) {
      const selected = decode(key);
      context.project(selected.projectId);
      owner(selected);
    },
    canUpload(key) {
      return context.canUploadProject(decode(key).projectId);
    },
    belongsToProject: (key, projectId) => decode(key).projectId === projectId,
    read(key) {
      const selected = decode(key), { row } = owner(selected);
      if (!row) return null;
      const brief = Object.fromEntries(root.map(column => [column, row[column]]));
      const data = Object.fromEntries(childTables.map(table => {
        const columns = children[table];
        const filter = table === "brief_next_marks" ? " AND state <> 'running'" : "";
        return [table, db.prepare(`SELECT ${columns.join(", ")} FROM ${table} WHERE brief_id = ?${filter} ORDER BY ${columns[0]}`).all(row.id)];
      }));
      const value = portable({ spaceId: context.spaceId, brief, children: data }, selected, context.spaceId, true);
      return { spaceId: context.spaceId, brief: value.record, children: value.rows };
    },
    readReceived(key, value) {
      const selected = decode(key);
      const { record, rows, extras } = portable(value, selected, context.spaceId);
      return withExtras({ spaceId: context.spaceId, brief: record, children: rows }, extras);
    },
    extractExtras(key, value) {
      return portable(value, decode(key), context.spaceId).extras as Record<string, unknown> | undefined;
    },
    mergeExtras(_key, value, extras) {
      return withExtras(value as { spaceId: string; brief: Record<string, unknown>; children: Record<keyof typeof children, Record<string, unknown>[]> }, extras as BriefExtras);
    },
    apply(key, value) {
      const selected = decode(key), { row, high } = owner(selected);
      if (row && db.prepare("SELECT 1 FROM brief_next_marks WHERE brief_id = ? AND state = 'running'").get(row.id))
        throw workBriefErrors.conflict("A local brief step is still pending", { key: "work-brief.error.sync-pending" });
      const incoming = value === null ? null : portable(value, selected, context.spaceId);
      if (row && row.id !== incoming?.record.id) {
        for (const table of childTables) db.prepare(`DELETE FROM ${table} WHERE brief_id = ?`).run(row.id);
        db.prepare("DELETE FROM briefs WHERE id = ?").run(row.id);
        overviewRows(overview).remove("brief", String(row.id));
      }
      if (!incoming) return;
      const { record, rows } = incoming, briefId = String(record.id);
      requireBriefSync(!db.prepare("SELECT 1 FROM briefs WHERE id = ? AND scope <> ?").get(briefId, record.scope));
      const revision = Math.max(Number(row?.version ?? 0), Number(high?.version ?? 0)) + 1;
      db.prepare(`INSERT INTO briefs (${root.join(", ")}, version, sync_id) VALUES (${[...root.map(() => "?"), "?", "?"].join(", ")})
        ON CONFLICT(id) DO UPDATE SET ${root.slice(2).map(column => `${column} = excluded.${column}`).join(", ")}, version = excluded.version`)
        .run(...root.map(column => record[column] ?? null), revision, selected.briefId);
      for (const table of childTables) {
        const columns = children[table];
        db.prepare(`DELETE FROM ${table} WHERE brief_id = ?`).run(briefId);
        const insert = db.prepare(`INSERT INTO ${table} (brief_id, ${columns.join(", ")}) VALUES (${["?", ...columns.map(() => "?")].join(", ")})`);
        for (const child of rows[table]) insert.run(briefId, ...columns.map(column => child[column] ?? null));
      }
      const current = rows.brief_versions.find(entry => entry.version === record.current_version);
      if (record.scope === "home") writeBriefOverview(overview, { brief_id: briefId, title: String(record.title), updated_at: String(record.updated_at) },
        { claims: current ? briefClaims(current.body_json) : [] });
    },
  };
} });
