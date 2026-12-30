import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { CONVERSATION_ATTACHMENT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/services/materials";
import { forgetOwnedAttachments } from "@molis-ai/molis-work-service-materials";
import { homeTransaction, SQLITE_BUSY_TIMEOUT_MS, type openHomeBlockDatabase } from "@molis-ai/molis-work-storage";
import { ASSISTANT_ATTACHMENT_OWNER } from "./assistant-attachments.js";
import { identity, type AssistantRelations } from "./assistant-relations.js";
import { forgetProactiveProject } from "./assistant-proactive.js";
import { scheduledHandPrefix } from "./assistant-scheduled-hands.js";
import { assistantReceiptPrefix } from "./assistant-setting-records.js";
import { readStoredWork } from "./assistant-store.js";
import { workConnectionsKey } from "./assistant-work-connections.js";
import { dropUndos } from "./change-undos.js";

/** What only a running Assistant can do for a work that is going away. */
export interface AssistantProjectLive {
  /** Stops the round the work is running. A work with nothing running is fine. */
  stop(workId: string): Promise<void>;
  /** Removes a timed follow-up and cancels what the runtime queued for it. */
  dropFollowUp?(followUpId: string): Promise<void>;
}

/** Everything a work keeps under its id, the work last. Reported usage stays in the person's daily statistics. */
const WORK_TABLES = ["assistant_rounds", "assistant_cards", "assistant_work_cards", "assistant_followups", "assistant_unsettled", "assistant_observed", "assistant_requests", "assistant_works"] as const;

/** The conversation attachments a stored work or round names (uploaded files and pictures), by digest. */
function namedAttachments(bodies: Iterable<string>, into = new Map<string, MaterialRef>()): Map<string, MaterialRef> {
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) { for (const item of value) visit(item); return; }
    if (!value || typeof value !== "object") return;
    const ref = value as Partial<MaterialRef>;
    if (ref.subject?.kind === CONVERSATION_ATTACHMENT_SUBJECT_KIND && typeof ref.subject.id === "string") { into.set(ref.subject.id, ref as MaterialRef); return; }
    for (const item of Object.values(value)) visit(item);
  };
  for (const body of bodies) visit(JSON.parse(body));
  return into;
}

const bodiesOf = (db: ReturnType<typeof openHomeBlockDatabase>, sql: string, ...values: string[]) => (db.prepare(sql).all(...values) as Array<{ body: string }>).map(row => row.body);

/** Removes every work of one project with all that is kept under it. `live` is asked for only when the project has works to stop. */
export async function purgeAssistantWorks({ home, db, relations, live }: {
  home: string; db: ReturnType<typeof openHomeBlockDatabase>; relations: AssistantRelations; live: () => AssistantProjectLive;
}, projectId: string): Promise<number> {
  db.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS};`);
  const works = (db.prepare("SELECT body FROM assistant_works WHERE json_extract(body, '$.project_ref.project_id') = ? OR json_extract(body, '$.scope.project_id') = ?")
    .all(projectId, projectId) as Array<{ body: string }>).map(row => readStoredWork(row.body));
  if (works.length) {
    const running = live();
    for (const work of works) {
      await running.stop(work.work_id);
      if (!running.dropFollowUp) continue;
      for (const row of db.prepare("SELECT followup_id FROM assistant_followups WHERE work_id = ?").all(work.work_id) as Array<{ followup_id: string }>) {
        await running.dropFollowUp(row.followup_id);
      }
    }
  }
  const named = namedAttachments(works.flatMap(work => [JSON.stringify(work), ...bodiesOf(db, "SELECT body FROM assistant_rounds WHERE work_id = ?", work.work_id)]));
  homeTransaction(db, () => {
    forgetProactiveProject(db, projectId);
    for (const prefix of [assistantReceiptPrefix(projectId), scheduledHandPrefix(projectId)]) db.prepare("DELETE FROM assistant_settings WHERE substr(key,1,length(?))=?").run(prefix, prefix);
    for (const work of works) {
      const id = identity(work);
      for (const related of relations.forWork(id)) relations.unlink(id, related.relation, related.object, "assistant.project_deleted");
      db.prepare("DELETE FROM assistant_settings WHERE actor_id=? AND key=?").run(work.actor_id, workConnectionsKey(work.work_id));
      dropUndos(db, work.work_id);
      for (const table of WORK_TABLES) db.prepare(`DELETE FROM ${table} WHERE work_id = ?`).run(work.work_id);
    }
  }, "Assistant works");
  if (named.size) {
    const kept = namedAttachments([...bodiesOf(db, "SELECT body FROM assistant_works"), ...bodiesOf(db, "SELECT body FROM assistant_rounds")]);
    await forgetOwnedAttachments(home, ASSISTANT_ATTACHMENT_OWNER, [...named].filter(([id]) => !kept.has(id)).map(([, ref]) => ref));
  }
  return works.length;
}
