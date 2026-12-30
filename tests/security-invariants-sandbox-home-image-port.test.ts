import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionDefinition, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginImageGenerationClient, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { pluginImageGenerationFor } from "@molis-ai/molis-work-app-local-host/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { modelProvidersChanged } from "@molis-ai/molis-work-service-models";
import { runInPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime/testing";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { type ImageServiceInput, prepareModelSettings, removeImageService, saveImageService } from "./fixtures/image-services.js";
import { IMAGE_PNG } from "./fixtures/images-runtime.js";
import { httpsImageProvider } from "./fixtures/https-image-provider.js";

// BL-491 (S-60): the Host's side of a plugin's image generation, the same for every plugin. The person sets image services up in the model
// settings; a plugin names one of their models and is told its name, its format and whether it can be used, never its address, key or
// connection. The Host sends the request, by the address and with the key the person saved together, so no plugin can choose where a key goes.
// Pictures crossing to a plugin's code in the ExtensionHost are tests/security-invariants-sandbox-image-ranges.test.ts.

const PLUGIN = "671e70a3-14c9-4dd3-9705-e1e3fd09b5ce", KEY = "fixture-image-port-key";
const refused = (code: string) => (error: unknown) => (error as { code?: string } | undefined)?.code === code;
const IMAGE = { generate_permission: "image:generate" } as const;

/** A Manifest that declares image generation, with `permissions` declared (both by default). */
function imageManifest(permissions: readonly string[] = [IMAGE.generate_permission, "model:invoke"]): PluginManifest {
  return { plugin_uuid: PLUGIN, name: "image port", publisher: { publisher_id: "example" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }], permissions: permissions.map(permission => ({ permission, reason: "probe" })),
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [],
    image_generation: IMAGE } as PluginManifest;
}

function platformHome(directory: string): Parameters<typeof pluginImageGenerationFor>[0] {
  return { directory, completeText: () => undefined, consents: new MemoryPluginConsentLedger(),
    assertStorageOwner: () => { throw new Error("no step here takes the Home's storage owner"); }, storedServiceAllows: () => undefined };
}

const context: PluginStartContext = { install_id: "image-port", installation_generation: "1", provider_id: "image-port", plugin_id: PLUGIN, deployment: "local",
  grants: [IMAGE.generate_permission, "model:invoke"], requireGrant: () => {} };

test("BL-491 a Manifest that declares image generation without the permission it names, or without model:invoke, is refused where it is used", () => {
  const home = platformHome(tmpdir()), start: PluginDefinition["start"] = async () => ({ views: [], actions: [] });
  for (const missing of [IMAGE.generate_permission, "model:invoke"]) {
    const manifest = imageManifest([IMAGE.generate_permission, "model:invoke"].filter(item => item !== missing));
    assert.throws(() => pluginImageGenerationFor(home, { manifest, start }, context, manifest.image_generation, () => {}), refused("plugin.declaration_invalid"), missing);
  }
  assert.equal(pluginImageGenerationFor(home, { manifest: imageManifest(), start }, context, undefined, () => {}), undefined, "a plugin that declares no image generation is given no client");
});

