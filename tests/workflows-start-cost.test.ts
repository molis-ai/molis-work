import assert from "node:assert/strict";
import test from "node:test";
import type { ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { abilitiesOf, judgeRulesOf } from "../plugins/native/workflows/src/catalog.js";
import type { AbilityStep, WorkflowStep } from "../plugins/native/workflows/src/shape.js";
import type { Ui, WorkflowsPage } from "../plugins/native/workflows/src/browser/page.js";
import { startHtml } from "../plugins/native/workflows/src/browser/start.js";
import { pageTextForPacks, shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";

function view(provider_id: string, cost: "none" | "metered" | "unknown", kind: "operation" | "judgment"): ActionView {
  return {
    provider: { provider_id, title: "Studio", kind: "system" }, capability_id: kind, availability: { available: true }, operation: "command",
    action: { title: "Choose", description: "Choose a label", kind, scope: "project", effect: "local_write", subject_kinds: [], audiences: ["workflow"],
      execution: { cost }, permissions: [], input_schema: { type: "object", properties: {} },
      output_schema: { type: "object", properties: { data: { type: "object", properties: { choice: { type: "string", enum: ["red", "blue"] } } } } } },
  };
}
const directory = (["operation", "judgment"] as const).flatMap(kind => [view("east", "metered", kind), view("west", "none", kind), view("north", "unknown", kind)]);
const action = (provider_id: string, step_id: string): AbilityStep =>
  ({ type: "ability", action: { capability_id: "operation", provider_id }, title: "Choose", group: "Studio", input: {}, step_id });
const uses = [{ step: "source", path: "data.choice" }];
const plain: WorkflowStep[] = [action("west", "source"), action("north", "y"), { type: "review", step_id: "read", uses },
  { type: "judge", step_id: "check", test: { operator: "not_empty" }, uses },
  { type: "judge", step_id: "free", rule: { capability_id: "judgment", provider_id: "west", title: "Choose" }, uses, pass: ["red"] }];
const mixed: WorkflowStep[] = [plain[0]!, {
  type: "judge", step_id: "judge", rule: { capability_id: "judgment", provider_id: "east", title: "Choose" }, uses,
  paths: [{ path_id: "a", when: ["red"], steps: [action("west", "r")] }, { path_id: "b", when: ["blue"], steps: [action("east", "b")] }],
}, {
  type: "each", step_id: "items", uses: [{ step: "source", path: "items" }], steps: [
    { type: "ai", how: "work", step_id: "item", instructions: "Find", uses: [{ step: "items", path: "item" }] },
  ],
}, { type: "ai", how: "write", step_id: "summary", instructions: "Summarize", uses }];

for (const locale of ["zh", "en", "ja"]) test(`WFPRV-01: only steps with known usage charges are named before starting or enabling automatic runs (${locale})`, () => {
  const packs = ["workbench", "workflows"].map(name => shippedPagePack(name, locale)), words = pageTextForPacks(locale, packs);
  const flow = { workflow_id: "flow", title: "Photos", revision: 1, steps: mixed, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" };
  const ui: Pick<Ui, "abilities" | "rules" | "flow"> = { abilities: abilitiesOf(directory), rules: judgeRulesOf(directory), flow };
  const page = { ui } as WorkflowsPage;
  const render = (past = false) => withPagePacks(locale, packs, () => startHtml(page, past));
  const costs = words("workflows.start.cost", { steps: listArg(["2", "2.2", "3.1", "4"].map(step => words("workflows.start.cost-step", { step }))) });
  assert.ok(render().includes(costs));
  page.ui.flow = { ...page.ui.flow!, start: { watch: { owner: "studio", kind: "photo", id: "1", title: "Red" } } };
  const watched = render();
  assert.ok(watched.includes(costs) && watched.indexOf(costs) < watched.indexOf('data-wf="auto"'));
  assert.ok(!render(true).includes(costs));
  page.ui.flow = { ...page.ui.flow, steps: plain };
  const ordinary = render();
  page.ui.abilities = []; page.ui.rules = [];
  assert.equal(ordinary, render(), "replacing the metered steps clears their notice");
});
