import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { UiPageMessage } from "@molis-ai/molis-work-contracts/platform/ui";
import { absorbBlocks } from "../plugins/native/pages/src/editor-block-ids.js";
import { applySlash, clearInlineMarks, clearSpanMarks, commentAt, duplicateEnclosingRow, replaceSelectedBlock, replaceSpan, setComment, setLink } from "../plugins/native/pages/src/commands.js";
import { EditorState, NodeSelection, TextSelection, type Transaction } from "prosemirror-state";
import { pageAnnotations, pagesSchema as s } from "../plugins/native/pages/src/schema.js";
import { applyProofreadToTransaction, proofreadSourceText } from "../plugins/native/pages/src/proofread.js";
import { publishContext, reportFocus } from "../plugins/native/pages/src/browser/context.js";
import * as pagesBrowserDom from "../plugins/native/pages/src/browser/dom.js";
import { createBlockForms, createEditorAi } from "../plugins/native/pages/src/editor-popup.js";
import { freezePagesFocus, pagesFocusPlugin, readPagesFocus, resolvePagesFrozen } from "../plugins/native/pages/src/focus.js";
import { getDoc, toMarkdown } from "../plugins/native/pages/src/editor-browser.js";
import { bindComments } from "../plugins/native/pages/src/comment-editor-client.js";
import { focusComment, openEditorComment } from "../plugins/native/pages/src/editor-ui.js";
import { PAGES_PLUGIN_ID, type PagesBody } from "../plugins/native/pages/src/contract.js";
import { mountPagesLanding } from "../plugins/native/pages/src/landing-editor.js";
import { PagesStore } from "../plugins/native/pages/src/store.js";
import { atomically, openPartition, sqlOf } from "./fixtures/partition-library.js";
import { pageText, withPageText } from "./fixtures/page-text.js";


test("formatting across comment anchors preserves annotations and their independent ranges", () => {
  const first = s.mark("comment", { id: "one", text: "keep" }), second = s.mark("comment", { id: "two", text: "still here" });
  const doc = s.node("doc", null, [
    s.node("paragraph", null, [s.text("ab", [first]), s.text("cd", [first, second, s.mark("strong")]), s.text("ef", [first, s.mark("em")])]),
    s.node("paragraph", null, [s.text("gh", [second, s.mark("strong")])]),
  ]);
  const state = EditorState.create({ doc, selection: TextSelection.create(doc, 1, 7) });
  assert.deepEqual(commentAt(doc, TextSelection.create(doc, 2)), { from: 1, to: 7, id: "one", text: "keep" });
  const tr = clearSpanMarks(state, 0, doc.firstChild!.nodeSize)!;
  assert.equal(tr.doc.child(1).firstChild!.marks.some(mark => mark.eq(second)), true);
  let after = state.tr;
  assert.equal(clearInlineMarks(state, result => { after = result; }), true);
  assert.equal(after.doc.firstChild!.child(1).marks.length, 2);
  const changed = state.apply(after);
  setComment(1, 7, "updated", "one")(changed, result => { after = result; });
  const marks = after.doc.firstChild!.child(1).marks;
  assert.ok(marks.some(mark => mark.eq(second)));
  assert.ok(marks.some(mark => mark.attrs.id === "one" && mark.attrs.text === "updated"));
});

test("a slash in a toggle title leaves a textless child in place and multiline replacement keeps every character", () => {
  const paragraph = (text: string) => s.node("paragraph", null, s.text(text));
  const image = s.node("image", { src: "https://example.org/photo.png" });
  const doc = s.node("doc", null, [s.node("toggle", { open: true }, [paragraph("/"), image]), paragraph("tail")]);
  const input = EditorState.create({ doc, selection: TextSelection.create(doc, 3) });
  const inserted = applySlash(input, s.node("heading", { level: 1 }))!;
  assert.ok(inserted.doc.firstChild!.lastChild!.eq(image));
  assert.equal(inserted.doc.child(1).type, s.nodes.heading);
  const selected = EditorState.create({ doc, selection: NodeSelection.create(doc, 0) });
  const raw = "a\r\n\r\n   b\nc";
  assert.equal(replaceSelectedBlock(selected, raw)!.doc.firstChild!.textContent, raw);
  assert.equal(replaceSpan(input, 0, doc.firstChild!.nodeSize, raw)!.doc.textContent, raw);
});

test("save receipts keep local additions beside the same block, even after the saved block changed", () => {
  const block = (id: string, text = id) => s.node("paragraph", { id }, s.text(text));
  const body = (...blocks: ReturnType<typeof block>[]) => s.node("doc", null, blocks);
  const sent = body(block("a"), block("b"), block("c")).toJSON();
  const merge = (doc: ReturnType<typeof body>) => {
    const view = { state: EditorState.create({ doc }), dispatch(tr: Transaction) { this.state = this.state.apply(tr); } };
    const saved = body(block("a", "remote"), block("remote-one"), block("b"), block("c")).toJSON();
    absorbBlocks(view as never, sent, saved);
    return view.state.doc.content.content.map(node => node.textContent);
  };
  const local = block("local");
  const addition = merge(body(block("a"), local, block("b"), block("c")));
  assert.deepEqual(addition, ["remote", "local", "remote-one", "b", "c"]);
  const moved = merge(body(block("c"), block("a"), block("b", "typed")));
  assert.deepEqual(moved, ["c", "remote", "remote-one", "typed"]);
});

