import { rollbackPreservingError } from "@molis-ai/molis-work-storage";
import type { DatabaseSync } from "node:sqlite";
import type { CharacterRecord } from "@molis-ai/molis-work-contracts/modules/characters";

/** The single current record for each personal role. */
export class CharactersRepository {
  constructor(private readonly db: DatabaseSync, private readonly actorId: string) {}

  list(): CharacterRecord[] {
    return (this.db.prepare("SELECT record FROM character_records WHERE owner_actor_id = ? ORDER BY updated_at DESC, character_id")
      .all(this.actorId) as { record: string }[]).map(row => JSON.parse(row.record) as CharacterRecord);
  }

  get(id: string): CharacterRecord | null {
    const row = this.db.prepare("SELECT record FROM character_records WHERE character_id = ? AND owner_actor_id = ?")
      .get(id, this.actorId) as { record: string } | undefined;
    return row ? JSON.parse(row.record) as CharacterRecord : null;
  }

  insert(record: CharacterRecord): void {
    this.db.prepare("INSERT INTO character_records (character_id, owner_actor_id, updated_at, record) VALUES (?, ?, ?, ?)")
      .run(record.character_id, this.actorId, record.updated_at, JSON.stringify(record));
  }

  replace(record: CharacterRecord): void {
    this.db.prepare("UPDATE character_records SET updated_at = ?, record = ? WHERE character_id = ? AND owner_actor_id = ?")
      .run(record.updated_at, JSON.stringify(record), record.character_id, this.actorId);
  }

  private savepoints = 0;

  /** Keep edits to an original and its project sections atomic, including nested saves. */
  immediate<T>(operation: () => T): T {
    const nested = this.db.isTransaction;
    const name = `_char_tx_${this.savepoints + 1}`;
    this.db.exec(nested ? `SAVEPOINT ${name}` : "BEGIN IMMEDIATE");
    this.savepoints += 1;
    try {
      const result = operation();
      this.db.exec(nested ? `RELEASE ${name}` : "COMMIT");
      return result;
    } catch (error) {
      rollbackPreservingError(error, () => {
        if (this.db.isTransaction) this.db.exec(nested ? `ROLLBACK TO ${name}; RELEASE ${name}` : "ROLLBACK");
      });
      throw error;
    } finally {
      this.savepoints -= 1;
    }
  }
}
