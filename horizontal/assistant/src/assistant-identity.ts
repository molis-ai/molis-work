import { createHash } from "node:crypto";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import {
  ASSISTANT_IDENTITY_SETTING, ASSISTANT_PICTURE_BYTES, ASSISTANT_PICTURE_SETTING, type AssistantIdentity, type AssistantPicture, isAssistantIdentity, isAssistantPicture,
} from "@molis-ai/molis-work-contracts/services/assistant-identity";
import { personalConfigJournal, personalConfigReplica, type ReplicaDatabase } from "@molis-ai/molis-work-sync-journal";
import { assistantErrors } from "./assistant-errors.js";

/** The rows of `assistant_settings` that hold who the Assistant is to the person. They alone follow the person to their other devices. */
const ROWS = { identity: ASSISTANT_IDENTITY_SETTING, picture: ASSISTANT_PICTURE_SETTING } as const;
type Row = keyof typeof ROWS;

const invalid = () => assistantErrors.setting_invalid("Invalid assistant identity", { key: "workbench.settings-assistant.identity-invalid" });

export function checkedIdentity(value: unknown): AssistantIdentity {
  if (!isAssistantIdentity(value)) throw invalid();
  return value;
}
/** The picture is what its digest says, so a page may keep it for good under that name. */
export function checkedPicture(value: unknown): AssistantPicture | null {
  if (!isAssistantPicture(value)) throw invalid();
  if (value === null) return null;
  const bytes = Buffer.from(value.png, "base64");
  if (bytes.length > ASSISTANT_PICTURE_BYTES || createHash("sha256").update(bytes).digest("hex") !== value.sha256) throw invalid();
  return value;
}

/** What the person keeps of it, for a reader that opens the Home's database without the store. Undefined where nothing usable is. */
export function readAssistantRow(db: Pick<ReplicaDatabase, "prepare">, key: "identity"): AssistantIdentity | undefined;
export function readAssistantRow(db: Pick<ReplicaDatabase, "prepare">, key: "picture"): AssistantPicture | undefined;
export function readAssistantRow(db: Pick<ReplicaDatabase, "prepare">, key: Row): AssistantIdentity | AssistantPicture | undefined {
  const row = db.prepare("SELECT value FROM assistant_settings WHERE actor_id = ? AND key = ?").get(LOCAL_PERSON_ACTOR_ID, key) as { value: string } | undefined;
  const found: unknown = row && JSON.parse(row.value);
  return key === "identity" ? isAssistantIdentity(found) ? found : undefined : isAssistantPicture(found) ? found ?? undefined : undefined;
}

export const ASSISTANT_IDENTITY_JOURNAL = "personal_assistant_identity";
export const assistantIdentityJournal = personalConfigJournal(ASSISTANT_IDENTITY_JOURNAL, "assistant_settings", row => `${row}.key`,
  row => `${row}.actor_id = '${LOCAL_PERSON_ACTOR_ID}' AND ${row}.key IN ('identity', 'picture')`);

/** A picture in base64, its digest and the envelope around them. */
const RECORD_BYTES = Math.ceil(ASSISTANT_PICTURE_BYTES / 3) * 4 + 1024;

/** The person's Assistant as their other devices see it. `changed` is told after a change that arrived is in. */
export function assistantIdentityReplica(db: ReplicaDatabase, spaceId: string, authorize: () => void, changed?: () => void) {
  const rowOf = (key: string): Row => { if (!Object.hasOwn(ROWS, key)) throw invalid(); return key as Row; };
  const checked = (key: string, data: unknown): JsonValue => (rowOf(key) === "identity" ? checkedIdentity(data) : checkedPicture(data)) as unknown as JsonValue;
  return personalConfigReplica(db, ASSISTANT_IDENTITY_JOURNAL, { spaceId, authorize }, {
    maximumBytes: RECORD_BYTES,
    // What a person calls it or is called is their own words, not a setting's path.
    kind: "authored",
    key(key) { rowOf(key); },
    read(key) {
      const row = db.prepare("SELECT value FROM assistant_settings WHERE actor_id = ? AND key = ?").get(LOCAL_PERSON_ACTOR_ID, rowOf(key)) as { value: string } | undefined;
      return row ? checked(key, JSON.parse(row.value)) : null;
    },
    readReceived: checked,
    apply(key, data) {
      const row = rowOf(key);
      if (data === null) db.prepare("DELETE FROM assistant_settings WHERE actor_id = ? AND key = ?").run(LOCAL_PERSON_ACTOR_ID, row);
      else db.prepare(`INSERT INTO assistant_settings(actor_id, key, revision, value) VALUES (?, ?, 1, ?)
        ON CONFLICT(actor_id, key) DO UPDATE SET revision = assistant_settings.revision + 1, value = excluded.value`).run(LOCAL_PERSON_ACTOR_ID, row, JSON.stringify(checked(key, data)));
      if (changed) queueMicrotask(changed);
    },
  });
}
