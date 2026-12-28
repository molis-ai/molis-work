import { callerProject, createActionDefinition, objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";
import { randomUUID } from "node:crypto";
import { pagesErrors } from "./document.js";
import { ActionError, bindActionHandler } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ActionExecutionContext, ActionHandlerBinding, ActionSchema, AttachMaterial, InferActionInput, ItemAttachPosition } from "@molis-ai/molis-work-contracts/platform/actions";
import { objectLink } from "@molis-ai/molis-work-contracts/platform/object-link";
import type { AssistantThreadContext } from "@molis-ai/molis-work-contracts/services/assistant";
import type { PagesCommentThread, PagesRecord } from "./contract.js";
import type { PagesStores } from "./store.js";
import { appendCommentInput, appendInput, commentId, id, landingInput, linkInput, quoteInput, text } from "./action-schema.js";
import type { PagesLanding, PagesQuote } from "./action-schema.js";
import { landingLines } from "./whole-characters.js";
import { documentMarkdown } from "./markdown.js";
import { changedPlaces } from "./operations.js";
import { pagesNodeJSON, pagesSchema } from "./schema.js";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageFields, pageOutput } from "./store-support.js";
import { Fragment, Slice } from "prosemirror-model";
import type { Node } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { safePagesHref } from "./schema-attrs.js";

const message = object({ message_id: commentId, author: { enum: ["user", "assistant", "annotation"] }, body: text, reply_to: commentId,
  created_at: text, request_id: commentId, work_id: commentId, run_id: commentId }, ["message_id", "author", "body", "created_at", "request_id"]);
const thread = object({ thread_id: commentId, page_id: commentId, revision: { type: "integer", minimum: 0 },
  anchor: object({ kind: { enum: ["document", "text"] }, mark_id: commentId, excerpt: text }, ["kind", "excerpt"]),
  detached: { type: "boolean" }, messages: { type: "array", items: message } });
const define = <O>() => <const S extends ActionSchema>(suffix: string, title: string, input: S, output: ActionSchema, write = false, role?: "context" | "reply") =>
  ({ ...createActionDefinition<InferActionInput<S>, O>(`pages.comments.${suffix}`, write ? "local_write" : "query", { title, description: title, kind: write ? "operation" : "query", scope: "project", audiences: ["user"],
    permissions: write ? ["pages:read", "pages:write"] : ["pages:read"], subject_kinds: ["pages_document"],
    input_schema: input, output_schema: output, ...(write ? { invalidates: [] } : {}),
    // A comment is of the document it stands on.
    ...(role ? { input_subject: { id: "subject_id" } } : write ? { input_subject: { id: "page_id" } } : {}),
    ...(role ? { thread_source: { role, subject_kind: "pages_document" } } : {}) }), provider_id: "94020ba8-1177-4976-a21a-f2ee58b702e2" });
const target = { subject_id: commentId, thread_id: commentId } as const;
export const pagesCommentActions = {
  list: define<Page<PagesCommentThread>>()("list", "查看文档评论", object({ page_id: commentId, ...pageFields }, ["page_id"]), pageOutput(thread)),
  append: define<{ thread: PagesCommentThread }>()("append", "发送评论", appendCommentInput, object({ thread }), true),
  context: define<AssistantThreadContext>()("context", "读取评论的回复上下文",
    object({ ...target, message_id: commentId, draft: object({ text, revision: commentId }) }, ["subject_id", "thread_id", "message_id"]),
    object({ title: text, revision: text, text, message: object({ message_id: commentId, body: text, request_id: commentId }) }), false, "context"),
  reply: define<{ thread: PagesCommentThread }>()("reply", "接收助理在原评论的回复", object(target), object({ thread }), true, "reply"),
};

