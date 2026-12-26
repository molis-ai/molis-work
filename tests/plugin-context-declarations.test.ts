import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import test from "node:test";
import { defineFragmentOffersAction, defineSubjectContextAction } from "@molis-ai/molis-work-contracts/platform/actions";
import { inspectActionDeclarations, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { DECLARATION_PLUGIN_ID, declarationManifest, manifestProblems } from "./fixtures/declaration-manifest.js";

// What a plugin may declare about being put things into (W1-4, context-program §18): creation entries (`intake`), appends
// (`attach`), the places an offer applies in and the kinds a right-panel cell shows. Every expected message is written out
// in full on purpose, as in plugin-declaration-rules: a check dropped or reworded fails here, not in a plugin's face.

type Part = Record<string, unknown>;
const KEY = "example.create";
const intake = (over: Part = {}): Part => ({
  intake_id: "item", item_kind: "example_item", title: "待办", verb: "记成待办", describe: "要做的一件事，有人负责、可以完成。",
  examples: ["周五前把方案发给 Lee"], material_field: "text", ...over,
});
const attach = (over: Part = {}): Part => ({
  attach_id: "into-doc", item_kind: "example_doc", title: "文档", verb: "插入到文档", describe: "放进一篇已有的文档。",
  positions: ["cursor", "selection", "end"], material_field: "text", ...over,
});
const writing = (over: Part = {}, top: Part = {}): Part => ({
  capability_id: "example.create", operation: "command",
  action: { title: "Create", description: "Creates one thing", kind: "operation", effect: "local_write", scope: "project", permissions: [], subject_kinds: ["example_item"],
    audiences: ["user"], input_schema: { type: "object", properties: { text: { type: "string" }, expected_version: { type: "integer" } } }, ...over },
  ...top,
});
const problems = (definition: Part) => inspectActionDeclarations([definition], []);

test("W1-04: a command may declare a creation entry and an append, and a plain action says nothing about either", () => {
  assert.deepEqual(problems(writing({ intake: intake() })), []);
  assert.deepEqual(problems(writing({ attach: attach() })), []);
  assert.deepEqual(problems(writing({ intake: intake({ effect: "proposes", multiple: true, prepare: { capability_id: "example.prepare" }, places: ["main", "side"] }) })), []);
  assert.deepEqual(problems(writing()), []);
  const object = writing({ attach: attach({ positions: undefined, material_field: undefined }) });
  assert.deepEqual(problems(object), [], "an append with no positions lands on the object itself");
});

test("W1-04 P1-10: a creation entry validates structure without arbitrary 40/240/3-example business text caps", () => {
  const wrong = `Action ${KEY} intake declaration is invalid: requires stable id, item_kind, title, verb, describe, and at least one example (optional when text is not accepted), and start must have title and hint`;
  const notShaped = `Action ${KEY} intake declaration is invalid: requires stable id, item_kind, title, verb, describe, and examples`;
  for (const over of [
    { intake_id: "Item" }, { intake_id: "1item" }, { intake_id: "" }, { item_kind: "" },
    { title: " " }, { verb: "" }, { describe: " " },
    { examples: [] }, { examples: [""] },
    { effect: "removes" }, { multiple: "yes" }, { prepare: { capability_id: "" } }, { prepare: { capability_id: "example.prepare", provider_id: "other" } },
    { places: [] }, { places: ["main", "main"] }, { places: ["floating"] },
  ]) assert.deepEqual(problems(writing({ intake: intake(over) })), [wrong], JSON.stringify(over));
  assert.deepEqual(problems(writing({ intake: "todo" })), [notShaped]);
  assert.deepEqual(problems(writing({ intake: null })), [notShaped]);
  // P1-10 / sweep-02: long non-empty titles, verbs, descriptions, examples and >3 examples are accepted cleanly at install time.
  for (const longOk of [
    { intake_id: "i".repeat(60) },
    { title: "t".repeat(80), verb: "v".repeat(80), describe: "d".repeat(400) },
    { examples: ["a", "b", "c", "d", "x".repeat(200)] },
  ]) assert.deepEqual(problems(writing({ intake: intake(longOk) })), [], JSON.stringify(longOk));
});

test("119-3: an entry may take files beside words or alone; it says what dropping one does, computes the input itself and can be taken back", () => {
  const undo = { capability_id: "example.undo", input: { id: "id" } }, prepare = { capability_id: "example.prepare" }, FILE = { kind: "file", hint: "建一条，标题用文件名", prepare };
  const taking = (over: Part, action: Part = { undo }) => problems(writing({ intake: intake({ prepare, ...over }), ...action })).filter(problem => problem.includes("intake"));
  assert.deepEqual(taking({ accepts: [{ kind: "text" }, { ...FILE, hint_text: { key: "example.file.hint" } }] }), []);
  assert.deepEqual(taking({ accepts: [{ kind: "text" }, { ...FILE, name_only: true }] }), [], "one that needs only what the file is called");
  assert.deepEqual(taking({ accepts: [FILE], material_field: undefined, prepare: undefined, examples: [] }), [], "files alone need no words for a model");
  const needs = `Action ${KEY} intake accepting files requires an undo on the action, and must not be effect "proposes"`;
  assert.deepEqual(taking({ accepts: [{ kind: "text" }, FILE] }, {}), [needs]);
  assert.deepEqual(taking({ accepts: [{ kind: "text" }, FILE], effect: "proposes" }), [needs]);
  const shape = `Action ${KEY} intake may only accept selected text, files or artifacts (omit accepts, [], [{ kind: "text" }, { kind: "file", hint, hint_text?, prepare, name_only? }] or either alone, or [{ kind: "artifact", artifact_types, file? }]); use placement_relation to attach objects`;
  for (const file of [{ kind: "file" }, { ...FILE, prepare: undefined }, { ...FILE, hint: " " }, { ...FILE, hint_text: "key" }, { ...FILE, extensions: [".png"] }, { ...FILE, name_only: false }]) assert.deepEqual(taking({ accepts: [{ kind: "text" }, file] }), [shape], JSON.stringify(file));
  assert.deepEqual(taking({ accepts: [{ kind: "text" }, FILE, FILE] }), [shape], "once");
});

test("119-2: an entry says what it needs first; each names an input field once, and an optional one says what leaving it out means", () => {
  const schema = { type: "object", required: ["title"], properties: { title: { type: "string" }, due: { type: "string" }, sheet_id: { type: "string" }, text: { type: "string" } } };
  const needing = (needs: unknown) => problems(writing({ input_schema: schema, intake: intake({ needs }) }));
  const title = { field: "title", title: "要做的事", title_text: { key: "example.need.title" } }, due = { field: "due", title: "截止日期", blank: "空着就是没有期限" };
  assert.deepEqual(needing([title, due, { field: "sheet_id", title: "放进哪张表", blank: "空着就新建一张", item_kind: "sheet" }]), []);
  assert.match(needing([{ ...due, blank: undefined }])[0]!, /due is not required by input_schema: blank must say/u);
  assert.match(needing([{ ...title, blank: "空着" }])[0]!, /title is required by input_schema and must not declare blank/u);
  assert.match(needing([{ ...due, field: "nowhere" }])[0]!, /nowhere must be a top-level field/u);
  assert.match(needing([due, due])[0]!, /names due more than once/u);
  for (const wrong of [[], "title", [{ field: "due" }], [{ ...due, ask: "?" }], [{ ...due, title: " " }]]) assert.equal(needing(wrong).length, 1, JSON.stringify(wrong));
});

test("119-2: an append found by name needs only the object and the words", () => {
  const found = (over: Part, required: string[]) => problems(writing({ input_schema: { type: "object", required, properties: { id: { type: "string" }, text: { type: "string" }, expected_version: { type: "integer" } } },
    attach: attach({ positions: undefined, find: true, ...over }) }));
  assert.deepEqual(found({}, ["id", "text"]), []);
  for (const [over, required] of [[{}, ["id", "text", "expected_version"]], [{ material_field: undefined }, ["id"]], [{ find: "name" }, ["id", "text"]]] as const) {
    assert.match(found(over, [...required])[0]!, /attach\.find must be true/u);
  }
});

test("PEQ-06 a creation entry's start has a name and a hint and nothing else, and sits only on a command", () => {
  const wrong = `Action ${KEY} intake declaration is invalid: requires stable id, item_kind, title, verb, describe, and at least one example (optional when text is not accepted), and start must have title and hint`;
  const START = { title: "New note", hint: "Write a note", open: { view_id: "app", panel: "editor" } };
  assert.deepEqual(problems(writing({ intake: intake({ start: START }) })), [], "a command's start is its blank intake");
  assert.deepEqual(problems(writing({ intake: intake({ start: { ...START, title: "N".repeat(120), hint: "H".repeat(300) } }) })), [], "long start title and hint are accepted");
  for (const start of [{ title: "New note" }, { ...START, verb: "Add" }, "New note", { ...START, title: " " }, { ...START, open: { view_id: "app" } }]) {
    assert.deepEqual(problems(writing({ intake: intake({ start }) })), [wrong], JSON.stringify(start));
  }
  assert.deepEqual(problems(writing({ intake: intake({ start: START }), kind: "query", effect: "read" }, { operation: "query" })),
    [`Action ${KEY} intake must be declared on a reversible command (not query or destructive)`], "a start on a query is refused");
});

test("W1-04: an entry is declared on a command that can be taken back or confirmed; its material goes to a field the input has", () => {
  const needsWrite = `Action ${KEY} intake must be declared on a reversible command (not query or destructive)`;
  assert.deepEqual(problems(writing({ intake: intake(), effect: "destructive" })), [needsWrite]);
  assert.deepEqual(problems(writing({ intake: intake(), kind: "query" }, { operation: "query" })), [needsWrite], "a query reads; it cannot create");
  assert.deepEqual(problems({ ...writing({ intake: intake() }), capability_id: "example.delete", operation: "command" }), [], "W1-d a deleting-looking id is what its effect says; nothing is read from the name");
  assert.deepEqual(problems(writing({ intake: intake({ material_field: "body" }) })), [`Action ${KEY} intake.material_field must be a top-level field of input_schema`]);
});

test("W1-04: an append names its positions, needs a version for the ones that sit inside a document, and writes", () => {
  const wrong = `Action ${KEY} attach declaration is invalid: requires stable id, item_kind, title, verb, and describe; positions must be cursor, selection, or end`;
  for (const over of [{ attach_id: "Into" }, { item_kind: "" }, { verb: "" }, { positions: [] }, { positions: ["cursor", "cursor"] }, { positions: ["anywhere"] }, { places: ["lobby"] }]) {
    assert.deepEqual(problems(writing({ attach: attach(over) })), [wrong], JSON.stringify(over));
  }
  const noVersion = { type: "object", properties: { text: { type: "string" } } };
  assert.deepEqual(problems(writing({ attach: attach(), input_schema: noVersion })), [`Action ${KEY} attach targeting cursor or selection must declare expected_version in input_schema`]);
  assert.deepEqual(problems(writing({ attach: attach({ positions: ["end"] }), input_schema: noVersion })), [], "the end of a document needs no cursor");
  assert.deepEqual(problems(writing({ attach: attach({ positions: undefined }), input_schema: noVersion })), []);
  assert.deepEqual(problems(writing({ attach: attach(), effect: "destructive" })), [`Action ${KEY} attach must be declared on a reversible command (not query or destructive)`]);
  assert.deepEqual(problems(writing({ attach: attach({ material_field: "body" }) })), [`Action ${KEY} attach.material_field must be a top-level field of input_schema`]);
});

test("119-4: an append takes words or a whole object; an object needs a field with room for a reference", () => {
  const field = { type: "object", properties: { kind: { type: "string" }, id: { type: "string" }, title: { type: "string" } } };
  const taking = (over: Part, object: unknown = field) => problems(writing({ attach: attach(over), input_schema: { type: "object", properties: { id: { type: "string" }, text: { type: "string" }, object, expected_version: { type: "integer" } } } }));
  assert.deepEqual(taking({ accepts: [{ kind: "object" }], material_field: "object" }), []);
  assert.deepEqual(taking({ accepts: [{ kind: "text" }] }), []);
  for (const accepts of [[], [{ kind: "file" }], [{ kind: "text" }, { kind: "object" }], [{ kind: "object", item_kinds: ["goal"] }], "object"]) {
    assert.deepEqual(taking({ accepts, material_field: "object" }), [`Action ${KEY} attach.accepts must name one material: [{ kind: "text" }] or [{ kind: "object" }]`], JSON.stringify(accepts));
  }
  const room = `Action ${KEY} attach accepting an object requires a material_field whose schema has kind, id and title`;
  assert.deepEqual(taking({ accepts: [{ kind: "object" }] }), [room], "text is no reference");
  assert.deepEqual(taking({ accepts: [{ kind: "object" }], material_field: "object" }, { type: "object", properties: { id: { type: "string" } } }), [room]);
  assert.deepEqual(taking({ accepts: [{ kind: "object" }], material_field: "object", positions: undefined, find: true }), [`Action ${KEY} attach.find puts words into a found object; an attach accepting an object must not declare it`]);
});

test("W1-04: the places an offer applies in are the places that exist, without repeats", () => {
  const wrong = `Action example.offers offer places are invalid: must be unique values from main, side, assistant`;
  const offers = (choice: Part, field: string) => ({ capability_id: "example.offers", operation: "query", action: {
    title: "Offers", description: "Offers", kind: "query", effect: "read", scope: "project", permissions: [], subject_kinds: ["example_item"], audiences: ["user"], input_schema: { type: "object" }, [field]: [choice] } });
  const subject = { offer_id: "a", title: "A", action: { capability_id: "example.act" } };
  const fragment = { ...subject, intent: "question", apply: "result", hint: "h" };
  const placed = (places: unknown) => inspectActionDeclarations([offers({ ...subject, places }, "subject_offer_choices")], []).filter(message => message.includes("places"));
  assert.deepEqual(placed(["side"]), []);
  assert.deepEqual(placed(["side", "assistant", "main"]), []);
  for (const bad of [[], ["side", "side"], ["desk"], "side"]) assert.deepEqual(placed(bad), [wrong], JSON.stringify(bad));
  const fragments = inspectActionDeclarations([offers({ ...fragment, places: ["drawer"] }, "fragment_offer_choices")], []).filter(message => message.includes("places"));
  assert.deepEqual(fragments, [wrong]);
});

const reader = defineSubjectContextAction("example.doc.read", "example_doc", "读文档", []);
const itemReader = defineSubjectContextAction("example.item.read", "example_item", "读事项", []);
const prepare = defineFragmentOffersAction("example.prepare", ["example_item"], "Prepare", [], [{ offer_id: "item", title: "记成待办", intent: "capture", apply: "record", hint: "h", action: { capability_id: "example.create" } }]);
const view = (over: Part = {}) => ({ view_id: "cell", slot: "side", title: "Cell", ...over });
const manifest = (actions: readonly object[], views: Part[] = []) => declarationManifest({
  actions, ui: { contributions: views.map(entry => `${DECLARATION_PLUGIN_ID}.${String(entry.view_id)}`), views },
});

test("W1-04: a Manifest's declarations that refer to each other are checked together: ids once, a prepare that exists, kinds it owns", () => {
  const clean = manifest([writing({ intake: intake({ prepare: { capability_id: "example.prepare" } }), attach: attach() }), prepare, reader, itemReader]);
  assert.equal(manifestProblems(clean), "");
  const twice = manifest([writing({ intake: intake() }), { ...writing({ intake: intake() }), capability_id: "example.create-more" }, writing({ attach: attach() }, { capability_id: "example.append" }),
    writing({ attach: attach() }, { capability_id: "example.append-more" }), reader, itemReader]);
  assert.equal(manifestProblems(twice), "Duplicate intake id: item；Duplicate attach id: into-doc");
  const missing = manifest([writing({ intake: intake({ prepare: { capability_id: "example.nothing" } }) }), reader, itemReader]);
  assert.equal(manifestProblems(missing), `Action ${KEY} intake.prepare example.nothing is not a fragment offers query declared by this plugin (defineFragmentOffersAction)`);
  const missingFile = manifest([writing({ intake: intake({ accepts: [{ kind: "text" }, { kind: "file", hint: "收下", prepare: { capability_id: "example.nothing" } }] }), undo: { capability_id: "example.undo", input: { id: "id" } } }), reader, itemReader]);
  assert.match(manifestProblems(missingFile), /intake\.accepts file prepare example\.nothing is not a fragment offers query declared by this plugin/u);
  const made = { type: "object", properties: { id: { type: "string" } }, required: ["id"] };
  const misnamed = manifest([writing({ intake: intake({ accepts: [{ kind: "text" }, { kind: "file", hint: "收下", hint_text: { key: "someone-else.file.hint" }, prepare: { capability_id: "example.prepare" } }] }), output_schema: made, undo: { capability_id: "example.undo", input: { id: "id" } } }),
    writing({ input_schema: made }, { capability_id: "example.undo" }), prepare, reader, itemReader]);
  assert.match(manifestProblems(misnamed), /intake\.accepts\.file\.hint_text/u, "a hint nobody can read is refused like the entry's other words");
  const notQuery = manifest([writing({ attach: attach({ prepare: { capability_id: "example.create" } }) }), reader, itemReader]);
  assert.equal(manifestProblems(notQuery), `Action ${KEY} attach.prepare example.create is not a fragment offers query declared by this plugin (defineFragmentOffersAction)`);
  const plainQuery = manifest([writing({ intake: intake({ prepare: { capability_id: "example.plain" } }) }), { ...prepare, capability_id: "example.plain", action: { ...(prepare.action as unknown as Part), input_type: undefined, output_type: undefined } }, reader, itemReader]);
  assert.match(manifestProblems(plainQuery), /example\.plain is not a fragment offers query/u, "a query that is not a fragment-offers query cannot prepare");
  const foreign = manifest([writing({ attach: attach({ item_kind: "other_doc" }) }), reader, itemReader]);
  assert.equal(manifestProblems(foreign), `Action ${KEY} attach.item_kind other_doc is not owned by this plugin (missing subject reader)`);
  const noReader = manifest([writing({ attach: attach() })]);
  assert.match(manifestProblems(noReader), /example_doc is not owned by this plugin/u);
  assert.equal(manifestProblems(manifest([writing({ intake: intake({ item_kind: "anything_new" }) }), itemReader])), "", "a created kind need not have a reader here; only appends are bound to the provider's own kinds");
});

test("W4-1: an offers query with no choices of its own is allowed only as some entry's prepare, so nothing it prepares goes unseen", () => {
  const bare = { ...prepare, action: { ...(prepare.action as unknown as Part), fragment_offer_choices: [] } };
  assert.equal(manifestProblems(manifest([writing({ intake: intake({ prepare: { capability_id: "example.prepare" } }) }), bare, itemReader])), "");
  assert.equal(manifestProblems(manifest([writing({ intake: intake() }), bare, itemReader])), "Action example.prepare has no fragment offer choices and is not referenced as prepare by any intake or attach");
  const fileOnly = writing({ intake: intake({ accepts: [{ kind: "text" }, { kind: "file", hint: "收下", prepare: { capability_id: "example.prepare" } }] }), undo: { capability_id: "example.undo", input: { id: "id" } } });
  assert.doesNotMatch(manifestProblems(manifest([fileOnly, bare, itemReader])), /not referenced as prepare/u, "a query named only by a file material is used");
  assert.deepEqual(inspectActionDeclarations([bare], []).filter(message => message.includes("fragment offer choices")), [], "by itself, an empty list is a query that only prepares");
  const broken = { ...prepare, action: { ...(prepare.action as unknown as Part), fragment_offer_choices: undefined, input_type: "molis.fragment-offers.input.v1" } };
  assert.ok(inspectActionDeclarations([broken], []).some(message => message.includes("fragment offer choices")), "no list at all is still refused");
});

test("W1-04: a right-panel cell lists the kinds it shows, each with a reader in the same Manifest; no other slot may", () => {
  const actions = [reader, itemReader];
  assert.equal(manifestProblems(manifest(actions, [view({ objects: ["example_doc", "example_item"] })])), "");
  assert.equal(manifestProblems(manifest(actions, [view({ objects: ["example_doc", "ghost"] })])), "View cell object kind ghost has no subject reader");
  assert.equal(manifestProblems(manifest(actions, [view({ slot: "stage", objects: ["example_doc"] })])), "View cell objects may only be declared on side views");
  const wrong = "View cell objects is invalid: expected 1 to 8 unique object kinds";
  for (const objects of [[], ["example_doc", "example_doc"], [""], Array.from({ length: 9 }, (_, index) => `kind_${index}`)]) {
    assert.equal(manifestProblems(manifest(actions, [view({ objects })])), wrong, JSON.stringify(objects));
  }
  assert.equal(manifestProblems(manifest(actions, [view()])), "", "a view that lists nothing is as before");
});

test("W1-04: entries that are not shaped like actions or views are reported by the shape rules, never thrown at by the cross-declaration checks", () => {
  const withPrepare = writing({ intake: intake({ prepare: { capability_id: "example.prepare" } }), attach: attach() });
  const refused = (input: unknown) => {
    try { parsePluginManifest(input); return null; } catch (error) {
      if ((error instanceof ActionError && ["plugin.manifest_invalid","plugin.entrypoint_missing","plugin.permission_invalid","plugin.declaration_invalid"].includes(error.code) && error.kind === "invalid")) return error.code;
      throw error;
    }
  };
  // A null or a number among the actions, ahead of and after the ones the declarations point at.
  for (const stray of [null, 5, "action", [], {}]) {
    const actions = [stray, withPrepare, prepare, reader, stray, itemReader] as Part[];
    assert.equal(refused(manifest(actions)), "plugin.declaration_invalid", JSON.stringify(stray));
  }
  // A reader that lists its kinds in the wrong shape owns no kind, so the append to its object is told so.
  for (const kinds of ["example_doc", null, 7, { 0: "example_doc" }, [7]]) {
    const odd = { ...reader, action: { ...(reader.action as unknown as Part), subject_kinds: kinds } };
    assert.match(manifestProblems(manifest([writing({ attach: attach() }), odd as Part, itemReader])), /example_doc is not owned by this plugin/u, JSON.stringify(kinds));
  }
  // A view that is not an object says what it lacks, as before, and does not stop the other views being read.
  const notAView: unknown = 5;
  assert.match(manifestProblems(manifest([reader, itemReader], [notAView as Part, view({ objects: ["ghost"] })])), /View cell object kind ghost has no subject reader/u);
});

test("W1-04: the new checks come after every older one, so what an author read before does not move", () => {
  const message = manifestProblems(manifest([writing({ intake: intake({ title: "" }) }), reader], [view({ slot: "floating", objects: ["ghost"] })]));
  const order = ["View cell has invalid slot", "Action example.create intake declaration is invalid", "View cell objects may only be declared on side views"].map(part => message.indexOf(part));
  assert.ok(order.every(at => at >= 0), message);
  assert.ok(order[1]! < order[0]!, "the action's own problem comes before the view's, as the older checks always did");
  assert.ok(order[0]! < order[2]!, "and the cross-declaration check closes the list");
});

test("RISK-04 opens_items is a boolean on one side view only", () => {
  assert.equal(manifestProblems(manifest([reader, itemReader], [view({ opens_items: true })])), "");
  assert.equal(manifestProblems(manifest([reader, itemReader], [view({ slot: "stage", opens_items: true })])), "View cell opens_items is only allowed on side views");
  assert.equal(manifestProblems(manifest([reader, itemReader], [view({ opens_items: "yes" })])), "View cell opens_items must be a boolean");
  assert.equal(manifestProblems(manifest([reader, itemReader], [view({ opens_items: true }), view({ view_id: "other", opens_items: true })])), "At most one view per plugin may set opens_items");
});
