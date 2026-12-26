import assert from "node:assert/strict";
import test from "node:test";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { modelSettingActions, modelSettingsProvider } from "@molis-ai/molis-work-service-models";
import { IMAGE_MODEL_SETTING, type ModelChoiceSetting } from "@molis-ai/molis-work-contracts/services/models";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { imagesActions as actions } from "@molis-ai/molis-work-plugin-images";
import { readFileSync } from "node:fs";
import { saveImageService } from "./fixtures/image-services.js";
import { IMAGE_PNG, imageRuntimeFixture, imageTerminal } from "./fixtures/images-runtime.js";

function fileSecrets(t: test.TestContext) {
  const previous = process.env.MOLIS_WORK_SECRET_BACKEND; process.env.MOLIS_WORK_SECRET_BACKEND = "file"; resetSecretStoreCache();
  t.after(() => { if (previous === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = previous; resetSecretStoreCache(); });
}

test("a catalog image format dispatches a custom Gemini model and keeps an image alongside provider prose", async t => {
  const requests: string[] = [];
  const f = await imageRuntimeFixture(t, { respond(_input, response, request) {
    requests.push(request.url!);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ candidates: [{ content: { parts: [
      { text: "Here is your image." }, { inlineData: { mimeType: "image/png", data: IMAGE_PNG } },
    ] } }] }));
  } });
  const client = f.client(), { model } = await f.service("fixture-key", { api_format: "gemini-images", model: "custom-image" });
  const { job } = await client.invoke(actions.start, { model, request_id: "catalog-dispatch", prompt: "A paper fox", aspect_ratio: "1:1" });
  const terminal = await imageTerminal(client, job.id);
  assert.deepEqual(requests, ["/v1/models/custom-image:generateContent"]);
  assert.equal(terminal.status, "succeeded");
  const picture = await client.invoke(actions.image, { id: job.id, image_id: terminal.images[0]!.id });
  assert.equal(picture.base64, IMAGE_PNG);
});

// W5-01-IMGPORT-01: the actual Host adapter supplies metadata and a revision; credentials remain outside the plugin.
test("the person's image models reach the plugin without address, key or connection, and nothing is dispatched outside an action", async t => {
  fileSecrets(t);
  const f = await imageRuntimeFixture(t), service = f.contexts.at(-1)!.services!.imageGeneration!, secret = "image-runtime-test-value";
  assert.deepEqual((await f.client().invoke(actions.models, {})).models, []);
  const { model, account } = await f.service(secret);
  const { models } = await f.client().invoke(actions.models, {});
  assert.deepEqual(models, [{ ...model, provider_name: f.input.name, model_name: f.input.model, api_format: "openai-images", available: true, is_default: true }]);
  assert.deepEqual(service.models(), models);
  const told = JSON.stringify([models, service.inspect(model)]);
  for (const hidden of [secret, account, new URL(f.input.base_url).host]) assert.ok(!told.includes(hidden), hidden);
  await assert.rejects(service.generate({ model, expected_revision: service.inspect(model).revision, prompt: "forbidden" }), { code: "plugin.image_action_required" });
  assert.doesNotMatch(readFileSync(f.library()).toString(), new RegExp(secret));
  assert.equal(f.calls.length, 0);
});

test("with no model named, the person's pick in the model settings makes the picture, else the first that can be used; each job records what made it", async t => {
  const f = await imageRuntimeFixture(t), agent = f.client("project-a", { audience: "agent", principal: { kind: "assistant" } });
  await saveImageService(f.home, { provider_id: "a-broken", name: "A broken", base_url: f.input.base_url, model: "no-key", key: null });
  const first = await saveImageService(f.home, { provider_id: "b-first", name: "B first", base_url: f.input.base_url, model: "first-model", key: "first-key" });
  const second = await saveImageService(f.home, { provider_id: "c-second", name: "C second", base_url: f.input.base_url, model: "second-model", key: "second-key" });
  const pick = async (set: ModelChoiceSetting) => {
    const { handlers } = modelSettingsProvider(f.home), of = (id: string) => handlers.find(handler => handler.capability_id === id)!;
    const caller = { ...f.caller(null), project_id: null, permissions: [], signal: new AbortController().signal, beforeEffect: async () => {} } as never;
    const { values } = await of(modelSettingActions.read.capability_id).handle(caller, { keys: [IMAGE_MODEL_SETTING] }) as { values: { key: string; revision: string }[] };
    await of(modelSettingActions.write.capability_id).handle(caller, { key: IMAGE_MODEL_SETTING, layer: "personal", expected_revision: values.find(row => row.key === IMAGE_MODEL_SETTING)!.revision, change: { set }, request_id: crypto.randomUUID() });
  };
  const made = async (request_id: string) => { const done = await imageTerminal(agent, (await agent.invoke(actions.start, { request_id, prompt: "a fox" })).job.id); assert.equal(done.status, "succeeded"); return [done.connection_name, done.model]; };
  assert.deepEqual(await made("none-picked"), ["B first", "first-model"]);
  await pick(second.model);
  assert.deepEqual(await made("picked"), ["C second", "second-model"]);
  // A pick that cannot be used gives way to the first that can; asking again with the same request is still the same picture.
  await saveImageService(f.home, { provider_id: "c-second", name: "C second", base_url: f.input.base_url, model: "second-model", enabled: false });
  assert.deepEqual(await made("pick-gone"), ["B first", "first-model"]);
  assert.deepEqual(await made("picked"), ["C second", "second-model"]);
  assert.deepEqual(f.calls.map(call => call.model), ["first-model", "second-model", "first-model"]);
  assert.equal((await f.client().invoke(actions.models, {})).models.find(row => row.is_default)?.provider_id, first.model.provider_id);
});

