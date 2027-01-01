// 「最近删除」 (decision 143): what anyone deleted that its owner still gives back, in one list of the person's.
import assert from "node:assert/strict";
import { get as httpGet } from "node:http";
import test from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { TODO_PLUGIN_ID, TODO_ACTION_PERMISSIONS, todoActions } from "@molis-ai/molis-work-plugin-todo";
import { inRows, noteDeletion } from "../apps/local-host/dist/recent-deletions.js";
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

test("S-agent-undo P1-1: deletions whose undo runs a program, sends out, or deletes irreversibly are neither recorded nor restored via recent deletions", { timeout: 60_000 }, async t => {
  const f = await openTestHome(t), project = await f.createProject("Non-local undo", []);
  const provider = { provider_id: "sample.deletions", title: "Sample", kind: "system" as const };
  const rowsCount = () => inRows(f.home, rows => (rows.prepare("SELECT COUNT(*) n FROM recent_deletions").get() as { n: number }).n);
  for (const effect of ["exec", "external_send", "destructive"] as const) {
    const remove: ActionDefinition = { capability_id: `sample.remove.${effect}`, operation: "command", action: {
      title: "Remove", description: "Remove", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [],
      deletes: true, undo: { capability_id: `sample.undo.${effect}`, input: { id: "id" } },
      input_schema: { type: "object" }, output_schema: { type: "object", properties: { id: { type: "string" }, title: { type: "string" } }, required: ["id", "title"] },
    } };
    const undo: ActionDefinition = { capability_id: `sample.undo.${effect}`, operation: "command", action: {
      title: "Undo", description: "Undo", kind: "operation", effect, scope: "project", audiences: ["user"], permissions: [], subject_kinds: [],
      input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, output_schema: { type: "object" },
    } };
    const descriptors = [remove, undo].map(def => ({ ...def, action_provider: provider }));
    noteDeletion(f.home, () => descriptors, { call_id: `del-${effect}`, actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] },
      { capability_id: remove.capability_id, provider_id: provider.provider_id, operation: "command", title: "Remove", provider_title: "Sample", definition: remove },
      { invocation_id: `inv-${effect}`, started_at: Date.now(), ended_at: Date.now(), handler_started: true, aborted: false, outcome: { ok: true }, input: {}, result: { id: "x1", title: `Title ${effect}` } });
  }
  assert.equal(rowsCount(), 0, "non-local undo targets must not enter recent_deletions");

  // Even if a tampered row exists in recent_deletions pointing at a non-local command, POST /api/settings/deleted refuses to execute it.
  let restoredRan = 0;
  const externalUndo: ActionDefinition = { capability_id: "sample.undo.external", operation: "command", action: {
    title: "External undo", description: "External undo", kind: "operation", effect: "external_send", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [],
    input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, output_schema: { type: "object" },
  } };
  t.after(f.host.actionRegistry(project.reference).registerProvider({
    provider, definitions: [externalUndo],
    handlers: [{ ...externalUndo, handle: () => { restoredRan++; return {}; } }],
  }));
  inRows(f.home, rows => {
    rows.prepare("INSERT INTO recent_deletions (deletion_id, project_id, deleted_at, body) VALUES (?, ?, ?, ?)").run(
      "tampered-1", project.project_id, new Date().toISOString(), JSON.stringify({
        title: "Tampered", by: { kind: "human" }, capability_id: "sample.remove",
        words: { title: "Remove", provider: { provider_id: provider.provider_id, kind: "system", title: "Sample" } },
        reference: { capability_id: externalUndo.capability_id, provider_id: provider.provider_id }, input: { id: "x1" },
      }),
    );
  });
  await assert.rejects(f.web.post("/api/settings/deleted", { id: "tampered-1" }), { code: "actions.forbidden" });
  assert.equal(restoredRan, 0, "non-local undo command must never execute via recent deletions restore");
});
