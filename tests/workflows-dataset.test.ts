import assert from "node:assert/strict";
import test from "node:test";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { DATASET_PLUGIN_ID, datasetActions } from "@molis-ai/molis-work-plugin-dataset";
import { formActions } from "@molis-ai/molis-work-plugin-form";
import { PAGES_PLUGIN_ID, pagesActions, pagesContentActions } from "@molis-ai/molis-work-plugin-pages";
import type { Ability } from "@molis-ai/molis-work-plugin-workflows";
import { workflowChoices } from "./fixtures/workflows-actions.js";
import { openWorkflowsHome } from "./fixtures/workflows-home.js";

// A real project. The step picker, the answers, the summary and the document all come from their respective owners.
test("123-6 a workflow hands a fresh table summary to a document, skips an empty table and stops on a lost source", async t => {
  const home = await openWorkflowsHome(t, { plugins: ["form", "dataset", "pages"] });
  const person = await home.host.localPersonContext(home.project.reference);
  const actions = bindActionClient(home.client, () => person);
  const { form } = await actions.invoke(formActions.create, { title: "放映会报名" });
  await actions.invoke(formActions.update, { id: form.id, questions: [{ id: "seats", title: "人数", type: "text", required: true }] });
  await actions.invoke(formActions.publish, { id: form.id });
  const { dataset } = await actions.invoke(datasetActions.create, { title: "报名表" });
  await actions.invoke(formActions.linkTable, { id: form.id, target: { provider_id: DATASET_PLUGIN_ID, item_id: dataset.id }, automatic: true });
  const answer = (request_id: string, seats: string) => actions.invoke(formActions.submit, { id: form.id, answers: { seats }, request_id, source: "fill" });

  const choices = await workflowChoices(cursor => home.ok<Page<Ability>>("GET", "/workflows/abilities" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : "")));
  const offered = (owner: string, id: string) => {
    const item = choices.find(one => one.owner === owner && one.action.capability_id === id);
    assert.ok(item?.available, id);
    return item;
  };
  const read = offered(DATASET_PLUGIN_ID, datasetActions.summary.capability_id);
  const write = offered(PAGES_PLUGIN_ID, pagesActions.create.capability_id);
  const count = { step: "step-count", path: "row_count" }, seats = { step: "step-count", path: "totals[].sum" };
  for (const { path } of [count, seats]) assert.ok(read.gives.some(field => field.path === path), path);
  assert.ok(write.fields.some(field => field.name === "markdown"));
  const flow = await home.save("统计报名", [
    { type: "ability", step_id: count.step, title: read.title, group: read.group, action: read.action, input: { id: { value: dataset.id } } },
    { type: "judge", step_id: "step-check", uses: [count], test: { operator: "at_least", than: 1 } },
    { type: "ability", step_id: "step-create", title: write.title, group: write.group, action: write.action,
      input: { title: { text: ["报名 ", count, " 组"] }, markdown: { text: ["预留 ", seats, " 个座位"] } } },
  ]);
  const run = async () => (await home.settled(await home.start(flow.workflow_id))).run;
  const documents = async () => (await actions.invoke(pagesActions.list, {})).items;
  assert.equal((await run()).state, "ended");
  assert.equal((await documents()).length, 0);
  await answer("signup-a", "6");
  assert.equal((await run()).state, "done");
  await answer("signup-b", "2");
  await answer("signup-b", "2");
  assert.equal((await run()).state, "done");
  const saved = await documents();
  assert.equal(saved.length, 2);
  for (const [groups, total] of [[1, 6], [2, 8]]) {
    const document = saved.find(item => item.title === `报名 ${groups} 组`);
    assert.ok(document);
    assert.equal((await actions.invoke(pagesContentActions.read, { item_id: document.id })).body, `预留 ${total} 个座位`);
  }
  await actions.invoke(datasetActions.delete, { id: dataset.id });
  const missing = await run();
  assert.equal(missing.state, "held");
  assert.equal(missing.steps[0]?.state, "failed");
  assert.deepEqual((await documents()).map(item => item.id).sort(), saved.map(item => item.id).sort());
});
