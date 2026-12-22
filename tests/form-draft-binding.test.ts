import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import test from "node:test";
import { withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { type ActionExecutionContext, bindActionClient, pinProvider } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { createFormActionHandlers, createFormPlugin, formActions, type FormStore } from "@molis-ai/molis-work-plugin-form";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { openFormStore } from "./fixtures/plugin-home-stores.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { openTestHome } from "./fixtures/test-home.js";

async function firstDraft(t: test.TestContext) {
  const plugin = createFormPlugin();
  let beforeSave: (() => Promise<void>) | undefined;
  // Interleave once, after Form's own write check and before the Host starts its SQLite transaction.
  const fixture: PluginDefinition = { ...plugin, manifest: { ...plugin.manifest, plugin_uuid: testPluginUuid("form-first-draft") },
    async start(context) {
      const services = context.services!, database = services.database!;
      return plugin.start({ ...context, services: { ...services, database: { ...database,
        transaction: (write, options) => database.transaction(write, { before: async () => {
          await options?.before?.();
          const run = beforeSave;
          beforeSave = undefined;
          await run?.();
        } }),
      } } });
    },
  };
  const f = await openTestHome(t, { host: { completeText: undefined, pluginFixtures: { project: [fixture] } }, catalogPolicy: false });
  const requests: string[] = [];
  const configure = async (title: string) => {
    const endpoint = await loopbackModel(t, () => {
      requests.push(title);
      return cogniaScriptedResponse({ name: "submit_answer", input: { status: "done", questions: [{ type: "text", title }] } });
    });
    await seedConfiguredModels(f.home, [{ provider_id: "draft-fixture", model_id: "fixture-model" }], new URL(endpoint).origin, f.withCatalog);
  };
  await configure("Original");
  const { reference, project_id } = await f.createProject("Initial draft");
  const client = bindActionClient(f.host.actionClient(reference), () => ({ actor_id: "web-user", project_id, audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: formActions.draft.action.permissions }));
  const { provider } = (await client.discover()).find(view => view.provider.plugin_id === fixture.manifest.plugin_uuid)!;
  const actions = pinProvider(formActions, provider.provider_id);
  const { form } = await client.invoke(actions.create, { title: "Survey" });
  const draft = (interleave?: () => Promise<void>) => {
    beforeSave = interleave;
    return client.invoke(actions.draft, { id: form.id, prompt: "Draft a survey." });
  };
  const read = async () => (await client.invoke(actions.get, { id: form.id })).form;
  return { actions, client, form, draft, read, requests, configure, home: f.home };
}

for (const [change, description] of [
  ["replace", "Form's first draft cannot commit a stale answer after its last beforeEffect"],
  ["reconnect", "104-1b T3 Form refuses the first draft even when the same connection is re-enabled before commit"],
] as const) test(description, async t => {
  const { form, draft, read, requests, configure, home } = await firstDraft(t);
  let changed = false;
  await assert.rejects(draft(async () => {
    if (change === "replace") await configure("New connection");
    else withConnectorConnections(home, store => {
      const connection = store.list("model-api")[0]!;
      store.setEnabled(connection.connection_id, false);
      store.setEnabled(connection.connection_id, true);
    });
    changed = true;
  }), { code: "actions.configuration_changed" });
  assert.ok(changed);
  assert.deepEqual(await read(), form);
  assert.deepEqual(requests, ["Original"]);
  await draft();
  const fresh = change === "replace" ? "New connection" : "Original";
  assert.deepEqual((await read()).questions.map(question => question.title), [fresh]);
  assert.deepEqual(requests, ["Original", fresh]);
});

test("104-1b T1 Form appends the answered draft to questions edited and added before commit", async t => {
  const { actions, client, form: { id }, draft, read, requests } = await firstDraft(t);
  await client.invoke(actions.update, { id, questions: [{ id: "visit", title: "Visit?" }] });
  const initial = await read();
  const answered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  const pending = draft(() => { answered.resolve(); return resume.promise; });
  const editedTitle = "When  did you visit?", addedTitle = "Who came with you?";
  try {
    await Promise.race([answered.promise, pending.then(() => assert.fail("Draft skipped the write check"))]);
    assert.deepEqual(requests, ["Original"]);
    assert.deepEqual(await read(), initial);
    await client.invoke(actions.update, { id, read_version: initial.version, title: "Visitor feedback", questions: [
      { id: "visit", title: editedTitle, required: true },
      { id: "party", title: addedTitle },
    ] });
  } finally { resume.resolve(); }
  const result = await pending;
  assert.equal(result.status, "done");
  const saved = await read();
  assert.deepEqual(saved, JSON.parse(JSON.stringify(result.form)), "the response and the stored questions agree");
  assert.equal(saved.version, initial.version + 2);
  assert.equal(saved.title, "Visitor feedback");
  assert.deepEqual(saved.questions.map(q => q.title), [editedTitle, addedTitle, "Original"]);
  assert.deepEqual(saved.questions.slice(0, 2).map(q => q.id), ["visit", "party"]);
  assert.equal(saved.questions[0]!.required, true);
  assert.deepEqual(requests, ["Original"]);
});

for (const [scenario, description] of [
  ["before-write", "Form never applies a rejected model answer or pays again on resending its original card"],
  ["changed", "Form checks the model binding again after a temporary write failure and a later configuration change"],
  ["unchanged", "Form retries only the failed write under the original binding and consumes the card once"],
] as const) test(description, async t => {
  const afterWriteError = scenario !== "before-write";
  const oldTitle = "First model question", newTitle = "The current model";
  const calls: string[] = [];
  const first = await loopbackModel(t, () => {
    calls.push("first");
    return cogniaScriptedResponse({ name: "submit_answer", input: calls.length === 1
      ? { status: "needs_input", why: "Who is this for?", questions: [{ prompt: "Audience", options: [{ label: "Visitors" }, { label: "Volunteers" }] }] }
      : { status: "done", questions: [{ type: "text", title: oldTitle }] } });
  });
  const second = await loopbackModel(t, () => {
    calls.push("second");
    return cogniaScriptedResponse({ name: "submit_answer", input: { status: "done", questions: [{ type: "text", title: newTitle }] } });
  });
  const draft = formActions.draft;
  const plugin = createFormPlugin();
  const id = testPluginUuid("form-draft-binding");
  const action = { ...draft, capability_id: "form-binding.draft" };
  const prompt = plugin.manifest.prompts!.find(item => item.prompt_id === "form.draft-questions")!;
  let store: ReturnType<typeof openFormStore>;
  let failedAtSave = false;
  let switchBeforeWrite: (() => Promise<void>) | undefined;
  // Use the real action and two loopback connections. Interrupt only the guarded store write.
  const fixture: PluginDefinition = {
    manifest: { plugin_uuid: id, name: "Form binding", summary: "Submit a form draft under the active model binding.",
      publisher: { publisher_id: "molis" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      prompts: [prompt], permissions: draft.action.permissions.map(permission => ({ permission, reason: "Form draft" })),
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [action] },
    prompt_bodies: { [prompt.prompt_id]: plugin.prompt_bodies![prompt.prompt_id]! },
    async start(context) {
      const model = context.services!.model!;
      // The store stands in for the plugin's database, so it waits for the running call as `services.database` does.
      const stores = ownPartitionStores<FormStore>(run => run(store)), running = new AsyncLocalStorage<ActionExecutionContext>();
      const handlers = createFormActionHandlers({
        ...stores,
        modelAvailability: () => model.availability(),
        complete: model.complete.bind(model),
        async write(run) {
          if (afterWriteError && !failedAtSave) {
            failedAtSave = true;
            throw new Error("Temporary storage failure");
          }
          const change = switchBeforeWrite;
          switchBeforeWrite = undefined;
          await change?.();
          return stores.write(run, { before: () => running.getStore()!.beforeEffect() });
        },
      });
      const handler = handlers.find(item => item.capability_id === draft.capability_id)!;
      return { views: [], actions: [{ ...handler, capability_id: action.capability_id, handle: (caller, value) => running.run(caller, () => handler.handle(caller, value)) }] };
    },
  };
  const f = await openTestHome(t, { host: { completeText: undefined, pluginFixtures: { project: [fixture] } }, catalogPolicy: false });
  const configure = (endpoint: string) => seedConfiguredModels(f.home, [{ provider_id: "draft-fixture", model_id: "fixture-model" }],
    new URL(endpoint).origin, f.withCatalog);
  await configure(first);
  const { reference, project_id } = await f.createProject("Draft binding");
  store = openFormStore(f.home, project_id);
  t.after(() => store.close());
  const { id: formId } = store.create({ title: "Survey" });
  const bound = bindActionClient(f.host.actionClient(reference), () => ({ actor_id: "web-user", project_id, audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: draft.action.permissions }));
  const input = { id: formId, prompt: "Draft a survey." };
  const ask = await bound.invoke(action, input);
  assert.equal(ask.status, "needs_input");
  const send = () => bound.invoke(action, { ...input, interaction: { interaction_id: ask.interaction.interaction_id, values: { q0: ["0"] } } });
  if (afterWriteError) {
    await assert.rejects(send(), /Temporary storage failure/);
    assert.equal(failedAtSave, true, "the first model answer passed the final binding check before the write failed");
    const titles = () => store.get(formId).questions.map(item => item.title);
    assert.deepEqual(titles(), []);
    assert.deepEqual(calls, ["first", "first"]);
    if (scenario === "unchanged") {
      const edit = store.update(formId, { title: "Edited locally" });
      assert.equal((await send()).status, "done");
      assert.deepEqual(titles(), [oldTitle]);
      assert.equal(store.get(formId).title, edit.title);
      await assert.rejects(send(), { code: "form.invalid" });
      assert.deepEqual(titles(), [oldTitle]);
      assert.deepEqual(calls, ["first", "first"]);
      return;
    }
    assert.notEqual(new URL(first).origin, new URL(second).origin);
    await configure(second);
    const retry = await send().then(reply => reply.status, error => error.code);
    const result = { retry, titles: titles(), calls: [...calls] };
    const fresh = await bound.invoke(action, input);
    assert.equal(fresh.status, "done");
    assert.equal(titles().at(-1), newTitle, "a new draft now uses the other endpoint");
    assert.deepEqual(calls, ["first", "first", "second"]);
    assert.deepEqual(result, { retry: "actions.configuration_changed", titles: [], calls: ["first", "first"] });
    return;
  }
  switchBeforeWrite = () => configure(second);
  await assert.rejects(send(), { code: "actions.configuration_changed" });
  assert.equal(switchBeforeWrite, undefined, "the completed answer reached the write boundary");
  assert.deepEqual(store.get(formId).questions, []);
  assert.deepEqual(calls, ["first", "first"]);
  const retry = await send().then(reply => reply.status, error => error.code);
  assert.deepEqual({ retry, titles: store.get(formId).questions.map(item => item.title), calls },
    { retry: "actions.configuration_changed", titles: [], calls: ["first", "first"] });
  const simultaneous = await Promise.allSettled([send(), send()]);
  for (const response of simultaneous) {
    assert.equal(response.status, "rejected");
    assert.ok(["actions.configuration_changed", "form.conflict"].includes(response.reason.code));
  }
  assert.deepEqual(store.get(formId).questions, []);
  assert.deepEqual(calls, ["first", "first"]);
  const fresh = await bound.invoke(action, input);
  assert.equal(fresh.status, "done");
  assert.deepEqual(store.get(formId).questions.map(question => question.title), [newTitle]);
  await assert.rejects(send(), { code: "actions.configuration_changed" });
  assert.deepEqual(store.get(formId).questions.map(question => question.title), [newTitle]);
  assert.deepEqual(calls, ["first", "first", "second"]);
});
