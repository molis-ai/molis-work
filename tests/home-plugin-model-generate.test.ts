import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { pluginInstallActions, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import type { SurfaceInstallationRef } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { PACKAGE_PLUGIN_ID, packageAuthor, codeBundle } from "./fixtures/code-package.js";
import { SECOND_PLUGIN_ID, operationsOf, person, ref } from "./fixtures/home-sandbox.js";
import { sandboxTimeout, projectInstallation } from "./fixtures/installed-package-host.js";
import { openTestHome } from "./fixtures/test-home.js";

// BL-714 (PG-011, S-66, S-91; specs/archive/repository-anti-corruption/slices/pg011-pg017-remaining.md §2): a signed code package reaches
// the model through `services.model` from its ExtensionHost worker, with the instructions its code registered (X-2a: the same client and
// registration as every plugin the Host runs), and nothing is sent to the model unless every one of those holds. Batch 109-3: no Home instance runs a package's code any more, so every package is
// installed in a project and asks that project's instance; the Home half (`model.generate.home`, `plugin-platform.home`) went with it, and
// the cases that tested only that half (RAC-2614, and RAC-2610's two Home cases) were dropped with it.

/** A Home whose own text model is a local server that records the text of every request it gets (system and user messages, in order). */
async function modelHome(t: TestContext) {
  const prior = process.env.MOLIS_WORK_SECRET_BACKEND; process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  const systems: string[] = [];
  const server: Server = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { model: string; messages: Array<{ role: string; content: string }> };
    // The registered instruction is sent with the call's data as the request text (`composeInstructedPrompt`), not as a system message.
    systems.push(body.messages.map(message => message.content).join("\n"));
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
  // Not the test default's `completeText: null` (no model): the Host asks the Home's own configured model, as the product does.
  const home = await openTestHome(t, { host: { completeText: undefined } });
  // The Host owns the Home's inference service; the model it reaches is the one the Home's settings name.
  const connection = withConnectorConnections(home.home, store => store.createToken({ serviceId: "model-api", displayName: "Fixture", token: "local-fixture" }));
  withConnectorConnections(home.home, store => store.assertTarget(connection.connection_id, "model-api", origin));
  const withHostCatalog = home.host.configurePersonalPlanning(home.home, withMolisWorkProjectCatalog);
  await withHostCatalog({ homeDirectory: home.home }, catalog => catalog.models.upsert({ credential_ref: connection.credential_ref!, provider_id: "fixture", display_name: "Fixture",
    base_url: origin + "/v1", api_format: "openai-chat-completions", models: [{ model_id: "fixture", enabled: true }] }));
  const project = await home.createProject("Model");
  const client = home.host.actionClient(project.reference);
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project.project_id, permissions: ["storage:private", "model:invoke"] };
  const install = async (pluginId = PACKAGE_PLUGIN_ID, prompts?: Array<{ id: string; body: string }>) => {
    const preview = await client.invoke(person(project.project_id), ref(pluginInstallActions.preview), { bundle: askingPackage(pluginId, prompts) }) as { preview_id: string };
    await client.invoke(person(project.project_id), ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
    return pluginId;
  };
  /** The package's own action, as a person's page calls it: its code asks the model with the instruction `prompt` of `owner` (its own by default). */
  const ask = async (prompt: string, pluginId = PACKAGE_PLUGIN_ID, owner?: string) => {
    const view = (await operationsOf(client, caller, pluginId)).find(item => item.capability_id === askOf(pluginId));
    assert.ok(view, `${askOf(pluginId)} of ${pluginId} is offered`);
    return client.invoke(caller, { capability_id: view.capability_id, provider_id: view.provider.provider_id }, { prompt, ...(owner ? { owner } : {}) });
  };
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

/** Two packages in one project cannot register the same capability: a sibling's actions are `fixture.sibling.*`. */
const prefixOf = (pluginId: string) => pluginId === PACKAGE_PLUGIN_ID ? "fixture.notes." : "fixture.sibling.";
const askOf = (pluginId: string) => prefixOf(pluginId) + "ask";

/**
 * A signed code package whose `fixture.notes.ask` (a sibling's `fixture.sibling.ask`) asks the model with one of the instructions its code registered, as an author writes it:
 * the instruction it names, by id and owner, and the notes as data. An id it did not register is sent as the author would forge it.
 */
function askingPackage(pluginId: string, prompts = [{ id: "summary", body: "Summarize the notes." }]) {
  const instructions = prompts.map(prompt => ({ owner_id: pluginId, prompt_id: prompt.id, version: 1, title: prompt.id, purpose: "Ask the model", used_by: [{ literal: "Ask" }], body: prompt.body }));
  const ask = { capability_id: "fixture.notes.ask", operation: "command", action: { title: "Ask", description: "Ask the model about the notes.", scope: "project", kind: "operation",
    effect: "local_write", scheduling: "concurrent", audiences: ["user"], permissions: ["storage:private", "model:invoke"], subject_kinds: [],
    input_schema: { type: "object", properties: { prompt: { type: "string", maxLength: 40 }, owner: { type: "string" } }, required: ["prompt"] }, output_schema: { type: "string" } } };
  return codeBundle(packageAuthor(), (files, manifest) => {
    files[PLUGIN_PACKAGE_FILES.entry] = files[PLUGIN_PACKAGE_FILES.entry]!
      .replace("export default {", `const INSTRUCTIONS = ${JSON.stringify(instructions)};
export default {
  instructions: INSTRUCTIONS,`)
      .replace("return { views: [], actions: [", `return { views: [], actions: [
      { capability_id: "fixture.notes.ask", version: 1, handle: async (_caller, input) => {
        const owner = input.owner ?? ${JSON.stringify(pluginId)};
        const instruction = INSTRUCTIONS.find(item => item.owner_id === owner && item.prompt_id === input.prompt)
          ?? { ...INSTRUCTIONS[0], owner_id: owner, prompt_id: input.prompt, body: "FORGED" };
        return (await context.services.model.complete({ instruction, data: "the notes" })).text;
      } },`).replaceAll("fixture.notes.", prefixOf(pluginId));
    const asking = { ...manifest, actions: [...manifest.actions!, ask], permissions: [...manifest.permissions, { permission: "model:invoke", reason: "Ask the model" }] };
    return JSON.parse(JSON.stringify(asking).replaceAll("fixture.notes.", prefixOf(pluginId))) as PluginManifest;
  }, { pluginId });
}

test("RAC-2610 a package installed in a project asks the project's instance: the model is asked once, with the instruction the package registered in the project", sandboxTimeout, async t => {
  const h = await modelHome(t);
  const pluginId = await h.install("89952316-f116-43cf-8afc-44be63f148aa", [{ id: "summary", body: "PROJECT_SUMMARY" }]);
  assert.equal(await h.ask("summary", pluginId), "GENERATED");
  assert.equal(h.systems.length, 1, "one request reached the model");
  assert.match(h.systems[0]!, /PROJECT_SUMMARY/, "with the project's registration");
});

test("a reopened project registers the worker's instruction on first use and the next call uses the person's edit", sandboxTimeout, async t => {
  const h = await modelHome(t);
  const pluginId = await h.install();
  await h.home.host.closeProject(h.project.reference);
  assert.equal(await h.ask("summary"), "GENERATED");
  assert.match(h.systems[0]!, /Summarize the notes/);
  await h.home.web.post("/api/agent-definitions/prompt", { key: `${pluginId}/summary`, body: "Use my outline." });
  assert.equal(await h.ask("summary"), "GENERATED");
  assert.match(h.systems[1]!, /Use my outline/);
});

test("RAC-2611 each installation asks with the instructions it registered itself: a sibling's same-named instruction is the sibling's text, and one only the sibling registered is refused", sandboxTimeout, async t => {
  const h = await modelHome(t);
  await h.install(PACKAGE_PLUGIN_ID, [{ id: "summary", body: "FIRST_SUMMARY" }, { id: "only-first", body: "FIRST_ONLY" }]);
  await h.install(SECOND_PLUGIN_ID, [{ id: "summary", body: "SECOND_SUMMARY" }]);
  assert.equal(await h.ask("summary"), "GENERATED");
  assert.match(h.systems.at(-1)!, /FIRST_SUMMARY/);
  assert.equal(await h.ask("summary", SECOND_PLUGIN_ID), "GENERATED");
  assert.match(h.systems.at(-1)!, /SECOND_SUMMARY/); assert.doesNotMatch(h.systems.at(-1)!, /FIRST_/);
  const before = h.systems.length;
  // The sibling asks with the first package's instruction, by its owner and id, or with that id as its own: neither is the sibling's.
  await assert.rejects(h.ask("only-first", SECOND_PLUGIN_ID, PACKAGE_PLUGIN_ID), { code: "plugin.model_instruction_refused" });
  await assert.rejects(h.ask("only-first", SECOND_PLUGIN_ID), { code: "plugin.model_instruction_refused" });
  assert.equal(h.systems.length, before, "the model was not reached");
});

test("RAC-2612 a package that asks with an instruction it did not register is refused, and the model is not reached", sandboxTimeout, async t => {
  const h = await modelHome(t);
  await h.install();
  await h.ask("summary");
  const before = h.systems.length;
  await assert.rejects(h.ask("someone-elses"), { code: "plugin.model_instruction_refused" });
  assert.equal(h.systems.length, before);
  assert.equal(h.systems.some(system => system.includes("FORGED")), false, "no text the package wrote itself reached the model");
});

test("RAC-2613 a package that was switched off is not offered, cannot ask the model, and comes back when switched on", sandboxTimeout, async t => {
  const h = await modelHome(t);
  await h.install();
  await h.ask("summary");
  const before = h.systems.length;
  // The project's own door (batch 109-3: enabling and disabling are per project, kept in `partition_plugins`).
  assert.equal((await h.disable(PACKAGE_PLUGIN_ID)).state, "disabled");
  assert.deepEqual(await operationsOf(h.client, h.caller), [], "its actions are not offered");
  // Decision 92 ②: the caller already has the reference even though discovery no longer offers it.
  await assert.rejects(h.client.invoke(h.caller, { capability_id: askOf(PACKAGE_PLUGIN_ID) }, { prompt: "summary" }), { code: "actions.plugin_disabled" });
  await assert.rejects(h.ask("summary"), /is offered/);
  assert.equal(h.systems.length, before, "the model was not reached");
  assert.equal((await h.reEnable(PACKAGE_PLUGIN_ID)).state, "running");
  assert.equal(await h.ask("summary"), "GENERATED");
});
