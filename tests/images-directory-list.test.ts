import assert from "node:assert/strict";
import test from "node:test";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";
import { IMAGES_DATABASE, ImagesService, createImagesActionHandlers, imagesActions, imagesManifest, type ImageJob } from "../plugins/native/images/dist/index.js";
import { ImagesStore } from "../plugins/native/images/dist/store.js";

test("the directory opens jobs newest first and marks only a live generation as running", async t => {
  const database = memoryPluginDatabase(IMAGES_DATABASE.schema);
  const projectId = "images-test", prompt = "Mountain light\n" + "mist ".repeat(24) + "at dawn";
  const service = new ImagesService({
    projectId, database,
    get imageGeneration() { return assert.fail("listing must not start a generation"); },
    get files() { return assert.fail("listing does not read image files"); },
    get background() { return assert.fail("listing must not start a job"); },
  });
  t.after(() => { service.close(); database.close(); });
  await database.transaction(tx => {
    const store = new ImagesStore(tx, projectId);
    const job = { project_id: projectId, connection_id: "c", connection_name: "Studio", api_format: "openai-images", model: "m",
      size: "", aspect_ratio: "", status: "running", images: [], error: "", finished_at: null } satisfies Partial<ImageJob>;
    store.insertJob({ ...job, id: "new", request_id: "r1", prompt, created_at: "2026-01-02T00:00:00Z" }, "h1", []);
    store.insertJob({ ...job, id: "old", request_id: "r2", prompt: "Lake", created_at: "2026-01-01T00:00:00Z" }, "h2", []);
    store.finish("old", "cancelled", [], "");
  });

  const id = imagesManifest.plugin_uuid;
  const action = imagesManifest.actions!.find(item => item.capability_id === "images.directory.list")!;
  const handlers = createImagesActionHandlers({ service: () => service });
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: "reader", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["images:read"] },
    plugins: [{
      id, actions: [{ ...action, provider: { provider_id: id, kind: "plugin", title: imagesManifest.name }, availability: { available: true } }],
      invoke: (ref, input, caller) => handlers.find(handler => handler.capability_id === ref.capability_id)!
        .handle({ ...caller, beforeEffect: async () => assert.fail("listing must not write") }, input),
    }],
  });
  const tools = { page: "directory", search: { key: "common.directory-list.search" },
    filters: [{ id: "state", label: { key: "common.directory-list.state" }, choices: [
      { value: "all", label: { key: "common.directory-list.all" } },
      { value: "running", label: { key: "common.directory-list.running" } },
    ] }] };
  const list = () => boundActions.invoke(imagesActions.directoryList, { limit: 2 });
  assert.deepEqual(await list(), { tools,
    sections: [{ rows: [
    { id: "new", title: prompt, kind: "image_job", state: "running" }, { id: "old", title: "Lake", kind: "image_job" },
  ] }], more: 0 });
  await service.recover({ beforeEffect: async () => {} });
  assert.deepEqual(await list(), { tools,
    sections: [{ rows: [{ id: "new", title: prompt, kind: "image_job" }, { id: "old", title: "Lake", kind: "image_job" }] }], more: 0 });
});
