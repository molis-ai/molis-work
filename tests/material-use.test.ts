// 120-3: what became of a material a round was given, judged once for the Assistant and Coding from the round's own record.
import assert from "node:assert/strict";
import test from "node:test";
import { materialUse, mayHaveRead, mayHaveReadLater, type RecordedStep } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { citedPositions } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { assistantCitedMaterials } from "@molis-ai/molis-work-app-workbench";
import { buildRoundMaterialsHtml, roundMaterialTally, type CodingRoundMaterialsRunInput } from "../plugins/native/coding/dist/page/recovery-parts.js";
import { withPageText } from "./fixtures/page-text.js";

test("a citation outranks having opened it, and only the record says it was never opened or that only its beginning was given", () => {
  const of = (delivery: "full" | "clipped" | "on-demand" | undefined, cited: boolean, opened: boolean, unsure = false) => materialUse({ ...(delivery ? { delivery } : {}), cited, opened, unsure });
  assert.deepEqual((["full", "clipped", "on-demand"] as const).map(delivery => [of(delivery, false, false), of(delivery, false, true), of(delivery, true, true)]),
    [["given", "opened", "cited"], ["clipped", "opened", "cited"], ["unopened", "opened", "cited"]]);
  assert.equal(of(undefined, false, false), undefined, "one the record does not follow is not said to be unused");
  assert.deepEqual((["full", "clipped", "on-demand"] as const).map(delivery => of(delivery, false, false, true)), ["given", undefined, undefined], "a step that may have read it leaves nothing to say of what it was not");
});

test("a step that does not name the material may have read it: its owner's, the platform's readers', and for a file of the workspace any that works on files", () => {
  const file = { subject: { kind: "workspace_file", id: "w:docs/plan.md" } }, todo = { subject: { kind: "todo", id: "t1" } }, added = { file: true };
  const seen = (step: Omit<RecordedStep, "state">) => [file, todo, added, {}].map(one => mayHaveRead(one, [{ state: "completed", ...step }]));
  assert.deepEqual([seen({ activity_kind: "file-read" }), seen({ activity_kind: "command" })], [[true, false, false, false], [true, false, false, false]]);
  assert.deepEqual(seen({ activity_kind: "capability-read", subject: { kind: "todo", id: "t1" } }), [false, true, false, false]);
  assert.deepEqual(seen({ provider_id: "system.materials" }), [true, true, true, false]);
  assert.deepEqual([seen({ activity_kind: "subagent" }), seen({ activity_kind: "delegate" })], [[true, true, true, false], [true, true, true, false]], "what a helper read is in its own record");
  assert.equal(mayHaveRead(file, [{ state: "failed", activity_kind: "file-read" }, { state: "completed", activity_kind: "file-read", read_material_id: "other" }]), false, "neither one that failed nor one that says what it read");
});

test("a later round may have read it: given the same again, by a step that may have, or by reading a text of the conversation it does not name", () => {
  const file = { subject: { kind: "workspace_file", id: "w:docs/plan.md" } }, reader = (more: object = {}) => ({ state: "completed", name: "read-round-text", ...more });
  const later = (material: Parameters<typeof mayHaveReadLater>[0], ...rounds: (readonly RecordedStep[] | "again")[]) => mayHaveReadLater(material, rounds.map(round => ({ again: round === "again", steps: round === "again" ? [] : round })));
  assert.deepEqual([later(file), later(file, [], []), later(file, [], "again"), later(file, [{ state: "completed", activity_kind: "file-read" }], [])], [false, false, true, true]);
  assert.deepEqual([later({}, [reader()]), later({ file: true }, [reader()]), later(file, [reader()])], [true, true, false], "an object is not read that way");
  assert.deepEqual([later({}, [reader({ read_material_id: "its-own" })]), later({}, [reader({ state: "failed" })])], [false, false], "a named one is of its own round");
});

for (const [name, read] of [["the shared renderer", citedPositions], ["the Assistant's own", assistantCitedMaterials]] as const) test(`what counts as cited is what ${name} draws as a marker: an address the Host issued, on a line the source has, outside code`, () => {
  const sources = [{ anchor: "#ref-ab-1", lines: 3 }, null, { anchor: "#ref-ab-3", lines: 1 }];
  const cited = (...replies: string[]) => [...read(replies, sources)];
  assert.deepEqual(cited("按[票价](#ref-ab-3-L1)写。", "又见[这里](#ref-ab-1-L2)。"), [2, 0]);
  assert.deepEqual(cited("[超出](#ref-ab-3-L9)", "`[代码](#ref-ab-1-L1)`", "只提到 #ref-ab-1-L1", "[别的](#ref-zz-1-L1)"), []);
  assert.deepEqual(cited("- 清单里**加粗的[票价](#ref-ab-3-L1)**", "```\n[代码块](#ref-ab-1-L1)\n```"), [2]);
  assert.deepEqual([...read(["[x](#ref-ab-1-L1)"], [])], []);
});

