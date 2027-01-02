import type { openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import { type AssistantRelations, identity } from "./assistant-relations.js";
import type { StoredWork } from "./assistant-store.js";
import { dropUndos } from "./change-undos.js";

/** Everything a work keeps under its id, the work last. Reported usage stays in the person's daily statistics. */
const WORK_TABLES = ["assistant_rounds", "assistant_cards", "assistant_work_cards", "assistant_followups", "assistant_unsettled", "assistant_observed", "assistant_requests", "assistant_change_waits", "assistant_wait_checks", "assistant_works"] as const;

/** Which account a work uses for each kind of service, as the person chose it there. */
export const workConnectionsKey = (workId: string) => `connection-choice:${workId}`;

/** Takes these works away with all that is kept under them, within the caller's write. `why`: what the relations they had record of it. */
export function dropWorks(db: ReturnType<typeof openHomeSqliteDatabase>, relations: AssistantRelations, works: readonly StoredWork[], why: string): void {
  for (const work of works) {
    const id = identity(work);
    for (const related of relations.forWork(id)) relations.unlink(id, related.relation, related.object, why);
    db.prepare("DELETE FROM assistant_settings WHERE actor_id=? AND key=?").run(work.actor_id, workConnectionsKey(work.work_id));
    dropUndos(db, work.work_id);
    for (const table of WORK_TABLES) db.prepare(`DELETE FROM ${table} WHERE work_id = ?`).run(work.work_id);
  }
}