test("a server reorder still applies to untouched blocks while a new paragraph follows its predecessor", () => {
  const body = (...ids: string[]) => s.node("doc", null, ids.map(id => s.node("paragraph", { id }, s.text(id))));
  const view = { state: EditorState.create({ doc: body("a", "new", "b") }), dispatch(tr: Transaction) { this.state = this.state.apply(tr); } };
  absorbBlocks(view as never, body("a", "b", "c").toJSON(), body("c", "b", "a").toJSON());
  assert.deepEqual(view.state.doc.content.content.map(node => node.textContent), ["b", "a", "new"]);
});

test("P1-60: proofread preserves headings, images, tables, lists, code blocks, inline atoms and marks", () => {
  const doc = s.node("doc", null, [
    s.node("heading", { level: 2, id: "h-1", note: "Keep note" }, [s.text("Introdction")]),
    s.node("image", { src: "https://example.com/arch.png", alt: "Architecture", width: 480, caption: "Diagram", id: "img-1" }),
    s.node("paragraph", { id: "p-1" }, [
      s.text("See "),
      s.text("wrld", [s.mark("link", { href: "https://example.com" })]),
      s.text(" and "),
      s.text("teh", [s.mark("strong")]),
      s.text(" "),
      s.node("page_mention", { page_id: "page-2", title: "Spec" }),
      s.text(" end."),
    ]),
    s.node("bullet_list", { id: "list-1" }, [
      s.node("list_item", null, [s.node("paragraph", null, [s.text("Frst item")])]),
      s.node("list_item", null, [s.node("paragraph", null, [s.text("Scnd item")])]),
    ]),
    s.node("task_list", null, [
      s.node("task_item", { checked: true }, [s.node("paragraph", null, [s.text("Checkd task")])]),
    ]),
    s.node("table", { id: "tbl-1" }, [
      s.node("table_row", null, [
        s.node("table_header", null, [s.node("paragraph", null, [s.text("Hdr1")])]),
        s.node("table_header", null, [s.node("paragraph", null, [s.text("Hdr2")])]),
      ]),
      s.node("table_row", null, [
        s.node("table_cell", null, [s.node("paragraph", null, [s.text("Cel1")])]),
        s.node("table_cell", null, [s.node("paragraph", null, [s.text("Cel2")])]),
      ]),
    ]),
    s.node("code_block", { language: "ts", id: "code-1" }, [s.text("const teh = 'wrld';")]),
  ]);

  const source = proofreadSourceText(doc);
  assert.equal(source, [
    "Introdction",
    "See wrld and teh",
    "end.",
    "Frst item",
    "Scnd item",
    "Checkd task",
    "Hdr1",
    "Hdr2",
    "Cel1",
    "Cel2",
  ].join("\n\n"));
  assert.doesNotMatch(source, /const teh/u, "code blocks are never sent for proofreading");

  const revised = [
    "Introduction",
    "See world and the",
    "end.",
    "First item",
    "Second item",
    "Checked task",
    "Header 1",
    "Header 2",
    "Cell 1",
    "Cell 2",
  ].join("\n\n");

  const state = EditorState.create({ schema: s, doc });
  const tr = state.tr;
  const result = applyProofreadToTransaction(tr, revised);
  assert.deepEqual(result, { ok: true, changed: true });
  const next = state.apply(tr).doc;
  next.check();

  assert.equal(next.child(0).type.name, "heading");
  assert.deepEqual({ ...next.child(0).attrs }, { level: 2, id: "h-1", copy_of: null, note: "Keep note" });
  assert.equal(next.child(0).textContent, "Introduction");

  assert.equal(next.child(1).type.name, "image");
  assert.deepEqual({ ...next.child(1).attrs }, {
    src: "https://example.com/arch.png",
    alt: "Architecture",
    width: 480,
    caption: "Diagram",
    id: "img-1",
    copy_of: null,
    note: "",
  });

  const para = next.child(2);
  assert.equal(para.type.name, "paragraph");
  assert.equal(para.attrs.id, "p-1");
  const children: Array<{ type: string; text?: string; marks?: string[]; page_id?: string }> = [];
  para.forEach(node => {
    children.push({
      type: node.type.name,
      ...(node.isText ? { text: node.text, marks: node.marks.map(mark => mark.type.name) } : {}),
      ...(node.type.name === "page_mention" ? { page_id: node.attrs.page_id } : {}),
    });
  });
  assert.deepEqual(children, [
    { type: "text", text: "See ", marks: [] },
    { type: "text", text: "world", marks: ["link"] },
    { type: "text", text: " and ", marks: [] },
    { type: "text", text: "the", marks: ["strong"] },
    { type: "text", text: " ", marks: [] },
    { type: "page_mention", page_id: "page-2" },
    { type: "text", text: " end.", marks: [] },
  ]);

  assert.equal(next.child(3).type.name, "bullet_list");
  assert.equal(next.child(3).child(0).textContent, "First item");
  assert.equal(next.child(3).child(1).textContent, "Second item");
  assert.equal(next.child(4).child(0).attrs.checked, true);
  assert.equal(next.child(4).child(0).textContent, "Checked task");
  assert.equal(next.child(5).type.name, "table");
  assert.equal(next.child(5).child(0).child(0).textContent, "Header 1");
  assert.equal(next.child(5).child(1).child(1).textContent, "Cell 2");
  assert.equal(next.child(6).type.name, "code_block");
  assert.equal(next.child(6).textContent, "const teh = 'wrld';");
});

