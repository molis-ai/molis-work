import type { PrologueSavedHistoryPort } from "@molis-ai/molis-work-service-agent-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { homeBinding } from "./home-tables.js";

const readers = homeBinding<PrologueSavedHistoryPort>("saved-history");

export function bindSavedHistory(home: string, port: PrologueSavedHistoryPort): () => void {
  const bound = readers.get(home);
  if (bound && bound !== port) throw new ActionError("actions.home_mismatch", "Session history Home already bound", { text_key: "common.error.forbidden" });
  return readers.bind(home, port);
}

export function savedHistoryFor(home: string): PrologueSavedHistoryPort {
  const value = readers.get(home);
  if (!value) throw new ActionError("actions.plugin_unavailable", "Session history service not configured", { text_key: "common.error.unavailable" });
  return value;
}
