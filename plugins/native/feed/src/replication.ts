import { hasExactOwnKeys } from "@molis-ai/molis-work-contracts/platform/json";
import { ATTENTION_SYNC_COLLECTION, type PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginSyncCollectionDefinition, SyncSectionsDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import { definePluginSyncErrors, isIsoTimestamp, isRecord, sqlPlaceholders, syncSection, syncSectionsDeclaration, syncSectionsTracking } from "@molis-ai/molis-work-plugin-sdk";
import { FEED_PLUGIN_ID } from "./constants.js";
import { feedContentReplicationDefinition } from "./store/items-model.js";
import { signalContentReplicationDefinition } from "./store/signals.js";
import { sourceContentReplicationDefinition } from "./store/sources.js";

const syncError = definePluginSyncErrors("feed", {
  "feed.error.sync_rule_active": "feed.error.sync-rule-active",
  "feed.error.sync_rule_invalid": "feed.error.sync-rule-invalid",
} as const);

export const sourceSections: SyncSectionsDefinition = { kind: "project_sources", business: [syncSection(sourceContentReplicationDefinition())], platform: [], journal: false, per_record: true };
export const messageSections: SyncSectionsDefinition = { kind: "project_feed", business: [syncSection(signalContentReplicationDefinition()), syncSection(feedContentReplicationDefinition())], platform: [], journal: false, per_record: true };
const sourceSectionsDeclaration = syncSectionsDeclaration(sourceSections);
/** A pull writes when it ran on the source's row; only what other devices are told of wakes an upload. */
const SOURCE_FACTS = ["kind", "definition_id", "sync_kind", "name", "description", "origin", "config_json", "imported_at"];
const sourceSectionsTracking: PluginSyncCollectionDefinition["tracking"] = syncSectionsTracking(sourceSectionsDeclaration)
  .map(table => table.table === "feed_sources" ? { ...table, updateAny: [{ changed: SOURCE_FACTS }] } : table);
const messageSectionsDeclaration = syncSectionsDeclaration(messageSections);
const messageSectionsTracking = syncSectionsTracking(messageSectionsDeclaration);

const COLUMNS = ["rule_id", "name", "enabled", "match_json", "created_at", "updated_at", "admission", "judgment_json", "revision"] as const;
type Row = Record<string, unknown>;

function invalid(reason: Parameters<typeof syncError>[1] = "feed.error.sync_rule_invalid"): never {
  throw syncError("invalid", reason);
}
function object(value: unknown): Row {
  if (!isRecord(value)) invalid();
  return value;
}
const timestamp = isIsoTimestamp;

function validateRule(value: unknown, ruleId: string): Row {
  const row = object(value);
  if (!hasExactOwnKeys(row, COLUMNS)) invalid();
  if (row.rule_id !== ruleId || typeof row.name !== "string" || !row.name.trim() || row.name !== row.name.trim()
    || (row.enabled !== 0 && row.enabled !== 1) || !timestamp(row.created_at) || !timestamp(row.updated_at)
    || (row.admission !== "suggest" && row.admission !== "inbox") || typeof row.revision !== "string" || !row.revision) invalid();
  let match: Row;
  try { match = object(JSON.parse(String(row.match_json))); } catch { return invalid(); }
  if (Object.keys(match).some(key => !["contains", "source_id", "source_kind"].includes(key))
    || (match.contains !== undefined && (typeof match.contains !== "string" || !match.contains.trim()))
    || (match.source_id !== undefined && (typeof match.source_id !== "string" || !match.source_id.trim()))
    || (match.source_kind !== undefined && (typeof match.source_kind !== "string" || !match.source_kind.trim()))
    || (row.enabled === 1 && !Object.keys(match).length)) invalid();
  if (row.judgment_json !== null) {
    let judgment: Row;
    try { judgment = object(JSON.parse(String(row.judgment_json))); } catch { return invalid(); }
    if (Object.keys(judgment).some(key => !["capability_id", "provider_id"].includes(key))
      || typeof judgment.capability_id !== "string" || !judgment.capability_id
      || (judgment.provider_id !== undefined && (typeof judgment.provider_id !== "string" || !judgment.provider_id))) invalid();
  }
  return row;
}

export const feedRuleTracking: PluginSyncCollectionDefinition["tracking"] = [
  { table: "feed_out_rules", key: [{ scope: "projectId" }, { literal: "feed_rule" }, { column: "rule_id" }] },
];

export function feedRuleCollection(projectId: string): PluginSyncCollectionDefinition {
  return {
    statusScope: "library", tracking: feedRuleTracking,
    create(db, context) {
      const keyId = (key: string): string => {
        let parts: unknown;
        try { parts = JSON.parse(key); } catch { return invalid(); }
        if (!Array.isArray(parts) || parts.length !== 3 || parts[0] !== projectId || parts[1] !== "feed_rule" || typeof parts[2] !== "string" || !parts[2]) invalid();
        return parts[2] as string;
      };
      return {
        authorizeKey(key) { keyId(key); context.project(projectId); },
        canUpload(key) { keyId(key); return context.canUploadProject(projectId); },
        belongsToProject(key, target) { keyId(key); return target === projectId; },
        read(key) {
          const id = keyId(key);
          const row = db.prepare("SELECT * FROM feed_out_rules WHERE rule_id=?").get(id);
          if (!row) return null;
          validateRule(row, id);
          return { format: 1, spaceId: context.spaceId, project: { id: projectId, title: context.project(projectId).title }, rule: row };
        },
        apply(key, value) {
          const id = keyId(key);
          const active = db.prepare("SELECT enabled FROM feed_out_rules WHERE rule_id=?").get(id) as { enabled: number } | undefined;
          if (active?.enabled === 1) throw syncError("busy", "feed.error.sync_rule_active");
          if (value === null) { db.prepare("DELETE FROM feed_out_rules WHERE rule_id=?").run(id); return; }
          const wire = object(value);
          if (!hasExactOwnKeys(wire, ["format", "spaceId", "project", "rule"])) invalid();
          const project = object(wire.project);
          if (!hasExactOwnKeys(project, ["id", "title"])) invalid();
          if (wire.format !== 1 || wire.spaceId !== context.spaceId || project.id !== projectId || typeof project.title !== "string" || !project.title.trim()) invalid();
          const rule = validateRule(wire.rule, id);
          const values = COLUMNS.map(column => column === "enabled" ? 0 : rule[column] as string | number | null);
          db.prepare(`INSERT INTO feed_out_rules (${COLUMNS.join(",")}) VALUES (${sqlPlaceholders(COLUMNS.length)})
            ON CONFLICT(rule_id) DO UPDATE SET ${COLUMNS.filter(column => column !== "rule_id").map(column => `${column}=excluded.${column}`).join(",")}`).run(...values);
          context.authorize();
        },
      };
    },
  };
}

export const feedSync: PluginSyncDeclaration = {
  protocol_version: 1,
  collections: [
    { id: "capture_rules", adapter: { projection: "owner", conflict: "keep-both", location: { surface: FEED_PLUGIN_ID, project: true, record: 2 } }, tracking: feedRuleTracking, title: "消息捕捉规则", schema_version: 1, requires: [] },
    { id: "source_descriptions", adapter: { projection: "owner", conflict: "keep-both" }, title: "来源描述与历史", schema_version: 1, requires: [], sections: sourceSectionsDeclaration, tracking: sourceSectionsTracking,
      subjects: [{ kind: "source", table: "feed_sources", id: "source_id", gone: { column: "config_json", at: "/_molis_work_lifecycle/deleted_at" } }] },
    { id: "messages", adapter: { projection: "owner", conflict: "keep-both" }, title: "消息、材料与固定历史", schema_version: 1, requires: ["source_descriptions"], sections: messageSectionsDeclaration, tracking: messageSectionsTracking,
      subjects: [{ kind: "feed_item", table: "feed_items", id: "item_id", record: ["signal_id", "item_id"], parts: [{ table: "feed_materials", of: "item_id" }] }] },
    ATTENTION_SYNC_COLLECTION,
  ],
};
