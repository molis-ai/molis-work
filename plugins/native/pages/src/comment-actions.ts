import { createActionDefinition, objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";
import { randomUUID } from "node:crypto";
import { pagesErrors } from "./error.js";
import { ActionError, bindActionHandler, type ActionHandlerBinding, type ActionSchema, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantThreadContext } from "@molis-ai/molis-work-contracts/services/assistant";
import type { PagesCommentThread } from "./contract.js";
import type { PagesStores } from "./store.js";
import { appendCommentInput, commentId as id, text } from "./action-schema.js";
import { nodesToMarkdown } from "./to-markdown.js";
import { nodeFromUnknown } from "./schema.js";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageFields, pageOutput } from "./pagination.js";

const message = object({ message_id: id, author: { enum: ["user", "assistant", "annotation"] }, body: text, reply_to: id,
  created_at: text, request_id: id, work_id: id, run_id: id }, ["message_id", "author", "body", "created_at", "request_id"]);
const thread = object({ thread_id: id, page_id: id, revision: { type: "integer", minimum: 0 },
  anchor: object({ kind: { enum: ["document", "text"] }, mark_id: id, excerpt: text }, ["kind", "excerpt"]),
  detached: { type: "boolean" }, messages: { type: "array", items: message } });
const define = <O>() => <const S extends ActionSchema>(suffix: string, title: string, input: S, output: ActionSchema, write = false, role?: "context" | "reply") =>
  ({ ...createActionDefinition<InferActionInput<S>, O>(`pages.comments.${suffix}`, write ? "local_write" : "query", { title, description: title, kind: write ? "operation" : "query", scope: "project", audiences: ["user"],
    permissions: write ? ["pages:read", "pages:write"] : ["pages:read"], subject_kinds: ["pages_document"],
    input_schema: input, output_schema: output, ...(write ? { invalidates: [] } : {}),
    ...(role ? { thread_source: { role, subject_kind: "pages_document" } } : {}) }), provider_id: "94020ba8-1177-4976-a21a-f2ee58b702e2" });
const target = { subject_id: id, thread_id: id } as const;
export const pagesCommentActions = {
  list: define<Page<PagesCommentThread>>()("list", "查看文档评论", object({ page_id: id, ...pageFields }, ["page_id"]), pageOutput(thread)),
  append: define<{ thread: PagesCommentThread }>()("append", "发送评论", appendCommentInput, object({ thread }), true),
  context: define<AssistantThreadContext>()("context", "读取评论的回复上下文",
    object({ ...target, message_id: id, draft: object({ text, revision: id }) }, ["subject_id", "thread_id", "message_id"]),
    object({ title: text, revision: text, text, message: object({ message_id: id, body: text, request_id: id }) }), false, "context"),
  reply: define<{ thread: PagesCommentThread }>()("reply", "接收助理在原评论的回复", object(target), object({ thread }), true, "reply"),
};

export function createPagesCommentHandlers(stores: PagesStores): ActionHandlerBinding[] {
  return [
    bindActionHandler(pagesCommentActions.list, input => stores.read(store => store.comments.list(input.page_id, input))),
    bindActionHandler(pagesCommentActions.append, (input, caller) => stores.write(caller, store => ({ thread: store.comments.append(input) }))),
    bindActionHandler(pagesCommentActions.context, (input) => stores.read(store => {
      const page = store.get(input.subject_id);
      const found = store.comments.get(input.subject_id, input.thread_id);
      const request = found.messages.find(message => message.message_id === input.message_id && message.author === "user");
      if (!request) throw pagesErrors.not_found("User message to reply to not found", { key: "pages.error.reply-target-missing" });
      if (input.draft && input.draft.revision !== String(page.version)) throw pagesErrors.conflict("Comment draft revision is stale", { key: "pages.comments.doc-changed" });
      const document = input.draft?.text ?? nodesToMarkdown(nodeFromUnknown(page.body).content.content);
      const messages = found.messages.map(message => `${message.author} [${message.message_id}]${message.reply_to ? ` reply to ${message.reply_to}` : ""}: ${message.body}`).join("\n\n");
      // The document and the whole thread go as written (decision 91): the Host makes long context available by range.
      const text = `Page: ${page.title}\nVersion: ${page.version}${input.draft ? " (unsaved draft explicitly attached by the user)" : ""}\nQuote: ${found.anchor.excerpt}\n${found.detached ? "The original text changed; quote retained.\n" : ""}Body:\n${document}\n\nComment thread:\n${messages}`;
      return { title: page.title, revision: String(page.version), text,
        message: { message_id: request.message_id, body: request.body, request_id: request.request_id } };
    })),
    bindActionHandler(pagesCommentActions.reply, async (input, caller) => {
      const delivery = caller.assistant_reply;
      if (!delivery || delivery.target.provider_id !== "94020ba8-1177-4976-a21a-f2ee58b702e2" || delivery.target.subject_kind !== "pages_document"
        || delivery.target.subject_id !== input.subject_id || delivery.target.thread_id !== input.thread_id) throw new ActionError("actions.forbidden", "Assistant delivery does not match the requested thread", { text_key: "common.error.forbidden" });
      return stores.write(caller, store => ({ thread: store.comments.reply(input.subject_id, input.thread_id, {
        message_id: randomUUID(), author: "assistant", body: delivery.body, reply_to: delivery.message_id,
        request_id: delivery.request_id, work_id: delivery.work_id, run_id: delivery.run_id, created_at: new Date().toISOString(),
      }) }));
    }),
  ];
}
