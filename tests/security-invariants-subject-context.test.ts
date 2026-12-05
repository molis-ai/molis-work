// GAS-01～03: a plugin declares, in `ui.subject_context`, the read that gives its text about another owner's object. The Manifest check keeps it
// to one of the Manifest's own read-only user queries in one version. Decision 77 retired the object work terminal (`work_terminals`, the
// platform prompt assembly and `goals.work_prompt`): a Manifest that still writes the field is read as if it were absent and gains nothing.
import assert from "node:assert/strict";
import test from "node:test";
import { UI_SUBJECT_CONTEXT_LIMIT } from "@molis-ai/molis-work-contracts/platform/plugin";
import { parsePluginManifest, subjectContextAction, subjectContextInput, subjectContextText } from "@molis-ai/molis-work-plugin-sdk";
import { feedManifest, feedQueryActions } from "@molis-ai/molis-work-plugin-feed";
import { goalsManifest } from "@molis-ai/molis-work-plugin-goals";
import { declarationManifest, manifestProblems } from "./fixtures/declaration-manifest.js";

type Part = Record<string, unknown>;

const readAction = (over: Part = {}, id = "notes.goal-text", version = 1) => ({ capability_id: id, version, operation: "query", action: {
  title: "读取", description: "读取对象的关联原文", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [],
  input_schema: { type: "object" }, output_schema: { type: "object" }, ...over } });
const declaring = (subject_context: unknown, actions: unknown[] = [readAction()]) => declarationManifest({ actions, ui: { contributions: [], subject_context } });
const NO_READ = "ui.subject_context 的 goal 指向 notes.goal-text，本 Manifest 没有这个只读、面向用户（audience user）、只有一个版本的查询动作";

const RULES: ReadonlyArray<{ rule: string; manifest: Record<string, unknown>; expected: string }> = [
  { rule: "a Goal's text from a read of its own for the person", manifest: declaring([{ subject_kind: "goal", action: "notes.goal-text" }]), expected: "" },
  { rule: "any plugin's object kind in lowercase identifier shape (PEQ-17)", manifest: declaring([{ subject_kind: "sample_note", action: "notes.goal-text" }]), expected: "" },
  { rule: "not a list", manifest: declaring({ subject_kind: "goal", action: "notes.goal-text" }), expected: "ui.subject_context 必须是非空数组" },
  { rule: "an empty list", manifest: declaring([]), expected: "ui.subject_context 必须是非空数组" },
  { rule: "an entry with another field", manifest: declaring([{ subject_kind: "goal", action: "notes.goal-text", input: ["goal_id"] }]),
    expected: "ui.subject_context 的每一项只写 subject_kind 与 action" },
  { rule: "an invalid kind identifier", manifest: declaring([{ subject_kind: "Bad Kind!", action: "notes.goal-text" }]),
    expected: "ui.subject_context 的 subject_kind 必须是合法的小写标识（如 goal），不能是 Bad Kind!" },
  { rule: "the same kind twice", manifest: declaring([{ subject_kind: "goal", action: "notes.goal-text" }, { subject_kind: "goal", action: "notes.goal-text" }]),
    expected: "ui.subject_context 重复声明了 goal" },
  { rule: "another plugin's action", manifest: declaring([{ subject_kind: "goal", action: "feed.goals.context" }]),
    expected: "ui.subject_context 的 goal 指向 feed.goals.context，本 Manifest 没有这个只读、面向用户（audience user）、只有一个版本的查询动作" },
  { rule: "a command", manifest: declaring([{ subject_kind: "goal", action: "notes.goal-text" }], [{ ...readAction(), operation: "command", action: { ...readAction().action, kind: "operation" } }]), expected: NO_READ },
  { rule: "a query that writes", manifest: declaring([{ subject_kind: "goal", action: "notes.goal-text" }], [readAction({ effect: "local_write" })]), expected: NO_READ },
  { rule: "a read that is not for the person", manifest: declaring([{ subject_kind: "goal", action: "notes.goal-text" }], [readAction({ audiences: ["agent", "workflow"] })]), expected: NO_READ },
  { rule: "a read declared in two versions", manifest: declaring([{ subject_kind: "goal", action: "notes.goal-text" }], [readAction(), readAction({}, "notes.goal-text", 2)]), expected: NO_READ },
];

for (const { rule, manifest, expected } of RULES) {
  test(`GAS-02 subject context declaration: ${rule}`, () => {
    assert.equal(manifestProblems(manifest), expected);
  });
}

