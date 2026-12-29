import type { DatabaseSync } from "node:sqlite";
import { homeTransaction } from "@molis-ai/molis-work-storage";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";

// A conversation was about to change something another one was still changing, and stopped to let the person say which goes first (122-3 ⑥,
// specs/work-mainline/contract-design.md §13). Kept so that the question is the same one on the page, under the circle and in the conversation.

export const INTENTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS mainline_intents (owner_actor_id TEXT NOT NULL, project_id TEXT NOT NULL, session_id TEXT NOT NULL, subject_kind TEXT NOT NULL, subject_id TEXT NOT NULL, at TEXT NOT NULL,
  PRIMARY KEY (owner_actor_id, project_id, session_id, subject_kind, subject_id));
`;

interface IntentScope { readonly db: DatabaseSync; readonly actorId: string; readonly projectId: string }
export interface Intent { readonly session: string; readonly subject: ActionSubject; readonly at: string }

export const readIntents = ({ db, actorId, projectId }: IntentScope, since: string): Intent[] =>
  (db.prepare("SELECT session_id, subject_kind, subject_id, at FROM mainline_intents WHERE owner_actor_id = ? AND project_id = ? AND at >= ? ORDER BY at").all(actorId, projectId, since) as { session_id: string; subject_kind: string; subject_id: string; at: string }[])
    .map(({ session_id, subject_kind, subject_id, at }) => ({ session: session_id, subject: { kind: subject_kind, id: subject_id }, at }));

/** `since`: the records of what the other one did are looked at from then on, so an older one says nothing any more. */
export function keepIntent({ db, actorId, projectId }: IntentScope, { session, subject, at }: Intent, since: string, changed: () => void): void {
  homeTransaction(db, () => {
    db.prepare("DELETE FROM mainline_intents WHERE owner_actor_id = ? AND project_id = ? AND at < ?").run(actorId, projectId, since);
    db.prepare(`INSERT INTO mainline_intents (owner_actor_id, project_id, session_id, subject_kind, subject_id, at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (owner_actor_id, project_id, session_id, subject_kind, subject_id) DO UPDATE SET at = excluded.at`).run(actorId, projectId, session, subject.kind, subject.id, at);
    changed();
  });
}