test("P1-60: proofread preserves CJK edits, surrogate pairs, non-inclusive comment boundaries and no-op docs", () => {
  const doc = s.node("doc", null, [
    s.node("paragraph", null, [
      s.text("你好"),
      s.text("错别字", [s.mark("comment", { id: "c-1", text: "note" })]),
      s.text("🟢标点."),
    ]),
    s.node("paragraph", null, [s.text("未改动段落")]),
  ]);

  const state = EditorState.create({ schema: s, doc });
  const noopTr = state.tr;
  assert.deepEqual(applyProofreadToTransaction(noopTr, proofreadSourceText(doc)), { ok: true, changed: false });

  const tr = state.tr;
  const result = applyProofreadToTransaction(tr, "你好正确字🟢标点。\n\n未改动段落");
  assert.deepEqual(result, { ok: true, changed: true });
  const next = state.apply(tr).doc;
  next.check();

  const runs: Array<{ text: string; marks: string[] }> = [];
  next.child(0).forEach(node => {
    if (node.isText && node.text) runs.push({ text: node.text, marks: node.marks.map(mark => mark.type.name) });
  });
  assert.deepEqual(runs, [
    { text: "你好", marks: [] },
    { text: "正确字", marks: ["comment"] },
    { text: "🟢标点。", marks: [] },
  ]);
  assert.equal(next.child(1).textContent, "未改动段落");
});

test("P1-60: proofread refuses to overwrite the document when block count diverges", () => {
  const doc = s.node("doc", null, [
    s.node("heading", { level: 1 }, [s.text("Title")]),
    s.node("image", { src: "https://example.com/a.png", alt: "A" }),
    s.node("paragraph", null, [s.text("First")]),
    s.node("paragraph", null, [s.text("Second")]),
  ]);
  const state = EditorState.create({ schema: s, doc });
  const tr = state.tr;
  const result = applyProofreadToTransaction(tr, "Title\n\nMerged First and Second");
  assert.deepEqual(result, { ok: false, reason: "structure_mismatch" });
  assert.equal(tr.docChanged, false);
  assert.ok(tr.doc.eq(doc));
});

test("proofreading a text node with blank lines keeps its separators, indentation and unedited words", () => {
  const text = "一\r\n前文\r\n\r\n  二\n\n\n🛶 三";
  const doc = s.node("doc", null, [s.node("paragraph", null, [s.text(text)])]);
  const state = EditorState.create({ doc });
  const source = proofreadSourceText(doc);
  assert.equal(source, text);
  assert.deepEqual(applyProofreadToTransaction(state.tr, source), { ok: true, changed: false });
  const changed = state.tr;
  const revised = source.replace(/\r\n/gu, "\n").replace("前文", "前段").replace("二", "第二");
  assert.deepEqual(applyProofreadToTransaction(changed, revised), { ok: true, changed: true });
  assert.equal(changed.doc.textContent, text.replace("前文", "前段").replace("二", "第二"));
  const missing = state.tr;
  assert.deepEqual(applyProofreadToTransaction(missing, revised.replace("\n\n  ", "")), { ok: false, reason: "structure_mismatch" });
  assert.equal(missing.docChanged, false);
});

function candidateEditor(t: TestContext, doc: EditorState["doc"]) {
  const before = globalThis.document;
  t.after(() => { Reflect.set(globalThis, "document", before); });
  const children: unknown[] = [];
  type Button = { primary?: () => Promise<void> };
  let accept: Button["primary"];
  Reflect.set(globalThis, "document", {
    createElement: () => ({
      className: "", textContent: "", dataset: {}, focus() {},
      append(...nodes: unknown[]) { children.push(...nodes); },
      querySelector() { return children.at(-1); },
      addEventListener(event: string, handler: Button["primary"]) {
        if (event === "click" && this.className.includes("mw-btn--primary")) accept = handler;
      },
    }),
  });
  let editor = EditorState.create({ doc, plugins: [pagesFocusPlugin()] });
  const view = {
    get state() { return editor; },
    dispatch(tr: Parameters<EditorState["apply"]>[0]) { editor = editor.apply(tr); },
    coordsAtPos: () => ({ left: 0, right: 0, top: 0, bottom: 0 }),
    focus() {},
  };
  const shown: HTMLElement[] = [];
  const popup = {
    pop: { innerHTML: "", append(...nodes: HTMLElement[]) { shown.push(...nodes); }, replaceChildren() { shown.length = 0; } },
    state: { token: null, request: 0, aiRequest: null, docked: false },
    showPop() {}, hidePop() { shown.length = 0; }, placePop() {},
  };
  return { view, popup, shown, accept: async () => { assert.ok(accept); await accept(); } };
}

