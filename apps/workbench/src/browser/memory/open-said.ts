import { objectLink } from "@molis-ai/molis-work-contracts/platform/object-link";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type { ConversationFound } from "@molis-ai/molis-work-contracts/services/conversations";
import { discussionPlace } from "@molis-ai/molis-work-contracts/services/im";
import { EXTERNAL_SESSION_SURFACE } from "@molis-ai/molis-work-contracts/services/sessions";
import { placeHash, workHash } from "../../place-hash.js";

/** How the shell opens an item in a tab, at one place of it. */
export type OpenItem = (surface: string, id: string, title?: string, view?: string, opened?: { focus?: boolean; at?: string }) => void;

/** Opens a conversation that was found where it is read, at what was said (`round`). One of another project opens on that project's page. */
export function openSaid(one: ConversationFound, round: string | undefined, openItem: OpenItem): void {
  const here = document.body.dataset.projectId || PERSONAL_SPACE_PROJECT_ID, base = `/projects/${encodeURIComponent(one.project_id)}/`, away = !one.outside && one.project_id !== here;
  if (one.outside) { openItem(EXTERNAL_SESSION_SURFACE, one.conversation, one.title || one.with, undefined, { focus: true, ...(round ? { at: round } : {}) }); return; }
  if (one.discussion) {
    const place = discussionPlace(one.conversation.split(":")[2] || null, round ?? one.subject?.id ?? "");
    if (away) location.assign(base + placeHash("discussion", place)); else void globalThis.molisWorkDiscussion?.openPlace(place);
    return;
  }
  if (!one.subject) return;
  const { kind, id } = one.subject;
  // The Assistant opens a conversation of the personal space from any page.
  if (kind === "assistant_work") {
    if (away && one.project_id !== PERSONAL_SPACE_PROJECT_ID) location.assign(base + workHash(id, round)); else document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: id, ...(round ? { run_id: round } : {}) } }));
    return;
  }
  if (!one.surface) return;
  if (away) location.assign(objectLink(one.project_id, { surface: one.surface, id, title: one.title, ...(round ? { params: { openAt: round } } : {}) })); else openItem(one.surface, id, one.title || one.with, undefined, { focus: true, ...(round ? { at: round } : {}) });
}
