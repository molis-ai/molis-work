import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { PluginHostExecutor } from "@molis-ai/molis-work-app-local-host";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { bindActionClient, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { PPT_ACTION_PERMISSIONS, PPT_PLUGIN_ID, pptActions } from "@molis-ai/molis-work-plugin-ppt";
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { openTestHome } from "./fixtures/test-home.js";

const outline = { title: "Review", slides: [
  { title: "Progress", bullets: ["Draft ready", "Review in progress"], notes: "First line\nSecond line" },
  { title: "Next steps", bullets: ["Share the plan"], notes: "" },
] };

// Pause only PPT's own beforeEffect. The Runtime uses the original caller for its model checks,
// including delivery. PPT calls this one before dispatch and again when preparing the write.
function pauseOutlineWrite(t: TestContext, sent: () => boolean) {
  const ready = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const start = PluginHostExecutor.prototype.start;
  t.mock.method(PluginHostExecutor.prototype, "start", async function (this: PluginHostExecutor, ...args: Parameters<typeof start>) {
    const result = await start.apply(this, args);
    if (args[0].manifest.plugin_uuid !== PPT_PLUGIN_ID) return result;
    const actions = result.contribution.actions!.map((action): ActionHandlerBinding => {
      if (action.capability_id !== pptActions.outlineAi.capability_id) return action;
      return { ...action, handle(caller, input) {
        const beforeEffect = async () => {
          if (sent()) { ready.resolve(); await release.promise; }
          await caller.beforeEffect();
        };
        return action.handle({ ...caller, beforeEffect }, input);
      } };
    });
    return { ...result, contribution: { ...result.contribution, actions } };
  });
  return { ready: ready.promise, release: release.resolve };
}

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
