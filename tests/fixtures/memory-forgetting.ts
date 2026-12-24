import { DatabaseSync } from "node:sqlite";
import type { MemoryForgettingFacts } from "@molis-ai/molis-work-contracts/services/memory";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";

/** What this Home has decided to forget, read from its own rows without opening the ledger. */
export function inspectMemoryForgetting(home: string): MemoryForgettingFacts {
  const db = new DatabaseSync(homeSqlitePath(home, "home"), { readOnly: true });
  try {
    return { leaving: [], decisions: db.prepare("SELECT body FROM memory_pending WHERE kind='forget' ORDER BY actor_id, id").all()
      .map(row => JSON.parse(String(row.body)) as MemoryForgettingFacts["decisions"][number]) };
  } finally { db.close(); }
}
