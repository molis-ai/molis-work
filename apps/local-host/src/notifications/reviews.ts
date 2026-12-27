import type { AgentReviewRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { type AgentHost, type AgentReviewQueue, waitingPlace } from "@molis-ai/molis-work-service-agent-host";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { openHomeBlockDatabase } from "@molis-ai/molis-work-storage";
import { ASSISTANT_HOME_TABLES, assistantWorkForSession } from "../assistant/assistant-store.js";
import { attentionChanged } from "@molis-ai/molis-work-service-attention";
import { type NewNotice, withPersonNotices } from "./person-notices.js";

/**
 * Tells the person when something waits for their approval, whichever plugin or AI asked (125-3a): one notice for a conversation, however
 * many approvals its round asks for, and one for an operation that no round asked for. It is over when nothing there waits any more.
 * Whether it still waits is the queue's answer alone, asked again each time the list is read.
 */
export function tellReviews(home: string, reviews: AgentReviewQueue, conversations: ConversationsOnRecord = { above: () => undefined, conversation: () => undefined }): () => void {
  return reviews.observeWaiting((request, waiting) => {
    try {
      const key = `review:${waitingPlace(request)}:`;
      withPersonNotices(home, waiting, notices => {
        // What it was told under before a restart may be answered by now: the one that waits first is what stands.
        notices.over("confirm", key, waiting ? `${key}${request.review_id}` : undefined);
        if (waiting) notices.raise("confirm", request.project_id, reviewNotice(home, request, conversations), `${key}${request.review_id}`);
      });
      // After a restart the same one waits again under the notice it already has: the pages only have to look again. No project is named,
      // since nothing in it is new material.
      attentionChanged(null);
    } catch (error) { hostLog.warn("notifications", "review_not_told", error, { review_id: request.review_id }); }
  });
}

/** What a sub-task or a part works for, and what is on record of a conversation (`AgentHost`). */
type ConversationsOnRecord = Pick<AgentHost, "above" | "conversation">;

/**
 * The person knows the conversation they started, and answers there: a work of the Assistant's is one, whoever handed it out; else it is the one of that
 * plugin's own that all of it is for, opened by what the plugin's page knows it by, as `tellPart` does.
 */
function reviewNotice(home: string, request: AgentReviewRequest, { above, conversation }: ConversationsOnRecord): NewNotice {
  const place = waitingPlace(request), { document, plugin_id, project_id } = request;
  // It is answered on the session's own page, where the rest of what the tool did is; several at once are one notice, so it names the session.
  if (request.operation?.kind === "external-session" && "action_text" in document && document.action_text && "key" in document.action_text) {
    return { place, open: { surface: plugin_id, project_id, id: place }, text: { owner: "workbench", key: "workbench.notification.session-waits", ...(document.action_text.args ? { args: document.action_text.args } : {}) } };
  }
  let work: ReturnType<typeof workOf>, own: { readonly id: string; readonly title?: string } | undefined;
  for (let session = request.run?.session_id; session !== undefined && !work; session = above(session)) {
    work = workOf(home, session);
    const at = conversation(session);
    if (at?.owner.plugin_id === plugin_id) own = { id: at.item_id ?? session, ...(at.title ? { title: at.title } : {}) };
  }
  if (work) return { work_id: work.work_id, place, text: { owner: "workbench", key: "workbench.assistant-notice.waiting-review", args: [{ name: "title", kind: "text", text: work.title }] } };
  return { place, by: plugin_id, open: { surface: plugin_id, project_id, ...own },
    text: "title_text" in document ? document.title_text : { owner: "workbench", key: "workbench.notification.step-waits" } };
}

function workOf(home: string, sessionId: string) {
  const db = openHomeBlockDatabase(home, ASSISTANT_HOME_TABLES);
  try { return assistantWorkForSession(db, LOCAL_PERSON_ACTOR_ID, sessionId); } finally { db.close(); }
}
