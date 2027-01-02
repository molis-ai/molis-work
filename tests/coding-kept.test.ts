import assert from "node:assert/strict";
import test from "node:test";
import { DEMO_PROJECT_ID } from "@molis-ai/molis-work-app-local-host/testing";
import { ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { CODING_CHANGESET_TYPE, CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { codingSdkRuntime } from "./fixtures/coding-sdk-runtime.js";

test("Coding can find the last archived conversation or a saved result even with only the empty composer", async t => {
  const f = await codingSdkRuntime(t);
  const state = async () => {
    const response = await f.call("/state");
    assert.equal(response?.status, 200);
    return response!.body as { sessions: { session_id: string; unstarted?: string }[]; show_kept: boolean };
  };
  assert.equal((await state()).show_kept, false);
  assert.equal((await f.call("/sessions", {}))?.status, 200);
  const fresh = await state();
  assert.deepEqual(fresh.sessions.map(row => row.unstarted), ["empty"]);
  assert.equal(fresh.show_kept, false);

  const origin = { session_id: "saved", runtime_session_id: "prior", workspace_id: "work", workspace_name: "Workspace" };
  const { store } = f;
  const processItems = new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: id => store.eventCursor(id) });
  const { artifact } = processItems.commands.registerVersion({
    project_id: DEMO_PROJECT_ID, actor_id: "web-user", producer: { plugin_id: CODING_PLUGIN_ID },
    artifact_id: "coding-changeset:saved:r", version: 1, schema_version: 1, artifact_type_id: CODING_CHANGESET_TYPE,
    content: { kind: "inline", payload: { scope: "run-frozen", run_id: "r", applied: false, files: [], origin, coverage: "text-reviews" } },
  });
  const results = await f.call("/artifacts");
  assert.equal(results?.status, 200);
  const versions = (results!.body as { artifacts: { reference: { version_uuid: string } }[] }).artifacts;
  assert.deepEqual(versions.map(row => row.reference.version_uuid), [artifact.version_uuid]);
  assert.equal((await state()).show_kept, true);
  processItems.commands.archiveVersion({ project_id: DEMO_PROJECT_ID, actor_id: "web-user", version_uuid: artifact.version_uuid });
  assert.equal((await state()).show_kept, false);

  await f.create("last");
  assert.equal((await f.call("/sessions/last", { draft: "not sent", expected_input_revision: 0 }, "PATCH"))?.status, 200);
  assert.equal((await f.call("/sessions/last", { archive: true }, "PATCH"))?.status, 200);
  const archived = await state();
  assert.deepEqual(archived.sessions, fresh.sessions);
  assert.equal(archived.show_kept, true);
  assert.equal((await f.call("/sessions/last", { archive: false }, "PATCH"))?.status, 200);
  assert.ok((await state()).sessions.some(row => row.session_id === "last"));
  assert.equal(((await f.call("/sessions/last"))?.body as { draft: string }).draft, "not sent");
});
