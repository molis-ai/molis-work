import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { openHomePluginStore, openProjectVersionStores, pluginPackageText, startPartitionPluginInstance } from "@molis-ai/molis-work-app-local-host";
import { createImagesPlugin, imagesActions as actions, imagesManifest } from "@molis-ai/molis-work-plugin-images";
import { IMAGE_PNG, imageRuntimeFixture, imageTerminal } from "./fixtures/images-runtime.js";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { preinstalledEntry } from "./fixtures/preinstalled-fixture.js";

// A new activation recovers running rows as interrupted. Keep the original job's authority
// live during the handover so that the changed job itself has to stop the old file writer.
async function recoverInAnotherInstance(f: Awaited<ReturnType<typeof imageRuntimeFixture>>, id: string) {
  const projectId = "project-a", { store, scope } = await f.start(projectId);
  const installs = openHomePluginStore(f.home), actionsPort = pluginActions(installs, projectId);
  try {
    const next = await startPartitionPluginInstance({
      homeDirectory: f.home, projectId, actorId: LOCAL_PERSON_ACTOR_ID, store, ...openProjectVersionStores(store), actions: actionsPort,
    }, scope, [{ ...preinstalledEntry(installs.db, createImagesPlugin()), localePacks: () => pluginPackageText(imagesManifest) }], installs.db);
    try {
      return await actionsPort.client.invoke(f.caller(), actions.get, { id });
    } finally { await next.stop(); }
  } finally { installs.db.close(); }
}

for (const change of ["cancel", "recover in another instance"] as const) {
  test(`104-1b T5 Images: ${change} after the picture arrives and before file creation`, { timeout: 30_000 }, async t => {
    const cancelled = change === "cancel";
    const writing = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>(), finished = Promise.withResolvers<void>();
    let pause = true, writerStillAuthorized = false;
    const f = await imageRuntimeFixture(t, { context: context => {
      if (context.project_id !== "project-a") return context;
      const services = context.services!, files = services.ownerFiles!, background = services.background!;
      return { ...context, services: { ...services,
        background: { ...background, start: (work, options) => background.start(async control => {
          try { return await work(control); } finally { finished.resolve(); }
        }, options) },
        ownerFiles: { ...files, write: run => files.write(async writer => {
          if (pause) {
            pause = false;
            writing.resolve();
            await resume.promise;
            // The real writer checks the original call and grants at every operation.
            if (!cancelled) {
              writer.list("assets");
              writerStillAuthorized = true;
            }
          }
          return run(writer);
        }) },
      } };
    } });
    const client = f.client(), { connection } = await f.connection();
    const input = { request_id: "first", connection_id: connection.id, prompt: "纸雕  狐狸\n夜色" };
    const { job } = await client.invoke(actions.start, input), { id } = job;
    const stored = () => {
      const db = new DatabaseSync(f.library(), { readOnly: true });
      try { return db.prepare("SELECT id, request_id, prompt, status, images_json, error, finished_at FROM jobs").all().map(row => ({ ...row })); }
      finally { db.close(); }
    };
    const status = cancelled ? "cancelled" : "interrupted", error = cancelled ? "" : "interrupted";
    const row = { id, request_id: input.request_id, prompt: input.prompt, images_json: "[]" };
    try {
      await Promise.race([writing.promise, finished.promise.then(() => assert.fail("generation ended before reaching the file writer"))]);
      assert.deepEqual(f.calls, [{ model: f.input.model, prompt: input.prompt }]);
      assert.deepEqual(f.assets(), []);
      assert.deepEqual(stored(), [{ ...row, status: "running", error: "", finished_at: null }]);
      const { job: ended } = cancelled ? await client.invoke(actions.cancel, { id }) : await recoverInAnotherInstance(f, id);
      assert.equal(ended.status, status);
      assert.ok(ended.finished_at);
      const expected = [{ ...row, status, error, finished_at: ended.finished_at }];
      assert.deepEqual(stored(), expected);
      resume.resolve();
      await finished.promise;
      if (!cancelled) assert.equal(writerStillAuthorized, true, "the old call still had file access when it resumed");
      assert.deepEqual(f.assets(), [], "the old execution left no file even before startup cleanup");
      assert.deepEqual(stored(), expected);
      assert.deepEqual((await client.invoke(actions.get, { id })).job, ended);

      await f.platform.runtime.stop(f.supervisor.installation(imagesManifest.plugin_uuid)!.install_id);
      await f.platform.supervisor.restart(imagesManifest.plugin_uuid);
      assert.deepEqual((await client.invoke(actions.start, input)).job, ended, "replay returns the same terminal job");
      const due = { source: "plugin" as const, entry_key: `job:${id}`, due_at: new Date().toISOString(), late: true };
      assert.deepEqual(await f.platform.deliverDue(imagesManifest.plugin_uuid, due), cancelled ? {} :
        { reminder: { channel_id: "unfinished", title: input.prompt, interrupted: true, open: { surface: imagesManifest.plugin_uuid, id } } });
      assert.deepEqual(stored(), expected);
      assert.deepEqual(f.assets(), []);
      assert.equal(f.calls.length, 1);

      const fresh = await client.invoke(actions.start, { ...input, request_id: "explicit" });
      const saved = await imageTerminal(client, fresh.job.id);
      assert.equal(saved.status, "succeeded");
      assert.equal(saved.images.length, 1);
      assert.deepEqual(f.assets(), [saved.images[0]!.filename]);
      assert.equal((await client.invoke(actions.image, { id: saved.id, image_id: saved.images[0]!.id })).base64, IMAGE_PNG);
      assert.deepEqual((await client.invoke(actions.get, { id })).job, ended);
      assert.equal(f.calls.length, 2);
    } finally { resume.resolve(); }
  });
}
