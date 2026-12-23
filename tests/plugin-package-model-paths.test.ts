import assert from "node:assert/strict";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { ActionError, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { bundlePluginProject } from "@molis-ai/molis-work-plugin-cli";
import { StudioDrafts } from "@molis-ai/molis-work-plugin-studio";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { declarationsOf, instructionPrompt } from "./fixtures/agent-prompts.js";
import { packageManifest } from "./fixtures/code-package.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { projectInstallation, sandboxTimeout } from "./fixtures/installed-package-host.js";
import { openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import { type ModelWire, wireSystem, wireText } from "./fixtures/recording-text-model.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { createPackageProject, openTestHome, testProjectReference } from "./fixtures/test-home.js";

const instruction = instructionPrompt("summary", "Summarize the note, preserving the person's open questions.");
const original = "路线评审  第二轮\n保留原问题：谁负责校对？";
const edit = "fixture.notes.edit", summarize = "fixture.notes.summarize";
const permissions = ["storage:private", "model:invoke"];
const action = { scope: "project", kind: "operation", effect: "local_write", scheduling: "concurrent", audiences: ["user"],
  subject_kinds: [], output_schema: { type: "object" } } as const;

// This is the installed worker's source. Keep each summary beside the latest note, attributed
// to the revision the model actually read. Only a failed storage write leaves a retry in memory.
const source = `export default {
  start({ services: { storage, model } }) {
    const read = () => JSON.parse(storage.get("note") ?? '{"revision":0,"drafts":[]}');
    const save = note => storage.set("note", JSON.stringify(note));
    const schema = { type: "object", properties: { summary: { type: "string" } }, required: ["summary"] };
    let retained;
    return { actions: [
      { capability_id: "${edit}", version: 1, async handle(caller, input) {
        await caller.beforeEffect();
        const note = read();
        save({ ...note, text: input.text, revision: note.revision + 1 });
        return read();
      } },
      { capability_id: "${summarize}", version: 1, async handle(caller) {
        const note = read();
        let result, draft, retry;
        if (retained) {
          if (retained.text !== note.text || retained.draft.revision !== note.revision) throw new Error("The input changed");
          ({ draft, retry } = retained);
          await retry.recheck();
        } else {
          const report = execution => execution && caller.on_progress?.({ stage: "receipt", progress: 0.8,
            text_delta: JSON.stringify(execution?.attempts?.map(({callId, outcome, kind, sequence, run_ref}) => ({callId, outcome, kind, sequence, run: run_ref?.id})) ?? []) });
          try { result = await model.complete({ prompt_id: "summary", data: note.text }, { output: { schema }, retain_for_retry: true }); }
          catch (error) { report(error.execution); throw error; }
          report(result.execution);
          const { text, value, json_invalid, truncated } = result;
          draft = { revision: note.revision, text, ...(value !== undefined && { value }),
            ...(json_invalid && { json_invalid }), ...(truncated && { truncated }) };
          retry = result.retry;
          caller.on_progress?.({ stage: "answered", progress: 0.9, text_delta: text });
        }
        await caller.beforeEffect();
        result?.validateResult();
        const current = read();
        try { save({ ...current, drafts: [...current.drafts, draft] }); }
        catch (error) { retained = { text: note.text, draft, retry }; throw error; }
        retained = undefined;
        retry.release();
        return draft;
      } },
    ] };
  },
};`;

type Origin = "Studio" | "external";
async function buildPackage(home: string, origin: Origin) {
  const root = partitionRoot(await realpath(home), PERSONAL_SPACE_PROJECT_ID);
  const drafts = new StudioDrafts(home, () => root);
  const { build_uuid, plugin_uuid } = await drafts.create("Notes");
  const { draft } = drafts.folders(build_uuid);
  const manifest: PluginManifest = {
    ...packageManifest("notes-author", { pluginId: plugin_uuid }), prompts: declarationsOf([instruction]),
    permissions: permissions.map(permission => ({ permission, reason: "Save a note and draft its summary" })),
    actions: [
      { capability_id: edit, operation: "command", action: { ...action, title: "Edit", description: "Edit the note.",
        permissions: ["storage:private"], input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } } },
      { capability_id: summarize, operation: "command", action: { ...action, title: "Summarize", description: "Save a summary for this note.",
        permissions, input_schema: { type: "object", properties: {} } } },
    ],
  };
  await writeFile(join(draft, "manifest.json"), JSON.stringify(manifest));
  await writeFile(join(draft, "src/index.ts"), source);
  await mkdir(join(draft, "prompts"));
  await writeFile(join(draft, "prompts/summary.md"), instruction.body);
  if (origin === "external") return bundlePluginProject(draft);
  const build = await drafts.build(build_uuid);
  assert.deepEqual(build.errors, []);
  assert.equal(build.ok, true);
  return (await drafts.package(build_uuid)).bundle;
}

async function installed(t: TestContext, origin: Origin, answer: (requestNumber: number, signal: AbortSignal) => Response | Promise<Response>) {
  const h = await openTestHome(t, { host: { completeText: undefined } });
  const requests: ModelWire[] = [];
  const endpoint = await loopbackModel(t, (_url, request) => {
    requests.push(JSON.parse(request.body));
    return answer(requests.length, request.signal);
  });
  await seedConfiguredModels(h.home, [{ provider_id: "notes", model_id: "fixture-model" }], new URL(endpoint).origin, h.withCatalog);
  const project = await createPackageProject(h, "Notes");
  const bundle = await buildPackage(h.home, origin), id = bundle.payload.manifest.plugin_uuid;
  await project.install(bundle);
  const project_id = project.project_id, client = h.host.actionClient(await testProjectReference(h.host, h.home)(project_id));
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions };
  const update = (text: string) => client.invoke(caller, { capability_id: edit, provider_id: id }, { text });
  const ask = (control: Pick<ActionCallContext, "signal" | "on_progress" | "validate_authority"> = {}) =>
    client.invoke({ ...caller, ...control }, { capability_id: summarize, provider_id: id }, {});
  await update(original);
  const db = openPartitionLibraryDatabase(h.home, project_id, id);
  t.after(() => { db.close(); });
  const stored = () => {
    const rows = db.prepare<[], { item_key: string; item_value: string }>("SELECT item_key, item_value FROM plugin_private_values").all();
    assert.deepEqual(rows.map(row => row.item_key), ["note"]);
    return JSON.parse(rows[0]!.item_value);
  };
  const grant = (enabled: boolean) => setServiceSwitch(h.host.permissions!.service, id, project_id, "model:invoke", enabled);
  const reconnect = () => withConnectorConnections(h.home, store => {
    const [model] = store.list("model-api");
    assert.ok(model);
    store.setEnabled(model.connection_id, false);
    store.setEnabled(model.connection_id, true);
  });
  const enable = async () => {
    const row = (await project.overview()).find(plugin => plugin.plugin_id === id);
    assert.ok(row?.uninstall_target);
    await h.web.post(`/projects/${project_id}/api/plugin-trust/installed/enable`, { plugin_id: id, expected_installation: projectInstallation(row.uninstall_target) });
  };
  return { requests, update, ask, db, stored, grant, reconnect, disable: () => project.disable(id), enable };
}

