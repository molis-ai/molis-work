import { createActionDefinition, objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";
import { randomUUID } from "node:crypto";
import { cutHead, cutTail } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { pagesErrors } from "./error.js";
import { ActionError, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantThreadContext, AssistantThreadDraft } from "@molis-ai/molis-work-contracts/services/assistant";
import type { PagesCommentThread } from "./contract.js";
import type { PagesStores } from "./store.js";
import type { AppendPagesComment } from "./comments-store.js";
import { nodesToMarkdown } from "./to-markdown.js";
import { nodeFromUnknown } from "./schema.js";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageFields, pageOutput } from "./pagination.js";

const id = { type: "string", minLength: 1, maxLength: 160 };
const text = { type: "string" };
const message = object({ message_id: id, author: { enum: ["user", "assistant", "annotation"] }, body: text, reply_to: id,
  created_at: text, request_id: id, work_id: id, run_id: id }, ["message_id", "author", "body", "created_at", "request_id"]);
const thread = object({ thread_id: id, page_id: id, revision: { type: "integer", minimum: 0 },
  anchor: object({ kind: { enum: ["document", "text"] }, mark_id: id, excerpt: text }, ["kind", "excerpt"]),
  detached: { type: "boolean" }, messages: { type: "array", items: message } });
const define = <I, O>(suffix: string, title: string, input: ActionSchema, output: ActionSchema, write = false, role?: "context" | "reply"): ActionDefinition<I, O> => ({ ...createActionDefinition<I, O>(`pages.comments.${suffix}`, write ? "local_write" : "query", { title, description: title, kind: write ? "operation" : "query", scope: "project", audiences: ["user"],
    permissions: write ? ["pages:read", "pages:write"] : ["pages:read"], subject_kinds: ["pages_document"],
    input_schema: input, output_schema: output, ...(write ? { invalidates: [] } : {}),
    ...(role ? { thread_source: { role, subject_kind: "pages_document" } } : {}) }), provider_id: "94020ba8-1177-4976-a21a-f2ee58b702e2" });
const target = { subject_id: id, thread_id: id };
export const pagesCommentActions = {
  list: define<PageRequest & { page_id: string }, Page<PagesCommentThread>>("list", "查看文档评论", object({ page_id: id, ...pageFields }, ["page_id"]), pageOutput(thread)),
  append: define<AppendPagesComment, { thread: PagesCommentThread }>("append", "发送评论", object({ page_id: id, thread_id: id, request_id: id,
    body: { type: "string", minLength: 1 }, reply_to: id,
    anchor: object({ kind: { enum: ["document", "text"] }, mark_id: id, excerpt: text }, ["kind"]) }, ["page_id", "thread_id", "request_id", "body"]), object({ thread }), true),
  context: define<{ subject_id: string; thread_id: string; message_id: string; draft?: AssistantThreadDraft }, AssistantThreadContext>("context", "读取评论的回复上下文",
    object({ ...target, message_id: id, draft: object({ text: { type: "string", maxLength: 100000 }, revision: id }) }, ["subject_id", "thread_id", "message_id"]),
    object({ title: text, revision: text, text, truncated: { type: "boolean" }, message: object({ message_id: id, body: text, request_id: id }) }), false, "context"),
  reply: define<{ subject_id: string; thread_id: string }, { thread: PagesCommentThread }>("reply", "接收助理在原评论的回复", object(target), object({ thread }), true, "reply"),
};

/** What of a document and of a comment thread the assistant is handed: at most this many UTF-16 units of each (the opening of the document, the latest of the thread). The Host refuses a context text over `HOST_CONTEXT_UNITS`, and these two parts are most of it. */
const CONTEXT_PART_UNITS = 30000;
/** The Host's own bound on a thread context (apps/local-host/src/assistant/assistant-threads.ts). The quoted words are never cut to fit it. */
const HOST_CONTEXT_UNITS = 100000;

export function createPagesCommentHandlers(stores: PagesStores): ActionHandlerBinding[] {
  const bind = <I, O>(definition: ActionDefinition<I, O>, handle: (input: I, caller: ActionExecutionContext) => O | Promise<O>): ActionHandlerBinding => ({
    capability_id: definition.capability_id, handle: (caller, input) => handle(input as I, caller),
  });
  return [
    bind(pagesCommentActions.list, input => stores.read(store => store.comments.list(input.page_id, input))),
    bind(pagesCommentActions.append, (input, caller) => stores.write(caller, store => ({ thread: store.comments.append(input) }))),
    bind(pagesCommentActions.context, (input) => stores.read(store => {
      const page = store.get(input.subject_id);
      const found = store.comments.get(input.subject_id, input.thread_id);
      const request = found.messages.find(message => message.message_id === input.message_id && message.author === "user");
      if (!request) throw pagesErrors.not_found("找不到要回复的用户消息");
      if (input.draft && input.draft.revision !== String(page.version)) throw pagesErrors.conflict("正文已改变，请保存后重新发起评论");
      const document = input.draft?.text ?? nodesToMarkdown(nodeFromUnknown(page.body).content.content);
      const messages = found.messages.map(message => `${message.author} [${message.message_id}]${message.reply_to ? ` 回复 ${message.reply_to}` : ""}: ${message.body}`).join("\n\n");
      const documentCut = document.length > CONTEXT_PART_UNITS, messagesCut = messages.length > CONTEXT_PART_UNITS;
      const documentNote = documentCut ? `（只取开头的部分，不超过 ${CONTEXT_PART_UNITS} 字）` : "", messagesNote = messagesCut ? `（只取最近的部分，不超过 ${CONTEXT_PART_UNITS} 字）` : "";
      const text = `Page: ${page.title}\n版本: ${page.version}${input.draft ? "（用户明确附上的未保存草稿）" : ""}\n引用: ${found.anchor.excerpt}\n${found.detached ? "原文已变更，保留引用。\n" : ""}正文${documentNote}:\n${cutHead(document, CONTEXT_PART_UNITS)}\n\n本评论线程${messagesNote}:\n${cutTail(messages, CONTEXT_PART_UNITS)}`;
      if (text.length > HOST_CONTEXT_UNITS) throw pagesErrors.invalid(`引用的文字和标题太长，助理一次最多读 ${HOST_CONTEXT_UNITS} 个字符的评论上下文，没法带着完整的引用回复；评论已保存，可以引用较短的一段再请助理回复`);
      return { title: page.title, revision: String(page.version), truncated: documentCut || messagesCut, text,
        message: { message_id: request.message_id, body: request.body, request_id: request.request_id } };
    })),
    bind(pagesCommentActions.reply, async (input, caller) => {
      const delivery = caller.assistant_reply;
      if (!delivery || delivery.target.provider_id !== "94020ba8-1177-4976-a21a-f2ee58b702e2" || delivery.target.subject_kind !== "pages_document"
        || delivery.target.subject_id !== input.subject_id || delivery.target.thread_id !== input.thread_id) throw new ActionError("actions.forbidden", "只能由宿主投递这条评论已完成的助理回复");
      return stores.write(caller, store => ({ thread: store.comments.reply(input.subject_id, input.thread_id, {
        message_id: randomUUID(), author: "assistant", body: delivery.body, reply_to: delivery.message_id,
        request_id: delivery.request_id, work_id: delivery.work_id, run_id: delivery.run_id, created_at: new Date().toISOString(),
      }) }));
    }),
  ];
}