test("whole-document proofreading sends only the original prose and keeps edits during preparation", async t => {
  const doc = s.node("doc", null, [s.node("paragraph", null, s.text("原句")), s.node("code_block", null, s.text("let k = 123"))]);
  const { view, popup, accept, shown } = candidateEditor(t, doc);
  const preparing = Promise.withResolvers<{ command: string }>();
  const sent: string[] = [];
  const { runAiCommand } = createEditorAi(popup as never, {
    translate: key => key,
    runAi: async input => { sent.push(input.text); return { text: "改正" }; },
  });
  const running = runAiCommand(view as never, "", undefined, { scope: "object", prepare: () => preparing.promise });
  view.dispatch(view.state.tr.insertText("继续写", 2));
  const edited = view.state.doc;
  preparing.resolve({ command: "proofread" });
  await running;
  await accept();
  assert.deepEqual(sent, ["原句"]);
  assert.ok(view.state.doc.eq(edited));
  assert.equal((shown[1] as HTMLTextAreaElement).value, "改正");
  assert.equal(shown[0]?.textContent, "pages.editor.this-content-changed-while-waiting-so-nothing-was-written");
});

for (const extra of [false, true]) {
  test("proofreading excludes a newly added last paragraph " + (extra ? "even when the candidate has another paragraph" : "when applying corrections"), async t => {
    const doc = s.node("doc", null, s.node("paragraph", null, s.text("原句")));
    const { view, popup, accept, shown } = candidateEditor(t, doc);
    const answer = Promise.withResolvers<{ text: string }>();
    const { runAiCommand } = createEditorAi(popup as never, { translate: key => key, runAi: () => answer.promise });
    const running = runAiCommand(view as never, "proofread");
    view.dispatch(duplicateEnclosingRow(view.state)!);
    view.dispatch(view.state.tr.insertText("新增段落", view.state.selection.from, view.state.selection.from + 2));
    const revised = extra ? "改正\n\n多出一段" : "改正";
    answer.resolve({ text: revised });
    await running;
    await accept();
    assert.equal(view.state.doc.childCount, 2);
    assert.equal(view.state.doc.lastChild!.textContent, "新增段落");
    assert.equal(view.state.doc.firstChild!.textContent, extra ? "原句" : "改正");
    if (extra) {
      assert.equal(shown[0]?.textContent, "pages.editor.proofread-structure-mismatch");
      assert.equal((shown[1] as HTMLTextAreaElement).value, revised);
    }
  });
}

test("a continuation from a blank paragraph stays there when the person selects another passage", async t => {
  const doc = s.node("doc", null, [s.node("paragraph"), s.node("paragraph", null, [s.text("另一段")])]);
  const { view, popup, accept } = candidateEditor(t, doc);
  const { runAiCommand } = createEditorAi(popup as never, {
    translate: key => key,
    runAi: async () => {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, 3, 6)));
      return { text: "续写\n\n  带缩进" };
    },
  });
  await runAiCommand(view as never, "continue");
  await accept();
  const paragraphs: string[] = [];
  view.state.doc.forEach(node => paragraphs.push(node.textContent));
  assert.deepEqual(paragraphs, ["", "续写", "", "  带缩进", "另一段"]);
});

function commentReply(doc: EditorState["doc"], kind: string) {
  let receive!: (message: UiPageMessage) => void;
  let reply!: UiPageMessage;
  bindComments({
    selected: { id: "open", version: 3, body: doc.toJSON() },
    editor: { view: { state: EditorState.create({ doc }) } as never }, unshowable: false, dirty: true,
    messages: { listen(fn) { receive = fn; return () => {}; }, send(message) { reply = message; } },
    workbench: { querySelector: () => null } as never,
    async persistCurrent() { assert.fail(); }, showFailure() { assert.fail(); }, translate: key => key,
  });
  receive({ type: "molis:side-context-command", context: { plugin_id: PAGES_PLUGIN_ID, object_ref: { kind: "pages_document", id: "open" } },
    command: { kind, request_id: "request" } });
  return reply;
}

async function commentLibrary(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "pages-notes-"));
  const open = () => {
    const { db } = openPartition(home, "a", PAGES_PLUGIN_ID);
    return new PagesStore(sqlOf(db, "a", PAGES_PLUGIN_ID), "a", new Map(), atomically(db), () => db.close());
  };
  let store = open();
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  return { store, reopen() { store.close(); store = open(); return store; } };
}

