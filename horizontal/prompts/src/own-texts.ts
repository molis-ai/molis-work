import type { PromptDatabase } from "./register.js";

/**
 * The texts a person wrote for the model themselves (class `user-owned`: a Character's instructions). There is no shipped default behind one,
 * so there is nothing to compare or restore: the module that owns the record says which text is whose, and reads and writes it here on its own
 * connection, in the transaction of the record it belongs to. A text goes to the model exactly as it was written (decision 91).
 */
export class OwnPromptTexts {
  constructor(private readonly db: PromptDatabase, private readonly ownerId: string) {}

  /** The text as it was written; empty when nothing was ever written under this id. */
  read(promptId: string): string {
    const row = this.db.prepare("SELECT body FROM prompt_own_texts WHERE owner_id = ? AND prompt_id = ?").get(this.ownerId, promptId) as { body: string } | undefined;
    return row?.body ?? "";
  }

  write(promptId: string, body: string): void {
    this.db.prepare("INSERT INTO prompt_own_texts(owner_id, prompt_id, body) VALUES (?, ?, ?) ON CONFLICT(owner_id, prompt_id) DO UPDATE SET body = excluded.body")
      .run(this.ownerId, promptId, body);
  }

  remove(promptId: string): void {
    this.db.prepare("DELETE FROM prompt_own_texts WHERE owner_id = ? AND prompt_id = ?").run(this.ownerId, promptId);
  }
}
