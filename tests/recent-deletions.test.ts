// 「最近删除」 (decision 143): what anyone deleted that its owner still gives back, in one list of the person's.
import assert from "node:assert/strict";
import { get as httpGet } from "node:http";
import test from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { TODO_PLUGIN_ID, TODO_ACTION_PERMISSIONS, todoActions } from "@molis-ai/molis-work-plugin-todo";
import { openTestHome } from "./fixtures/test-home.js";

interface Row { id: string; title: string; kind: string; place: string; by: string; deleted_at: string; kept_until: string }

test("what was deleted is listed with who deleted it, is put back by the person alone, and leaves the list however it came back", { timeout: 60_000 }, async t => {
  const f = await openTestHome(t), project = await f.createProject("Deleted things", [TODO_PLUGIN_ID]), path = "/api/settings/deleted";
  const list = () => new Promise<Row[]>((resolve, reject) => {
    httpGet(f.origin + path, { headers: { "x-molis-work-control-token": f.controlToken } }, response => {
      let body = "";
      response.setEncoding("utf8").on("data", chunk => { body += chunk; }).once("error", reject)
        .once("end", () => { try { assert.equal(response.statusCode, 200, body); resolve((JSON.parse(body) as { items: Row[] }).items); } catch (error) { reject(error); } });
    }).once("error", reject);
  });
  const shared = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, permissions: [...TODO_ACTION_PERMISSIONS] }, client = f.host.actionClient(project.reference);
  const person = bindActionClient(client, (): ActionCallContext => ({ ...shared, audience: "user", principal: { kind: "human", entry: "workbench" } }));
  const assistant = bindActionClient(client, (): ActionCallContext => ({ ...shared, audience: "agent", principal: { kind: "assistant" } }));
  const items = async () => (await person.invoke(todoActions.list, { view: "all" })).items, titles = async () => (await items()).map(item => item.title).sort();
  for (const title of ["买牛奶", "寄合同"]) await person.invoke(todoActions.create, { title });
  assert.deepEqual(await list(), []);

  const idOf = async (title: string) => (await items()).find(item => item.title === title)!.id;
  await person.invoke(todoActions.remove, { id: await idOf("买牛奶") });
  await assistant.invoke(todoActions.remove, { id: await idOf("寄合同") });
  assert.deepEqual(await titles(), []);
  const rows = await list();
  assert.deepEqual(rows.map(row => row.title), ["寄合同", "买牛奶"], "the latest first");
  assert.notEqual(rows[0]!.by, rows[1]!.by, "the person's and the Assistant's are told apart");
  for (const row of rows) {
    assert.ok(row.kind && row.place.includes("Deleted things"), JSON.stringify(row));
    assert.equal(Date.parse(row.kept_until) - Date.parse(row.deleted_at), 30 * 86_400_000);
  }

  // Only through the settings page's own door.
  await assert.rejects(f.web.get(path), { code: "actions.forbidden" });
  await f.web.post(path, { id: rows[1]!.id });
  assert.deepEqual([await titles(), (await list()).map(row => row.title)], [["买牛奶"], ["寄合同"]]);
  await assert.rejects(f.web.post(path, { id: rows[1]!.id }), { code: "actions.missing" });

  // Deleted again and put back somewhere else than in the list: it leaves the list as well.
  const again = await person.invoke(todoActions.remove, { id: await idOf("买牛奶") }), { undo } = todoActions.remove.action;
  assert.equal((await list()).length, 2);
  await person.invoke({ capability_id: undo!.capability_id, provider_id: TODO_PLUGIN_ID } as never, Object.fromEntries(Object.entries(undo!.input as Record<string, string>).map(([field, at]) => [field, at.split(".").reduce<unknown>((value, key) => (value as Record<string, unknown>)[key], again)])) as never);
  assert.deepEqual([await titles(), (await list()).map(row => row.title)], [["买牛奶"], ["寄合同"]]);
});
