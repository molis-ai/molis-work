import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { PROMPT_HASH_PATTERN, promptErrors, type PromptOverridesFile } from "@molis-ai/molis-work-contracts/services/prompts";
import { readFields } from "@molis-ai/molis-work-plugin-sdk";
import { personalConfigReplica, type ReplicaDatabase } from "@molis-ai/molis-work-sync-journal";
import { isPromptEditBody, PromptEdits } from "./edits.js";
import { PROMPT_RECORD_BYTES, promptRecord } from "./portable.js";
import type { PromptRegister } from "./register.js";
import { PROMPT_EDITS_NAMESPACE } from "./schema.js";

const HASH = new RegExp(PROMPT_HASH_PATTERN, "u");
const invalid = () => new ActionError("actions.input_invalid", "Invalid synced prompt override", { text_key: "common.error.invalid" });
const refuse = (): never => { throw invalid(); };

function readKey(key: string): [string, string] {
  const parts = key.split("/");
  if (parts.length !== 2 || parts.some(part => !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/u.test(part))) throw invalid();
  return [parts[0]!, parts[1]!];
}

function portable(value: unknown, key: string): PromptOverridesFile {
  const file = readFields(value, ["format", "format_version", "exported_at", "overrides"], refuse);
  if (file.format !== "molis.prompt-overrides" || file.format_version !== 1 || typeof file.exported_at !== "string"
    || file.exported_at.length > 64 || !Number.isFinite(Date.parse(file.exported_at))
    || !Array.isArray(file.overrides) || file.overrides.length !== 1) throw invalid();
  const row = readFields(file.overrides[0], ["owner_id", "prompt_id", "title", "base_hash", "body"], refuse);
  const [owner, prompt] = readKey(key);
  if (row.owner_id !== owner || row.prompt_id !== prompt || typeof row.title !== "string"
    || !isPromptEditBody(row.body) || typeof row.base_hash !== "string" || !HASH.test(row.base_hash)) throw invalid();
  return { format: "molis.prompt-overrides", format_version: 1, exported_at: file.exported_at,
    overrides: [{ owner_id: owner, prompt_id: prompt, title: row.title, base_hash: row.base_hash, body: row.body }] };
}

/**
 * The person's prompt edits as their other devices see them. They are read and written on `db`, the connection of the sync batch, so each is part
 * of its transaction; the register only says what is declared and what may be edited. An internal prompt is neither sent nor taken (S-protected-prompt-override).
 * Devices may run different releases: an edit written against another default is kept, and shows as “default updated” here.
 */
export function promptEditsReplica(db: ReplicaDatabase, actor: string, spaceId: string, authorize: () => void, prompts: PromptRegister) {
  const edits = new PromptEdits(db);
  const registered = (key: string): void => {
    const [owner, prompt] = readKey(key);
    if (!prompts.has(owner, prompt)) throw new ActionError("actions.unavailable", "Prompt not registered on this device", { text_key: "workbench.prompts.error.device-missing", details: { sync_waiting: true } });
  };
  const assertEditable = (key: string): void => {
    readKey(key);
    if (prompts.isInternal(key)) throw promptErrors.internal("Sync cannot change internal prompts", { key: "workbench.prompts.error.read-only" }, { key });
  };
  return personalConfigReplica(db, PROMPT_EDITS_NAMESPACE, { spaceId, authorize }, {
    maximumBytes: PROMPT_RECORD_BYTES,
    key: assertEditable,
    // Skip internal or malformed keys before the outbox is read, so a tampered row cannot hold up everything behind it. An edit that may not
    // leave the device is not tried either: a tried and refused one is parked as failed, and would stay parked after the person rewrote it.
    canUpload(key) {
      let owner: string, prompt: string;
      try { [owner, prompt] = readKey(key); } catch { return false; }
      if (prompts.isInternal(key)) return false;
      // One this device has not registered yet is left to `read`, which says it is waiting for that.
      return !prompts.has(owner, prompt) || !prompts.view(key).sync_blocked;
    },
    read(key) {
      const saved = edits.read(key);
      if (!saved || saved.actor_id !== actor) return null;
      registered(key);
      return portable(promptRecord(prompts.view(key), saved), key);
    },
    readReceived: (key, value) => portable(value, key),
    apply(key, value) {
      const existing = edits.read(key);
      if (existing && existing.actor_id !== actor) throw new ActionError("actions.forbidden", "Prompt override belongs to another account", { text_key: "common.error.forbidden" });
      assertEditable(key);
      if (value === null && !existing) return;
      registered(key);
      const [incoming] = value === null ? [] : portable(value, key).overrides;
      edits.write(key, { body: incoming?.body ?? null, base_hash: incoming?.base_hash ?? prompts.defaultHash(key), actor_id: actor });
    },
  });
}