// Every shape the retired declaration took, the one it accepted and the nine it refused: none is read any more.
const OLD_WORK_TERMINALS: ReadonlyArray<{ rule: string; work_terminals: unknown; actions?: unknown[] }> = [
  { rule: "a plugin's own object kind with its prompt read", work_terminals: [{ subject_kind: "sample_note", prompt_action: "notes.work_prompt" }] },
  { rule: "not a list", work_terminals: { subject_kind: "sample_note", prompt_action: "notes.work_prompt" } },
  { rule: "an empty list", work_terminals: [] },
  { rule: "an entry with another field", work_terminals: [{ subject_kind: "sample_note", prompt_action: "notes.work_prompt", extra: true }] },
  { rule: "an invalid kind identifier", work_terminals: [{ subject_kind: "Bad!", prompt_action: "notes.work_prompt" }] },
  { rule: "duplicate kind", work_terminals: [{ subject_kind: "sample_note", prompt_action: "notes.work_prompt" }, { subject_kind: "sample_note", prompt_action: "notes.work_prompt" }] },
  { rule: "mismatched subject_kinds", work_terminals: [{ subject_kind: "sample_note", prompt_action: "notes.work_prompt" }], actions: [readAction({ subject_kinds: ["other_kind"] }, "notes.work_prompt")] },
  { rule: "broader audience than user alone", work_terminals: [{ subject_kind: "sample_note", prompt_action: "notes.work_prompt" }], actions: [readAction({ subject_kinds: ["sample_note"], audiences: ["user", "agent"] }, "notes.work_prompt")] },
  { rule: "home-scoped prompt query", work_terminals: [{ subject_kind: "sample_note", prompt_action: "notes.work_prompt" }], actions: [readAction({ subject_kinds: ["sample_note"], scope: "home" }, "notes.work_prompt")] },
  { rule: "a prompt read that is missing", work_terminals: [{ subject_kind: "sample_note", prompt_action: "notes.work_prompt" }], actions: [] },
];

for (const { rule, work_terminals, actions = [readAction({ subject_kinds: ["sample_note"] }, "notes.work_prompt")] } of OLD_WORK_TERMINALS) {
  test(`decision 77 a Manifest that still writes work_terminals gains nothing from it: ${rule}`, () => {
    const without = declarationManifest({ actions });
    assert.equal(manifestProblems({ ...without, work_terminals }), manifestProblems(without), "the field neither opens nor closes anything");
    assert.deepEqual(parsePluginManifest({ ...without, work_terminals }).actions, without.actions, "no action is added for it");
  });
}

test("GAS-02 Feed gives a Goal's text through its own read for the person alone, and Goals keeps no work terminal or prompt read", () => {
  assert.equal(manifestProblems(feedManifest), "");
  assert.equal(manifestProblems(goalsManifest), "");
  const action = subjectContextAction(feedManifest, "goal");
  assert.equal(action?.capability_id, feedQueryActions.linkedContext.capability_id);
  assert.deepEqual(action?.action.audiences, ["user"], "no Agent, workflow, MCP client or other plugin reads it");
  assert.deepEqual(subjectContextInput("goal", "G-1"), { goal_id: "G-1" });
  assert.deepEqual(subjectContextInput("sample_note", "N-1"), { sample_note_id: "N-1" });
  assert.equal(subjectContextAction(declarationManifest(), "goal"), undefined, "a plugin that declares none is not read");
  assert.equal(Object.hasOwn(goalsManifest, "work_terminals"), false);
  assert.equal(goalsManifest.actions?.some(entry => entry.capability_id === "goals.work_prompt"), false);
});

test("GAS-01 the page receives a plugin's text trimmed and cut to the limit, and nothing for any other answer", () => {
  assert.equal(subjectContextText({ source_context: "  原文  " }), "原文");
  for (const answer of [null, undefined, "原文", {}, { source_context: 3 }, { source_context: "   " }]) assert.equal(subjectContextText(answer), null);
  const long = "字".repeat(UI_SUBJECT_CONTEXT_LIMIT - 1) + "😀😀";
  const cut = subjectContextText({ source_context: long })!;
  assert.ok(cut.length <= UI_SUBJECT_CONTEXT_LIMIT && cut.endsWith("…"), "cut to the limit and marked");
  assert.doesNotMatch(cut, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u, "no half of a character is left");
});
