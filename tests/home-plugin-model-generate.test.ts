// @requires-platform darwin
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { SANDBOX_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SandboxPluginContract } from "@molis-ai/molis-work-contracts/platform/plugin-sandbox";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { pluginInstallActions, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import type { SurfaceInstallationRef } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { PACKAGE_PLUGIN_ID, newPublisher, signedPackage } from "./fixtures/sandbox-package.js";
import { SECOND_PLUGIN_ID, mac, operate, operationsOf, person, ref } from "./fixtures/home-sandbox.js";
import { projectInstallation } from "./fixtures/signed-package-host.js";
import { openTestHome } from "./fixtures/test-home.js";

// BL-714 (PG-011, S-66, S-91; specs/archive/repository-anti-corruption/slices/pg011-pg017-remaining.md §2): a signed package reaches the
// model through the `model.generate` capability its `prompts.json` is for, with the instructions the package registered, and nothing is
// sent to the model unless every one of those holds. Batch 109-3: no Home instance runs a package's code any more, so every package is
// installed in a project and asks that project's instance; the Home half (`model.generate.home`, `plugin-platform.home`) went with it, and
// the cases that tested only that half (RAC-2614, and RAC-2610's two Home cases) were dropped with it.

/** A Home whose own text model is a local server that records the system text of every request it gets. */
async function modelHome(t: TestContext) {
  const prior = process.env.MOLIS_WORK_SECRET_BACKEND; process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  const systems: string[] = [];
  const server: Server = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { model: string; messages: Array<{ role: string; content: string }> };
    systems.push(body.messages.filter(message => message.role === "system").map(message => message.content).join("\n"));
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(`data: ${JSON.stringify({ model: body.model, choices: [{ index: 0, delta: { content: "GENERATED" }, finish_reason: null }] })}\n\n`);
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
    response.end("data: [DONE]\n\n");
  });
  t.after(async () => {
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); resetSecretStoreCache();
    if (prior === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = prior;
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const home = await openTestHome(t);
  // The Host owns the Home's inference service; the model it reaches is the one the Home's settings name.
  const connection = withConnectorConnections(home.home, store => store.createToken({ serviceId: "model-api", displayName: "Fixture", token: "local-fixture" }));
  withConnectorConnections(home.home, store => store.assertTarget(connection.connection_id, "model-api", origin));
  const withHostCatalog = home.host.configurePersonalPlanning(home.home, withMolisWorkProjectCatalog);
  await withHostCatalog({ homeDirectory: home.home }, catalog => catalog.models.upsert({ credential_ref: connection.credential_ref!, provider_id: "fixture", display_name: "Fixture",
    base_url: origin + "/v1", api_format: "openai-chat-completions", models: [{ model_id: "fixture", enabled: true }] }));
  const project = await home.createProject("Model");
  const client = home.host.actionClient(project.reference);
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project.project_id, permissions: [] };
  const install = async (pluginId = PACKAGE_PLUGIN_ID, prompts?: Array<{ id: string; body: string }>) => {
    const preview = await client.invoke(person(project.project_id), ref(pluginInstallActions.preview), { bundle: askingPackage(pluginId, prompts) }) as { preview_id: string };
    await client.invoke(person(project.project_id), ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true, pin_label: "Test publisher" });
    return pluginId;
  };
  /** The package's own operation, as a person's page calls it: the package code asks the model by the name it always used. */
  const ask = async (prompt: string, pluginId = PACKAGE_PLUGIN_ID) => operate(client, caller, await operationsOf(client, caller, pluginId), "notes.ask", { prompt });
  /** The project's plugin settings doors, as the person's page uses them: an enable names the installation the row shows (BL-915). */
  const trust = `/projects/${project.project_id}/api/plugin-trust`;
  const disable = (pluginId: string) => home.web.post<{ state: string }>(`${trust}/installed/disable`, { plugin_id: pluginId });
  const reEnable = async (pluginId: string) => {
    const { plugins } = await home.web.get<{ plugins: Array<{ plugin_id: string; uninstall_target?: Omit<SurfaceInstallationRef, "scope"> }> }>(`${trust}/overview`);
    const target = plugins.find(row => row.plugin_id === pluginId)?.uninstall_target;
    assert.ok(target, `${pluginId} is listed in the project's plugin settings`);
    return home.web.post<{ state: string }>(`${trust}/installed/enable`, { plugin_id: pluginId, expected_installation: projectInstallation(target) });
  };
  return { home, project, client, caller, install, ask, disable, reEnable, systems };
}

