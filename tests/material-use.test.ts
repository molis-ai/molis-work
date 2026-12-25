// 120-3: what became of a material a round was given, judged once for the Assistant and Coding from the round's own record.
import assert from "node:assert/strict";
import test from "node:test";
import { materialUse, mayHaveRead, type RecordedStep } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { citedPositions } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { assistantCitedMaterials } from "@molis-ai/molis-work-app-workbench";
import { buildRoundMaterialsHtml, type CodingRoundMaterialsRunInput } from "../plugins/native/coding/dist/page/recovery-parts.js";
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
  assert.equal(mayHaveRead(file, [{ state: "failed", activity_kind: "file-read" }, { state: "completed", activity_kind: "file-read", read_material_id: "other" }]), false, "neither one that failed nor one that says what it read");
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
  assert.match(card(run("completed", { turns: [{ kind: "assistant", text: "照[去年](#ref-ab-1-L2)的办。" }] })), /回答引用了/u);
  assert.doesNotMatch(card(run("completed", { turns: [{ kind: "user", text: "照[去年](#ref-ab-1-L2)的办。" }] })), /回答引用了/u, "the person's own words cite nothing for the AI");
});