test("saving a note from the columns menu survives reopening, side panel extraction and internal copy", async t => {
  const { store, reopen } = await commentLibrary(t);
  const column = (text: string) => s.node("column", null, s.node("paragraph", null, s.text(text)));
  const body = s.node("doc", null, s.node("column_list", null, [column("甲"), column("乙")]));
  const page = store.create({ title: "两栏", body: body.toJSON() });
  const { view, popup, shown, accept } = candidateEditor(t, s.nodeFromJSON(page.body));
  const id = view.state.doc.child(0).attrs.id;
  const before = { window: globalThis.window, getComputedStyle: globalThis.getComputedStyle };
  t.after(() => { Object.assign(globalThis, before); });
  Object.assign(globalThis, { window: { innerWidth: 900, innerHeight: 600 }, getComputedStyle: () => ({}) });
  Object.assign(popup.pop, { style: {}, closest: () => null, getBoundingClientRect: () => ({ left: 0, top: 0, width: 320, height: 180 }) });
  const { openNote } = createBlockForms({
    ...popup, reclaimPop() {},
    anchorPop(from: number, to: number) {
      freezePagesFocus(view as never, "note", { from, to }, true);
      return () => resolvePagesFrozen(view as never, "note");
    },
  } as never, { translate: key => key });
  openNote(view as never, 0);
  const note = "原样保留 🗒️\n\n  空格和換行";
  (shown[0] as HTMLTextAreaElement).value = note;
  await accept();
  store.update(page.id, { body: getDoc({ view } as never) as PagesBody, read_version: page.version, edited_blocks: [id] });
  const library = reopen();
  const saved = library.get(page.id);
  const reopened = s.nodeFromJSON(saved.body), columns = reopened.child(0);
  assert.equal(columns.attrs.note, note);
  assert.equal(saved.version, page.version + 1);
  assert.ok(columns.content.eq(body.child(0).content));
  const notes = commentReply(reopened, "notes").notes as { blockId: string; index: number; note: string }[];
  assert.deepEqual(notes.map(row => [row.blockId, row.index, row.note]), [[id, 0, note]]);
  const [, attrs] = columns.type.spec.toDOM!(columns) as [string, Record<string, string>];
  const parsed = columns.type.spec.parseDOM![0]!.getAttrs!({ getAttribute: (key: string) => attrs[key] ?? null } as never);
  assert.ok(parsed && parsed.note === note);
  assert.equal(toMarkdown(saved.body), "甲\n\n乙\n");
  assert.equal(s.nodeFromJSON(library.templateDraft(page.id, "模板").body).child(0).attrs.note, "");
});

const mention = (page_id: string) => s.node("page_mention", { page_id, title: "计划" });
const hardBreak = s.node("hard_break");

test("a comment quotes the visible untitled mention and omits unmarked siblings", () => {
  const mark = s.mark("comment", { id: "c" });
  const reference = s.node("page_mention", { page_id: "reference-id", title: "" }, undefined, [mark]);
  const doc = s.node("doc", null, s.node("paragraph", null, [reference, s.text("略过"), s.text("乙", [mark])]));
  for (const locale of ["zh", "en", "ja"] as const) {
    const excerpt = withPageText(locale, ["pages"], () => pageAnnotations(doc.toJSON()).get("c")?.excerpt);
    assert.equal(excerpt, "@" + pageText(locale, "pages")("pages.doc.untitled") + "乙");
  }
  assert.equal(reference.attrs.title, "");
});

for (const select of ["only reference", "paragraphs and breaks"] as const) {
  test("a comment quotes and locates the marked selection after reopening: " + select, async t => {
    const { store, reopen } = await commentLibrary(t);
    const paragraph = (...parts: EditorState["doc"][]) => s.node("paragraph", { note: "旁注" }, parts);
    const reference = mention("private-reference-id");
    const doc = s.node("doc", null, select === "only reference"
      ? [paragraph(s.text("前"), reference, s.text("后"))]
      : [paragraph(s.text("前"), reference, s.text("甲"), hardBreak, s.text("乙")), paragraph(), paragraph(s.text("丙"), hardBreak, s.text("后"))]);
    const expected = select === "only reference" ? "@计划" : "@计划甲\n乙\n\n丙\n";
    const from = 2, to = doc.content.size - 2;
    const view = {
      state: EditorState.create({ doc, selection: TextSelection.create(doc, from, to) }),
      dispatch(tr: Transaction) { this.state = this.state.apply(tr); }, focus() {},
    };
    let mark = "";
    openEditorComment(view as never, { hidePop() {}, onComment(id: string) { mark = id; } } as never);
    assert.ok(mark);
    const page = store.create({ title: "当前文档", body: getDoc({ view } as never) as PagesBody });
    let quoted: unknown;
    const open = bindComments({
      selected: page, editor: { view: view as never }, unshowable: false, dirty: false,
      messages: { listen() { return () => {}; }, send(message) { quoted = (message.target as { excerpt: string }).excerpt; } },
      workbench: { querySelector: () => null } as never,
      async persistCurrent() { assert.fail(); }, showFailure() { assert.fail(); }, translate: key => key,
    });
    await open(mark);
    store.comments.append({ page_id: page.id, thread_id: "thread", request_id: "once", body: "检查这段",
      anchor: { kind: "text", mark_id: mark } });
    const saved = reopen();
    const read = () => saved.comments.get(page.id, "thread");
    assert.deepEqual([quoted, read().anchor.excerpt, read().detached], [expected, expected, false]);
    view.state = EditorState.create({ doc: s.nodeFromJSON(saved.get(page.id).body) });
    assert.ok(focusComment({ view: view as never }, mark));
    assert.deepEqual([view.state.selection.from, view.state.selection.to], [from, to]);
    assert.equal(view.state.doc.child(0).child(1).attrs.page_id, "private-reference-id");
    const changed = paragraph(s.text("改过的原文", [s.mark("comment", { id: mark })]));
    saved.update(page.id, { body: s.node("doc", null, changed).toJSON() });
    assert.deepEqual([read().anchor.excerpt, read().detached], [expected, false]);
    saved.update(page.id, { body: s.node("doc", null, paragraph(s.text("新正文"))).toJSON() });
    assert.deepEqual([read().anchor.excerpt, read().detached], [expected, true]);
  });
}

