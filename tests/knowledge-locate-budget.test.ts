import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import assert from "node:assert/strict";
import test from "node:test";
import { KnowledgeService, knowledgeLocateData, locateSections, type KnowledgeLocateDraftInput, openKnowledgeCards, KNOWLEDGE_HOME_TABLES } from "@molis-ai/molis-work-service-knowledge";
import { knowledgeActions, type KnowledgeOutline, type KnowledgeSection } from "@molis-ai/molis-work-contracts/services/knowledge";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { ActionError, defineSubjectContextAction } from "@molis-ai/molis-work-contracts/platform/actions";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { person, referenceOwners } from "./fixtures/reference-owners.js";

// The card tables in home.db as the Host's list registers them (apps/local-host/src/home-stores.ts); this test opens no Host.
registerHomeTables(KNOWLEDGE_HOME_TABLES);

// An explicit caller budget includes the fenced question, complete headings and complete notes.
const DATA_CHARS = 180_000;
const chars = (text: string) => [...text].length;

function tree(id: string, count: number, title: (index: number) => string, summary: (index: number) => string | null): KnowledgeOutline {
  const sections: KnowledgeSection[] = Array.from({ length: count }, (_, index) => ({ anchor: `h${index + 1}`, title: title(index), level: 1, parent: null,
    start: index * 100, line: index * 3 + 1, length: 100, summary: summary(index) }));
  return { subject: { kind: "page", id }, revision: `${id}@1`, title: `资料 ${id}`, length: count * 100, owner_truncated: false, sections };
}
async function locate(trees: KnowledgeOutline[], question = "库房着火第一步做什么？", budget: { max_data_chars?: number } = { max_data_chars: DATA_CHARS }) {
  const shown: KnowledgeLocateDraftInput[] = [];
  const found = await locateSections({ question, subjects: trees.map(item => item.subject), ...budget },
    async subject => trees.find(item => item.subject.id === subject.id)!, async input => { shown.push(input); return { sections: [] }; });
  assert.equal(shown.length, 1);
  return { found, shown: shown[0]!, data: knowledgeLocateData(shown[0]!, "0".repeat(16)) };
}
// What one more section of a piece would add to the data: its JSON, and a comma when the piece already has one.
const cost = (input: KnowledgeLocateDraftInput, piece: number, section: KnowledgeSection) =>
  chars(JSON.stringify({ anchor: section.anchor, title: section.title, level: section.level, summary: section.summary })) + (input.pieces[piece - 1]!.sections.length ? 1 : 0);

test("SLIM-20-L1q knowledge sends all five trees unless this caller supplies a budget; omitted then counts each remaining section", async () => {
  // Five pieces of 300 sections, each heading 60 characters and each note 200: over 460,000 characters of data. Organizing writes notes
  // for at most 60 sections a piece today (about 233,000 then); locate does not rely on that.
  const trees = ["p1", "p2", "p3", "p4", "p5"].map(id => tree(id, 300, index => `${id} 第${index + 1}节`.padEnd(60, "标"), index => `摘要 ${id}/${index + 1} `.padEnd(200, "述")));
  const { found, shown, data } = await locate(trees);
  assert.ok(chars(data) <= DATA_CHARS, `the data is ${chars(data)} characters, more than the port takes`);
  const full = await locate(trees, "q", {});
  assert.ok(chars(full.data) > DATA_CHARS);
  assert.deepEqual(full.shown.pieces.map(piece => piece.sections.length), [300, 300, 300, 300, 300]);
  assert.equal(full.found.omitted, 0);
  let given = 0;
  for (const [index, piece] of shown.pieces.entries()) {
    const sections = trees[index]!.sections;
    // Each piece shows the start of its tree, every section whole: heading and note as they are.
    assert.deepEqual(piece.sections, sections.slice(0, piece.sections.length).map(({ anchor, title, level, summary }) => ({ anchor, title, level, summary })));
    assert.ok(piece.sections.length > 0, `${piece.title} shows at least its first section`);
    given += piece.sections.length;
    // Nothing more was left out than had to be: the next section of this piece would not have fit.
    const next = sections[piece.sections.length];
    if (next) assert.ok(chars(data) + cost(shown, piece.piece, next) > DATA_CHARS, `${piece.title} could have shown section ${next.anchor}`);
  }
  assert.ok(given < 1500);
  assert.equal(found.omitted, 1500 - given, "every section not shown is counted");
});

