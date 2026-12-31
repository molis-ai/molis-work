import { defineSearchEntriesAction, searchRevisionOf, searchText, type ActionDefinition, type ActionHandlerBinding, type SearchEntry } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindSearchEntriesHandler } from "@molis-ai/molis-work-plugin-sdk";
import type { openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import { ASSISTANT_WORK_KIND } from "./assistant-service-shared.js";

/** How much of the person's own words of a conversation the index holds, newest first. */
const SAID_CHARS = 4_000;

/**
 * The person's conversations with the Assistant in the system search: found by their title and by what the person said in them, put away or not. Only the
 * person finds them; nothing the model answered is indexed. A part the Assistant handed out and a reply in somebody's comments are shown
 * where they belong and are not listed.
 */
const source = defineSearchEntriesAction("assistant.search.entries", [{ kind: ASSISTANT_WORK_KIND, title: "Conversation", title_text: { key: "workbench.object-kind.conversation" }, surface: "assistant", glyph: "message" }], "Assistant conversations", [], "project", ["user"]);
export const assistantSearchAction = { ...source, provider_id: "system.assistant.rules", action: { ...source.action,
  title_text: { key: "workbench.capability-library.system-assistant-rules--assistant-search-entries.title" },
  description_text: { key: "workbench.capability-library.system-assistant-rules--assistant-search-entries.description" } } };

export interface AssistantSearchIndex {
  entries(actorId: string, projectId: string): SearchEntry[];
}

/** Reads the works and their rounds in one go: the index asks for the whole list whenever the person searches. */
export function createAssistantSearch(db: ReturnType<typeof openHomeSqliteDatabase>): AssistantSearchIndex {
  return {
    entries(actorId: string, projectId: string): SearchEntry[] {
      const rows = db.prepare(`SELECT work_id, json_extract(body,'$.title') AS title, updated_at,
        (SELECT group_concat(said, char(10)) FROM (SELECT json_extract(r.body,'$.text') AS said FROM assistant_rounds r
          WHERE r.work_id = w.work_id AND json_extract(r.body,'$.written_by') IS NULL ORDER BY r.position DESC)) AS said
      FROM assistant_works w WHERE actor_id = ? AND json_extract(body,'$.scope.project_id') = ?
        AND json_extract(body,'$.delegated_by') IS NULL AND json_extract(body,'$.reply_target') IS NULL AND json_extract(body,'$.look') IS NULL`).all(actorId, projectId);
      return rows.map(row => {
        const id = String(row.work_id), title = String(row.title ?? ""), summary = searchText(row.said, SAID_CHARS), updated_at = String(row.updated_at);
        return { subject: { kind: ASSISTANT_WORK_KIND, id }, revision: searchRevisionOf([title, summary]), title, summary, updated_at, content: "summary", open: { surface: "assistant", id } };
      });
    },
  };
}

export function assistantSearchRegistration(entries: (projectId: string) => SearchEntry[]): { definitions: ActionDefinition[]; handlers: ActionHandlerBinding[] } {
  return { definitions: [assistantSearchAction], handlers: [bindSearchEntriesHandler(assistantSearchAction, caller => caller.project_id ? entries(caller.project_id) : [])] };
}
