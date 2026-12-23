import assert from "node:assert/strict";
import test from "node:test";
import { EditorState } from "prosemirror-state";
import { pagesSchema as s } from "../plugins/native/pages/src/schema.js";
import { applyProofreadToTransaction, proofreadSourceText } from "../plugins/native/pages/src/proofread.js";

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