test("RAC-2497 the data is measured in characters, so text of two-unit characters is not left out for its UTF-16 length", async () => {
  // About 166,000 characters of data but nearly 300,000 UTF-16 units: everything fits.
  const wide = (count: number) => "𠀀".repeat(count);
  const trees = ["p1", "p2", "p3"].map(id => tree(id, 220, () => wide(60), () => wide(140)));
  const { found, shown, data } = await locate(trees);
  assert.ok(data.length > DATA_CHARS && chars(data) <= DATA_CHARS, `${data.length} units, ${chars(data)} characters`);
  assert.deepEqual(shown.pieces.map(piece => piece.sections.length), [220, 220, 220]);
  assert.equal(found.omitted, 0);
});

test("RAC-2498 all sections that fit reach the model, including those beyond a tree's first 300", async () => {
  const small = await locate([tree("p1", 3, index => `节 ${index + 1}`, () => "一句摘要")]);
  assert.equal(small.found.omitted, 0);
  assert.deepEqual(small.found.sections, []);
  const long = await locate([tree("p1", 310, index => `节 ${index + 1}`, () => null), tree("p2", 2, index => `节 ${index + 1}`, () => null)]);
  assert.deepEqual(long.shown.pieces.map(piece => piece.sections.length), [310, 2]);
  assert.equal(long.found.omitted, 0, "every section including the last ten reached the model");
  // The first piece does not take the room the others need: sections go in by turns, every piece shows its first ones.
  const huge = await locate(["p1", "p2", "p3", "p4", "p5"].map(id => tree(id, 300, () => "长".repeat(120), () => "述".repeat(200))));
  for (const piece of huge.shown.pieces) assert.ok(piece.sections.length > 0, `${piece.title} shows at least its first section`);
  const counts = huge.shown.pieces.map(piece => piece.sections.length);
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, `sections go in by turns: ${counts.join(", ")}`);
});

test("SLIM-20-L1j knowledge.locate reads every named tree and returns every selected section", async () => {
  const trees = Array.from({ length: 11 }, (_, i) => tree(`p${i}`, 1, () => "section", () => "summary"));
  const subjects = trees.map(one => one.subject);
  assert.doesNotThrow(() => assertActionInput(knowledgeActions.locate.action.input_schema, { question: "q", subjects }));
  const found = await locateSections({ question: "q", subjects }, async subject => trees.find(one => one.subject.id === subject.id)!,
    async ({ pieces }) => ({ sections: pieces.map(one => ({ piece: one.piece, anchor: one.sections[0]!.anchor, reason: one.title })) }));
  assert.deepEqual(found.sections.map(one => one.subject), subjects);
  assert.equal(found.omitted, 0);
});

