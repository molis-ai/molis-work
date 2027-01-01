import { existsSync } from "node:fs";
import { type AssistantIdentity, DEFAULT_ASSISTANT_IDENTITY } from "@molis-ai/molis-work-contracts/services/assistant-identity";
import { homeSlot, homeTable, hostLog } from "@molis-ai/molis-work-host-base";
import { ASSISTANT_HOME_TABLES, readAssistantRow } from "@molis-ai/molis-work-service-assistant";
import { homeSqlitePath, scopedMolisWorkHome, withHomeDatabase } from "@molis-ai/molis-work-storage";

/**
 * Who the Assistant is to the person of a Home (117-6), as every sentence and every face of it asks: a page says its name in hundreds of
 * places, so it is read once and again after a change. The record is the Assistant's own (`AssistantSettingRecords`).
 */
const kept = homeSlot("assistant-identity", () => ({ identity: undefined as AssistantIdentity | undefined, listeners: new Set<() => void>() }));

/** Outside a Home's scope nobody has named it. A record that cannot be read is told in the log, and the page goes on with the platform's word. */
export function assistantIdentity(home = scopedMolisWorkHome()): AssistantIdentity {
  if (home === undefined) return DEFAULT_ASSISTANT_IDENTITY;
  const slot = homeTable(home, kept);
  if (slot.identity) return slot.identity;
  try {
    if (!existsSync(homeSqlitePath(home, "home"))) return DEFAULT_ASSISTANT_IDENTITY;
    return slot.identity = withHomeDatabase(home, ASSISTANT_HOME_TABLES, ({ reader }) => {
      const found = readAssistantRow(reader, "identity");
      // The picture is a record of its own and may still be on its way from another device: until it is here, its shape stands.
      return found?.picture && readAssistantRow(reader, "picture")?.sha256 !== found.picture ? { ...found, picture: null } : found;
    }) ?? DEFAULT_ASSISTANT_IDENTITY;
  } catch (error) {
    hostLog.warn("assistant-identity", "read_failed", error);
    return DEFAULT_ASSISTANT_IDENTITY;
  }
}

/** The person's own picture of it, by the digest the identity names; none once they chose another. */
export function assistantPicture(home: string, sha256: string): Buffer | null {
  const found = assistantIdentity(home).picture === sha256 ? withHomeDatabase(home, ASSISTANT_HOME_TABLES, ({ reader }) => readAssistantRow(reader, "picture")) : undefined;
  return found?.sha256 === sha256 ? Buffer.from(found.png, "base64") : null;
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
