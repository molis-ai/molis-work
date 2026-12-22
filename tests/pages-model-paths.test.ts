import assert from "node:assert/strict";
import test from "node:test";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { bindActionClient, pinProvider } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabase, PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPagesPlugin, PAGES_ACTION_PERMISSIONS, PAGES_PLUGIN_ID, pagesActions, PagesStore } from "@molis-ai/molis-work-plugin-pages";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { partitionInstallation, person } from "./fixtures/home-runtime.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { openTestHome } from "./fixtures/test-home.js";

const generation = { request_id: "minutes", request_hash: "meeting", title: "Minutes", instructions: "Summarize the decisions.",
  inputs: [{ entry_plugin_uuid: builtinPluginUuid("inbox"), entry_id: "entry", item_id: "item", revision: 1,
    title: "Meeting", body: "Launch on Friday.", url: null, source_label: "Inbox", captured_at: "initial", provenance: [] }] };

async function generationAtSave(t: test.TestContext) {
  const plugin = createPagesPlugin();
  const atSave = Promise.withResolvers<PluginDatabase>(), resume = Promise.withResolvers<void>();
  let pause = false;
  // The first transaction starts the generation. Pause the next write only after the real model service has returned.
  const fixture: PluginDefinition = { ...plugin, manifest: { ...plugin.manifest, plugin_uuid: testPluginUuid("pages-generation") },
    async start(context) {
      const services = context.services!, database = services.database!, model = services.model!;
      return plugin.start({ ...context, services: { ...services,
        model: { ...model, async complete(prompt, options) {
          const reply = await model.complete(prompt, options);
          pause = true;
          return reply;
        } },
        database: { ...database, transaction: (beforeEffect, write) => database.transaction(async () => {
          await beforeEffect();
          if (pause) { pause = false; atSave.resolve(database); await resume.promise; }
        }, write) },
      } });
    },
  };
  const f = await openTestHome(t, { host: { completeText: undefined, pluginFixtures: { project: [fixture] } }, catalogPolicy: false });
  const { requests } = await recordingTextModel(t, f.home, () => "Old answer", f.withCatalog);
  const { reference, project_id } = await f.createProject("Minutes");
  const client = bindActionClient(f.host.actionClient(reference), () => person(PAGES_ACTION_PERMISSIONS, project_id));
  const { provider } = (await client.discover()).find(view => view.provider.plugin_id === fixture.manifest.plugin_uuid)!;
  const actions = pinProvider(pagesActions, provider.provider_id);
  const receipt = async () => (await client.invoke(actions.generation, { request_id: generation.request_id })).record;
  const documents = async () => (await client.invoke(actions.list, {})).items;
  const pending = client.invoke(actions.generate, generation);
  const db = await Promise.race([atSave.promise, pending.then(() => assert.fail("Generation skipped the save"))]);
  return { home: f.home, requests, client, actions, receipt, documents, pending, db, project_id, resume: resume.resolve };
}

for (const state of ["running", "edited"] as const) {
  test(`104-1b T1 Pages cannot claim or overwrite a newer ${state} generation after the model answers`, async t => {
    const { requests, client, actions, receipt, documents, pending, db, project_id, resume } = await generationAtSave(t);
    try {
      assert.equal(requests.length, 1);
      const first = await receipt();
      assert.ok(first && first.status === "running");
      assert.deepEqual(await documents(), []);
      // Another instance has its own attempt map. Recover the expired lease without making the first call wait three minutes.
      const next = await db.transaction(async () => {}, tx => {
        const other = new PagesStore(tx, project_id);
        assert.equal(other.recoverExpiredGenerations(Date.parse(first.updated_at) + 181_000), 1);
        return other.beginGeneration(first);
      });
      assert.equal(next.status, "running");
      assert.notEqual(next.updated_at, first.updated_at);
      if (state === "running") {
        resume();
        await assert.rejects(pending, { code: "pages.unavailable" });
        assert.deepEqual(await receipt(), next);
        assert.deepEqual(await documents(), []);
      } else {
        const saved = await db.transaction(async () => {}, tx => new PagesStore(tx, project_id).completeGeneration(next,
          { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "New answer" }] }] }));
        const { document } = await client.invoke(actions.update, { id: saved.id, title: "Approved", markdown: "Launch on Monday." });
        assert.equal(document.version, saved.version + 1);
        assert.equal(document.title, "Approved");
        assert.ok(JSON.stringify(document.body).includes("Launch on Monday."));
        const completed = await receipt();
        assert.equal(completed?.status, "completed");
        assert.equal(completed?.document_id, document.id);
        resume();
        const late = await pending;
        assert.deepEqual(await receipt(), completed);
        assert.deepEqual(await documents(), [document]);
        assert.deepEqual(late, { document, replayed: true });
      }
      assert.equal(requests.length, 1);
    } finally { resume(); }
  });
}

