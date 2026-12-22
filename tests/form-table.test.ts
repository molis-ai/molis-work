// A form's answers go into a table another plugin keeps, found by what it declares: each answer once, and none lost while it is away.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { DATASET_ACTION_PERMISSIONS, DATASET_PLUGIN_ID, datasetActions, datasetContentActions } from "@molis-ai/molis-work-plugin-dataset";
import { FORM_ACTION_PERMISSIONS, FORM_PLUGIN_ID, formActions } from "@molis-ai/molis-work-plugin-form";
import { partitionInstallation } from "./fixtures/home-runtime.js";
import { openTestHome } from "./fixtures/test-home.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

async function openForm(t: TestContext) {
  const { host, createProject } = await openTestHome(t, { host: { completeText: null }, catalogPolicy: true });
  const { reference, project_id } = await createProject("Answers", [FORM_PLUGIN_ID, DATASET_PLUGIN_ID]);
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id, audience: "user", principal: { kind: "human", entry: "workbench" },
    permissions: [...new Set([...FORM_ACTION_PERMISSIONS, ...DATASET_ACTION_PERMISSIONS])] };
  const client = typedActionClient(host.actionClient(reference)), actions = bindActionClient(client, () => caller);
  const { form } = await actions.invoke(formActions.create, { title: "放映会报名问卷" });
  await actions.invoke(formActions.update, { id: form.id, questions: [{ id: "name", type: "text", title: "姓名", required: true }, { id: "people", type: "text", title: "人数" }] });
  await actions.invoke(formActions.publish, { id: form.id });
  const { dataset } = await actions.invoke(datasetActions.create, { title: "报名表" });
  await actions.invoke(datasetActions.import, { id: dataset.id, csv: "人数,姓名,场次\n6,青禾小组,夜场" });
  const answer = (name: string, people: string, request_id: string) => actions.invoke(formActions.submit, { id: form.id, answers: { name, people }, request_id, source: "fill" });
  const table = async () => { const { dataset: now } = await actions.invoke(datasetActions.get, { id: dataset.id });
    return { columns: now.columns.map(column => column.name), rows: now.rows.map(row => now.columns.map(column => row.cells[column.id])) }; };
  const status = () => actions.invoke(formActions.table, { id: form.id });
  return { host, space: { reference, project_id }, client, caller, actions, form, dataset, answer, table, status };
}

test("123-2 answers reach the chosen table under its own columns, each once; nothing goes in by itself until the person turns it on", async t => {
  const { actions, form, dataset, answer, table, status } = await openForm(t);
  await answer("周宁", "2", "a-1");
  const before = await status();
  assert.deepEqual([before.link, before.waiting, before.tables.map(item => [item.provider_id, item.item_id, item.title])], [null, 0, [[DATASET_PLUGIN_ID, dataset.id, "报名表"]]]);
  assert.deepEqual(before.stations.map(item => item.provider_id), [DATASET_PLUGIN_ID]);
  const target = { provider_id: DATASET_PLUGIN_ID, item_id: dataset.id };
  const linked = await actions.invoke(formActions.linkTable, { id: form.id, target });
  assert.deepEqual([linked.link, linked.waiting], [{ ...target, title: "报名表", automatic: false, state: "ready" }, 1]);
  await answer("林夏", "4", "a-2");
  assert.deepEqual([(await status()).waiting, (await table()).rows.length], [2, 1], "off until it is turned on");
  assert.deepEqual(await actions.invoke(formActions.fillTable, { id: form.id }), { added: 2 });
  // The submission time and source are the form's own facts: a table that does not keep them gets no such column.
  assert.deepEqual(await table(), { columns: ["人数", "姓名", "场次"], rows: [["6", "青禾小组", "夜场"], ["2", "周宁", ""], ["4", "林夏", ""]] });
  assert.deepEqual([await actions.invoke(formActions.fillTable, { id: form.id }), (await status()).waiting], [{ added: 0 }, 0]);

  assert.equal((await actions.invoke(formActions.linkTable, { id: form.id, target, automatic: true })).link?.automatic, true);
  await answer("何川", "2", "a-3");
  await answer("何川", "2", "a-3");
  assert.deepEqual((await table()).rows.at(-1), ["2", "何川", ""]);
  assert.equal((await table()).rows.length, 4, "the same answer sent twice is one row");
  // A question the table has no column for brings one.
  const { form: now } = await actions.invoke(formActions.get, { id: form.id });
  await actions.invoke(formActions.update, { id: form.id, questions: [...now.questions, { id: "phone", type: "text", title: "电话" }] });
  await actions.invoke(formActions.submit, { id: form.id, answers: { name: "陈默", people: "1", phone: "123" }, request_id: "a-4", source: "fill" });
  assert.deepEqual([(await table()).columns, (await table()).rows.at(-1)], [["人数", "姓名", "场次", "电话"], ["1", "陈默", "", "123"]]);
  // Starting over with the same table finds every answer already there.
  await actions.invoke(formActions.linkTable, { id: form.id, target: null });
  await actions.invoke(formActions.linkTable, { id: form.id, target });
  assert.deepEqual([(await status()).waiting, await actions.invoke(formActions.fillTable, { id: form.id }), (await table()).rows.length], [4, { added: 0 }, 5]);
  // Turning it on takes in what was waiting, too.
  await answer("高远", "3", "a-5");
  assert.equal((await status()).waiting, 1);
  assert.equal((await actions.invoke(formActions.linkTable, { id: form.id, target, automatic: true })).waiting, 0);
  assert.equal((await table()).rows.length, 6);
});