test("RAC-2499 knowledge.locate@1 answers with omitted, and its output schema refuses an answer without it", async () => {
  assert.equal(knowledgeActions.locate.capability_id, "knowledge.locate");
  const schema = knowledgeActions.locate.action.output_schema!;
  const { found } = await locate([tree("p1", 2, index => `节 ${index + 1}`, () => "一句摘要")]);
  assert.doesNotThrow(() => assertActionInput(schema, found));
  const { omitted: _omitted, ...older } = found;
  assert.throws(() => assertActionInput(schema, older), (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid", "an answer without omitted is not the current contract");
  assert.throws(() => assertActionInput(schema, { ...found, omitted: -1 }), { code: "actions.input_invalid" });
});

/** A half of a two-unit character whose other half is missing: what a cut in the middle of one leaves behind (as in tests/contextual-draft.test.ts). */
const LONE_HALF = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;

test("RAC-2445: the tree title and the section title shown to the locator keep their complete characters", async () => {
  // TITLE_CHARS is 120 and one 🙂 is two UTF-16 units: a title of 119 x's plus 🙂 cuts at unit 120, in the middle of 🙂. Without the trim the
  // model reads a lone high half (written in the JSON as \ud83d); with it, the title is 119 whole x's.
  const title = `${"x".repeat(119)}🙂`;
  const outline = tree("p1", 1, () => title, () => null);
  outline.title = title;
  const { shown } = await locate([outline]);
  const piece = shown.pieces[0]!;
  for (const shownTitle of [piece.title, piece.sections[0]!.title]) {
    assert.equal(shownTitle, title, "the full heading reaches the model");
    assert.equal(LONE_HALF.test(shownTitle), false, "no half of a character");
  }
});

const OVER_BY_HALF = `${"x".repeat(199)}🙂`;
const refusedField = (field: string) => new ActionError("notes.locked", "Note field exceeds the limit", {
  text_key: "common.input-mismatch.too_long", text_args: { field, limit: 1 },
});
const assertWholeReason = (reason: string, what: string) => {
  assert.equal(reason, OVER_BY_HALF, `${what}: the full reason reaches the caller`);
  assert.equal(LONE_HALF.test(reason), false, `${what}: no half of a character`);
};

test("BL-981: why a piece could not be read and why the model chose a section keep their complete characters", async t => {
  const pack = shippedPagePack("workbench", "en");
  t.after(installTextForTest({ locale: "en", packs: [pack] }));
  const words = pageTextForPacks("en", [pack]);
  const fine = tree("p1", 1, () => "节", () => "摘要");
  const found = await locateSections({ question: "库房着火第一步做什么？", subjects: [{ kind: "page", id: "gone" }, fine.subject] },
    async subject => { if (subject.id === "gone") throw refusedField(OVER_BY_HALF); return fine; },
    async () => ({ sections: [{ piece: 1, anchor: "h1", reason: OVER_BY_HALF }] }));
  assert.equal(found.unread[0]!.reason, words("common.input-mismatch.too_long", { field: OVER_BY_HALF, limit: 1 }));
  assert.ok(found.unread[0]!.reason.includes(OVER_BY_HALF));
  assert.equal(LONE_HALF.test(found.unread[0]!.reason), false);
  assertWholeReason(found.sections[0]!.reason, "the model's reason");
  // A reason within the budget comes back as it was: 198 x's plus 🙂 is exactly 200 units.
  const exact = `${"x".repeat(198)}🙂`;
  const within = await locateSections({ question: "q", subjects: [{ kind: "page", id: "gone" }, fine.subject] },
    async subject => { if (subject.id === "gone") throw refusedField(exact); return fine; }, async () => ({ sections: [{ piece: 1, anchor: "h1", reason: exact }] }));
  assert.deepEqual([within.unread[0]!.reason, within.sections[0]!.reason], [words("common.input-mismatch.too_long", { field: exact, limit: 1 }), exact]);
});

test("BL-981: knowledge.grep names a piece its owner refused with the owner's reason with all characters intact", async t => {
  const pack = shippedPagePack("workbench", "en");
  t.after(installTextForTest({ locale: "en", packs: [pack] }));
  const f = await referenceOwners(t);
  const cards = openKnowledgeCards({ homeDirectory: f.home });
  t.after(() => cards.close());
  const knowledge = new KnowledgeService({ search: (access, input) => f.search.query(access, input), cards });
  // An owner whose reader refuses with a long reason: 199 x's plus 🙂.
  const reader = defineSubjectContextAction("notes.subject.read", "note", "笔记", ["pages:read"]);
  f.actions.registerProvider({ provider: { provider_id: "notes", plugin_id: "notes", title: "Notes", kind: "plugin", project_id: "a" }, definitions: [reader],
    handlers: [{ ...reader, handle: () => { throw refusedField(OVER_BY_HALF); } }] });
  const caller = { ...person("a"), audience: "agent" as const, actor_id: "agent:assistant" };
  const found = await knowledge.grep(f.access(caller), { pattern: "试用", subjects: [{ kind: "note", id: "n1" }] });
  assert.deepEqual(found.unread.map(item => item.subject.id), ["n1"]);
  const words = pageTextForPacks("en", [pack]);
  assert.equal(found.unread[0]!.reason, words("common.input-mismatch.too_long", { field: OVER_BY_HALF, limit: 1 }));
  assert.ok(found.unread[0]!.reason.includes(OVER_BY_HALF));
  assert.equal(LONE_HALF.test(found.unread[0]!.reason), false);
});

test("locate only accepts sections shown to the model, even if it guesses an omitted anchor", async () => {
  const source = tree("one", 2, index => index ? "未展示".repeat(500) : "可见", () => null);
  const found = await locateSections({ question: "q", subjects: [source.subject], max_data_chars: 600 }, async () => source,
    async ({ pieces }) => {
      assert.deepEqual(pieces[0]!.sections.map(row => row.anchor), ["h1"]);
      return { sections: ["h1", "h2"].map(anchor => ({ piece: 1, anchor, reason: "相关" })) };
    });
  assert.equal(found.omitted, 1);
  assert.deepEqual(found.sections.map(row => row.anchor), ["h1"]);
});
