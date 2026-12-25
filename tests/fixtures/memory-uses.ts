import { DatabaseSync } from "node:sqlite";
import type { MemoryLedgerPort, MemoryUseRecord } from "@molis-ai/molis-work-contracts/services/memory";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";

/** Every recent use this Home keeps, newest first, read from its own rows. */
export function memoryUses(home: string, filter: { memory_id?: string; work_id?: string } = {}): MemoryUseRecord[] {
  const db = new DatabaseSync(homeSqlitePath(home, "home"), { readOnly: true });
  try {
    return db.prepare("SELECT body FROM memory_events WHERE entry='use' ORDER BY at DESC, rowid DESC").all().map(row => JSON.parse(String(row.body)) as MemoryUseRecord)
      .filter(use => (!filter.memory_id || use.memory_id === filter.memory_id) && (!filter.work_id || use.work_id === filter.work_id));
  } finally { db.close(); }
}

/** A model's answer had this memory before it. */
export function noteUse(ledger: MemoryLedgerPort, memory_id: string, use: Partial<MemoryUseRecord> = {}): MemoryUseRecord {
  const record: MemoryUseRecord = { memory_id, memory_version: 1, work: use.work_id ?? "work", work_id: "work", at: new Date().toISOString(), consumer: "agent", title: "Release preparation", ...use };
  ledger.noteUses([record]);
  return record;
}