const passage = (...parts: EditorState["doc"][]) => s.node("doc", null, [
  s.node("paragraph", null, [s.text("甲"), ...parts, s.text("乙")]),
  s.node("paragraph", null, [s.text("其他内容")]),
]);

for (const scope of ["selection", "block", "document"] as const) {
  test("before dispatch the metered writing hint matches the text sent for a " + scope, async t => {
    const doc = passage(s.text("  原文"));
    const { view, popup } = candidateEditor(t, doc);
    view.dispatch(view.state.tr.setSelection(scope === "block" ? NodeSelection.create(doc, 0) : TextSelection.create(doc, 1, 2)));
    const expected = scope === "document" ? "甲  原文乙\n\n其他内容" : scope === "block" ? "甲  原文乙" : "甲";
    const words = pageText("zh", "pages");
    const requests: { text: string; notice: string }[] = [];
    const { runAiCommand } = createEditorAi(popup as never, {
      translate: words,
      runAi: async input => {
        requests.push({ text: input.text, notice: popup.pop.innerHTML });
        return { text: "候选" };
      },
    });
    await runAiCommand(view as never, "", undefined, {
      ...(scope === "document" ? { scope: "object" as const } : { localId: readPagesFocus(view.state)!.local_id }),
      prepare: async () => ({ command: scope === "document" ? "summarize" : "explain" }),
    });
    assert.deepEqual(requests.map(item => item.text), [expected]);
    const key = scope === "document" ? "pages.editor.working-document" : scope === "block" ? "pages.editor.working-block" : "pages.editor.working-selection";
    assert.ok(requests[0]!.notice.includes(words(key)), requests[0]!.notice);
    assert.equal(view.state.doc.eq(doc), true);
  });
}

test("a rewrite sends just the selected lines and named document, and permits edits outside them", async t => {
  const doc = passage(hardBreak, hardBreak, s.text("  原文"), mention("id-1"));
  const { view, popup, accept } = candidateEditor(t, doc);
  view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, 1, doc.child(0).nodeSize - 1)));
  const selected = readPagesFocus(view.state)!.targets[0]!.text;
  let sent = "";
  const { runAiCommand } = createEditorAi(popup as never, {
    translate: key => key,
    runAi: async input => {
      sent = input.text;
      view.dispatch(view.state.tr.insertText("前言", 1));
      return { text: "改写候选" };
    },
  });
  await runAiCommand(view as never, "rewrite");
  const expected = "甲\n\n  原文@计划乙";
  assert.equal(sent, expected);
  assert.equal(selected, expected);
  await accept();
  assert.equal(view.state.doc.child(0).textContent, "前言改写候选");
  assert.equal(view.state.doc.child(1).textContent, "其他内容");
});

test("a draft explicitly attached in comments keeps line breaks and the mention title", () => {
  const doc = passage(hardBreak, mention("id-1"));
  assert.equal(commentReply(doc, "draft").text, "甲\n@计划乙\n\n其他内容");
});

test("a landing reports the selected reference and its surroundings without exposing the document id", t => {
  const before = { window: globalThis.window, document: globalThis.document };
  t.after(() => { Object.assign(globalThis, before); });
  Object.assign(globalThis, { window: new EventTarget(), document: new EventTarget() });
  const doc = passage(hardBreak, mention("id-1"), hardBreak);
  const state = EditorState.create({ doc, selection: NodeSelection.create(doc, 3) });
  const bench = new EventTarget();
  let landing!: { targets: { text: string }[]; surroundings: { before: string; after: string } };
  bench.addEventListener("molis:surface-landing", event => { landing = (event as CustomEvent).detail; });
  mountPagesLanding({
    bench: bench as HTMLElement, view: () => ({ state, hasFocus: () => true }) as never,
    open: () => ({ id: "owner", version: 1, title: "文档" }), refresh: async () => undefined, translate: key => key,
  }).report();
  assert.equal(readPagesFocus(state)?.targets[0]?.text, "@计划");
  assert.equal(landing.targets[0]?.text, "@计划");
  assert.equal(landing.surroundings.before, "甲\n");
  assert.equal(landing.surroundings.after, "\n乙\n其他内容");
});

