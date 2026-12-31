import { existsSync } from "node:fs";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { type AssistantIdentity, DEFAULT_ASSISTANT_IDENTITY, isAssistantIdentity, isAssistantPicture } from "@molis-ai/molis-work-contracts/services/assistant-identity";
import { homeSlot, homeTable, hostLog } from "@molis-ai/molis-work-host-base";
import { type AssistantAcquaintance, ASSISTANT_HOME_TABLES } from "@molis-ai/molis-work-service-assistant";
import { homePrompts } from "../agent-definitions/instructions.js";
import { ASSISTANT_MANNER_PROMPTS } from "../agent-definitions/system-prompts.js";
import { homeSqlitePath, scopedMolisWorkHome, withHomeDatabase } from "@molis-ai/molis-work-storage";

/**
 * Who the Assistant is to the person of a Home (117-6), as every sentence and every face of it asks: a page says its name in hundreds of
 * places, so it is read once and again after a change. The record is the Assistant's own (`AssistantSettingRecords`).
 */
const kept = homeSlot("assistant-identity", () => ({ identity: undefined as AssistantIdentity | undefined, listeners: new Set<() => void>() }));

const stored = (home: string, key: "identity" | "picture"): unknown => {
  if (!existsSync(homeSqlitePath(home, "home"))) return undefined;
  const row = withHomeDatabase(home, ASSISTANT_HOME_TABLES, ({ reader }) =>
    reader.prepare("SELECT value FROM assistant_settings WHERE actor_id = ? AND key = ?").get(LOCAL_PERSON_ACTOR_ID, key) as { value: string } | undefined);
  return row && JSON.parse(row.value);
};

/** Outside a Home's scope nobody has named it. A record that cannot be read is told in the log, and the page goes on with the platform's word. */
export function assistantIdentity(home = scopedMolisWorkHome()): AssistantIdentity {
  if (home === undefined) return DEFAULT_ASSISTANT_IDENTITY;
  const slot = homeTable(home, kept);
  if (slot.identity) return slot.identity;
  try {
    const found = stored(home, "identity");
    return slot.identity = isAssistantIdentity(found) ? found : DEFAULT_ASSISTANT_IDENTITY;
  } catch (error) {
    hostLog.warn("assistant-identity", "read_failed", error);
    return DEFAULT_ASSISTANT_IDENTITY;
  }
}

/** The person's own picture of it, by the digest the identity names; none once they chose another. */
export function assistantPicture(home: string, sha256: string): Buffer | null {
  const found = assistantIdentity(home).picture === sha256 ? stored(home, "picture") : null;
  return isAssistantPicture(found) && found?.sha256 === sha256 ? Buffer.from(found.png, "base64") : null;
}

/** Said after a change is in, by the store and by what arrived from another device. */
export function assistantIdentityChanged(home: string): void {
  const slot = homeTable(home, kept);
  slot.identity = undefined;
  for (const listener of slot.listeners) {
    try { listener(); } catch (error) { hostLog.warn("assistant-identity", "listener_failed", error); }
  }
}
export function onAssistantIdentity(home: string, listener: () => void): () => void {
  const { listeners } = homeTable(home, kept);
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * What the Assistant is told of the two of them in each of its rounds with the person (117-6). It is the person's own setting, so it is given
 * every time, unlike a memory, which a model may pass over (decision 133). Null while there is nothing to tell.
 */
export function assistantAcquaintance(home: string): AssistantAcquaintance | null {
  const { name, call, manner, face } = assistantIdentity(home);
  if (!name && !call && !face) return null;
  const { owner_id, prompt_id } = ASSISTANT_MANNER_PROMPTS[manner];
  return { ...(name ? { your_name: name } : {}), ...(call ? { call_the_person: call } : {}), how_you_talk: homePrompts(home).inForce(owner_id, prompt_id).body };
}
