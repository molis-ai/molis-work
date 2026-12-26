import assert from "node:assert/strict";
import test from "node:test";
import { definePresentationOverviewAction, definePresentationValuesAction, defineSearchEntriesAction } from "@molis-ai/molis-work-plugin-sdk";
import { validatePresentationDeclaration } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { DECLARATION_PLUGIN_ID, DECLARATION_UI } from "./fixtures/declaration-manifest.js";

// SSC-06 (words): a word's key has to be under this plugin's own prefix, and the prefix comes from the Manifest's
// `ui.locales.text_prefix` (its `plugin_uuid` when it declares none). A declaration that writes `label`/`note` while the Manifest carries no plugin_id cannot be checked, so it is
// refused with a problem naming where the word is (2026-11-09 audit: it used to pass silently).
const search = defineSearchEntriesAction("notes.search.entries", [{ kind: "note", title: "笔记", surface: DECLARATION_PLUGIN_ID }], "笔记", []);
const values = definePresentationValuesAction("notes.presentation.values", ["note"], "笔记的显示字段", []);
const overview = definePresentationOverviewAction("notes.presentation.overview", "笔记概况", []);
// The start is a blank note with a starting point on its intake (contract-design §2.4).
const create = { capability_id: "notes.create", operation: "command", action: { title: "新建笔记", description: "新建一篇空白笔记", kind: "operation", scope: "project",
  effect: "local_write", permissions: [], subject_kinds: [], audiences: ["user"], input_schema: { type: "object" },
  intake: { intake_id: "notes.create", item_kind: "note", title: "笔记", verb: "新建", describe: "新建一篇空白笔记", accepts: [], examples: [], start: { title: "写一条笔记", hint: "先写下来。" } } } };
const actions = [search, values, overview, create];
const presentation = {
  objects: [{ kind: "note", fields: [{ key: "title", role: "title", label: { key: "declaration-rules.note.title" } }], forms: {} }],
  overview: { capability_id: "notes.presentation.overview", note: { key: "declaration-rules.overview.note" }, start: [{ capability_id: "notes.create" }] },
};

test("SSC-06 (words): with its plugin_uuid the declaration is clean, and without one the words are refused rather than skipped", () => {
  assert.deepEqual(validatePresentationDeclaration({ plugin_uuid: DECLARATION_PLUGIN_ID, ui: DECLARATION_UI, actions, presentation }), []);
  assert.deepEqual(validatePresentationDeclaration({ actions, presentation }), [
    "presentation.objects[0].fields[0].label: plugin_uuid is missing, so the text prefix cannot be checked",
    "presentation.overview.note: plugin_uuid is missing, so the text prefix cannot be checked",
  ]);
});

test("SSC-06 (words): a Manifest without plugin_uuid but without any word still passes, so the new problem lands only on words", () => {
  assert.deepEqual(validatePresentationDeclaration({ actions: [], presentation: { objects: [] } }), []);
});