test("104-1b T3 Pages cannot save an answer after the model connection was disabled and re-enabled", async t => {
  const { home, requests, receipt, documents, pending, resume } = await generationAtSave(t);
  try {
    const first = await receipt();
    assert.equal(first?.status, "running");
    withConnectorConnections(home, store => {
      const connection = store.list("model-api")[0]!;
      store.setEnabled(connection.connection_id, false);
      store.setEnabled(connection.connection_id, true);
    });
    resume();
    await assert.rejects(pending, { code: "actions.configuration_changed" });
    assert.deepEqual(await receipt(), first);
    assert.deepEqual(await documents(), []);
    assert.equal(requests.length, 1);
  } finally { resume(); }
});

for (const mode of ["cancel", "disable", "revoke"] as const) {
  test(`104-1b T2 Pages writing assistant refuses the pending candidate on ${mode} and accepts a fresh request`, async t => {
    const f = await openTestHome(t, { host: { completeText: undefined } });
    const sent = Promise.withResolvers<void>(), answer = Promise.withResolvers<string>();
    const model = await recordingTextModel(t, f.home, () => {
      if (model.requests.length > 1) return "Fresh candidate";
      sent.resolve();
      return answer.promise;
    }, f.withCatalog);
    const project = await f.createProject("Writing", [PAGES_PLUGIN_ID]);
    const client = f.host.actionClient(project.reference), caller = person(PAGES_ACTION_PERMISSIONS, project.project_id);
    const bound = bindActionClient(client, () => caller);
    const text = "Keep  these words.";
    const { document } = await bound.invoke(pagesActions.create, { title: "Draft", markdown: text });
    const documents = async () => (await bound.invoke(pagesActions.list, {})).items;
    const input = { id: document.id, command: "rewrite", text } as const;
    const { platform } = await partitionInstallation(f.host, project, PAGES_PLUGIN_ID);
    const controller = new AbortController();
    const pending = client.invoke({ ...caller, signal: controller.signal }, pagesActions.ai, input);
    try {
      await Promise.race([sent.promise, pending.then(() => assert.fail("No writing request reached the model"))]);
      assert.equal(model.requests.length, 1);
      // Restore access before letting the late answer out. Only a new invocation can use the restored authority.
      if (mode === "cancel") controller.abort();
      else if (mode === "disable") {
        platform.supervisor.revoke(PAGES_PLUGIN_ID);
        await platform.supervisor.settle(PAGES_PLUGIN_ID);
        assert.equal((await platform.supervisor.enable(PAGES_PLUGIN_ID)).status, "running");
      } else {
        const grant = (enabled: boolean) => setServiceSwitch(f.host.permissions!.service, PAGES_PLUGIN_ID, project.project_id, "model:invoke", enabled);
        await grant(false);
        await grant(true);
      }
    } finally { answer.resolve("Rejected candidate"); }
    await assert.rejects(pending, mode === "cancel" ? { name: "AbortError" }
      : { code: mode === "disable" ? "extension_host.plugin_stopped" : "plugin.grant_denied" });
    assert.deepEqual(await documents(), [document]);
    assert.equal(model.requests.length, 1);
    assert.equal((await bound.invoke(pagesActions.ai, input)).text, "Fresh candidate");
    assert.equal(model.requests.length, 2);
    assert.deepEqual(await documents(), [document]);
  });
}