/** A Home with an inference owner and HTTPS providers on this machine, and the image client the Host builds for a plugin that declared generation. */
async function rig(t: test.TestContext) {
  const previous = process.env.MOLIS_WORK_SECRET_BACKEND; process.env.MOLIS_WORK_SECRET_BACKEND = "file"; resetSecretStoreCache();
  const home = await mkdtemp(join(tmpdir(), "plugin-image-port-"));
  await prepareModelSettings(home);
  const owner = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  /** What each provider was sent, as `<name> <path> <authorization>`. */
  const requests: string[] = [];
  /** While set, a provider that was asked answers only once this resolves; `asked` tells that it was. */
  let held: { asked: () => void; answer: Promise<void> } | undefined;
  const provider = (name: string) => httpsImageProvider(t, async (request, response) => {
    requests.push(`${name} ${request.url} ${request.headers.authorization}`); request.resume();
    held?.asked(); await held?.answer;
    response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ data: [{ b64_json: IMAGE_PNG }] }));
  }, name);
  t.after(async () => {
    await owner.close(); await rm(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = previous; resetSecretStoreCache();
  });
  const { origin } = await provider("images"), manifest = imageManifest();
  const client = pluginImageGenerationFor(platformHome(home), { manifest, async start() { return { views: [], actions: [] }; } }, context, manifest.image_generation, () => {});
  assert.ok(client, "a plugin that declared image generation is given the client");
  /** One call inside the plugin's own concurrent command, as the Runtime's scope of an installed action names it. */
  const inAction = <T>(
    work: (image: PluginImageGenerationClient) => T | Promise<T>,
    permissions: readonly string[] = context.grants,
    scheduling: "concurrent" | "serial" = "concurrent",
    assertCurrent?: () => void,
  ): Promise<T> => {
    const action: ActionDefinition<null, null> = { capability_id: "generated.imageport.draw", operation: "command", action: { title: "draw", description: "probe",
      kind: "operation", effect: "local_write", scope: "home", ...(scheduling === "serial" ? {} : { scheduling }), audiences: ["user"], permissions: [...permissions], subject_kinds: [],
      input_schema: { type: "null" }, output_schema: { type: "null" } } };
    const caller: ActionExecutionContext = {
      actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" },
      permissions: [...permissions], signal: new AbortController().signal, beforeEffect: async () => {},
      ...(assertCurrent ? { assert_authority_current: assertCurrent } : {}),
    };
    return runInPluginAction({ install_id: context.install_id, installation_generation: context.installation_generation, definition: action, caller }, async () => work(client!));
  };
  type Model = { provider_id: string; model_id: string };
  /** One picture with `model`, by the revision it has now unless another is given. */
  const draw = (model: Model, more: { expected_revision?: string; size?: string; aspect_ratio?: string } = {}, permissions?: readonly string[], scheduling?: "serial") =>
    inAction(image => image.generate({ model, expected_revision: image.inspect(model).revision, prompt: "一只猫", ...more }), permissions, scheduling);
  const service = (input: Partial<ImageServiceInput> = {}) => saveImageService(home, { provider_id: "studio", name: "Studio", base_url: `${origin}/v1`, key: KEY, ...input });
  const hold = () => {
    const asked = Promise.withResolvers<void>(), answer = Promise.withResolvers<void>();
    held = { asked: asked.resolve, answer: answer.promise }; t.after(() => answer.resolve());
    return { asked: asked.promise, answer: answer.resolve };
  };
  return { home, origin, requests, provider, client: client!, inAction, draw, service, hold };
}

test("BL-491 S-60 a plugin is told the name, the format and whether a model can be used, and nothing of its address, key or connection", async t => {
  const r = await rig(t);
  assert.deepEqual(r.client.models(), [], "none until the person sets one up");
  const { model, account } = await r.service();
  await saveImageService(r.home, { provider_id: "a-keyless", name: "A keyless", base_url: "https://images.example.com/v1", model: "m", key: null });
  await saveImageService(r.home, { provider_id: "off", name: "Off", base_url: `${r.origin}/v1`, model: "m", key: "fixture-switched-off-key", enabled: false });
  const models = r.client.models();
  assert.deepEqual(models, [
    { provider_id: "a-keyless", model_id: "m", provider_name: "A keyless", model_name: "m", api_format: "openai-images", available: false, is_default: false },
    { ...model, provider_name: "Studio", model_name: model.model_id, api_format: "openai-images", available: true, is_default: true },
  ]);
  const state = r.client.inspect(model);
  assert.deepEqual(Object.keys(state).sort(), ["authorization_id", "available", "revision"]);
  const told = JSON.stringify([models, state]);
  for (const secret of [KEY, account, r.origin, "https:", "credential"]) assert.ok(!told.includes(secret), secret);
  // Nor does listing or asking send anything.
  assert.deepEqual(r.requests, []);
});

