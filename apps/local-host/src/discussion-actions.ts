import { bindActionHandler, defineSubjectContextAction, subjectContext, type ActionCallContext, type ActionDefinition, type ActionHandlerBinding, type ActionProviderRegistration, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { DISCUSSION_MESSAGE_KIND, discussionPlace, type DiscussionAroundResult, type DiscussionFound, type DiscussionSearchResult, type DiscussionStretch } from "@molis-ai/molis-work-contracts/services/im";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { CONVERSATION_QUERY_MAX } from "@molis-ai/molis-work-contracts/services/conversations";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { conversationReader } from "./conversation-reader.js";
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

const text = { type: "string" } as const, id = { type: "string", minLength: 1, maxLength: 300 } as const, nullable = { type: ["string", "null"] } as const;
const line = { type: "object", properties: { message_id: text, author: text, mine: { type: "boolean" }, at: text, text }, required: ["message_id", "author", "mine", "at", "text"] } as const;
const topic = { type: ["object", "null"], properties: { title: text, number: { type: ["integer", "null"] } }, required: ["title", "number"] } as const;
/** `person_only`: as with the search it serves (`conversations.search`), what was looked for is not kept in the work records. */
const own = { person_only: true, scope: "project", scheduling: "concurrent", kind: "query", effect: "read", subject_kinds: [], plugin: false, audiences: ["user"], permissions: [] } as const;
/** `query` absent: the latest topics. */
const searchInput = { type: "object", properties: { query: { type: "string", minLength: 1, maxLength: CONVERSATION_QUERY_MAX, pattern: "\\S" }, project_ids: { type: "array", items: id } }, required: ["project_ids"] } as const;
/** `message_id`: the one to have in the middle; absent, the latest. */
const aroundInput = { type: "object", properties: { project_id: id, thread_id: nullable, message_id: id, limit: { type: "integer", minimum: 1, maximum: 50 } }, required: ["project_id", "thread_id"] } as const;
/** What was said in discussions, for the person's own search of what was said before (116-4). No one else's AI, plugin or client reads here. */
export const discussionActions = {
  search: { capability_id: "discussion.talks.search", operation: "query", provider_id: "system.discussion", action: { ...own, title: "Search discussions",
    description: "The topics of these projects' discussions with a message that holds the literal query, or the latest topics.",
    input_schema: searchInput,
    output_schema: { type: "object", properties: { talks: { type: "array", items: { type: "object", properties: { project_id: text, thread_id: nullable, topic, last_at: text, lines: { type: "array", items: line }, more: { type: "integer" } }, required: ["project_id", "thread_id", "topic", "last_at", "lines", "more"] } }, kept_here: { type: "array", items: text }, unread: { type: "array", items: text } }, required: ["talks", "unread", "kept_here"] },
  } } as ActionDefinition<InferActionInput<typeof searchInput>, DiscussionSearchResult>,
  around: { capability_id: "discussion.talks.read", operation: "query", provider_id: "system.discussion", action: { ...own, title: "Read a discussion",
    description: "What was said in a topic around one message, or its latest messages.",
    input_schema: aroundInput,
    output_schema: { type: "object", properties: { topic, lines: { type: "array", items: line }, earlier: nullable, later: nullable }, required: ["topic", "lines", "earlier", "later"] },
  } } as ActionDefinition<InferActionInput<typeof aroundInput>, DiscussionAroundResult>,
};
const LINES = 3, AROUND = 5;
/** A project's discussion as this device has it. */
export interface DiscussionPorts {
  message(projectId: string, messageId: string): DiscussionMessageAt | undefined;
  find(projectId: string, query: string | undefined, lines: number): DiscussionFound | undefined;
  near(projectId: string, threadId: string | null, messageId: string | undefined, count: number, signal?: AbortSignal): Promise<DiscussionStretch | undefined>;
}
/** The person themselves alone: their Assistant, a plugin asking in their name and a round's materials are told nothing here. */
const REFUSED = "Only the person looks through discussions here";
const theirsAlone = (caller: ActionCallContext) => conversationReader(caller) === "person" ? { available: true } as const
  : { available: false, code: "actions.forbidden", reason: REFUSED, text_key: "common.error.forbidden" } as const;
const assertTheirs = (caller: ActionCallContext) => { if (conversationReader(caller) !== "person") throw new ActionError("actions.forbidden", REFUSED, { text_key: "common.error.forbidden" }); };

/**
 * A message as an object of the person's, so it can go into one of their work items and be found again from there (specs/project-discussion,
 * handoff to batch 122). For the person alone: an Agent, a plugin, a workflow or an outside client neither finds nor reads it, and putting it
 * in a work item gives nobody more to read. A message of another project, or one that is gone, is not there.
 */
export function discussionProvider(ports: DiscussionPorts): ActionProviderRegistration {
  return { provider: { provider_id: "system.discussion", title: "讨论", title_text: { owner: "workbench", key: "workbench.provider.discussion" }, kind: "system" },
    definitions: [definition, ...Object.values(discussionActions)] as ActionDefinition[], handlers: [bindActionHandler(definition, ({ subject_id }, caller) => {
      const message = caller.project_id ? ports.message(caller.project_id, subject_id) : undefined;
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
    }), { ...bindActionHandler(discussionActions.search, ({ query, project_ids }, caller): DiscussionSearchResult => {
      assertTheirs(caller);
      const talks: DiscussionSearchResult["talks"] = [], unread: string[] = [], kept_here: string[] = [];
      for (const project_id of new Set(project_ids)) {
        // One project's that cannot be read leaves the others'.
        try {
          const found = ports.find(project_id, query?.trim(), query ? LINES : 1);
          if (found) talks.push(...found.talks.map(talk => ({ ...talk, project_id })));
          if (found?.kept_here) kept_here.push(project_id);
        } catch (error) { hostLog.warn("host", "discussion_unread", error); unread.push(project_id); }
      }
      return { talks, unread, kept_here };
    }), availability: theirsAlone }, { ...bindActionHandler(discussionActions.around, async ({ project_id, thread_id, message_id, limit = AROUND }, caller): Promise<DiscussionAroundResult> => {
      assertTheirs(caller);
      const found = await ports.near(project_id, thread_id, message_id, limit, caller.signal), said = found?.said ?? [], at = message_id === undefined ? said.length - 1 : said.findIndex(one => one.message_id === message_id);
      if (!found || at < 0) throw new ActionError("discussion.not_found", "Discussion message missing or inaccessible", { kind: "not_found", text_key: "workbench.discussion.message-gone" });
      const from = Math.max(0, Math.min(at - Math.floor((limit - 1) / 2), said.length - limit));
      return { topic: found.topic, lines: said.slice(from, from + limit), earlier: said[from - 1]?.message_id ?? null, later: said[from + limit]?.message_id ?? null };
    }), availability: theirsAlone }] as ActionHandlerBinding[] };
}
