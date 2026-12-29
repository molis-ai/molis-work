import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { ATTENTION_ENTRIES_TABLE, ATTENTION_ENTRY_COLUMNS, ATTENTION_SYNC_COLLECTION, type PluginAttentionDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginSyncBusinessDatabase, PluginSyncCollectionDefinition, PluginSyncCollectionOwner } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import { isAttentionId, type AttentionOwnedEntry } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { checkAttentionEntry, splitFields, sqlPlaceholders } from "@molis-ai/molis-work-plugin-sdk";
import { assertPortableConfig, readReplicaExtras, writeReplicaExtras, type ReplicaDatabase } from "@molis-ai/molis-work-sync-journal";

const syncErrors = defineErrorCodes("host", { attention_sync_invalid: "invalid", attention_sync_scope: "forbidden" });
const COLUMNS = ATTENTION_ENTRY_COLUMNS;

type Extras = { incarnation: unknown; envelope: Record<string, unknown>; entry: Record<string, unknown> };

export function withAttentionExtras(db: ReplicaDatabase, owner: PluginSyncCollectionOwner): PluginSyncCollectionOwner {
  return {
    ...owner,
    read(key) {
      const value = owner.read(key) as { entry: Record<string, unknown> } | null;
      if (!value) return null;
      const extras = readReplicaExtras(db, key) as Extras | undefined;
      if (!extras || extras.incarnation !== value.entry.incarnation) return value;
      return { ...extras.envelope, ...value, entry: { ...extras.entry, ...value.entry } };
    },
    apply(key, value) {
      let extras: Extras | undefined;
      if (value !== null) {
        const { fields, rest: envelope } = splitFields(value, ["format", "spaceId", "entry"], invalidSync);
        const { fields: row, rest: entry } = splitFields(fields.entry, COLUMNS, invalidSync);
        if (Object.keys(envelope).length || Object.keys(entry).length) {
          extras = { incarnation: row.incarnation, envelope, entry };
          assertPortableConfig(extras);
        }
      }
      owner.apply(key, value);
      writeReplicaExtras(db, key, extras);
    },
  };
}

/** Platform-owned projection of the manifest's attention subjects, scoped to their verified partition library. */
export function attentionCollection(projectId: string, declaration: PluginAttentionDeclaration): PluginSyncCollectionDefinition {
  return {
    statusScope: "library",
    tracking: ATTENTION_SYNC_COLLECTION.tracking!,
    create(db, context) {
      const decode = (key: string): string => {
        let parts: unknown;
        try { parts = JSON.parse(key); } catch { return invalidSync(); }
        if (!Array.isArray(parts) || parts.length !== 3 || typeof parts[0] !== "string" || parts[1] !== "attention" || !isAttentionId(parts[2])) invalidSync();
        if (parts[0] !== projectId) throw syncErrors.attention_sync_scope("Attention sync identity mismatch", { key: "common.error.forbidden" });
        return parts[2] as string;
      };
      const row = (entryId: string) => db.prepare(`SELECT ${COLUMNS.join(", ")} FROM ${ATTENTION_ENTRIES_TABLE} WHERE entry_id = ?`).get(entryId);
      return {
        authorizeKey(key) { decode(key); context.authorize(); context.project(projectId); },
        belongsToProject: (key, target) => { decode(key); return target === projectId; },
        canUpload: key => { decode(key); return context.canUploadProject(projectId) !== false; },
        read(key) {
          const id = decode(key), entry = row(id);
          if (!entry) return null;
          const value = { format: 1, spaceId: context.spaceId, entry };
          wire(value, id, context.spaceId, declaration);
          return value;
        },
        apply(key, value) {
          const entryId = decode(key);
          if (value === null) { db.prepare(`DELETE FROM ${ATTENTION_ENTRIES_TABLE} WHERE entry_id = ?`).run(entryId); return; }
          const entry = wire(value, entryId, context.spaceId, declaration);
          const twin = db.prepare(`SELECT entry_id FROM ${ATTENTION_ENTRIES_TABLE} WHERE subject_type = ? AND subject_id = ? AND reason = ? AND entry_id <> ?`)
            .get(entry.subject_type, entry.subject_id, entry.reason, entryId) as { entry_id: string } | undefined;
          if (twin && twin.entry_id < entryId) return;
          if (twin) db.prepare(`DELETE FROM ${ATTENTION_ENTRIES_TABLE} WHERE entry_id = ?`).run(twin.entry_id);
          const local = row(entryId) as Record<string, unknown> | undefined;
          const written = { ...entry, detail_json: JSON.stringify(entry.detail) } as Record<string, unknown>;
          const same = local !== undefined && COLUMNS.every(column => column === "revision" || local[column] === written[column]);
          upsert(db, entry, local === undefined ? entry.revision : Math.max(entry.revision, Number(local.revision) + (same ? 0 : 1)));
        },
      };
    },
  };
}

function wire(value: unknown, entryId: string, spaceId: string, declaration: PluginAttentionDeclaration): AttentionOwnedEntry {
  if (!isPlainRecord(value) || !isPlainRecord(value.entry)) invalidSync();
  if (value.spaceId !== spaceId) throw syncErrors.attention_sync_scope("Attention sync space mismatch", { key: "common.error.forbidden" });
  const entry = value.entry;
  const checked = checkAttentionEntry(Object.fromEntries(COLUMNS.filter(column => Object.hasOwn(entry, column)).map(column => [column, entry[column]])), declaration);
  if ("problem" in checked || checked.entry.entry_id !== entryId) invalidSync();
  return checked.entry;
}

function upsert(db: PluginSyncBusinessDatabase, entry: AttentionOwnedEntry, revision: number): void {
  if (!Number.isSafeInteger(revision)) invalidSync();
  const written: Record<string, unknown> = { ...entry, detail_json: JSON.stringify(entry.detail), revision };
  db.prepare(`INSERT INTO ${ATTENTION_ENTRIES_TABLE} (${COLUMNS.join(", ")}) VALUES (${sqlPlaceholders(COLUMNS.length)})
    ON CONFLICT (entry_id) DO UPDATE SET ${COLUMNS.filter(column => column !== "entry_id").map(column => `${column} = excluded.${column}`).join(", ")}`)
    .run(...COLUMNS.map(column => written[column] as string | number | null));
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function invalidSync(): never {
  throw syncErrors.attention_sync_invalid("Invalid attention sync data", { key: "common.error.invalid" });
}