test("Coding's materials card: a finished round says cited or never opened; a round going on still says it is read when needed", () => {
  const run = (phase: string, extra: Partial<CodingRoundMaterialsRunInput> = {}): CodingRoundMaterialsRunInput => ({ phase, activity: [], turns: [],
    frozen: { text_materials: [{ material_id: "a", title: "往年方案", delivery: "on-demand", cite: { anchor: "#ref-ab-1", lines: 3 } }] }, ...extra });
  const card = (input: CodingRoundMaterialsRunInput) => withPageText("zh", ["coding"], () => buildRoundMaterialsHtml(input));
  assert.match(card(run("completed")), /没打开过/u);
  assert.match(card(run("running")), /要时再读/u); assert.doesNotMatch(card(run("running")), /没打开过/u);
  assert.match(card(run("completed", { activity: [{ name: "read", state: "completed", read_material_id: "a" }] })), /已接着读/u);
  const plan = { frozen: { text_materials: [{ material_id: "a", title: "计划", delivery: "on-demand" as const, material_ref: { subject: { kind: "workspace_file", id: "w:docs/plan.md" } } }] } };
  assert.match(card(run("completed", plan)), /没打开过/u);
  assert.doesNotMatch(card(run("completed", { ...plan, activity: [{ name: "read-file", state: "completed", activity_kind: "file-read" }] })), /没打开过|没读原文/u, "the AI read files of the folder: it may have been this one");
  assert.match(card(run("completed", { activity: [{ name: "read", state: "failed", read_material_id: "a" }] })), /没打开过/u, "a read that failed opened nothing");
  const after = (...later: CodingRoundMaterialsRunInput[]) => withPageText("zh", ["coding"], () => buildRoundMaterialsHtml(run("completed", plan), later));
  assert.match(after(run("completed", { frozen: {}, activity: [{ name: "search", state: "completed", activity_kind: "web-search" }] })), /没打开过/u, "a later round that read nothing of the folder changes nothing");
  assert.doesNotMatch(after(run("completed", { frozen: {}, activity: [{ name: "read", state: "completed", activity_kind: "file-read" }] })), /没打开过|没读原文/u, "a later round may have read it");
  const listed = { frozen: { text_materials: [{ material_id: "list", overflow_materials: [{ material_id: "b", title: "计划", delivery: "on-demand" as const, material_ref: { subject: { kind: "workspace_file", id: "w:docs/plan.md" }, pin: { mode: "current" as const, read_revision: "r1" } } }] }] } };
  assert.doesNotMatch(after(run("completed", listed)), /没打开过/u, "given again, also past the inline ones: the later round says what became of it");
  assert.match(card(run("completed", { turns: [{ kind: "assistant", text: "照[去年](#ref-ab-1-L2)的办。" }] })), /回答引用了/u);
  assert.doesNotMatch(card(run("completed", { turns: [{ kind: "user", text: "照[去年](#ref-ab-1-L2)的办。" }] })), /回答引用了/u, "the person's own words cite nothing for the AI");
});

test("Coding's roundMaterialTally and materials card drop the clipped mark when cited, read in the round, or read in a later round", () => {
  const clippedRun = (extra: Partial<CodingRoundMaterialsRunInput> = {}): CodingRoundMaterialsRunInput => ({ phase: "completed", activity: [], turns: [],
    frozen: { text_materials: [{ material_id: "c1", title: "设计稿", delivery: "clipped", cite: { anchor: "#ref-cl-1", lines: 5 },
      material_ref: { subject: { kind: "workspace_file", id: "w:docs/spec.md" } } }] }, ...extra });
  const card = (input: CodingRoundMaterialsRunInput, later: readonly CodingRoundMaterialsRunInput[] = []) => withPageText("zh", ["coding"], () => buildRoundMaterialsHtml(input, later));
  // Unread clipped material stays clipped in both tally and card.
  assert.deepEqual(roundMaterialTally(clippedRun()), { count: 1, clipped: 1 });
  assert.match(card(clippedRun()), /前 12,000 字/u);
  // Cited in reply -> not clipped.
  const cited = clippedRun({ turns: [{ kind: "assistant", text: "见[这里](#ref-cl-1-L2)。" }] });
  assert.deepEqual(roundMaterialTally(cited), { count: 1, clipped: 0 });
  assert.match(card(cited), /回答引用了/u);
  // File read in same round -> mayHaveRead drops clipped mark and attention badge, and never renders as directory-only on-demand (P2-10).
  const readInRound = clippedRun({ activity: [{ name: "read-file", state: "completed", activity_kind: "file-read" }] });
  assert.deepEqual(roundMaterialTally(readInRound), { count: 1, clipped: 0 });
  assert.doesNotMatch(card(readInRound), /前 12,000 字|attention|目录已附|要时再读|没打开过/u);
  // File read in a later round -> mayHaveReadLater drops clipped mark in tally and attention badge in card, and never renders as on-demand.
  const laterRead: CodingRoundMaterialsRunInput = { phase: "completed", frozen: {}, activity: [{ name: "read-file", state: "completed", activity_kind: "file-read" }] };
  assert.deepEqual(roundMaterialTally(clippedRun(), [laterRead]), { count: 1, clipped: 0 });
  assert.doesNotMatch(card(clippedRun(), [laterRead]), /前 12,000 字|attention|目录已附|要时再读|没打开过/u);
  // Unrelated later round leaves clipped intact.
  const laterOther: CodingRoundMaterialsRunInput = { phase: "completed", frozen: {}, activity: [{ name: "search", state: "completed", activity_kind: "web-search" }] };
  assert.deepEqual(roundMaterialTally(clippedRun(), [laterOther]), { count: 1, clipped: 1 });
  assert.match(card(clippedRun(), [laterOther]), /前 12,000 字/u);
});
