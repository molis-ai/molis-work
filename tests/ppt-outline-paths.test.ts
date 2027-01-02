import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { PluginHostExecutor } from "@molis-ai/molis-work-app-local-host/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { PPT_ACTION_PERMISSIONS, PPT_DATABASE, PPT_PLUGIN_ID, PptStore, createPptActionHandlers, pptActions, pptManifest } from "@molis-ai/molis-work-plugin-ppt";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { openTestHome } from "./fixtures/test-home.js";

const outline = { title: "Review", slides: [
  { title: "Progress", bullets: ["Draft ready", "Review in progress"], notes: "First line\nSecond line" },
  { title: "Next steps", bullets: ["Share the plan"], notes: "" },
] };

// Pause PPT's own database write once the answer is in: after the platform's first checks, before its last ones.
function pauseOutlineWrite(t: TestContext, sent: () => boolean) {
  const ready = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const start = PluginHostExecutor.prototype.start;
  t.mock.method(PluginHostExecutor.prototype, "start", async function (this: PluginHostExecutor, ...args: Parameters<typeof start>) {
    const [definition, ...rest] = args;
    if (definition.manifest.plugin_uuid !== PPT_PLUGIN_ID) return start.apply(this, args);
    let paused = false;
    return start.call(this, { ...definition, start(context) {
      const services = context.services!, database = services.database!;
      return definition.start({ ...context, services: { ...services, database: { ...database, transaction: (write, options) => database.transaction(write, { before: async () => {
        await options?.before?.();
        if (!paused && sent()) { paused = true; ready.resolve(); await release.promise; }
      } }) } } });
    } }, ...rest);
  });
  return { ready: ready.promise, release: release.resolve };
}

test("a deleted presentation cannot send text to the model, even with a read version", async t => {
  const env = await openTestHome(t, { host: { completeText: undefined } });
  const { requests } = await recordingTextModel(t, env.home, () => JSON.stringify(outline), env.withCatalog);
  const { reference, project_id } = await env.createProject("Outline", [PPT_PLUGIN_ID]);
  const bound = bindActionClient(env.host.actionClient(reference), () => ({ actor_id: "web-user", project_id, audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: PPT_ACTION_PERMISSIONS }));
  const { presentation } = await bound.invoke(pptActions.create, { title: "Original" });
  await bound.invoke(pptActions.delete, { id: presentation.id });
  await assert.rejects(bound.invoke(pptActions.outlineAi, { id: presentation.id, read_version: presentation.version, text: "Private notes" }), { code: "ppt.not_found" });
  assert.equal(requests.length, 0);
});

test("a presentation deleted while reading its source or checking access cannot dispatch an outline", async t => {
  const db = memoryPluginDatabase(PPT_DATABASE.schema);
  t.after(() => db.close());
  const project = "isolated-test-project";
  const store = new PptStore({ ...db, run: (sql, args = []) => db.raw.prepare(sql).run(...args) }, project);
  const action = pptManifest.actions!.find(item => item.capability_id === pptActions.outlineAi.capability_id)!;
  for (const when of ["reading", "checking"]) {
    const deck = store.create({ title: "Slides" });
    let checks = 0;
    const handlers = createPptActionHandlers({
      ...ownPartitionStores<PptStore>(run => run(store)),
      async readPage() {
        if (when === "reading") store.delete(deck.id);
        return { title: "Page", body: "Notes" };
      },
      async complete(_prompt, options) {
        await options.beforeDispatch?.();
        assert.fail("the model must not receive material for a deleted presentation");
      },
    });
    const { boundActions } = createIsolatedPluginHarness({
      defaultCaller: { actor_id: "user", project_id: project, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: PPT_ACTION_PERMISSIONS },
      plugins: [{
        id: PPT_PLUGIN_ID,
        actions: [{ ...action, provider: { provider_id: PPT_PLUGIN_ID, kind: "plugin", title: pptManifest.name }, availability: { available: true } }],
        invoke: (ref, input, caller) => handlers.find(handler => handler.capability_id === ref.capability_id)!
          .handle({ ...caller, beforeEffect: async () => { ++checks; if (when === "checking") store.delete(deck.id); } }, input),
      }],
    });
    await assert.rejects(boundActions.invoke(pptActions.outlineAi, { id: deck.id, read_version: deck.version, page_id: "page" }), { code: "ppt.not_found" });
    assert.equal(checks, 1);
  }
});

