import { rollbackPreservingError } from "@molis-ai/molis-work-storage";
import type { DatabaseSync } from "node:sqlite";
import type { CharacterRecord } from "@molis-ai/molis-work-contracts/modules/characters";
import { OwnPromptTexts } from "@molis-ai/molis-work-service-prompts";

/** A Character's instructions are the person's own prompt: their text is kept by the prompt package, the record here holds everything else. */
export const characterTexts = (db: DatabaseSync): OwnPromptTexts => new OwnPromptTexts(db, "system:characters");
export const originalText = (characterId: string): string => `character.${characterId}`;
/** A project member's own way of working, while it does not follow the original's. */
export const memberText = (memberId: string): string => `member.${memberId}`;

/** The stored record with its text, whole again. */
export function characterFromRow(texts: OwnPromptTexts, id: string, record: string): CharacterRecord {
  return { ...JSON.parse(record) as Omit<CharacterRecord, "instructions">, instructions: texts.read(originalText(id)) };
}

/** The two halves of a save, written inside the caller's transaction. */
export function characterToRow(texts: OwnPromptTexts, { instructions, ...record }: CharacterRecord): string {
  texts.write(originalText(record.character_id), instructions);
  return JSON.stringify(record);
}

/** The single current record for each personal role. */
export class CharactersRepository {
  private readonly texts: OwnPromptTexts;
  constructor(private readonly db: DatabaseSync, private readonly actorId: string) { this.texts = characterTexts(db); }

  list(): CharacterRecord[] {
    return (this.db.prepare("SELECT character_id, record FROM character_records WHERE owner_actor_id = ? ORDER BY updated_at DESC, character_id")
      .all(this.actorId) as { character_id: string; record: string }[]).map(row => characterFromRow(this.texts, row.character_id, row.record));
  }

  get(id: string): CharacterRecord | null {
    const row = this.db.prepare("SELECT record FROM character_records WHERE character_id = ? AND owner_actor_id = ?")
      .get(id, this.actorId) as { record: string } | undefined;
    return row ? characterFromRow(this.texts, id, row.record) : null;
  }

  insert(record: CharacterRecord): void {
    this.immediate(() => this.db.prepare("INSERT INTO character_records (character_id, owner_actor_id, updated_at, record) VALUES (?, ?, ?, ?)")
      .run(record.character_id, this.actorId, record.updated_at, characterToRow(this.texts, record)));
  }

  replace(record: CharacterRecord): void {
    this.immediate(() => this.db.prepare("UPDATE character_records SET updated_at = ?, record = ? WHERE character_id = ? AND owner_actor_id = ?")
      .run(record.updated_at, characterToRow(this.texts, record), record.character_id, this.actorId));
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