for (const [edit, original, replacement] of [
  ["inserting a break", [], [hardBreak]],
  ["removing a break", [hardBreak], []],
  ["inserting a reference", [], [mention("id-1")]],
  ["removing a reference", [mention("id-1")], []],
  ["changing a reference to a namesake", [mention("id-1")], [mention("id-2")]],
  ["replacing a reference with literal text", [mention("id-1")], [s.text("@计划")]],
] as const) {
  test("a late rewrite keeps the candidate and the person's changes after " + edit, async t => {
    const doc = passage(...original);
    const { view, popup, accept, shown } = candidateEditor(t, doc);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, 1, doc.child(0).nodeSize - 1)));
    const { runAiCommand } = createEditorAi(popup as never, {
      translate: key => key,
      runAi: async () => {
        view.dispatch(view.state.tr.replaceWith(2, 2 + original.length, replacement));
        return { text: "改写候选" };
      },
    });
    await runAiCommand(view as never, "rewrite");
    await accept();
    assert.deepEqual(view.state.doc.toJSON(), passage(...replacement).toJSON());
    assert.equal((shown[1] as HTMLTextAreaElement).value, "改写候选");
    assert.equal(shown[0]?.textContent, "pages.editor.this-content-changed-while-waiting-so-nothing-was-written");
  });
}

for (const edit of ["link", "format", "comment", "outside"] as const) {
  test("a pending rewrite respects rich text edits with the same words: " + edit, async t => {
    const original = s.mark("link", { href: "https://example.org/old" });
    const doc = passage(s.text("原文", edit === "link" ? [original] : []));
    const { view, popup, accept, shown } = candidateEditor(t, doc);
    const from = edit === "outside" ? 2 : 1, to = edit === "outside" ? 4 : 5;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, from, to)));
    const response = Promise.withResolvers<{ text: string }>();
    const { runAiCommand } = createEditorAi(popup as never, { translate: key => key, runAi: () => response.promise });
    const pending = runAiCommand(view as never, "rewrite");
    const bold = s.mark("strong");
    if (edit === "link") assert.ok(setLink(2, 4, "https://example.org/new")(view.state, view.dispatch));
    if (edit === "comment") assert.ok(setComment(2, 4, "备注\n  原样", "review")(view.state, view.dispatch));
    if (edit === "format") view.dispatch(view.state.tr.addMark(2, 4, bold));
    if (edit === "outside") view.dispatch(view.state.tr.addMark(1, 2, bold).addMark(4, 5, bold));
    const edited = view.state.doc;
    assert.equal(edited.textContent, doc.textContent);
    assert.ok(!edited.eq(doc));
    response.resolve({ text: "改写候选" });
    await pending;
    await accept();
    if (edit === "outside") {
      const line = view.state.doc.child(0);
      assert.equal(line.textContent, "甲改写候选乙");
      assert.ok(line.firstChild?.marks[0]?.eq(bold) && line.lastChild?.marks[0]?.eq(bold));
    } else {
      assert.deepEqual(view.state.doc.toJSON(), edited.toJSON());
      assert.equal((shown[1] as HTMLTextAreaElement).value, "改写候选");
    }
  });
}

test("P1-60: proofread handles documents with only non-text blocks without modifying them", () => {
  const doc = s.node("doc", null, [
    s.node("image", { src: "https://example.com/a.png", alt: "A" }),
    s.node("code_block", { language: "js" }, [s.text("const x = 1;")]),
  ]);
  assert.equal(proofreadSourceText(doc), "");
  const state = EditorState.create({ schema: s, doc });
  const tr = state.tr;
  assert.deepEqual(applyProofreadToTransaction(tr, "anything"), { ok: true, changed: false });
  assert.equal(tr.docChanged, false);
});

