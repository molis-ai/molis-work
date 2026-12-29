import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionAudience, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { IMAGES_ACTION_PERMISSIONS, imagesActions, IMAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-images";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { partitionLibraryFile } from "./fixtures/plugin-home-stores.js";
import { prepareModelSettings, saveImageService } from "./fixtures/image-services.js";

import { simulatedPrincipal } from "./fixtures/principals.js";
// AI entry inventory 7.4: an action that cannot work for want of a model or a connection says so in the directory, so the
// Assistant sees the reason before it calls. The directory says so to the Assistant, MCP clients, workflows and plugins; the
// person's own page keeps its own handling (a message is still saved, a stopped run is still recorded, the chosen connection
// still gets its own reason), so what it does without a model does not change.
const AGENT: ActionAudience = "agent", USER: ActionAudience = "user";
async function fixture(t: test.TestContext) {
  const previousBackend = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file"; resetSecretStoreCache();
  const home = await mkdtemp(join(tmpdir(), "model-unavailable-"));
  await prepareModelSettings(home);
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin" });
  t.after(async () => {
    await host.close(); resetSecretStoreCache();
    if (previousBackend === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = previousBackend;
    await rm(home, { recursive: true, force: true });
  });
  const ref = molisWorkHostProjectReference({ databasePath: join(home, "a.sqlite"), projectId: "a" });
  const caller = (projectId: string | null, audience: ActionAudience): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: projectId, audience, principal: simulatedPrincipal(audience, LOCAL_PERSON_ACTOR_ID),
    permissions: [...IMAGES_ACTION_PERMISSIONS] });
  const availability = async (capabilityId: string, audience: ActionAudience) =>
    (await host.inspectActions(caller("a", audience), ref)).find(view => view.capability_id === capabilityId)!.availability;
  const project = (audience: ActionAudience) => bindActionClient(host.actionClient(ref), () => caller("a", audience));
  return { home, availability, project };
}

test("generating an image is unavailable to the Assistant until an image model can be used, and follows its key", async t => {
  const f = await fixture(t);
  const none = await f.availability(imagesActions.start.capability_id, AGENT);
  assert.partialDeepStrictEqual(none, { available: false, code: "actions.model_required", text_key: "images.error.service-required" });
  await assert.rejects(f.project(AGENT).invoke(imagesActions.start, { request_id: "r1", prompt: "x" }),
    { code: "actions.model_required", text_key: "images.error.service-required", recovery: "open_model_settings" });
  assert.deepEqual(await f.availability(imagesActions.start.capability_id, USER), { available: true }, "the person's page still gets the chosen model's own reason");

  // Only a keyed HTTPS service makes pictures (S-60): one without a key, or a keyless one on this machine, leaves generating unavailable.
  const remote = { provider_id: "remote-images", name: "Remote", base_url: "https://images.example.com/v1", model: "m" };
  await saveImageService(f.home, { ...remote, key: null });
  assert.equal((await f.availability(imagesActions.start.capability_id, AGENT)).available, false, "a remote service with no key is not usable");
  await saveImageService(f.home, { provider_id: "local-images", name: "Local", base_url: "http://127.0.0.1:9/v1", model: "m", key: "local-image-key" });
  assert.equal((await f.availability(imagesActions.start.capability_id, AGENT)).available, false, "no plain-HTTP local service makes generating usable");

  // A key makes the remote service usable; disconnecting it takes that away again.
  const { account } = await saveImageService(f.home, { ...remote, key: "declared-image-key" });
  assert.deepEqual(await f.availability(imagesActions.start.capability_id, AGENT), { available: true });
  withConnectorConnections(f.home, store => store.disconnect(account));
  assert.equal((await f.availability(imagesActions.start.capability_id, AGENT)).available, false);
});

test("W5-01-IMGPORT-01 Images startup opens its owned store; directory availability does not write business data", async t => {
  const f = await fixture(t);
  await f.availability(imagesActions.start.capability_id, AGENT);
  const path = partitionLibraryFile(f.home, "a", IMAGES_PLUGIN_ID);
  assert.ok(existsSync(path), "the partition's instance opens and recovers Images before publishing its actions");
  const contents = () => [path, path + "-wal"].map(file => existsSync(file) ? readFileSync(file) : null);
  const before = contents();
  for (const audience of ["agent", "mcp", "workflow", "plugin", "user"] as const) await f.availability(imagesActions.start.capability_id, audience);
  assert.deepEqual(contents(), before, "directory reads never change Images' store or write-ahead log");
});
