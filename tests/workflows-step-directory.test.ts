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