test("P2-11: browser context uses documentMarkdown for unsaved drafts and multi-selected focus, and removes legacy docText", () => {
  assert.equal("docText" in pagesBrowserDom, false, "legacy flat docText helper is removed");
  const structuredBody = {
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "季度计划" }] },
      { type: "bullet_list", content: [
        { type: "list_item", content: [{ type: "paragraph", content: [{ type: "text", text: "完成接口改造" }] }] },
        { type: "list_item", content: [
          { type: "paragraph", content: [{ type: "text", text: "补充回归测试" }] },
          { type: "paragraph" },
          { type: "paragraph", content: [{ type: "text", text: "检查空段" }] },
        ] },
      ] },
      { type: "table", content: [
        { type: "table_row", content: [
          { type: "table_header", content: [{ type: "paragraph", content: [{ type: "text", text: "模块" }] }] },
          { type: "table_header", content: [{ type: "paragraph", content: [{ type: "text", text: "状态" }] }] },
        ] },
        { type: "table_row", content: [
          { type: "table_cell", content: [{ type: "paragraph", content: [{ type: "text", text: "Pages" }] }] },
          { type: "table_cell", content: [{ type: "paragraph", content: [{ type: "text", text: "已完成" }] }] },
        ] },
      ] },
    ],
  };
  const attrs = new Map<string, string>();
  const events: CustomEvent[] = [];
  const bench = {
    setAttribute: (name: string, value: string) => { attrs.set(name, value); },
    dispatchEvent: (event: CustomEvent) => { events.push(event); return true; },
  };
  const secondBody = {
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "附录" }] },
      { type: "paragraph", content: [{ type: "text", text: "第一段" }] },
    ],
  };
  const page = {
    host: { pluginId: "pages-plugin" },
    readText: pageText("zh", "pages"),
    sel: { id: "doc-1", version: 3, title: "计划", body: structuredBody },
    bench,
    titleInput: { value: "计划" },
    editor: null,
    Editor: { getDoc: () => structuredBody },
    saveTimer: 0,
    dirty: true,
    landing: { report: () => undefined },
    records: [
      { id: "doc-1", version: 3, title: "计划", body: structuredBody },
      { id: "doc-2", version: 1, title: "附录页", body: secondBody },
    ],
    picked: new Set(["doc-1", "doc-2"]),
    selectionBar: null,
    focusShown: null,
  };
  publishContext(page as never);
  const ctx = JSON.parse(attrs.get("data-assistant-context")!) as { unsaved?: boolean; draft_text?: string; surface_title?: string };
  assert.equal(ctx.surface_title, page.readText("pages.directory.name"));
  assert.equal(ctx.unsaved, true);
  assert.ok(ctx.draft_text?.includes("# 季度计划\n\n- 完成接口改造\n- 补充回归测试"), ctx.draft_text);
  assert.ok(ctx.draft_text?.includes("| 模块 | 状态 |"), ctx.draft_text);
  assert.ok(ctx.draft_text?.includes("- 补充回归测试\n\n  检查空段"), "the live draft keeps the empty paragraph inside a list item");

  reportFocus(page as never);
  assert.equal(events.length, 1);
  const focusDetail = events[0]!.detail as { granularity: string; targets: Array<{ text: string }> };
  assert.equal(focusDetail.granularity, "objects");
  assert.ok(focusDetail.targets[0]!.text.includes("# 季度计划\n\n- 完成接口改造\n- 补充回归测试"), focusDetail.targets[0]!.text);
  assert.ok(focusDetail.targets[0]!.text.includes("- 补充回归测试\n  检查空段"), "the saved document still uses compact Markdown");
  assert.ok(focusDetail.targets[1]!.text.includes("## 附录\n\n第一段"), focusDetail.targets[1]!.text);
});

test("P2-11: editor-popup post-prepare proofread guard refuses empty proofread text without invoking runAi", async t => {
  const prevDocument = globalThis.document;
  t.after(() => { Reflect.set(globalThis, "document", prevDocument); });
  Reflect.set(globalThis, "document", {
    createElement: (tag: string) => ({
      tagName: tag.toUpperCase(), className: "", textContent: "", dataset: {},
      addEventListener: () => undefined, setAttribute: () => undefined,
    }),
  });

  const codeOnlyDoc = s.node("doc", null, [
    s.node("code_block", { language: "ts" }, [s.text("const onlyCode = 1;")]),
  ]);
  let editorState = EditorState.create({ schema: s, doc: codeOnlyDoc, plugins: [pagesFocusPlugin()] });
  const view = {
    get state() { return editorState; },
    dispatch(tr: Parameters<EditorState["apply"]>[0]) { editorState = editorState.apply(tr); },
    coordsAtPos: () => ({ left: 0, right: 0, top: 0, bottom: 0 }),
  };

  let aiCalls = 0;
  let placedLabel = "";
  const pop = { innerHTML: "", textContent: "", hidden: true, append: () => undefined, replaceChildren: () => undefined };
  const popup = {
    pop,
    state: { token: null as string | null, request: 0, aiRequest: null as AbortController | null, docked: false },
    showPop: () => { pop.hidden = false; },
    hidePop: () => { pop.hidden = true; },
    placePop: (_anchor: unknown, _mode: unknown, label?: string) => { placedLabel = label ?? ""; },
  };
  const { runAiCommand } = createEditorAi(popup as never, {
    translate: (key: string) => key,
    runAi: async () => { aiCalls += 1; return { text: "unexpected" }; },
  } as never);

  await runAiCommand(view as never, "rewrite", undefined, {
    scope: "object",
    title: "全文校对",
    prepare: async () => ({ command: "proofread" }),
  });

  assert.equal(aiCalls, 0, "proofread on code-only document via preset.prepare() must not invoke runAi");
  assert.equal(popup.state.token, null, "frozen focus token must be released");
  assert.match(pop.innerHTML, /pages\.editor\.proofread-no-text/u, "empty proofread error must be displayed");
  assert.equal(placedLabel, "全文校对");
});