export function createPagesCommentHandlers(stores: PagesStores): ActionHandlerBinding[] {
  return [
    bindActionHandler(pagesCommentActions.list, input => stores.read(store => store.comments.list(input.page_id, input))),
    bindActionHandler(pagesCommentActions.append, (input) => stores.write(store => ({ thread: store.comments.append(input) }))),
    bindActionHandler(pagesCommentActions.context, (input) => stores.read(store => {
      const page = store.get(input.subject_id);
      const found = store.comments.get(input.subject_id, input.thread_id);
      const request = found.messages.find(message => message.message_id === input.message_id && message.author === "user");
      if (!request) throw pagesErrors.not_found("User message to reply to not found", { key: "pages.error.reply-target-missing" });
      if (input.draft && input.draft.revision !== String(page.version)) throw pagesErrors.conflict("Comment draft revision is stale", { key: "pages.comments.doc-changed" });
      const document = input.draft?.text ?? documentMarkdown(page.body);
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
      return stores.write(store => ({ thread: store.comments.reply(input.subject_id, input.thread_id, {
        message_id: randomUUID(), author: "assistant", body: delivery.body, reply_to: delivery.message_id,
        request_id: delivery.request_id, work_id: delivery.work_id, run_id: delivery.run_id, created_at: new Date().toISOString(),
      }) }));
    }),
  ];
}

/** One paragraph per line, a blank line an empty paragraph, as written; only blank lines at either end are dropped. Spaces stay: " and more" at a cursor keeps its space. */
function paragraphs(text: string): Node[] {
  return landingLines(text).map(line => pagesSchema.nodes.paragraph.create(null, line ? pagesSchema.text(line) : null));
}

function sourceLine(source: PagesQuote["source"]): Node {
  const href = source.url ? safePagesHref(source.url) : "";
  const title = pagesSchema.text(source.title, href ? [pagesSchema.marks.link.create({ href })] : []);
  return pagesSchema.nodes.paragraph.create(null, [pagesSchema.text("— "), title]);
}

/** The position after the document's last block, where a landing whose positions went stale is put. */
export function documentEnd(body: unknown): number {
  try { return pagesSchema.nodeFromJSON(body).content.size; } catch { throw pagesErrors.invalid("Cannot parse the document for text placement", { key: "common.error.invalid" }); }
}

/**
 * Putting what the person has in hand into a document at the place they left in it (specs/context-program §21.8 step 4):
 * at the cursor (or the end), over the selected text, as a quote with where it came from, or an object as a link to it. Plain text only, the same
 * way the preview shows it; nothing here reads a model. Positions are the editor's, valid only for the version the
 * caller read, which the action compares before calling this. Refuses positions outside the document or that do not fit the mode.
 */
export function landPagesText(body: unknown, write: PagesLanding): unknown {
  let doc: Node;
  try { doc = pagesSchema.nodeFromJSON(body); } catch { throw pagesErrors.invalid("Cannot parse the document for text placement", { key: "common.error.invalid" }); }
  const from = Math.min(write.anchor, write.head), to = Math.max(write.anchor, write.head);
  if (to > doc.content.size) throw pagesErrors.invalid("Text position is outside the document", { key: "pages.error.position-outside" });
  if (write.mode === "replace" && from === to) throw pagesErrors.invalid("Replacement requires a selection", { key: "pages.error.selection-required" });
  if (write.mode !== "replace" && from !== to) throw pagesErrors.invalid("Insertion requires a cursor", { key: "pages.error.cursor-required" });
  if (!write.text.trim()) throw pagesErrors.invalid("No text to place", { key: "pages.error.placement-empty" });
  if (write.mode === "quote" && !write.source.title.trim()) throw pagesErrors.invalid("Missing quote source title", { key: "pages.error.quote-source" });
  const tr = EditorState.create({ doc }).tr;
  try {
    if (write.mode === "link") {
      const { link } = pagesSchema.marks, line = pagesSchema.nodes.paragraph.create(null, pagesSchema.text(write.text, [link.create({ href: write.href })])), at = doc.resolve(from);
      // Code keeps no links. There it stands in a line of its own after the code, which stays as it was: its name alone would pass for words.
      if (at.parent.isTextblock && !at.parent.type.allowsMarkType(link)) {
        let depth = at.depth;
        while (depth > 1 && !at.node(depth - 1).canReplaceWith(at.indexAfter(depth - 1), at.indexAfter(depth - 1), line.type)) depth -= 1;
        tr.insert(at.after(depth), line);
      } else tr.replaceRange(from, to, new Slice(Fragment.from(line), 1, 1));
    }
    else if (write.mode === "quote") tr.replaceRangeWith(from, to, pagesSchema.nodes.blockquote.create(null, [...paragraphs(write.text), sourceLine(write.source)]));
    // Open on both sides, as a paste is: one line joins the paragraph at the cursor, more lines split it.
    else tr.replaceRange(from, to, new Slice(Fragment.from(paragraphs(write.text)), 1, 1));
  } catch {
    throw pagesErrors.invalid("Cannot place text at this position", { key: "pages.error.position-invalid" });
  }
  return pagesNodeJSON(tr.doc);
}

/**
 * 「放进左边」 for Pages (specs/context-program §14, §21.8 step 4): the writes into the document open on the left, at
 * the landing it reported. Each is its own action with its own `attach`, one handler between them; each is taken back by
 * `pages.revert`, the same as an agent's `update`. The person sees the preview at the landing and confirms first.
 */
type LandingOutput = { document: PagesRecord; change_id?: string; changed_places?: number };

const defineLanding = <O>() => <const S extends ActionSchema>(document: ActionSchema, mode: PagesLanding["mode"] | "append", input: S, verb: string, verbKey: string, describe: string, positions?: readonly ItemAttachPosition[], takes: AttachMaterial["kind"] = "text") =>
  createActionDefinition<InferActionInput<S>, O>(`pages.landing.${mode}`, "local_write", { title: verb, description: describe,
    audiences: ["user", "workflow", "agent", "mcp"], permissions: ["pages:write"], subject_kinds: ["pages_document"],
    input_schema: input, output_schema: object({ document, change_id: id, changed_places: { type: "integer", minimum: 0 } }, ["document"]),
    invalidates: [], result_subject: { id: "document.id", revision: "document.version" },
    attach: { attach_id: mode, item_kind: "pages_document", ...(positions ? { positions } : { find: true as const }), title: "文档", verb, verb_text: { key: verbKey }, describe, ...(takes === "object" ? { accepts: [{ kind: "object" }] as const, material_field: "object" } : { material_field: "text" }) },
    undo: { capability_id: "pages.revert", input: { change_id: "change_id" } },
    change_view: { capability_id: "pages.changes.read", input: { change_id: "change_id" }, places: "changed_places" } });

/** `document` is the schema of a Pages document, the same one every Pages action returns. */
export const definePagesLandingActions = (document: ActionSchema) => ({
  insert: defineLanding<LandingOutput>()(document, "insert", landingInput, "插入到光标处", "pages.attach.insert.verb", "Insert the text as written at the cursor in the open document or at the end if there is no cursor. Preserve existing text.", ["cursor", "end"]),
  replace: defineLanding<LandingOutput>()(document, "replace", landingInput, "替换选中的文字", "pages.attach.replace.verb", "Replace the selected passage in the open document with this text.", ["selection"]),
  quote: defineLanding<LandingOutput>()(document, "quote", quoteInput, "作为引用插入", "pages.attach.quote.verb", "Insert a quote block at the cursor or at the end of the open document, with attribution below it. Use for someone else's exact words.", ["cursor", "end"]),
  link: defineLanding<LandingOutput>()(document, "link", linkInput, "放成链接", "pages.attach.link.verb", "Put a link to this whole object at the cursor or at the end of the open document. The object stays where it is; none of its content is copied.", ["cursor", "end"], "object"),
  append: defineLanding<LandingOutput>()(document, "append", appendInput, "追加到文档", "pages.attach.append.verb", "Add the text as written at the end of a document, with attribution below it when a source is given. Existing text stays."),
});

export function createPagesLandingHandlers(actions: ReturnType<typeof definePagesLandingActions>, stores: PagesStores): ActionHandlerBinding[] {
  const land = async (input: PagesLanding, caller: ActionExecutionContext) => {
    callerProject(caller);
    // Cancelled or no longer allowed: nothing is written. The read, the check and the write are one step.
    return stores.write(store => {
      const before = store.get(input.id);
      // The document changed after the landing was read: its positions no longer point where the person chose, and the
      // newer text is someone's work. Land at the end instead (a replace becomes an insert), so both are kept.
      let landing = input;
      if (before.version !== input.expected_version) {
        const end = documentEnd(before.body);
        landing = { ...input, anchor: end, head: end, ...(input.mode === "replace" ? { mode: "insert" as const } : {}) };
      }
      const body = landPagesText(before.body, landing) as PagesRecord["body"];
      const document = store.update(input.id, { body });
      return before.version === document.version ? { document } : { document, change_id: store.keepChange(before, document), changed_places: changedPlaces(before, document) };
    });
  };
  return [
    bindActionHandler(actions.insert, (input, caller) => land({ ...input, mode: "insert" }, caller)),
    bindActionHandler(actions.replace, (input, caller) => land({ ...input, mode: "replace" }, caller)),
    bindActionHandler(actions.quote, (input, caller) => land({ ...input, mode: "quote" }, caller)),
    bindActionHandler(actions.link, ({ object, ...input }, caller) => land({ ...input, mode: "link", text: object.title, href: objectLink(callerProject(caller), object) }, caller)),
    bindActionHandler(actions.append, ({ id, text, source }, caller) => {
      callerProject(caller);
      return stores.write(store => {
        const before = store.get(id), end = documentEnd(before.body), at = { id, text, expected_version: before.version, anchor: end, head: end };
        const document = store.update(id, { body: landPagesText(before.body, source ? { ...at, source, mode: "quote" } : { ...at, mode: "insert" }) as PagesRecord["body"] });
        return { document, change_id: store.keepChange(before, document), changed_places: changedPlaces(before, document) };
      });
    }),
  ];
}
