import { JELLY_PLUGIN_ID } from "./contract.js";
import { syncError } from "./sync-errors.js";
import type { PluginSyncCollectionDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import type { PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { otherEntryKind, updateJellyOverview, decodeJellyRow, encodeJellyRow, JELLY_TABLES, jellyRowColumns, validateJellyRow, type JellyRowKind, type JellyRows } from "./store.js";

const KINDS = Object.keys(JELLY_TABLES) as JellyRowKind[];
const LIMIT = 1_000_000;
/** One synced key per row: `["jelly", <kind>, <id>]`, so a note and an entry travel, conflict and arrive on their own. */
export const jellyTracking: PluginSyncCollectionDefinition["tracking"] = KINDS.map(kind => ({ table: JELLY_TABLES[kind], key: [{ literal: "jelly" }, { literal: kind }, { column: "id" }] }));

function parse(key: string): { kind: JellyRowKind; id: string } {
  let parts: unknown;
  try { parts = JSON.parse(key); } catch { invalid(); }
  if (!Array.isArray(parts) || parts.length !== 3 || parts[0] !== "jelly" || !KINDS.includes(parts[1]) || typeof parts[2] !== "string" || !parts[2] || parts[2].length > 200) invalid();
  return { kind: parts[1] as JellyRowKind, id: parts[2] };
}
function invalid(reason: Parameters<typeof syncError>[1] = "jelly.error.sync_invalid", code: Parameters<typeof syncError>[0] = "invalid"): never { throw syncError(code, reason); }

/** Only the row travels; the platform's tracking observes owner writes. An arriving row is a new revision here: a page that then saves a note or category from the old one merges by line (roadmap item 75), other edits land field by field. */
export function jellyCollection(projectId: string): PluginSyncCollectionDefinition {
 return {
  statusScope: "library",
  tracking: jellyTracking,
  create(db, context) {
    const local = (kind: JellyRowKind, id: string) => db.prepare(`SELECT * FROM ${JELLY_TABLES[kind]} WHERE id = ?`).get(id);
    // An entry's overview row is written beside it, as the store writes it, so an entry synced from another device shows in the overview too.
    const overview = { get: (sql: string, parameters: readonly (string | number | null)[] = []) => db.prepare(sql).get(...parameters),
      run: (sql: string, parameters: readonly (string | number | null)[] = []) => db.prepare(sql).run(...parameters) };
    return {
      authorizeKey(key) { parse(key); context.authorize(); context.project(projectId); },
      canUpload(key) { parse(key); return context.canUploadProject(projectId) !== false; },
      belongsToProject(key, target) { parse(key); return target === projectId; },
      read(key) {
        const { kind, id } = parse(key), row = local(kind, id);
        if (!row) return null;
        const record = decodeJellyRow(kind, row);
        return { format: 1, spaceId: context.spaceId, kind, record };
      },
      apply(key, value) {
        const { kind, id } = parse(key), table = JELLY_TABLES[kind];
        if (value === null) {
          if (kind === "item") db.prepare("DELETE FROM jelly_item_creations WHERE item_id = ?").run(id);
          db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
          updateJellyOverview(overview, kind, id, null);
          return;
        }
        if (Buffer.byteLength(JSON.stringify(value)) > LIMIT) invalid("jelly.error.sync_limit", "limit");
        if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
        const wire = value as Record<string, unknown>;
        if (Object.keys(wire).sort().join(",") !== "format,kind,record,spaceId" || wire.format !== 1 || wire.kind !== kind) invalid();
        if (wire.spaceId !== context.spaceId) invalid("jelly.error.sync_scope", "scope");
        const record = wire.record as JellyRows[typeof kind];
        const columns = jellyRowColumns(kind);
        if (!record || typeof record !== "object" || Object.keys(record).sort().join(",") !== [...columns].sort().join(",") || record.id !== id) invalid();
        try { validateJellyRow(kind, record); } catch { invalid("jelly.error.sync_record_invalid"); }
        const other = otherEntryKind(kind);
        if (other && local(other, id)) invalid("jelly.error.sync_record_invalid");
        const previous = local(kind, id);
        const revision = Math.max(Number(previous?.revision ?? 0), record.revision) + 1;
        const values = encodeJellyRow(kind, { ...record, revision } as JellyRows[typeof kind]);
        db.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")}) ON CONFLICT(id) DO UPDATE SET ${columns.filter(column => column !== "id").map(column => `${column} = excluded.${column}`).join(", ")}`).run(...values);
        const stored = local(kind, id);
        if (stored) updateJellyOverview(overview, kind, id, decodeJellyRow(kind, stored));
      },
    };
  },
 };
}

export const jellySync: PluginSyncDeclaration = {
  protocol_version: 1,
  // R8 owner catalog. The collection declares its keys, conflict rule and supported activation here.
  collections: [{ id: "entries",
      adapter: { projection: "owner", conflict: "keep-both", location: { surface: JELLY_PLUGIN_ID, project: false } },
      title: "Jelly 日程与随手记", schema_version: 1, requires: [], tracking: jellyTracking }],
};
