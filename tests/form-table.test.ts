// A form's answers go into a table another plugin keeps, found by what it declares: each answer once, and none lost while it is away.
import assert from "node:assert/strict";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { DATASET_ACTION_PERMISSIONS, DATASET_PLUGIN_ID, datasetActions, datasetContentActions } from "@molis-ai/molis-work-plugin-dataset";
import { FORM_ACTION_PERMISSIONS, FORM_PLUGIN_ID, formActions } from "@molis-ai/molis-work-plugin-form";
import { partitionInstallation } from "./fixtures/home-runtime.js";
import { openTestHome } from "./fixtures/test-home.js";
import { typedActionClient } from "./fixtures/typed-actions.js";
import { personNotifications } from "../apps/local-host/dist/notifications/person-notices.js";

async function openForm(t: TestContext) {
  const { home, host, createProject } = await openTestHome(t, { host: { completeText: null }, catalogPolicy: true });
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
  return { home, host, space: { reference, project_id }, client, caller, actions, form, dataset, answer, table, status };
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
  await actions.invoke(formActions.update, { id: form.id, questions: [...now.questions.map(({ id, type, title, required }) => ({ id, type, title, required })), { id: "phone", type: "text", title: "电话" }] });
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
  const afterEnable = await table();
  assert.equal(afterEnable.rows.length, 6);
  assert.deepEqual(afterEnable.rows.at(-1), ["3", "高远", "", ""], "enabling automatic updates immediately adds the response submitted while updates were off");
  assert.deepEqual(await actions.invoke(formActions.fillTable, { id: form.id }), { added: 0 });
});

test("123-2 while the table's plugin is off the form keeps collecting, and afterwards only the missing answers go in", async t => {
  const { home, host, space, actions, form, dataset, answer, table, status } = await openForm(t);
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
  // R-57: nobody watches the results page of a form that fills its table by itself, so it is told, once for as long as it lasts.
  const told = () => personNotifications(home, () => ({})).items.filter(notice => notice.open?.id === form.id);
  assert.equal(told().length, 1);
  await answer("高远", "2", "b-4");
  assert.equal(told().length, 1);
  await actions.invoke(formActions.linkTable, { id: form.id, target: null });
  assert.deepEqual(told(), [], "it is over once the table is no longer chosen");
  assert.equal((await actions.invoke(formActions.results, { id: form.id })).analysis.submission_count, 4);
});

test("123-2 a caller who may not write the table leaves it as it is, and the answer is still kept", async t => {
  const { client, caller, actions, form, dataset, table, status } = await openForm(t);
  await actions.invoke(formActions.linkTable, { id: form.id, target: { provider_id: DATASET_PLUGIN_ID, item_id: dataset.id }, automatic: true });
  const limited = { ...caller, permissions: caller.permissions.filter(permission => permission !== "dataset:write") };
  const { submission } = await client.invoke(limited, formActions.submit, { id: form.id, answers: { name: "周宁", people: "2" }, request_id: "c-1", source: "fill" });
  assert.equal(submission.answers.name, "周宁");
  assert.deepEqual([(await table()).rows.length, (await status()).waiting], [1, 1]);
  // Nor may that caller have the next person's answer write it for them.
  await actions.invoke(formActions.linkTable, { id: form.id, target: { provider_id: DATASET_PLUGIN_ID, item_id: dataset.id }, automatic: false });
  await assert.rejects(client.invoke(limited, formActions.linkTable, { id: form.id, target: { provider_id: DATASET_PLUGIN_ID, item_id: dataset.id }, automatic: true }), { code: "form.table_unavailable" });
  assert.equal((await status()).link?.automatic, false);
  // Rows that do not fit their columns, or a table that is not there, change nothing.
  const append = datasetContentActions.append;
  await assert.rejects(actions.invoke(append, { item_id: dataset.id, columns: [{ key: "a", title: "姓名" }], rows: [{ key: "x", cells: ["一", "二"] }] }), { code: "dataset.invalid" });
  await assert.rejects(actions.invoke(append, { item_id: "gone", columns: [{ key: "a", title: "姓名" }], rows: [] }), { code: "dataset.not_found" });
  assert.equal((await table()).rows.length, 1);
});