test("BL-491 RAC-2632 C-02 a key goes only to the exact address it was saved for: an address moved behind the settings is refused with nothing sent, one the person moves takes its key along", async t => {
  const r = await rig(t), { model, account } = await r.service();
  const result = await r.draw(model);
  assert.equal(Buffer.from(result.images[0]!.bytes).toString("base64"), IMAGE_PNG);
  const sent = `images /v1/images/generations Bearer ${KEY}`;
  assert.deepEqual(r.requests, [sent]);
  // The record names another address while its key is still pinned to the first: the model is not usable and no request leaves.
  const elsewhere = await r.provider("elsewhere");
  withConnectorConnections(r.home, store => store.retarget(account, "model-api", "https://other.example.com/v1"));
  assert.deepEqual(r.client.inspect(model), { ...r.client.inspect(model), available: false, authorization_id: null });
  await assert.rejects(r.draw(model), refused("host.image_model_unavailable"));
  assert.deepEqual(r.requests, [sent]);
  // The person moves the service on its settings page: the key follows there, and only there.
  withConnectorConnections(r.home, store => store.retarget(account, "model-api", `${r.origin}/v1`));
  await r.service({ base_url: `${elsewhere.origin}/v1`, key: null });
  await r.draw(model);
  assert.deepEqual(r.requests, [sent, `elsewhere /v1/images/generations Bearer ${KEY}`]);
});

test("BL-491 S-60 only a keyed HTTPS service makes pictures: plain HTTP, this machine's too, a missing key and a key switched off are refused with nothing sent", async t => {
  const r = await rig(t), unavailable = refused("host.image_model_unavailable");
  const local = await r.service({ provider_id: "local", base_url: "http://127.0.0.1:9/v1" });
  await assert.rejects(r.draw(local.model), unavailable, "plain HTTP");
  const bare = await r.service({ provider_id: "bare", key: null });
  await assert.rejects(r.draw(bare.model), unavailable, "no key");
  const { model, account } = await r.service();
  withConnectorConnections(r.home, store => store.setEnabled(account, false));
  await assert.rejects(r.draw(model), unavailable, "key switched off");
  await assert.rejects(r.draw({ provider_id: "nobody", model_id: "m" }), unavailable, "no such service");
  await assert.rejects(r.draw({ ...model, model_id: "another" }), unavailable, "no such model of that service");
  assert.deepEqual(r.requests, []);
});

test("C-09 S-60 an image service switched off or removed, or its key disabled or replaced, while the picture is drawn: the wait ends before the provider answers and nothing is delivered or sent again", async t => {
  const r = await rig(t);
  const withdraw: Record<string, (service: { model: { provider_id: string }; account: string }, provider_id: string) => Promise<unknown> | unknown> = {
    "service switched off": (_saved, provider_id) => r.service({ provider_id, key: null, enabled: false }),
    "service removed": (_saved, provider_id) => removeImageService(r.home, provider_id),
    "key disabled": ({ account }) => withConnectorConnections(r.home, store => store.setEnabled(account, false)),
    "key replaced": (_saved, provider_id) => r.service({ provider_id, key: `${KEY}-second` }),
  };
  for (const [index, [how, apply]] of Object.entries(withdraw).entries()) {
    const provider_id = `studio-${index}`, saved = await r.service({ provider_id }), before = r.requests.length, { asked } = r.hold();
    const drawing = assert.rejects(r.draw(saved.model), refused(how === "key disabled" ? "connector.request.changed" : "host.image_model_changed"), how);
    await asked;
    await apply(saved, provider_id);
    // The provider never answers here: the refusal is the withdrawal's own.
    await drawing;
    assert.equal(r.requests.length, before + 1, `${how}: asked once, never again`);
  }
  // Renaming the service is no withdrawal: the picture that was paid for is delivered.
  const { model } = await r.service({ provider_id: "renamed" }), { asked, answer } = r.hold(), drawing = r.draw(model);
  await asked;
  await r.service({ provider_id: "renamed", name: "Another name", key: null });
  answer();
  assert.equal((await drawing).images.length, 1);
});