for (const change of ["disabled", "removed", "disconnected"] as const) test(`W5-01-IMGPORT-01: a ${change} key leaves its model listed, unusable and never asked without one`, async t => {
  fileSecrets(t);
  const f = await imageRuntimeFixture(t), { model, account } = await f.service("image-runtime-credential");
  withConnectorConnections(f.home, store => {
    if (change === "disabled") store.setEnabled(account, false);
    else if (change === "removed") store.remove(account);
    else store.disconnect(account);
  });
  const [listed] = (await f.client().invoke(actions.models, {})).models;
  assert.deepEqual([listed?.model_id, listed?.available, listed?.is_default], [model.model_id, false, false]);
  await assert.rejects(f.client().invoke(actions.start, { request_id: "blocked", model, prompt: "blocked" }),
    { code: "images.model_unavailable", text_key: "images.error.connection-unavailable", recovery: "open_model_settings" });
  await assert.rejects(f.client().invoke(actions.start, { request_id: "blocked", prompt: "blocked" }),
    { code: "images.model_unavailable", text_key: "images.error.service-required", recovery: "open_model_settings" });
  assert.equal(f.calls.length, 0); assert.deepEqual((await f.client().invoke(actions.list, {})).items, []);
});

test("W5-01-IMGPORT-02: an asynchronous final authority check and a caller without model:invoke are refused before a task write", async t => {
  const f = await imageRuntimeFixture(t), { model } = await f.service();
  const caller = f.client("project-a", { assert_authority_current: async () => { await Promise.resolve(); } });
  await assert.rejects(caller.invoke(actions.start, { request_id: "async-authority", model, prompt: "denied" }), { code: "actions.async_required" });
  await assert.rejects(f.client("project-a", { permissions: ["images:generate"] }).invoke(actions.start, { request_id: "without-model-permission", model, prompt: "denied" }), { code: "actions.forbidden" });
  assert.deepEqual((await f.client().invoke(actions.list, {})).items, []); assert.equal(f.calls.length, 0);
  const { job } = await f.client().invoke(actions.start, { request_id: "authorized", model, prompt: "allowed" });
  assert.equal((await imageTerminal(f.client(), job.id)).status, "succeeded");
});

test("W5-01-IMGPORT-02: actual plugin actions refuse serial and undeclared image dispatch", async t => {
  const make = (name: string, permissions: string[], concurrent: boolean): ActionDefinition<Record<string, never>, unknown> => ({
    capability_id: `images.port.${name}`, operation: "command", action: { title: name, description: "Image port refusal probe", scope: "home",
      kind: "operation", effect: "local_write", audiences: ["user"], subject_kinds: [], permissions, ...(concurrent ? { scheduling: "concurrent" as const } : {}),
      input_schema: { type: "object" } },
  });
  const serial = make("serial", ["images:generate", "model:invoke"], false), undeclared = make("undeclared", [], true);
  const f = await imageRuntimeFixture(t, { definition: definition => {
    const original = definition.start;
    return { ...definition, manifest: { ...definition.manifest, actions: [...definition.manifest.actions!, serial, undeclared] },
      async start(context) {
        const contribution = await original(context);
        return { ...contribution, actions: [...contribution.actions!, ...[serial, undeclared].map(action => ({ ...action, handle: () => {
          return context.services!.imageGeneration!.generate({ model: { provider_id: "probe", model_id: "fixture" }, expected_revision: "unused", prompt: "must not dispatch" });
        } }))] };
      },
    };
  } });
  await assert.rejects(f.client(null).invoke(serial, {}), { code: "plugin.image_concurrent_required" });
  await assert.rejects(f.client(null).invoke(undeclared, {}), { code: "plugin.image_permission_undeclared" });
  assert.equal(f.calls.length, 0);
});