test("123-2 two forms can share a table: an answer is told apart by itself, not by a request id both may use", async t => {
  const { actions, form, dataset, answer, table } = await openForm(t);
  const { form: second } = await actions.invoke(formActions.create, { title: "另一份问卷" });
  await actions.invoke(formActions.update, { id: second.id, questions: [{ id: "name", type: "text", title: "姓名" }] });
  await actions.invoke(formActions.publish, { id: second.id });
  const target = { provider_id: DATASET_PLUGIN_ID, item_id: dataset.id };
  for (const { id } of [form, second]) await actions.invoke(formActions.linkTable, { id, target, automatic: true });
  await answer("周宁", "2", "1");
  await actions.invoke(formActions.submit, { id: second.id, answers: { name: "林夏" }, request_id: "1", source: "fill" });
  assert.deepEqual((await table()).rows.map(row => row[1]), ["青禾小组", "周宁", "林夏"]);
});

test("123-2 a new table is a new one every time, holds when and from where each answer came, and leaves the chosen table chosen", async t => {
  const { actions, form, dataset, answer, table, status } = await openForm(t);
  await answer("周宁", "2", "d-1");
  await answer("林夏", "4", "d-2");
  const make = (title: string, request_id: string) => actions.invoke(formActions.makeTable, { id: form.id, provider_id: DATASET_PLUGIN_ID, title, request_id });
  const first = await make("本周答卷", "make-1");
  assert.deepEqual([first.added, first.kind, (await make("本周答卷", "make-1")).table.item_id], [2, "dataset", first.table.item_id], "the same ask makes one table");
  await assert.rejects(make("别的答卷", "make-1"), { code: "actions.request_reused" }, "the same id for another table is not answered with the first");
  const read = async (id: string) => (await actions.invoke(datasetActions.get, { id })).dataset;
  const made = await read(first.table.item_id);
  assert.deepEqual([made.columns.length, made.columns.slice(2).map(column => [column.name, column.type]), made.rows.map(row => made.columns.slice(2).map(column => row.cells[column.id]))],
    [4, [["姓名", "text"], ["人数", "number"]], [["周宁", "2"], ["林夏", "4"]]]);
  // The first one is where the next answers can go, and has them all already.
  assert.deepEqual([(await status()).link, (await status()).waiting], [{ ...first.table, automatic: false, state: "ready" }, 0]);
  await actions.invoke(formActions.linkTable, { id: form.id, target: { provider_id: DATASET_PLUGIN_ID, item_id: dataset.id }, automatic: true });
  const second = await make("另一份", "make-2");
  assert.notEqual(second.table.item_id, first.table.item_id);
  await answer("何川", "1", "d-3");
  assert.deepEqual([(await status()).link?.item_id, (await table()).rows.length, (await read(second.table.item_id)).rows.length, (await read(first.table.item_id)).rows.length], [dataset.id, 4, 2, 2]);
});

test("123-2 an answer goes into the column named like its question, not the one a fact about the answer is also called", async t => {
  const { actions, form, dataset } = await openForm(t);
  await actions.invoke(datasetActions.import, { id: dataset.id, csv: "姓名,来源\n青禾小组,朋友介绍" });
  await actions.invoke(formActions.update, { id: form.id, questions: [{ id: "name", type: "text", title: "姓名" }, { id: "from", type: "text", title: "来源" }, { id: "again", type: "text", title: "来源" }] });
  await actions.invoke(formActions.linkTable, { id: form.id, target: { provider_id: DATASET_PLUGIN_ID, item_id: dataset.id }, automatic: true });
  const submit = (request_id: string) => actions.invoke(formActions.submit, { id: form.id, answers: { name: request_id, from: "海报", again: "网站" }, request_id, source: "fill" });
  await submit("e-1");
  const cells = async () => { const { dataset: now } = await actions.invoke(datasetActions.get, { id: dataset.id }); return { now, rows: now.rows.map(row => now.columns.map(column => row.cells[column.id])) }; };
  const { now, rows } = await cells();
  assert.deepEqual([now.columns.map(column => column.name), rows], [["姓名", "来源", "来源"], [["青禾小组", "朋友介绍", ""], ["e-1", "海报", "网站"]]]);
  // One of the two is deleted: its question takes a column of its own again, and the other keeps its own.
  await actions.invoke(datasetActions.edit, { id: dataset.id, read_version: now.version, columns: [now.columns[0]!, now.columns[2]!] });
  await submit("e-2");
  assert.deepEqual((await cells()).rows.at(-1), ["e-2", "网站", "海报"]);
});

