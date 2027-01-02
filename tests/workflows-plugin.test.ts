import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { pagePluginDirectory } from "@molis-ai/molis-work-app-local-host/testing";
import { railEntries } from "@molis-ai/molis-work-app-workbench/testing";
import { actionResultSubject, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { INBOX_PLUGIN_ID } from "@molis-ai/molis-work-plugin-inbox";
import { PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { PPT_PLUGIN_ID } from "@molis-ai/molis-work-plugin-ppt";
import { inspectActionCrossReferences, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { parseSteps, WORKFLOWS_ACTIONS, WORKFLOWS_PLUGIN_ID, workflowsActions, workflowsManifest, type Ability } from "@molis-ai/molis-work-plugin-workflows";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { assertPageWords, pageText, withPageText } from "./fixtures/page-text.js";
import { openWorkflowsStore } from "./fixtures/plugin-home-stores.js";
import { publishingProject } from "./fixtures/published-object.js";
import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { workflowChoices } from "./fixtures/workflows-actions.js";
import { openWorkflowsHome } from "./fixtures/workflows-home.js";

test("工作流是分区插件（第 107 批起），排在左边栏，词条齐", () => {
  parsePluginManifest(workflowsManifest);
  assert.deepEqual(inspectActionCrossReferences(WORKFLOWS_ACTIONS), [], "every declared result object is in the output");
  // A write to a run names the run's workflow, the one kind of object Workflows' pages and search know, so pages can skip what did not change.
  const action = (id: string) => WORKFLOWS_ACTIONS.find(definition => definition.capability_id === id)!.action;
  const run = { run: { run_id: "run-1", workflow_id: "flow-1" } };
  for (const id of ["workflows.runs.start", "workflows.runs.answer", "workflows.runs.stop", "workflows.runs.undo-step"]) {
    assert.deepEqual(actionResultSubject(action(id), { id: "run-1" }, run)?.subject, { kind: "workflow", id: "flow-1" }, id);
  }
  // Only the person answers for a run: no Agent, external tool or plugin nods to a send or says what happened.
  for (const id of ["workflows.runs.answer", "workflows.runs.send", "workflows.runs.send-review"]) assert.deepEqual(action(id).audiences, ["user"], id);
  // Edits to a workflow also change what search indexes for it.
  for (const id of ["workflows.create", "workflows.update", "workflows.delete"]) assert.ok(action(id).invalidates?.includes("search"), id);
  const entry = withPageText("zh", ["workflows"], () => railEntries([builtinPluginUuid("workflows")], pagePluginDirectory()).find((item) => item.surface === WORKFLOWS_PLUGIN_ID));
  assert.equal(entry?.label, pageText("zh", "workflows")("workflows.directory.name"));
  assert.equal(entry?.glyph, "workflow");
  const module = readFileSync("plugins/native/workflows/dist/client.mjs", "utf8");
  assert.doesNotMatch(module, /window\.confirm/);
  const used = new Set<string>();
  // The bundle carries its copy as double-quoted stable keys, and every one of them is defined.
  for (const match of module.matchAll(/"(workflows\.[a-z.-]+)"/g)) if (!WORKFLOWS_ACTIONS.some(action => action.capability_id === match[1])) used.add(match[1]!);
  assert.ok(used.size > 80, `found only ${used.size} keys; the pattern no longer matches the client`);
  assertPageWords("workflows", used);
});

test("a workflow joins what real plugins can do: one makes a document, the next takes it by its id and hands it on, and each step keeps what it made", { timeout: 120_000 }, async t => {
  const s = await openWorkflowsHome(t, { plugins: ["pages", "feed", "inbox"] });
  const abilities = await workflowChoices(async cursor => await s.ok<Page<Ability>>("GET", "/workflows/abilities" + (cursor ? `?cursor=${encodeURIComponent(cursor)}` : "")));
  const ability = (capability_id: string) => { const found = abilities.find(row => row.action.capability_id === capability_id); assert.ok(found, `${capability_id} is offered`); return found; };
  const step = (step_id: string, capability_id: string, input: Record<string, unknown>) => { const { action, title, group } = ability(capability_id); return { step_id, type: "ability", action, title, group, input }; };
  const text = "客户的周报导出一直失败。\n\n- 只有大表会失败";
  const { workflow_id } = await s.save("记下来再提醒", [step("step-make1", "pages.content.receive", { title: { value: "导出失败" }, body: { value: text } }),
    step("step-read1", "pages.content.read", { item_id: { step: "step-make1", path: "subject.id" } }),
    { step_id: "step-judge", type: "judge", uses: [{ step: "step-read1", path: "body" }], test: { operator: "contains", than: "大表" } },
    step("step-hand1", "inbox.content.receive", { title: { step: "step-read1", path: "title" }, body: { step: "step-read1", path: "body" } })]);
  const { run } = await s.settled(await s.start(workflow_id));
  assert.equal(run.state, "done", JSON.stringify(run));
  assert.deepEqual([run.steps[0]!.subject?.owner, run.steps[3]!.subject?.owner], [PAGES_PLUGIN_ID, INBOX_PLUGIN_ID]);
  assert.match(String((run.steps[1]!.output as { body: string }).body), /只有大表会失败/u);
});

test("S-agent-undo a workflow's creation, edit and deletion are each taken back, and refused once it changed or ran since", async t => {
  const { project } = await publishingProject(t, workflowsManifest), a = workflowsActions, conflict = { code: "workflows.conflict" };
  const step = { step_id: "step-write", type: "ai", how: "write", instructions: "One page", uses: [] };
  const made = await project.invoke(a.create, { title: "周报", steps: [step] }), id = made.workflow.workflow_id;
  const edited = await project.invoke(a.update, { id, title: "月报", steps: [] });
  await assert.rejects(project.invoke(a.restore, { undo: made.undo } as never), conflict);
  await project.invoke(a.restore, { undo: edited.undo } as never);
  const back = (await project.invoke(a.get, { id })).workflow;
  assert.deepEqual([back.title, back.steps, back.start], ["周报", made.workflow.steps, undefined]);
  await assert.rejects(project.invoke(a.restore, { undo: edited.undo } as never), conflict);
  const gone = await project.invoke(a.delete, { id });
  await assert.rejects(project.invoke(a.get, { id }), { code: "workflows.not_found" });
  await project.invoke(a.restore, { undo: gone.undo } as never);
  assert.equal((await project.invoke(a.get, { id })).workflow.title, "周报");
  await assert.rejects(project.invoke(a.restore, { undo: gone.undo } as never), conflict);
  const second = await project.invoke(a.create, { title: "另一条" });
  await project.invoke(a.restore, { undo: second.undo } as never);
  assert.deepEqual((await project.invoke(a.list, {})).items.map(item => item.workflow_id), [id]);
});

test("publishing an editable workflow definition creates no run and never overwrites a project edit", async t => {
  const { personal, project, publish, home } = await publishingProject(t, workflowsManifest);
  // A step whose plugin is not installed any more is still a definition the person can publish.
  const store = openWorkflowsStore(home, PERSONAL_SPACE_PROJECT_ID);
  t.after(() => store.close());
  const workflow = store.create({ title: "Review a draft", steps: parseSteps([
    { step_id: "step-write", type: "ai", how: "write", instructions: "One page", uses: [] },
    { step_id: "step-gone1", type: "ability", title: "Keep it", group: "Gone", action: { capability_id: "gone.keep", provider_id: "gone" }, input: { text: { step: "step-write", path: "text" } } }]) });
  const { file, save } = await publish("workflow", workflow.workflow_id);
  assert.equal(file.data, `Review a draft\n${pageText("zh", "workflows")("workflows.step.ai")}\nGone · Keep it`);
  const id = await save();
  const { workflow: copy, gaps } = await project.invoke(workflowsActions.get, { id });
  assert.deepEqual([copy.title, copy.steps.map(step => step.type)], [workflow.title, ["ai", "ability"]]);
  const [write, keep] = copy.steps;
  assert.notEqual(write!.step_id, workflow.steps[0]!.step_id);
  assert.deepEqual((keep as { input: unknown }).input, { text: { step: write!.step_id, path: "text" } }, "the copy's steps read each other, not the original's");
  assert.deepEqual(Object.keys(gaps).includes(keep!.step_id), true, "it says that step cannot run here");
  assert.equal((await project.invoke(workflowsActions.runs, { id })).total, 0);
  await project.invoke(workflowsActions.update, { id, title: "Edited in project" });
  assert.equal((await personal.invoke(workflowsActions.get, { id: workflow.workflow_id })).workflow.title, workflow.title);
});

test("Workflows shows an ability's provider-owned title and description in the person's locale", { timeout: 120_000 }, async t => {
  const s = await openWorkflowsHome(t, { plugins: ["ppt"] }), rows = [], expected = [];
  for (const locale of ["zh", "en", "ja"] as const) {
    const abilities = await workflowChoices(async cursor => (await s.call<Page<Ability>>("GET", "/workflows/abilities" + (cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""), {}, { cookie: `molis_work_locale=${locale}` })).body);
    const create = abilities.find(row => row.action.provider_id === PPT_PLUGIN_ID && row.action.capability_id === "ppt.create"), words = pageText(locale, "ppt");
    rows.push({ locale, title: create?.title, description: create?.description });
    expected.push({ locale, title: words("ppt.cap.create.title"), description: words("ppt.cap.create.description") });
  }
  assert.deepEqual(rows, expected);
});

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
