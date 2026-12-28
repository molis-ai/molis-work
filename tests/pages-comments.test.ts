import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionService, CapabilityRegistry } from "@molis-ai/molis-work-kernel";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { pagesBodyContent, type PagesBody, type PagesCommentThread } from "@molis-ai/molis-work-plugin-pages/contract";
import type { AssistantThreadContext } from "@molis-ai/molis-work-contracts/services/assistant";
import { createPagesCommentHandlers, pageAnnotations, pagesCommentActions } from "@molis-ai/molis-work-plugin-pages";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { inspectActionDeclarations, ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";

const body = (marked: boolean): PagesBody => ({ type: "doc", content: [{ type: "paragraph", attrs: { note: "保留块备注" }, content: [{ type: "text", text: "可定位的原文", ...(marked ? { marks: [{ type: "comment", attrs: { id: "mark-1", text: "保留原批注" } }] } : {}) }] }] });

test("PAS-02 PAS-09: Pages persists scoped threads, preserves annotations and notes, keeps comments on gone paragraphs as detached and deduplicates retries", async () => {
  const home = await mkdtemp(join(tmpdir(), "pages-comments-"));
  let store = openPagesStore(home, "a");
  try {
    const tracked = store.createTracked({ title: "讨论", body: body(false) });
    const id = tracked.document.id;
    store.comments.append({ page_id: id, thread_id: "discussion", request_id: "send", body: "别删这条评论", anchor: { kind: "document" } });
    assert.equal(store.get(id).version, tracked.document.version);
    assert.throws(() => store.discard(id, tracked.creation_token), { code: "pages.conflict", text_key: "pages.error.discard-comments" });
    assert.equal(store.comments.get(id, "discussion").messages[0]!.body, "别删这条评论");
    store.delete(id);
    assert.throws(() => store.get(id), { code: "pages.not_found" });
    const page = store.create({ title: "评论来源", body: body(true) });
    const input = { page_id: page.id, thread_id: "thread-1", request_id: "send-1", body: "请比较这段", anchor: { kind: "text" as const, mark_id: "mark-1" } };
    const first = store.comments.append(input);
    assert.equal(first.messages.length, 2);assert.equal(first.messages[0]!.author, "annotation");
    assert.equal(first.messages[0]!.body, "保留原批注");assert.equal(first.anchor.excerpt, "可定位的原文");
    assert.deepEqual(pagesBodyContent(store.get(page.id).body), body(true));
    assert.deepEqual(store.comments.append(input), first);
    assert.throws(() => store.comments.append({ ...input, body: "不同内容" }), { code: "pages.invalid", text_key: "pages.error.comment-changed" });
    const elsewhere = openPagesStore(home, "b");
    try { assert.throws(() => elsewhere.comments.list(page.id), { code: "pages.not_found", text_key: "pages.error.not-found" }, "another partition's library has no such document"); } finally { elsewhere.close(); }
    // The paragraph went away before the comment landed: it is kept on the words the person picked, shown as 「原文已不在」.
    const late = store.comments.append({ ...input, thread_id: "missing-mark", anchor: { kind: "text", mark_id: "absent", excerpt: "选中时的原文" } });
    assert.deepEqual([late.anchor.excerpt, late.detached, late.messages.at(-1)!.body], ["选中时的原文", true, "请比较这段"]);
    const changed = store.update(page.id, { body: body(false) });
    assert.equal(store.comments.get(page.id, first.thread_id).detached, true);
    const response = { message_id: randomUUID(), author: "assistant" as const, body: "基于引用的答复", reply_to: first.messages.at(-1)!.message_id, request_id: "send-1", work_id: "work-1", run_id: "run-1", created_at: new Date().toISOString() };
    const replied = store.comments.reply(page.id, first.thread_id, response);
    assert.equal(replied.messages.length, 3);assert.equal(replied.detached, true);
    assert.deepEqual(store.comments.reply(page.id, first.thread_id, { ...response, message_id: randomUUID() }), replied);
    assert.deepEqual(store.get(page.id), changed, "reply cannot overwrite a document edited during the run");
    store.close();store = openPagesStore(home, "a");assert.deepEqual(store.comments.get(page.id, first.thread_id), replied);
    // Deleting the project takes its partition's library, and with it the discussion rows (tests/project-deletion-owners.test.ts).
  } finally { store.close();await rm(home, { recursive: true, force: true }); }
});

test("PAS-08 PAS-10: real action dispatcher refuses forged authorship, wrong target, revoked permissions and expired delivery", async () => {
  const home = await mkdtemp(join(tmpdir(), "pages-comments-actions-")), store = openPagesStore(home, "a");
  const service = new ActionService(new CapabilityRegistry<ActionCallContext>());
  service.registerProvider({ provider: { provider_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", kind: "plugin", title: "Pages" }, definitions: Object.values(pagesCommentActions), handlers: createPagesCommentHandlers(ownPartitionStores(run => run(store))) });
  const caller: ActionCallContext = { actor_id: "owner", project_id: "a", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["pages:read", "pages:write"] };
  try {
    assert.deepEqual(inspectActionDeclarations(Object.values(pagesCommentActions), undefined), []);
    const page = store.create({ title: "原评论", body: body(true) });
    const input = { page_id: page.id, thread_id: "thread", request_id: "send", body: "请助理回答", anchor: { kind: "document" } };
    // W1-b: an author in the input is dropped before the handler, so the person's message is written as theirs, never as the assistant's.
    const { thread } = await service.invoke(caller, pagesCommentActions.append, { ...input, author: "assistant" }) as { thread: PagesCommentThread };
    assert.deepEqual(thread.messages.map(message => message.author), ["user"]);
    const target = { subject_id: page.id, thread_id: thread.thread_id };
    const contextInput = { ...target, message_id: thread.messages[0]!.message_id, draft: { text: "用户明确附上的未保存内容", revision: String(page.version) } };
    const context = await service.invoke(caller, pagesCommentActions.context, contextInput) as AssistantThreadContext;
    assert.match(context.text, /\(unsaved draft explicitly attached by the user\)/);assert.match(context.text, /未保存内容/);
    assert.doesNotMatch(context.text, /可定位的原文/);assert.deepEqual(pagesBodyContent(store.get(page.id).body), body(true));
    await assert.rejects(service.invoke(caller, pagesCommentActions.context, { ...contextInput, draft: { ...contextInput.draft, revision: "99" } }), { code: "pages.conflict", text_key: "pages.comments.doc-changed" });
    // Another partition is another library (batch 107): the host hands partition b its own store, where this thread does not exist.
    const other = openPagesStore(home, "b"), elsewhere = new ActionService(new CapabilityRegistry<ActionCallContext>());
    elsewhere.registerProvider({ provider: { provider_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", kind: "plugin", title: "Pages" }, definitions: Object.values(pagesCommentActions), handlers: createPagesCommentHandlers(ownPartitionStores(run => run(other))) });
    try { await assert.rejects(elsewhere.invoke({ ...caller, project_id: "b" }, pagesCommentActions.context, contextInput), { code: "pages.not_found", text_key: "pages.error.not-found" }); } finally { other.close(); }
    await assert.rejects(service.invoke(caller, pagesCommentActions.reply, target), { code: "actions.forbidden", text_key: "common.error.forbidden" });
    const delivery = { target: { provider_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", subject_kind: "pages_document", ...target, title: "原评论" }, message_id: thread.messages[0]!.message_id, request_id: "send", work_id: "work", run_id: "run", body: "助理回答" };
    await assert.rejects(service.invoke({ ...caller, assistant_reply: { ...delivery, target: { ...delivery.target, thread_id: "wrong" } } }, pagesCommentActions.reply, target), { code: "actions.forbidden", text_key: "common.error.forbidden" });
    await assert.rejects(service.invoke({ ...caller, assistant_reply: delivery, permissions: ["pages:read"] }, pagesCommentActions.reply, target),
      { code: "actions.forbidden", text_key: "common.error.forbidden" });
    const abort = new AbortController();
    await assert.rejects(service.invoke({ ...caller, assistant_reply: delivery, signal: abort.signal, validate_authority: async () => { abort.abort(new Error("revoked")); } }, pagesCommentActions.reply, target), /revoked/);
    assert.equal(store.comments.get(page.id, thread.thread_id).messages.length, 1);
    await service.invoke({ ...caller, assistant_reply: delivery }, pagesCommentActions.reply, target);
    assert.equal(store.comments.get(page.id, thread.thread_id).messages.at(-1)!.body, "助理回答");
  } finally { store.close();await rm(home, { recursive: true, force: true }); }
});

test("PAS-08: generic thread declarations refuse agent audience, Home scope, wrong kind and mismatched role", () => {
  const context = pagesCommentActions.context;
  for (const action of [
    { ...context.action, audiences: ["agent"] },
    { ...context.action, scope: "home" },
    { ...context.action, thread_source: { role: "context", subject_kind: "unrelated" } },
    { ...context.action, thread_source: { role: "reply", subject_kind: "pages_document" } },
  ]) assert.ok(inspectActionDeclarations([{ ...context, action }], undefined).some(problem => problem.includes("thread_source")));
});
test("RAC-1632: a comment, its quote and a block note are kept as typed, however long, through the action, the store and a reread", async () => {
  // Far beyond any old cap, with emoji (two UTF-16 units each) and several lines: nothing is cut, collapsed or rewritten.
  const home = await mkdtemp(join(tmpdir(), "pages-comments-unicode-")), store = openPagesStore(home, "a");
  const service = new ActionService(new CapabilityRegistry<ActionCallContext>());
  service.registerProvider({ provider: { provider_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", kind: "plugin", title: "Pages" }, definitions: Object.values(pagesCommentActions), handlers: createPagesCommentHandlers(ownPartitionStores(run => run(store))) });
  const caller: ActionCallContext = { actor_id: "owner", project_id: "a", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["pages:read", "pages:write"] };
  const long = `第一行  两个空格\n\n${"🟢评".repeat(30000)}\n最后一行`;
  try {
    const note = long + "\r\n  末行";
    const page = store.create({ title: "长评论", body: { type: "doc", content: [
      { type: "paragraph", attrs: { note }, content: [{ type: "text", text: "本人撰写的正文" }] },
    ] } });
    const input = { page_id: page.id, thread_id: "wide", request_id: "send-1", body: "  " + long + "\n", anchor: { kind: "text" as const, mark_id: "gone", excerpt: long } };
    const { thread } = await service.invoke(caller, pagesCommentActions.append, input) as { thread: PagesCommentThread };
    assert.equal(thread.messages.at(-1)!.body, long, "only the blank ends are dropped");
    assert.equal(thread.anchor.excerpt, long, "the quoted words are kept whole");
    const reread = store.comments.get(page.id, "wide");
    const unchanged = store.get(page.id);
    assert.deepEqual(unchanged, page);
    assert.equal((unchanged.body.content![0] as { attrs: { note: string } }).attrs.note, note);
    assert.deepEqual([reread.messages.map(message => message.body), reread.anchor.excerpt], [[long], long], "the stored thread reads back whole");
    assert.throws(() => store.comments.append({ ...input, thread_id: "blank", request_id: "send-2", body: " \n " }), { code: "pages.invalid", text_key: "pages.error.comment-empty" }, "a blank comment is still refused");
  } finally { store.close();await rm(home, { recursive: true, force: true }); }
});

test("RAC-1690: a comment mark's quoted text is every word the mark covers, across all its text nodes", () => {
  // A mark covers every text node of the selection (a bold word inside it splits it in several).
  const wide = (count: number) => "🟢".repeat(count);
  const note = (id: string) => [{ type: "comment", attrs: { id, text: "批注" } }];
  const doc: PagesBody = { type: "doc", content: [{ type: "paragraph", content: [
    { type: "text", text: "批" + wide(5000), marks: note("m1") },
    { type: "text", text: wide(5), marks: note("m1") },
    { type: "text", text: wide(2000), marks: note("m2") },
  ] }] };
  const marks = pageAnnotations(doc);
  assert.equal(marks.get("m1")!.excerpt, "批" + wide(5005), "two nodes are joined whole");
  assert.equal(marks.get("m2")!.excerpt, wide(2000));
});

// RAC-1970 to RAC-1973 (decision 91): what the assistant is handed for a comment is the document and the whole thread as written,
// never cut; the Host hands a long context to the round in parts. One 🟢 is one character but two UTF-16 units.
const emoji = (count: number) => "🟢".repeat(count);
/** A long string in a few words, for a failure message: how many units it has, and how it starts and ends. */
const shape = (value: string) => `${value.length} units, starts ${JSON.stringify(value.slice(0, 4))}, ends ${JSON.stringify(value.slice(-4))}`;
const same = (actual: string, expected: string, what: string) => assert.ok(actual === expected, `${what}: got ${shape(actual)}, wanted ${shape(expected)}`);
/** The two parts of a context text. */
function contextParts(text: string) {
  const match = /\nBody:\n([\s\S]*?)\n\nComment thread:\n([\s\S]*)$/.exec(text);
  assert.ok(match, "the context text has a document part and a thread part");
  return { document: match[1]!, thread: match[2]! };
}
/** A temp Home with the Pages store and the real action dispatcher, and a thread of `comments`. `use` is handed a reader of what the assistant is given for the last comment, with its argument as the document, and that comment's id. */
async function withThread<T>(options: { comments: string[]; body?: PagesBody; anchor?: { kind: "document" } | { kind: "text"; mark_id: string } },
  use: (context: (draft: string) => Promise<AssistantThreadContext>, messageId: string) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), "pages-comments-context-")), store = openPagesStore(home, "a");
  const service = new ActionService(new CapabilityRegistry<ActionCallContext>());
  service.registerProvider({ provider: { provider_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", kind: "plugin", title: "Pages" }, definitions: Object.values(pagesCommentActions), handlers: createPagesCommentHandlers(ownPartitionStores(run => run(store))) });
  const caller: ActionCallContext = { actor_id: "owner", project_id: "a", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["pages:read", "pages:write"] };
  try {
    const page = store.create({ title: "长文档", body: options.body ?? body(false) });
    const first = { page_id: page.id, thread_id: "context-thread", request_id: "send-1", body: options.comments[0]!, anchor: options.anchor ?? { kind: "document" as const } };
    let thread: PagesCommentThread | undefined;
    for (const [index, comment] of options.comments.entries()) {
      thread = (await service.invoke(caller, pagesCommentActions.append, { ...first, request_id: `send-${index + 1}`, body: comment }) as { thread: PagesCommentThread }).thread;
    }
    const messageId = thread!.messages.at(-1)!.message_id;
    return await use(async draft => await service.invoke(caller, pagesCommentActions.context, { subject_id: page.id, thread_id: "context-thread", message_id: messageId,
      draft: { text: draft, revision: String(page.version) } }) as AssistantThreadContext, messageId);
  } finally { store.close();await rm(home, { recursive: true, force: true }); }
}

test("RAC-1970 decision 91: a long unsaved draft is the document part whole, to its last character", async () => {
  await withThread({ comments: ["请看这一段"] }, async context => {
    const draft = "评" + emoji(60000) + "尾";
    const handed = await context(draft);
    same(contextParts(handed.text).document, draft, "120002 units are handed whole");
    assert.equal("truncated" in handed, false, "nothing is cut, so nothing says so");
  });
});

test("RAC-1971 decision 91: a long thread is the thread part whole, its first comment included", async () => {
  const first = "开头" + emoji(40000), second = emoji(20000) + "尾";
  const split = await withThread({ comments: [first, second] }, async (context, messageId) => ({ messageId, parts: contextParts((await context("草稿")).text) }));
  assert.ok(split.parts.thread.startsWith("user [") && split.parts.thread.includes(`]: ${first}\n\n`), "the earliest comment is kept whole");
  assert.ok(split.parts.thread.endsWith(`user [${split.messageId}]: ${second}`), "the latest comment is kept whole");
});

test("RAC-1972: a short context reads exactly as written; without a draft the saved document is the document part (not a draft)", async () => {
  await withThread({ comments: ["请看"] }, async (context, messageId) => {
    const plain = await context("短草稿");
    assert.equal(plain.text, `Page: 长文档\nVersion: ${plain.revision} (unsaved draft explicitly attached by the user)\nQuote: 长文档\nBody:\n短草稿\n\nComment thread:\nuser [${messageId}]: 请看`);
  });
  // Looks like a draft but is not one: no draft given, so the saved body is read and nothing claims an unsaved draft.
  const home = await mkdtemp(join(tmpdir(), "pages-comments-saved-")), store = openPagesStore(home, "a");
  const service = new ActionService(new CapabilityRegistry<ActionCallContext>());
  service.registerProvider({ provider: { provider_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", kind: "plugin", title: "Pages" }, definitions: Object.values(pagesCommentActions), handlers: createPagesCommentHandlers(ownPartitionStores(run => run(store))) });
  const caller: ActionCallContext = { actor_id: "owner", project_id: "a", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["pages:read", "pages:write"] };
  try {
    const page = store.create({ title: "已保存", body: body(false) });
    const thread = (await service.invoke(caller, pagesCommentActions.append, { page_id: page.id, thread_id: "saved", request_id: "send-1", body: "看看", anchor: { kind: "document" } }) as { thread: PagesCommentThread }).thread;
    const saved = await service.invoke(caller, pagesCommentActions.context, { subject_id: page.id, thread_id: "saved", message_id: thread.messages.at(-1)!.message_id }) as AssistantThreadContext;
    assert.ok(!saved.text.includes("unsaved draft"), "no unsaved draft is claimed");
    assert.match(contextParts(saved.text).document, /可定位的原文/u, "the saved document is the document part");
  } finally { store.close();await rm(home, { recursive: true, force: true }); }
});

test("RAC-1973 decision 91: a long quote with a long draft and thread is handed whole, not refused", async () => {
  const quote = `开头\n${emoji(60000)}\n结尾`;
  const marked: PagesBody = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: quote, marks: [{ type: "comment", attrs: { id: "m1", text: "" } }] }] }] };
  await withThread({ body: marked, anchor: { kind: "text", mark_id: "m1" }, comments: [emoji(20000), emoji(20000)] }, async context => {
    const draft = emoji(40000);
    const handed = await context(draft);
    assert.ok(handed.text.includes("Quote: " + quote + "\n"), "the quoted words are whole");
    same(contextParts(handed.text).document, draft, "the draft is whole");
    assert.ok(handed.text.length > 200000, `past what the Host once refused: ${handed.text.length} units`);
  });
});