test("form.table.get identifies a stopped provider and only replaces a confirmed missing table", async t => {
  const { host, space, actions, form, dataset, status } = await openForm(t);
  const before = await status();
  assert.ok(formActions.table.action.output_schema);
  assertActionInput(formActions.table.action.output_schema, before);

  const target = { provider_id: DATASET_PLUGIN_ID, item_id: dataset.id };
  const { platform, install } = await partitionInstallation(host, space, DATASET_PLUGIN_ID);
  await platform.runtime.stop(install.install_id);
  await assert.rejects(
    actions.invoke(formActions.linkTable, { id: form.id, target }),
    { code: "form.table_unavailable", text_key: "form.table.stopped" },
  );
  await platform.runtime.start(install.install_id);
  await actions.invoke(formActions.linkTable, { id: form.id, target, automatic: false });
  await actions.invoke(datasetActions.delete, { id: dataset.id });
  await assert.rejects(
    actions.invoke(formActions.linkTable, { id: form.id, target, automatic: true }),
    { code: "form.table_unavailable", text_key: "form.table.missing" },
  );
  assert.equal((await status()).link?.state, "missing");

  const replacement = await actions.invoke(formActions.makeTable, { id: form.id, provider_id: DATASET_PLUGIN_ID, title: "替换表", request_id: "replace-missing" });
  assert.equal((await status()).link?.item_id, replacement.table.item_id, "making a table replaces a missing link");
  assert.equal((await status()).link?.state, "ready");
});

test("a new table that was made and not filled is asked for again as it was first asked for, whatever the form is called by then", async () => {
  const page = { sel: { id: "f1", title: "周报" } }, sent: Record<string, unknown>[] = [], parts = new Map<string, Record<string, unknown>>();
  const part = (selector: string) => {
    if (!parts.has(selector)) parts.set(selector, {
      value: "", addEventListener() {}, closest: () => ({}), replaceChildren() {},
      setAttribute(name: string, value: string) { parts.get(selector)![name] = value; },
    });
    return parts.get(selector)!;
  };
  let refuse: number | undefined = 502;
  const script = buildSync({
    stdin: {
      resolveDir: join(process.cwd(), "plugins/native/form/src/browser"),
      contents: 'export { createTableLink } from "./table.ts";',
    },
    bundle: true, platform: "browser", conditions: ["molis-work-frame"], format: "iife", globalName: "formTable", write: false,
  }).outputFiles[0]!.text;
  const { createTableLink } = runInNewContext(script + "\nformTable", {
    t: { text: (key: string) => key },
    Option: class { constructor(readonly text: string, readonly value: string) {} },
    crypto: globalThis.crypto,
  }) as { createTableLink: (input: unknown) => { load(count: number): Promise<void>; make(): Promise<void>; fill(): Promise<void>; reset(): void } };
  const link = createTableLink({ sel: page.sel, one: part, host: { scope: {} }, request: async (method: string, _path: string, body: Record<string, unknown>) => {
    if (method === "GET") return { link: null, waiting: 0, tables: [], stations: [{ provider_id: "tables", title: "Tables" }] };
    sent.push(body);
    if (refuse) throw Object.assign(new Error("not filled"), { status: refuse });
    return { table: { provider_id: "tables", item_id: "t1", title: String(body.title) }, kind: "dataset", added: 1 };
  } });
  await link.load(1);
  await assert.rejects(link.make(), /not filled/u);
  page.sel.title = "改了名";
  await assert.rejects(link.make(), /not filled/u);
  assert.deepEqual([sent[1], String(sent[0]!.title).startsWith("周报")], [sent[0], true], "the half-made table is found again");
  // The table is gone: the next press asks for another, by the name the form has now.
  refuse = 404;
  await assert.rejects(link.make(), /not filled/u);
  await assert.rejects(link.make(), /not filled/u);
  assert.ok(sent[3]!.request_id !== sent[0]!.request_id && String(sent[3]!.title).startsWith("改了名"));
  // Another form's replies may still be loading or unavailable. Its actions cannot reuse this form's target.
  const writes = sent.length;
  page.sel.id = "f2";
  link.reset();
  await link.make();
  await link.fill();
  assert.equal(sent.length, writes);
  assert.equal(part("[data-form-table]").hidden, true);
  assert.equal(part("[data-form-table-toggle]").hidden, true);
  assert.equal(part("[data-form-table-toggle]")["aria-expanded"], "false");
  assert.equal(part("[data-form-table-summary]").hidden, true);
});
