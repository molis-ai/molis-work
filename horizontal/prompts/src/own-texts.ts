import type { OpenOwnPromptTexts } from "@molis-ai/molis-work-contracts/services/prompts";

/** The texts a person wrote themselves, as they were written (decision 91), on the connection and in the transaction of the module that owns the record. */
export const openOwnPromptTexts: OpenOwnPromptTexts = (db, ownerId) => ({
  read(promptId) {
    const row = db.prepare("SELECT body FROM prompt_own_texts WHERE owner_id = ? AND prompt_id = ?").get(ownerId, promptId);
    return row ? String(row.body) : "";
  },
  write(promptId, body) {
    db.prepare("INSERT INTO prompt_own_texts(owner_id, prompt_id, body) VALUES (?, ?, ?) ON CONFLICT(owner_id, prompt_id) DO UPDATE SET body = excluded.body")
      .run(ownerId, promptId, body);
  },
  remove(promptId) {
    db.prepare("DELETE FROM prompt_own_texts WHERE owner_id = ? AND prompt_id = ?").run(ownerId, promptId);
  },
});
