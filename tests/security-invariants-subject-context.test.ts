// GAS-01～03: a plugin declares, in `ui.subject_context`, the read that gives its text about another owner's object. The Manifest check keeps it
// to one of the Manifest's own read-only user queries in one version. Decision 77 retired the object work terminal (`work_terminals`, the
// platform prompt assembly and `goals.work_prompt`): a Manifest that still writes the field is refused under decision 92.
import assert from "node:assert/strict";
import test from "node:test";
import { parsePluginManifest, subjectContextAction, subjectContextInput, subjectContextText } from "@molis-ai/molis-work-plugin-sdk";
import { feedManifest, feedQueryActions } from "@molis-ai/molis-work-plugin-feed";
import { goalsManifest } from "@molis-ai/molis-work-plugin-goals";
import { declarationManifest, manifestProblems } from "./fixtures/declaration-manifest.js";

type Part = Record<string, unknown>;

const readAction = (over: Part = {}, id = "notes.goal-text") => ({ capability_id: id, operation: "query", action: {
  title: "读取", description: "读取对象的关联原文", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [],
  input_schema: { type: "object" }, output_schema: { type: "object" }, ...over } });
const declaring = (subject_context: unknown, actions: unknown[] = [readAction()]) => declarationManifest({ actions, ui: { contributions: [], subject_context } });
const NO_READ = "ui.subject_context goal points to notes.goal-text, but this Manifest has no such read-only, user-facing (audience user) query action";

const RULES: ReadonlyArray<{ rule: string; manifest: Record<string, unknown>; expected: string }> = [
  { rule: "a Goal's text from a read of its own for the person", manifest: declaring([{ subject_kind: "goal", action: "notes.goal-text" }]), expected: "" },
  { rule: "any plugin's object kind in lowercase identifier shape (PEQ-17)", manifest: declaring([{ subject_kind: "sample_note", action: "notes.goal-text" }]), expected: "" },
  { rule: "not a list", manifest: declaring({ subject_kind: "goal", action: "notes.goal-text" }), expected: "ui.subject_context must be a non-empty array" },
  { rule: "an empty list", manifest: declaring([]), expected: "ui.subject_context must be a non-empty array" },
  { rule: "an entry with another field", manifest: declaring([{ subject_kind: "goal", action: "notes.goal-text", input: ["goal_id"] }]),
    expected: "Each entry of ui.subject_context only takes subject_kind and action" },
  { rule: "an invalid kind identifier", manifest: declaring([{ subject_kind: "Bad Kind!", action: "notes.goal-text" }]),
    expected: "subject_kind in ui.subject_context must be a valid lowercase identifier (such as goal), not Bad Kind!" },
  { rule: "the same kind twice", manifest: declaring([{ subject_kind: "goal", action: "notes.goal-text" }, { subject_kind: "goal", action: "notes.goal-text" }]),
    expected: "ui.subject_context declares goal twice" },
  { rule: "another plugin's action", manifest: declaring([{ subject_kind: "goal", action: "feed.goals.context" }]),
    expected: "ui.subject_context goal points to feed.goals.context, but this Manifest has no such read-only, user-facing (audience user) query action" },
  { rule: "a command", manifest: declaring([{ subject_kind: "goal", action: "notes.goal-text" }], [{ ...readAction(), operation: "command", action: { ...readAction().action, kind: "operation", effect: "local_write" } }]), expected: NO_READ },
  { rule: "a query that writes", manifest: declaring([{ subject_kind: "goal", action: "notes.goal-text" }], [readAction({ effect: "local_write" })]), expected: NO_READ },
  { rule: "a read that is not for the person", manifest: declaring([{ subject_kind: "goal", action: "notes.goal-text" }], [readAction({ audiences: ["agent", "workflow"] })]), expected: NO_READ },
  { rule: "a read declared twice", manifest: declaring([{ subject_kind: "goal", action: "notes.goal-text" }], [readAction(), readAction({}, "notes.goal-text")]), expected: `Duplicate action: notes.goal-text；${NO_READ}` },
];

for (const { rule, manifest, expected } of RULES) {
  test(`GAS-02 subject context declaration: ${rule}`, () => {
    assert.equal(manifestProblems(manifest), expected);
  });
}

test("G9 a retired work_terminals declaration is refused by name", () => {
  const work_terminals = [{ subject_kind: "sample_note", prompt_action: "notes.work_prompt" }];
  assert.throws(() => parsePluginManifest(declarationManifest({ work_terminals })), {
    code: "plugin.manifest_invalid", details: { reason: "unknown_field", field: "work_terminals" },
  });
});

test("GAS-02 Feed gives a Goal's text through its own read for the person alone, and Goals keeps no work terminal or prompt read", () => {
  assert.equal(manifestProblems(feedManifest), "");
  assert.equal(manifestProblems(goalsManifest), "");
  const action = subjectContextAction(feedManifest, "goal");
  assert.equal(action?.capability_id, feedQueryActions.linkedContext.capability_id);
  assert.deepEqual(action?.action.audiences, ["user"], "no Agent, workflow, MCP client or other plugin reads it");
  assert.deepEqual(subjectContextInput("goal", "G-1"), { goal_id: "G-1" });
  assert.deepEqual(subjectContextInput("sample_note", "N-1"), { sample_note_id: "N-1" });
  assert.equal(subjectContextAction(parsePluginManifest(declarationManifest()), "goal"), undefined, "a plugin that declares none is not read");
  assert.equal(Object.hasOwn(goalsManifest, "work_terminals"), false);
  assert.equal(goalsManifest.actions?.some(entry => entry.capability_id === "goals.work_prompt"), false);
});

test("SLIM-20 GAS-01 the page receives the whole nonblank answer including Unicode past 12000 units", () => {
  assert.equal(subjectContextText({ source_context: "  原文  " }), "原文");
  for (const answer of [null, undefined, "原文", {}, { source_context: 3 }, { source_context: "   " }]) assert.equal(subjectContextText(answer), null);
  const long = "字".repeat(11_999) + "😀😀" + "完整末尾";
  assert.equal(subjectContextText({ source_context: long }), long);
});