/** A signed package whose `notes.ask` asks the model with one of the instructions it registered, as an author writes it. */
function askingPackage(pluginId: string, prompts = [{ id: "summary", body: "Summarize the notes." }]) {
  return signedPackage(newPublisher(), files => {
    const contract = JSON.parse(files[SANDBOX_PACKAGE_FILES.contract]!) as SandboxPluginContract;
    contract.operations.push({ id: "notes.ask", kind: "command", effect: "local_write", input: { type: "object", properties: { prompt: { type: "string", maxLength: 40 } }, required: ["prompt"] },
      output: { type: "string" }, errors: [], effects: { capabilities: ["model.generate"] }, examples: [{ input: { prompt: "summary" }, output: "GENERATED" }] });
    files[SANDBOX_PACKAGE_FILES.contract] = JSON.stringify(contract);
    files[SANDBOX_PACKAGE_FILES.entrypoint] += "operations['notes.ask'] = async (input, sdk) => (await sdk.capability.call('model.generate', { prompt: input.prompt, input: 'the notes' })).text;\n";
    files[SANDBOX_PACKAGE_FILES.prompts] = JSON.stringify(prompts.map(prompt => ({ id: prompt.id, title: prompt.id, purpose: "Ask the model", body: prompt.body })));
  }, { pluginId });
}

test("RAC-2610 a package installed in a project asks the project's instance: the model is asked once, with the instruction the package registered in the project", mac, async t => {
  const h = await modelHome(t);
  const pluginId = await h.install("89952316-f116-43cf-8afc-44be63f148aa", [{ id: "summary", body: "PROJECT_SUMMARY" }]);
  assert.equal(await h.ask("summary", pluginId), "GENERATED");
  assert.equal(h.systems.length, 1, "one request reached the model");
  assert.match(h.systems[0]!, /PROJECT_SUMMARY/, "with the project's registration");
});

test("RAC-2611 each installation asks with the instructions it registered itself: a sibling's same-named instruction is the sibling's text, and one only the sibling registered is refused", mac, async t => {
  const h = await modelHome(t);
  await h.install(PACKAGE_PLUGIN_ID, [{ id: "summary", body: "FIRST_SUMMARY" }, { id: "only-first", body: "FIRST_ONLY" }]);
  await h.install(SECOND_PLUGIN_ID, [{ id: "summary", body: "SECOND_SUMMARY" }]);
  assert.equal(await h.ask("summary"), "GENERATED");
  assert.match(h.systems.at(-1)!, /FIRST_SUMMARY/);
  assert.equal(await h.ask("summary", SECOND_PLUGIN_ID), "GENERATED");
  assert.match(h.systems.at(-1)!, /SECOND_SUMMARY/); assert.doesNotMatch(h.systems.at(-1)!, /FIRST_/);
  const before = h.systems.length;
  await assert.rejects(h.ask("only-first", SECOND_PLUGIN_ID), /没有声明的模型要求/);
  assert.equal(h.systems.length, before, "the model was not reached");
});

test("RAC-2612 a package that asks with an instruction it did not register is refused, and the model is not reached", mac, async t => {
  const h = await modelHome(t);
  await h.install();
  await h.ask("summary");
  const before = h.systems.length;
  await assert.rejects(h.ask("someone-elses"), /没有声明的模型要求/);
  assert.equal(h.systems.length, before);
});

test("RAC-2613 a package that was switched off is not offered, cannot ask the model, and comes back when switched on", mac, async t => {
  const h = await modelHome(t);
  await h.install();
  await h.ask("summary");
  const before = h.systems.length;
  // The project's own door (batch 109-3: enabling and disabling are per project, kept in `partition_plugins`).
  assert.equal((await h.disable(PACKAGE_PLUGIN_ID)).state, "disabled");
  assert.deepEqual(await operationsOf(h.client, h.caller), [], "its operations are not offered");
  await assert.rejects(h.ask("summary"), /not offered|notes\.ask/);
  assert.equal(h.systems.length, before, "the model was not reached");
  assert.equal((await h.reEnable(PACKAGE_PLUGIN_ID)).state, "running");
  assert.equal(await h.ask("summary"), "GENERATED");
});
