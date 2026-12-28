import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { Ability } from "@molis-ai/molis-work-plugin-workflows";
import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { workflowChoices } from "./fixtures/workflows-actions.js";
import { openWorkflowsHome } from "./fixtures/workflows-home.js";

test("a workflow is offered what every plugin of the project opens to workflows, read from their manifests rather than a Host list", { timeout: 120_000 }, async t => {
  const s = await openWorkflowsHome(t, { plugins: ["dataset", "form", "ppt", "todo", "pages", "images"] });
  const abilities = await workflowChoices(async cursor => await s.ok<Page<Ability>>("GET", "/workflows/abilities" + (cursor ? `?cursor=${encodeURIComponent(cursor)}` : "")));
  const offered = new Map(abilities.map(row => [row.action.capability_id, row]));
  // Plugins an old hand-written list left out; each declares workflow use in its own manifest.
  for (const id of ["dataset.create", "form.create", "ppt.create", "shelf.items.admit", "images.generate"]) {
    const declared = PAGE_REGISTRATIONS.some(entry => entry.manifest.actions?.some(action => action.capability_id === id && action.action.audiences.includes("workflow")));
    if (declared || id === "shelf.items.admit") assert.ok(offered.has(id), `${id} is offered as a step`);
  }
  assert.ok(new Set(abilities.map(row => row.group)).size >= 10, "from many plugins, each named by its provider");
  assert.ok(abilities.every(row => row.effect !== "destructive"), "never a deletion");
  // Reading is a step too, and says what it hands on; every blank has a name a person can read.
  assert.ok(abilities.some(row => row.effect === "read" && row.gives.length));
  assert.deepEqual(abilities.flatMap(row => row.fields.filter(field => !field.title.trim()).map(field => `${row.action.capability_id}.${field.name}`)), []);
});

test("S-irreversible-callers a workflow offers Jelly edits and cannot remove existing entries, individually or as a batch", { timeout: 120_000 }, async t => {
  const s = await openWorkflowsHome(t, { plugins: ["jelly"] });
  const choices = await workflowChoices(async cursor => await s.ok<Page<Ability>>("GET", "/workflows/abilities" + (cursor ? `?cursor=${encodeURIComponent(cursor)}` : "")));
  const edits = choices.find(row => row.action.capability_id === "jelly.entries.change");
  assert.ok(edits);
  const { provider_id } = edits.action;
  const caller = await s.host.localPersonContext(s.project.reference);
  const call = async <T>(capability_id: string, input: object) => await s.client.invoke(caller, { capability_id, provider_id }, input) as T;
  const create = async (title: string) => (await call<{ item: { id: string } }>("jelly.item.create", { item: { title, start_date: "2026-12-25" } })).item.id;
  const first = await create("A"), second = await create("B");
  const entries = [first, second];
  const items = async () => (await call<{ items: { title: string; completed_at: string | null }[] }>("jelly.calendar.list", { start: "2026-12-25", end: "2026-12-25" })).items;
  const save = async (capability_id: string, fields: Record<string, unknown>) => (await s.save("核对日程", [{
    type: "ability", step_id: "step-jelly-1", title: "处理所选日程", group: edits.group, action: { capability_id, provider_id },
    input: Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, { value }])),
  }])).workflow_id;
  // A saved workflow can still name a command or carry a choice it once accepted.
  const single = await save("jelly.item.delete", { id: first });
  const batch = await save("jelly.entries.delete", { entries });
  const former = await save("jelly.entries.change", { entries, change: "delete" });
  const run = (workflow: string) => s.call("POST", `/workflows/${workflow}/runs`);
  const before = await items();
  assert.equal(before.length, 2);
  for (const workflow of [single, batch]) assert.equal((await run(workflow)).body.text_key, "workflows.error.action-gone");
  assert.equal((await run(former)).body.text_key, "workflows.error.action-field-type");
  assert.deepEqual(await items(), before);
  for (const id of ["jelly.item.delete", "jelly.series.delete", "jelly.category.delete", "jelly.note.delete", "jelly.entries.delete"]) {
    assert.ok(!choices.some(row => row.action.capability_id === id), id);
    assert.equal(s.log(id).filter(row => row.ok).length, 0, id);
  }
  assert.deepEqual(edits.fields.find(f => f.name === "change")?.choices, ["complete", "reopen", "move"]);
  const allowed = await save("jelly.entries.change", { entries, change: "complete" });
  assert.equal((await s.settled(await s.start(allowed))).run.state, "done");
  const after = await items();
  assert.deepEqual(after.map(entry => entry.title).sort(), ["A", "B"]);
  assert.ok(after.every(entry => entry.completed_at));
});