const submitted = (summary: string) => cogniaScriptedResponse({ name: "submit_answer", input: { summary } });
const initial = { revision: 1, text: original, drafts: [] };

// Only the provider's finish reason changes. The runtime has to carry that fact across the worker boundary.
async function cutShort(text: string) {
  const response = cogniaModelResponse(text);
  return new Response((await response.text()).replace('"stop_reason":"end_turn"', '"stop_reason":"max_tokens"'), { headers: response.headers });
}

// Only pause the worker's own beforeEffect after complete() has handed it the reply.
async function changeBeforeSave(f: Awaited<ReturnType<typeof installed>>, change: (text: string) => void | Promise<void>) {
  const entered = Promise.withResolvers<string>(), resume = Promise.withResolvers<void>();
  let preview: string | undefined;
  const pending = f.ask({
    on_progress(event) { if (event.stage === "answered") preview = event.text_delta; },
    async validate_authority() { if (preview !== undefined) { entered.resolve(preview); await resume.promise; } },
  });
  try {
    const text = await Promise.race([entered.promise, pending.then(() => assert.fail("the answer was saved before the change"))]);
    assert.deepEqual(f.stored(), initial);
    await change(text);
  } finally { resume.resolve(); }
  return pending;
}

for (const origin of ["Studio", "external"] as const) {
  test(`104-1a ${origin}: the installed worker gets one receipt per send on success and failure`, sandboxTimeout, async t => {
    const f = await installed(t, origin, n => n === 1 ? submitted("summary") : new Response(null, { status: 503 }));
    const receipts: {callId:string; outcome:string; kind:string; sequence:number}[][] = [];
    const ask = () => f.ask({ on_progress(event) {
      if (event.stage === "receipt") receipts.push(JSON.parse(event.text_delta!));
    } });
    await ask();
    await assert.rejects(ask(), { code: "plugin.model_failed" });
    assert.deepEqual(receipts.map(attempts => attempts.map(a => [a.outcome, a.kind, a.sequence])), [
      [["completed","first",1]], [["failed","first",1],["failed","retry",2],["failed","retry",3]],
    ]);
    assert.equal(receipts.flat().length, f.requests.length);
    assert.equal(new Set(receipts.flat().map(item => item.callId)).size, f.requests.length);
    assert.ok(receipts.flat().every(item => item.callId));
  });

  for (const succeeds of [true, false]) test(`104-1a ${origin}: a context retry keeps both Runs on ${succeeds ? "success" : "failure"}`, sandboxTimeout, async t => {
    const f = await installed(t, origin, n => n === 1
      ? Response.json({ error: { message: "The request exceeds the maximum context length." } }, { status: 400 })
      : succeeds ? cogniaModelResponse(JSON.stringify({ summary: "summary" })) : new Response(null, { status: 400 }));
    await f.update("Long original note. ".repeat(500) + "DATA_END");
    const attempts: { callId: string; outcome: string; run: string }[] = [];
    const pending = f.ask({ on_progress(event) {
      if (event.stage === "receipt") attempts.push(...JSON.parse(event.text_delta!));
    } });
    if (succeeds) await pending;
    else await assert.rejects(pending, { code: "plugin.model_failed" });
    assert.equal(f.requests.length, 2);
    assert.ok(wireText(f.requests[0]!).endsWith("DATA_END"));
    assert.ok(!wireText(f.requests[1]!).includes("DATA_END"));
    assert.deepEqual(attempts.map(a => a.outcome), ["failed", succeeds ? "completed" : "failed"]);
    assert.ok(attempts.every(a => a.callId && a.run));
    assert.equal(new Set(attempts.map(a => a.callId)).size, 2);
    assert.equal(new Set(attempts.map(a => a.run)).size, 2);
  });

  test(`104-1b T4 ${origin}: the registered instruction uses the original note and an edit after the answer survives the save`, sandboxTimeout, async t => {
    const summary = "待定：校对人", edited = "已由阿琳接手。";
    const f = await installed(t, origin, () => submitted(summary));
    const draft = { revision: 1, text: JSON.stringify({ summary }), value: { summary } };
    const result = await changeBeforeSave(f, async preview => {
      assert.equal(preview, draft.text);
      await f.update(edited);
      assert.deepEqual(f.stored(), { ...initial, revision: 2, text: edited });
    });
    assert.deepEqual(result, draft);
    assert.deepEqual(f.stored(), { revision: 2, text: edited, drafts: [draft] });
    assert.equal(f.requests.length, 1);
    assert.ok(wireSystem(f.requests[0]!).includes(instruction.body));
    assert.equal(wireText(f.requests[0]!), original);
  });

  test(`104-1b T4 ${origin}: reconnecting after the answer rejects the old save without regenerating`, sandboxTimeout, async t => {
    const f = await installed(t, origin, () => submitted("旧连接的回答"));
    await assert.rejects(changeBeforeSave(f, preview => {
      assert.equal(preview, JSON.stringify({ summary: "旧连接的回答" }));
      f.reconnect();
    }), { code: "actions.configuration_changed" });
    assert.deepEqual(f.stored(), initial);
    assert.equal(f.requests.length, 1);
  });

  for (const [change, code] of [
    ["cancel", "actions.cancelled"], ["revoke", "plugin.grant_denied"], ["disable", "extension_host.plugin_stopped"],
  ] as const) {
    test(`104-1b T4 ${origin}: ${change} while the model waits writes nothing and only a fresh call saves`, sandboxTimeout, async t => {
      const sent = Promise.withResolvers<void>(), dropped = Promise.withResolvers<void>(), reply = Promise.withResolvers<void>();
      const f = await installed(t, origin, async (number, signal) => {
        if (number === 1) {
          signal.addEventListener("abort", () => dropped.resolve(), { once: true });
          sent.resolve();
          await reply.promise;
          return submitted("旧回答");
        }
        return submitted("新回答");
      });
      const controller = new AbortController(), previews: string[] = [];
      const before = f.db.pragma("data_version", { simple: true });
      const pending = f.ask({ signal: controller.signal, on_progress: event => previews.push(event.stage) });
      const outcome = pending.then(() => null, (error: unknown) => error);
      try {
        await Promise.race([sent.promise, pending.then(() => assert.fail("the action returned before dispatch"))]);
        assert.equal(f.requests.length, 1);
        assert.deepEqual(f.stored(), initial);
        if (change === "cancel") controller.abort(new ActionError("actions.cancelled", "Cancelled", { text_key: "" }));
        if (change === "revoke") await f.grant(false);
        if (change === "disable") await f.disable();
        const error = await outcome;
        assert.ok(error instanceof Error && "code" in error, "the old action must fail");
        assert.equal(error.code, code);
        await dropped.promise;
        if (change === "revoke") await f.grant(true);
        if (change === "disable") await f.enable();
      } finally { reply.resolve(); }
      assert.equal(f.db.pragma("data_version", { simple: true }), before, "no commit in the installation's private library");
      assert.deepEqual(f.stored(), initial);
      assert.equal(f.requests.length, 1);
      const value = { summary: "新回答" }, draft = { revision: 1, text: JSON.stringify(value), value };
      assert.deepEqual(await f.ask(), draft);
      assert.deepEqual(f.stored(), { ...initial, drafts: [draft] });
      assert.deepEqual(previews, [], "the withdrawn call never handed over an answer");
      assert.equal(f.requests.length, 2);
    });
  }

  test(`104-1b T4 ${origin}: malformed and truncated structured answers reach the caller and storage verbatim`, sandboxTimeout, async t => {
    const invalid = "校对人尚未定。\n  请保留这段原话。", partial = '{"summary":"还没写完';
    const wrongType = { summary: 42 };
    const f = await installed(t, origin, number => {
      if (number === 1) return cogniaModelResponse(invalid);
      if (number === 2) return cogniaScriptedResponse({ name: "submit_answer", input: wrongType });
      return cutShort(partial);
    });
    const first = { revision: 1, text: invalid, json_invalid: true };
    assert.deepEqual(await f.ask(), first);
    assert.deepEqual(f.stored(), { ...initial, drafts: [first] });
    assert.equal(f.requests.length, 1);
    const second = { revision: 1, text: JSON.stringify(wrongType), json_invalid: true };
    assert.deepEqual(await f.ask(), second);
    assert.deepEqual(f.stored(), { ...initial, drafts: [first, second] });
    assert.equal(f.requests.length, 2);
    const cut = { revision: 1, text: partial, json_invalid: true, truncated: true };
    assert.deepEqual(await f.ask(), cut);
    assert.deepEqual(f.stored(), { ...initial, drafts: [first, second, cut] });
    assert.equal(f.requests.length, 3);
  });

  for (const binding of ["unchanged", "reconnected"] as const) {
    test(`104-1b T4 ${origin}: retain_for_retry after a failed SQLite save with the model ${binding} sends no new request`, sandboxTimeout, async t => {
      const partial = "已付费  但未写完";
      const f = await installed(t, origin, () => cutShort(partial));
      f.db.exec("CREATE TRIGGER fail_save BEFORE UPDATE ON plugin_private_values BEGIN SELECT RAISE(ABORT, 'note save interrupted'); END");
      try { await assert.rejects(f.ask(), /note save interrupted/); }
      finally { f.db.exec("DROP TRIGGER fail_save"); }
      assert.deepEqual(f.stored(), initial);
      assert.equal(f.requests.length, 1);
      if (binding === "reconnected") {
        f.reconnect();
        await assert.rejects(f.ask(), { code: "actions.configuration_changed" });
        assert.deepEqual(f.stored(), initial);
      } else {
        const draft = { revision: 1, text: partial, json_invalid: true, truncated: true };
        assert.deepEqual(await f.ask(), draft);
        assert.deepEqual(f.stored(), { ...initial, drafts: [draft] });
      }
      assert.equal(f.requests.length, 1);
    });
  }
}