for (const edit of [true, false]) {
  test(`104-1b T1 PPT outline ${edit ? "appends after an edit between answer and commit" : "replaces the unchanged deck"}`, { timeout: 60_000 }, async t => {
    const env = await openTestHome(t, { host: { completeText: undefined } });
    const { requests } = await recordingTextModel(t, env.home, () => JSON.stringify(outline), env.withCatalog);
    const gate = pauseOutlineWrite(t, () => requests.length > 0);
    const { reference, project_id } = await env.createProject("Outline", [PPT_PLUGIN_ID]);
    const bound = bindActionClient(env.host.actionClient(reference), () => ({ actor_id: "web-user", project_id, audience: "user",
      principal: { kind: "human", entry: "workbench" }, permissions: PPT_ACTION_PERMISSIONS }));
    const { presentation: { id } } = await bound.invoke(pptActions.create, { title: "Original" });
    const { presentation: before } = await bound.invoke(pptActions.update, { id, slides: [{ title: "First draft", bullets: ["Pending"] }] });
    const pending = bound.invoke(pptActions.outlineAi,
      { id, read_version: before.version, text: "Summarize progress and next steps.", replace: true });
    const manual = { title: "Revised opening", bullets: ["Keep  this"], notes: "Private notes" };
    try {
      await Promise.race([gate.ready, pending.then(() => assert.fail("expected the outline write to wait"))]);
      assert.equal(requests.length, 1);
      assert.deepEqual((await bound.invoke(pptActions.get, { id })).presentation, before);
      if (edit) {
        const { presentation } = await bound.invoke(pptActions.update, { id, read_version: before.version, title: "Edited by hand",
          slides: [{ id: before.slides[0]!.id, ...manual }] });
        assert.equal(presentation.version, before.version + 1);
      }
    } finally { gate.release(); }
    const result = await pending;
    const { presentation: saved } = await bound.invoke(pptActions.get, { id });
    assert.equal(requests.length, 1);
    assert.equal(result.slide_count, outline.slides.length);
    assert.deepEqual(saved, result.presentation);
    assert.equal(saved.version, before.version + (edit ? 2 : 1));
    assert.equal(saved.title, edit ? "Edited by hand" : "Original");
    if (edit) assert.equal(saved.slides[0]!.id, before.slides[0]!.id);
    assert.deepEqual(saved.slides.map(({ title, bullets, notes }) => ({ title, bullets, notes })),
      edit ? [manual, ...outline.slides] : outline.slides);
  });
}

test("104-1b T3 PPT outline: the model connection changes after the answer, so that outline is refused and nothing is asked again", { timeout: 60_000 }, async t => {
  const env = await openTestHome(t, { host: { completeText: undefined } });
  const { requests } = await recordingTextModel(t, env.home, () => JSON.stringify(outline), env.withCatalog);
  const gate = pauseOutlineWrite(t, () => requests.length === 1);
  const { reference, project_id } = await env.createProject("Outline", [PPT_PLUGIN_ID]);
  const bound = bindActionClient(env.host.actionClient(reference), () => ({ actor_id: "web-user", project_id, audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: PPT_ACTION_PERMISSIONS }));
  const { presentation: { id } } = await bound.invoke(pptActions.create, { title: "Original" });
  const { presentation: before } = await bound.invoke(pptActions.update, { id, slides: [{ title: "First draft", bullets: ["Pending"] }] });
  const ask = () => bound.invoke(pptActions.outlineAi, { id, read_version: before.version, text: "Summarize progress and next steps.", replace: true });
  const pending = ask();
  try {
    await Promise.race([gate.ready, pending.then(() => assert.fail("expected the outline write to wait"))]);
    // The answer is in; before it is written the person reconnects the model.
    withConnectorConnections(env.home, store => {
      const connection = store.list("model-api")[0]!;
      store.setEnabled(connection.connection_id, false);
      store.setEnabled(connection.connection_id, true);
    });
  } finally { gate.release(); }
  await assert.rejects(pending, { code: "actions.configuration_changed" });
  assert.equal(requests.length, 1, "the refused outline is not asked for again");
  assert.deepEqual((await bound.invoke(pptActions.get, { id })).presentation, before);
  const result = await ask();
  assert.equal(requests.length, 2);
  assert.equal(result.slide_count, outline.slides.length);
});
