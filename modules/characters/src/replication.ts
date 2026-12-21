import { characterFromRow, characterToRow, originalText } from "./service.js";
import type { OwnPromptTextStore } from "@molis-ai/molis-work-contracts/services/prompts";
import { defineErrorCodes, type ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { SYNC_ERROR_KINDS, syncWaitsForDependencies } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { DatabaseSync } from "node:sqlite";
import type { CharacterRecord } from "@molis-ai/molis-work-contracts/modules/characters";
import { parseCharacterContent } from "@molis-ai/molis-work-contracts/modules/characters";
import type { SyncConflictState, SyncReplicaAdapter } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { readDatabaseSpace } from "@molis-ai/molis-work-storage";
import { createSqliteReplica, initializeReplica, namespacedReplicaDatabase, readReplicaExtras,
  replicaMarkSql, replicaTransaction, queueReplicaChange, writeReplicaExtras } from "@molis-ai/molis-work-sync-journal";

const syncErrors = defineErrorCodes("characters", SYNC_ERROR_KINDS);
function syncError(kind: "invalid" | "scope", reason: `sync.${string}`): ActionError {
  const details = { reason, sync_waiting: syncWaitsForDependencies(kind) };
  return kind === "invalid"
    ? syncErrors.sync_invalid("Invalid synced character draft", { key: "common.error.invalid" }, details)
    : syncErrors.sync_scope("Synced character space or owner mismatch", { key: "common.error.forbidden" }, details);
}

interface CharacterExtras {
  envelope?: Record<string, unknown>;
  record?: Record<string, unknown>;
}

const ENVELOPE_REQUIRED = ["format", "spaceId", "record"] as const;
const RECORD_REQUIRED = ["character_id", "owner_actor_id", "state", "title", "instructions", "host_tools", "created_at", "updated_at"] as const;
const RECORD_OPTIONAL = ["action_tools", "skills", "import_snapshot"] as const;

function invalid(): never { throw syncError("invalid", "sync.character_draft_invalid"); }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}
/** Tolerates and extracts unknown future fields (#105) while requiring every declared mandatory key. */
function splitKnown(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): { rest: Record<string, unknown> | undefined } {
  if (required.some(key => !Object.hasOwn(value, key))) invalid();
  const known = new Set([...required, ...optional]);
  const rest: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!known.has(key)) Object.defineProperty(rest, key, { value: entry, enumerable: true, writable: true, configurable: true });
  }
  return { rest: Object.keys(rest).length ? rest : undefined };
}
function parseRecord(value: unknown, id: string, actorId: string): { record: CharacterRecord; extraRecord: Record<string, unknown> | undefined } {
  const x = object(value);
  const { rest: extraRecord } = splitKnown(x, RECORD_REQUIRED, RECORD_OPTIONAL);
  if (x.character_id !== id || x.owner_actor_id !== actorId
    || !["active", "disabled", "tombstoned"].includes(String(x.state))
    || typeof x.created_at !== "string" || !Number.isFinite(Date.parse(x.created_at))
    || typeof x.updated_at !== "string" || !Number.isFinite(Date.parse(x.updated_at))) invalid();
  let parsed: ReturnType<typeof parseCharacterContent>;
  try { parsed = parseCharacterContent(x); } catch { invalid(); }
  return {
    record: {
      character_id: id, owner_actor_id: actorId, state: x.state as CharacterRecord["state"], title: parsed.title,
      instructions: x.instructions as string, host_tools: parsed.host_tools, created_at: x.created_at as string, updated_at: x.updated_at as string,
      ...(parsed.action_tools === undefined ? {} : { action_tools: parsed.action_tools }),
      ...(parsed.skills === undefined ? {} : { skills: parsed.skills }),
      ...(parsed.import_snapshot === undefined ? {} : { import_snapshot: parsed.import_snapshot }),
    },
    extraRecord,
  };
}

function mergeCharacterExtras(
  envelope: { format: 1; spaceId: string; record: CharacterRecord },
  extras: CharacterExtras | undefined,
): Record<string, unknown> {
  if (!extras) return envelope;
  return { ...extras.envelope, format: envelope.format, spaceId: envelope.spaceId, record: { ...extras.record, ...envelope.record } };
}