test("BL-491 generate needs a concurrent action that declares both permissions, the state it was asked at, and a size its model's format takes", async t => {
  const r = await rig(t), { model } = await r.service(), before = r.client.inspect(model).revision;
  await assert.rejects(r.client.generate({ model, expected_revision: before, prompt: "x" }), refused("plugin.image_action_required"), "outside any action");
  await assert.rejects(r.draw(model, {}, undefined, "serial"), refused("plugin.image_concurrent_required"), "in a serial action");
  for (const missing of context.grants) await assert.rejects(r.draw(model, {}, context.grants.filter(item => item !== missing)), refused("plugin.image_permission_undeclared"), `without ${missing}`);
  await assert.rejects(r.draw(model, { aspect_ratio: "1:1" }), refused("host.image_size_unsupported"), "an aspect ratio for a model that takes sizes");
  await r.service({ base_url: `${r.origin}/v2`, key: null });
  await assert.rejects(r.draw(model, { expected_revision: before }), refused("host.image_model_changed"), "the service changed since the plugin asked");
  assert.deepEqual(r.requests, [], "nothing was sent to the provider");
});

test("C3-4: in-flight image generation avoids 200ms SQLite polling, catches pull-only authority loss in memory, and unsubscribes provider listeners on completion", async t => {
  const r = await rig(t), { model } = await r.service({ provider_id: "c34-studio" });
  const originalPrepare = DatabaseSync.prototype.prepare;
  // Only what the authority check reads: the Host's own background work, such as refreshing its search index, uses SQLite in this process too.
  let providerReads = 0;
  const spy = t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, ...args: Parameters<DatabaseSync["prepare"]>) {
    if (/\bmodel_providers\b/.test(args[0])) providerReads += 1;
    return originalPrepare.apply(this, args);
  });

  // 1. Hold provider in flight across multiple 200ms monitor ticks: SQLite must NOT be polled, and pull-only failure aborts promptly.
  let pullAllowed = true, inFlightTicks = 0;
  const ticksSeen = Promise.withResolvers<void>();
  let countingTicks = false;
  const { asked, answer } = r.hold();
  const pending = r.inAction(
    image => image.generate({ model, expected_revision: image.inspect(model).revision, prompt: "一只猫" }),
    context.grants,
    "concurrent",
    () => {
      if (countingTicks) {
        inFlightTicks += 1;
        if (inFlightTicks >= 2) ticksSeen.resolve();
      }
      if (!pullAllowed) throw Object.assign(new Error("revoked"), { code: "actions.forbidden" });
    },
  );
  await asked;
  assert.ok(providerReads > 0, "the checks before the request read the providers, so a check in flight would be counted");
  providerReads = 0;
  countingTicks = true;
  await ticksSeen.promise;
  assert.equal(providerReads, 0, "200ms monitor must not open or query SQLite during in-flight generation");
  modelProvidersChanged(join(r.home, "other-home"));
  assert.equal(providerReads, 0, "unrelated Home provider changes must not wake SQLite checks");
  pullAllowed = false;
  await assert.rejects(pending, refused("actions.forbidden"));
  assert.ok(inFlightTicks >= 2, "monitor polls pure in-memory dispatch.assertCurrent()");
  answer();

  // 2. After a normal generation finishes, its onModelProvidersChanged subscription is disposed (no listener leak).
  const done = await r.draw(model);
  assert.equal(done.images.length, 1);
  providerReads = 0;
  modelProvidersChanged(r.home);
  assert.equal(providerReads, 0, "completed generation unsubscribed its model-provider change listener");
  spy.mock.restore();
});