// W5-01-IMGPORT-03: the plugin asks again before it keeps the pictures, across its own awaits.
test("a key replaced after dispatch returns cannot authorize old image bytes", async t => {
  fileSecrets(t);
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>(), settled = Promise.withResolvers<void>();
  t.after(() => resume.resolve());
  const f = await imageRuntimeFixture(t, { context: context => {
    const imageGeneration = context.services!.imageGeneration!, background = context.services!.background!;
    return { ...context, services: { ...context.services!, background: {
      ...background,
      start: (work, options) => background.start(async control => { try { return await work(control); } finally { settled.resolve(); } }, options),
    }, imageGeneration: { ...imageGeneration,
      async generate(request, options) {
        const receipt = await imageGeneration.generate(request, options); entered.resolve(); await resume.promise;
        return receipt;
      },
    } } };
  } });
  const { model, save } = await f.service("test-image-first");
  const { job } = await f.client().invoke(actions.start, { request_id: "replace-after-result", model, prompt: "old key" });
  await entered.promise;
  // The person gives the service another key in the model settings while the plugin holds the answer.
  await save({ key: "test-image-second" });
  resume.resolve(); await settled.promise;
  const current = await imageTerminal(f.client(), job.id);
  assert.equal(current.status, "interrupted"); assert.deepEqual(current.images, []); assert.deepEqual(f.assets(), []);
  assert.equal(f.calls.length, 1);
});

test("W5-01-IMGPORT-02: MCP availability metadata cannot recurse into its own authority check", async t => {
  const f = await imageRuntimeFixture(t), { model } = await f.service();
  const client = f.client("project-a", { audience: "mcp", principal: { kind: "mcp_client", client_id: "test-client" } });
  const available = await client.discover();
  assert.equal(available.find(view => view.capability_id === actions.start.capability_id)?.availability.available, true);
  const { job } = await client.invoke(actions.start, { request_id: "mcp-availability", model, prompt: "actual MCP audience" });
  assert.equal((await imageTerminal(client, job.id)).status, "succeeded");
  assert.equal(f.calls.length, 1);
});

// The port's input checks run before the action scope is read: outside an action, input that passes them is refused with image_action_required, input that fails them with image_input_invalid.
// Two-unit characters and long plugin-owned settings reach the same action authority check.
const WIDE = "\u{1F7E2}";
test("SLIM-20-L1m RAC-2000 RAC-2001 RAC-2002 the port refuses blank settings and passes long nonempty ones to the action authority check", async t => {
  const f = await imageRuntimeFixture(t), service = f.contexts.at(-1)!.services!.imageGeneration!, model = { provider_id: "p", model_id: "m" };
  const send = (patch: Record<string, unknown>) => service.generate({ model, expected_revision: "revision", prompt: "port limit", ...patch } as Parameters<typeof service.generate>[0]);
  const passes = { code: "plugin.image_action_required" }, refused = { code: "plugin.image_input_invalid" };
  for (const long of [WIDE.repeat(32_001), "a".repeat(400_000), `${WIDE.repeat(200)}a`]) {
    for (const field of ["prompt", "expected_revision", "size", "aspect_ratio"]) await assert.rejects(send({ [field]: long }), passes, field);
    for (const field of ["provider_id", "model_id"]) await assert.rejects(send({ model: { ...model, [field]: long } }), passes, field);
  }
  for (const blank of ["", "   ", "\n"]) {
    for (const field of ["prompt", "expected_revision"]) await assert.rejects(send({ [field]: blank }), refused, field);
    for (const field of ["provider_id", "model_id"]) await assert.rejects(send({ model: { ...model, [field]: blank } }), refused, field);
  }
  await assert.rejects(send({ model: undefined }), refused);
  assert.equal(f.calls.length, 0);
});

// S-person-settings-private: which models the person has is on their own page only. An Agent makes pictures with what the person set up, from any partition.
test("B2R-05 an Agent in another partition generates with the person's image model and is never shown the list", async t => {
  const f = await imageRuntimeFixture(t), { model } = await f.service();
  const agent = f.client("project-b", { audience: "agent", principal: { kind: "assistant" } });
  assert.equal((await agent.discover()).some(view => view.capability_id === actions.models.capability_id), false);
  await assert.rejects(agent.invoke(actions.models, {}), { code: "actions.forbidden" });
  const { job } = await agent.invoke(actions.start, { request_id: "other-partition", model, prompt: "new service" });
  assert.equal((await imageTerminal(agent, job.id)).status, "succeeded");
});