/** The baseline owns every trigger. A local store has no active replica state, so its writes do not enqueue uploads. */
export const CHARACTERS_SYNC_TRIGGERS = (["INSERT", "UPDATE", "DELETE"] as const).map(event => {
  const row = event === "DELETE" ? "OLD" : "NEW";
  const mark = replicaMarkSql(`json_array(${row}.owner_actor_id,'character',${row}.character_id)`, "1=1", "characters");
  return `CREATE TRIGGER IF NOT EXISTS characters_sync_${event.toLowerCase()} AFTER ${event} ON character_records BEGIN ${mark} END;`;
}).join("\n");

export function initializeCharactersReplication(db: DatabaseSync): void {
  const ledger = namespacedReplicaDatabase(db, "characters");
  replicaTransaction(db, () => {
    const first = initializeReplica(ledger);
    if (first) for (const row of db.prepare("SELECT owner_actor_id,character_id FROM character_records ORDER BY character_id").all())
      queueReplicaChange(ledger, JSON.stringify([row.owner_actor_id, "character", row.character_id]));
  });
}

export function createCharactersReplica(db: DatabaseSync, actorId: string, texts: OwnPromptTextStore, context: {
  spaceId: string; authorize(): void; conflictState?: SyncConflictState;
}): SyncReplicaAdapter {
  const binding = readDatabaseSpace(db);
  if (binding?.kind !== "personal" || binding.spaceId !== context.spaceId) throw syncError("scope", "sync.character_space_mismatch");
  const ledger = namespacedReplicaDatabase(db, "characters");
  const idFromKey = (key: string): string => {
    let parts: unknown;
    try { parts = JSON.parse(key); } catch { invalid(); }
    if (!Array.isArray(parts) || parts.length !== 3 || parts[0] !== actorId
      || parts[1] !== "character" || typeof parts[2] !== "string" || !parts[2] || parts[2].length > 200) invalid();
    return parts[2];
  };
  const parseWire = (value: unknown, id: string) => {
    const wire = object(value);
    const { rest: extraEnvelope } = splitKnown(wire, ENVELOPE_REQUIRED);
    if (wire.format !== 1 || wire.spaceId !== context.spaceId) invalid();
    const { record, extraRecord } = parseRecord(wire.record, id, actorId);
    const extras: CharacterExtras = {};
    if (extraEnvelope) extras.envelope = extraEnvelope;
    if (extraRecord) extras.record = extraRecord;
    return { record, extras: Object.keys(extras).length ? extras : undefined };
  };
  return createSqliteReplica(ledger, {
    authorize: context.authorize,
    conflictState: context.conflictState,
    belongsToProject(key) { idFromKey(key); return false; },
    canUpload: key => { try { idFromKey(key); return true; } catch { return false; } },
    read(key) {
      const id = idFromKey(key);
      const row = db.prepare("SELECT owner_actor_id,record FROM character_records WHERE character_id=?").get(id) as {
        owner_actor_id: string; record: string;
      } | undefined;
      if (!row) return null;
      if (row.owner_actor_id !== actorId) throw syncError("scope", "sync.character_owner_mismatch");
      const { record } = parseRecord(characterFromRow(texts, id, row.record), id, actorId);
      const extras = readReplicaExtras(ledger, key) as CharacterExtras | undefined;
      return mergeCharacterExtras({ format: 1, spaceId: context.spaceId, record }, extras);
    },
    readReceived(key, value) {
      const id = idFromKey(key);
      const { record, extras } = parseWire(value, id);
      return mergeCharacterExtras({ format: 1, spaceId: context.spaceId, record }, extras);
    },
    apply(key, value) {
      const id = idFromKey(key);
      const current = db.prepare("SELECT owner_actor_id FROM character_records WHERE character_id=?").get(id) as {
        owner_actor_id: string;
      } | undefined;
      if (current && current.owner_actor_id !== actorId) throw syncError("scope", "sync.character_owner_mismatch");
      if (value === null) {
        db.prepare("DELETE FROM character_records WHERE character_id=? AND owner_actor_id=?").run(id, actorId);
        texts.remove(originalText(id));
        writeReplicaExtras(ledger, key, undefined);
        return;
      }
      const { record, extras } = parseWire(value, id);
      db.prepare(`INSERT INTO character_records(character_id,owner_actor_id,updated_at,record) VALUES (?,?,?,?)
        ON CONFLICT(character_id) DO UPDATE SET updated_at=excluded.updated_at,record=excluded.record`)
        .run(id, actorId, record.updated_at, characterToRow(texts, record));
      writeReplicaExtras(ledger, key, extras as Record<string, unknown> | undefined);
      context.authorize();
    },
  });
}
