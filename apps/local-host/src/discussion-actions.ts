import { bindActionHandler, defineSubjectContextAction, subjectContext, type ActionDefinition, type ActionHandlerBinding, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { DISCUSSION_MESSAGE_KIND, discussionPlace } from "@molis-ai/molis-work-contracts/services/im";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";

/** One message as a project's discussion on this device has it now. */
export interface DiscussionMessageAt {
  message_id: string; thread_id: string | null; author: string; body: string;
  topic?: string | null; topic_number?: number | null; sources?: number;
}

/** How much of a message names it where it is listed. All of it is read in the discussion. */
const NAMED_BY = 60;
const subject = defineSubjectContextAction("discussion.message.read", DISCUSSION_MESSAGE_KIND, "discussion message", []);
const definition: typeof subject = { ...subject, provider_id: "system.discussion", action: { ...subject.action, audiences: ["user"], description: "Read who wrote one message of this project’s discussion, how it begins and where it opens. The rest of its text is not returned." } };

/**
 * A message as an object of the person's, so it can go into one of their work items and be found again from there (specs/project-discussion,
 * handoff to batch 122). For the person alone: an Agent, a plugin, a workflow or an outside client neither finds nor reads it, and putting it
 * in a work item gives nobody more to read. A message of another project, or one that is gone, is not there.
 */
export function discussionProvider(messageOf: (projectId: string, messageId: string) => DiscussionMessageAt | undefined): ActionProviderRegistration {
  return { provider: { provider_id: "system.discussion", title: "讨论", title_text: { owner: "workbench", key: "workbench.provider.discussion" }, kind: "system" },
    definitions: [definition] as ActionDefinition[], handlers: [bindActionHandler(definition, ({ subject_id }, caller) => {
      const message = caller.project_id ? messageOf(caller.project_id, subject_id) : undefined;
      if (!message) throw new ActionError("discussion.not_found", "Discussion message missing or inaccessible", { kind: "not_found", text_key: "workbench.discussion.message-gone" });
      const said = message.body.trim().replace(/\s+/gu, " "), words = said ? uiText.text("workbench.discussion.message-title", { author: message.author, text: said.length > NAMED_BY ? cutHead(said, NAMED_BY) + "…" : said }) : message.author;
      const topic = message.topic_number && message.topic
        ? uiText.text("workbench.discussion.numbered-topic", { number: message.topic_number, title: message.topic })
        : message.topic;
      // Put the distinguishing source first so it survives even in a narrow matter.
      const title = [
        topic || (message.sources ? uiText.text("workbench.discussion.main-title") : ""),
        message.sources ? uiText.text("workbench.discussion.conclusion-sources", { count: message.sources }) : "",
        words,
      ].filter(Boolean).join(" · ");
      return subjectContext({ subject: { kind: DISCUSSION_MESSAGE_KIND, id: message.message_id }, revision: "1", title, content: "", open: { surface: "discussion", id: discussionPlace(message.thread_id, message.message_id) } });
    })] as ActionHandlerBinding[] };
}