test("123-2 while the table's plugin is off the form keeps collecting, and afterwards only the missing answers go in", async t => {
  const { host, space, actions, form, dataset, answer, table, status } = await openForm(t);
  const target = { provider_id: DATASET_PLUGIN_ID, item_id: dataset.id };
  await actions.invoke(formActions.linkTable, { id: form.id, target, automatic: true });
  await answer("周宁", "2", "b-1");
  const { platform, install } = await partitionInstallation(host, space, DATASET_PLUGIN_ID);
  await platform.runtime.stop(install.install_id);
  assert.equal((await answer("林夏", "4", "b-2")).submission.answers.name, "林夏");
  const away = await status();
  assert.deepEqual([away.link?.state, away.link?.title, away.waiting, away.tables], ["stopped", "报名表", 1, []]);
  await assert.rejects(actions.invoke(formActions.fillTable, { id: form.id }), { code: "form.table_unavailable", text_key: "form.table.stopped" });
  await platform.runtime.start(install.install_id);
  assert.deepEqual([(await status()).link?.state, await actions.invoke(formActions.fillTable, { id: form.id })], ["ready", { added: 1 }]);
  assert.deepEqual((await table()).rows.map(row => row[1]), ["青禾小组", "周宁", "林夏"]);
  await actions.invoke(datasetActions.delete, { id: dataset.id });
  await answer("何川", "1", "b-3");
  assert.deepEqual([(await status()).link?.state, (await status()).waiting], ["missing", 1]);
  assert.equal((await actions.invoke(formActions.results, { id: form.id })).analysis.submission_count, 3);
});

test("123-2 a caller who may not write the table leaves it as it is, and the answer is still kept", async t => {
  const { client, caller, actions, form, dataset, table, status } = await openForm(t);
  await actions.invoke(formActions.linkTable, { id: form.id, target: { provider_id: DATASET_PLUGIN_ID, item_id: dataset.id }, automatic: true });
  const limited = { ...caller, permissions: caller.permissions.filter(permission => permission !== "dataset:write") };
  const { submission } = await client.invoke(limited, formActions.submit, { id: form.id, answers: { name: "周宁", people: "2" }, request_id: "c-1", source: "fill" });
  assert.equal(submission.answers.name, "周宁");
  assert.deepEqual([(await table()).rows.length, (await status()).waiting], [1, 1]);
  // Rows that do not fit their columns, or a table that is not there, change nothing.
  const append = datasetContentActions.append;
  await assert.rejects(actions.invoke(append, { item_id: dataset.id, columns: [{ key: "a", title: "姓名" }], rows: [{ key: "x", cells: ["一", "二"] }] }), { code: "dataset.invalid" });
  await assert.rejects(actions.invoke(append, { item_id: "gone", columns: [{ key: "a", title: "姓名" }], rows: [] }), { code: "dataset.not_found" });
  assert.equal((await table()).rows.length, 1);
});
