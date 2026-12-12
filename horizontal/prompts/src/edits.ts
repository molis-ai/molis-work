import { replicaTransaction, type ReplicaDatabase } from "@molis-ai/molis-work-sync-journal";

/** The person's own version of a prompt, as it was saved. `base_hash` is the default it was written against. */
export interface PromptEdit { key: string; revision: number; base_hash: string; body: string; updated_at: string; actor_id: string }

/** Only test for content. The spaces around it are part of the person's edit. */
export function isPromptEditBody(body: unknown): body is string {
  return typeof body === "string" && body.trim().length > 0;
}

/**
 * The person's edits and every version they saved. It knows no declarations: whether a prompt may be edited is the register's to say first.
 * A caller that holds a transaction of its own (a sync batch) opens this on that connection, so the edit is part of it.
 */
export class PromptEdits {
  constructor(private readonly db: ReplicaDatabase, private readonly now: () => Date = () => new Date()) {}

  read(key: string): PromptEdit | null {
    return (this.db.prepare("SELECT * FROM prompt_edits WHERE key = ?").get(key) as unknown as PromptEdit | undefined) ?? null;
  }

  /** Save a version, or with `body: null` go back to the default; either is a row of the history. */
  write(key: string, edit: { body: string | null; base_hash: string; actor_id: string }): number {
    const at = this.now().toISOString();
    // One savepoint: a transaction by itself, and part of the caller's when it holds one.
    return replicaTransaction(this.db, () => {
      const { next } = this.db.prepare("SELECT COALESCE(MAX(revision), 0) + 1 AS next FROM prompt_edit_history WHERE key = ?").get(key) as unknown as { next: number };
      if (edit.body === null) this.db.prepare("DELETE FROM prompt_edits WHERE key = ?").run(key);
      else {
        this.db.prepare(`INSERT INTO prompt_edits(key,revision,base_hash,body,updated_at,actor_id) VALUES (?,?,?,?,?,?)
          ON CONFLICT(key) DO UPDATE SET revision=excluded.revision, base_hash=excluded.base_hash, body=excluded.body, updated_at=excluded.updated_at, actor_id=excluded.actor_id`)
          .run(key, next, edit.base_hash, edit.body, at, edit.actor_id);
      }
      this.db.prepare("INSERT INTO prompt_edit_history(key,revision,action,body,base_hash,at,actor_id) VALUES (?,?,?,?,?,?,?)")
        .run(key, next, edit.body === null ? "reset" : "save", edit.body, edit.base_hash, at, edit.actor_id);
      return Number(next);
    });
  }
}
