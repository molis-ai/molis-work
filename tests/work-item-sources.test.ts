import assert from "node:assert/strict";
import test from "node:test";
import { isItemPartAction } from "@molis-ai/molis-work-contracts/platform/actions";
import { defineItemCompleteAction, defineItemCreateAction, defineItemNextAction, defineItemRelatedAction, definePresentationValuesAction } from "@molis-ai/molis-work-plugin-sdk";
import { isItemPart, validatePresentationDeclaration } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { goalsManifest } from "@molis-ai/molis-work-plugin-goals";

/*
 * An item source (specs/work-mainline/contract-design.md §4, MLC-09 declaration part): any plugin makes a kind of its own a work item
 * source by writing `item` on that kind in its presentation declaration, naming its own actions made with `platform/work-items`. The SDK
 * refuses a declaration that names another Manifest's action, a hand-made shape, or another kind; the mainline service runs the same
 * check on the directory (`isItemPartAction`), so no source is called differently from another.
 */

const PLUGIN_ID = "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9";
const values = definePresentationValuesAction("notes.presentation.values", ["note"], "笔记显示字段", ["notes:read"]);
const create = defineItemCreateAction("notes.items.create", { kind: "note", title: "建成笔记", description: "新建一条笔记。", permissions: ["notes:write"] });
const related = defineItemRelatedAction("notes.items.related", { kind: "note", title: "笔记的相关", description: "读取和笔记相关的对象。", permissions: ["notes:read"] });
const next = defineItemNextAction("notes.items.next", { kind: "note", title: "笔记的下一步", description: "读取笔记的下一步。", permissions: ["notes:read"] });
const memoCreate = defineItemCreateAction("notes.memos.create", { kind: "memo", title: "建成便签", description: "新建一条便签。", permissions: ["notes:write"] });
const declaration = (item: unknown, actions: unknown[] = [values, create, related, next, memoCreate]) => ({ plugin_id: PLUGIN_ID, actions,
  presentation: { objects: [{ kind: "note", fields: [{ key: "title", role: "title" }], forms: {}, item }] } });

test("MLC-09 a plugin's own item parts pass; any one of them may be left out", () => {
  assert.deepEqual(validatePresentationDeclaration(declaration({ create: "notes.items.create", related: "notes.items.related", next: "notes.items.next" })), []);
  assert.deepEqual(validatePresentationDeclaration(declaration({})), [], "a kind that can only be set as an item, from an object that exists");
  assert.deepEqual(validatePresentationDeclaration(declaration({ next: "notes.items.next" })), []);
});

test("MLC-09 a declaration naming another's action, a hand-made shape, another kind or an unknown part is refused", () => {
  const loose = { ...create, action: { ...create.action, input_schema: { type: "object" } } };
  const asQuery = { ...related, operation: "command" };
  const problems = (item: unknown, actions?: unknown[]) => validatePresentationDeclaration(declaration(item, actions));
  assert.deepEqual(problems({ create: "goals.items.create" }), ["presentation.objects[0].item.create must be an action this plugin declares"]);
  assert.deepEqual(problems({ create: "notes.items.create@1" }), ["presentation.objects[0].item.create must be a valid capability_id"]);
  assert.deepEqual(problems({ create: "notes.items.create" }, [values, loose]), ["presentation.objects[0].item.create must be defined with the platform/work-items definers (create) and have note as its object kind"]);
  assert.deepEqual(problems({ related: "notes.items.related" }, [values, asQuery]), ["presentation.objects[0].item.related must be defined with the platform/work-items definers (related) and have note as its object kind"]);
  assert.deepEqual(problems({ create: "notes.memos.create" }), ["presentation.objects[0].item.create must be defined with the platform/work-items definers (create) and have note as its object kind"], "a memo's create is not a note's");
  assert.deepEqual(problems({ next: "notes.items.related" }), ["presentation.objects[0].item.next must be defined with the platform/work-items definers (next) and have note as its object kind"], "a part used as another");
  assert.equal(problems({ start: "notes.items.next" }).length, 1, "only the parts there are");
  assert.equal(problems("notes.items.create").length, 1);
});

test("MLC-09 the service's check is the SDK's: the same parts pass and fail", () => {
  for (const [action, part, kind] of [[create, "create", "note"], [create, "create", "memo"], [next, "related", "note"], [related, "related", "note"]] as const) {
    assert.equal(isItemPart(action, part, kind), isItemPartAction(action, part, kind));
  }
  assert.equal(isItemPartAction(create, "create", "note"), true);
  assert.equal(isItemPartAction(create, "create", "memo"), false);
  assert.equal(isItemPartAction(next, "related", "note"), false);
  assert.equal(isItemPartAction({ ...next, action: { ...next.action, output_schema: { type: "object" } } }, "next", "note"), false);
  // Read for meaning, not bytes: the same schema with its keys in another order and a description added is still the part.
  const reworded = { required: ["name", "request_id"], properties: { request_id: { minLength: 1, type: "string" }, name: { type: "string", minLength: 1, description: "名称" } }, type: "object" };
  assert.equal(isItemPartAction({ ...create, action: { ...create.action, input_schema: reworded } }, "create", "note"), true);
});

test("MLC-09 Goals is one source among others: its Manifest declares create and next for goal through the same rule", () => {
  assert.deepEqual(validatePresentationDeclaration(goalsManifest), []);
  const goal = goalsManifest.presentation!.objects.find(object => object.kind === "goal")!;
  assert.deepEqual(goal.item, { create: "goals.items.create", next: "goals.items.next" });
});

test("122-2 a source may take a day and offer done: the declaration and the action have to say the same", () => {
  const permissions = ["notes:write"], named = { kind: "note", title: "建成笔记", description: "新建一条笔记。", permissions };
  const dated = defineItemCreateAction("notes.items.create", { ...named, date: "required" }), done = defineItemCompleteAction("notes.items.complete", { kind: "note", title: "标完成", description: "把笔记标为完成。", permissions });
  const problems = (item: unknown, actions: unknown[]) => validatePresentationDeclaration(declaration(item, actions));
  assert.deepEqual(problems({ create: "notes.items.create", date: "required", complete: "notes.items.complete" }, [values, dated, done]), []);
  assert.equal(problems({ create: "notes.items.create", date: "required" }, [values, create]).length, 1, "it says a day is needed and its action takes none");
  assert.equal(problems({ create: "notes.items.create" }, [values, dated]).length, 1, "its action needs a day the declaration does not tell the person of");
  assert.equal(problems({ complete: "notes.items.next" }, [values, next]).length, 1);
  assert.equal(isItemPartAction(done, "complete", "note"), true);
  assert.equal(isItemPartAction(dated, "create", "note", "required"), true);
});
