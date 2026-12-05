import { changeMcpClientCredential } from "@molis-ai/molis-work-app-local-host";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import test from "node:test";
import { definePlugin, type PluginDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { sceneConfigurationActions, ActionError, bindActionClient, type ActionDefinition, type ActionSceneDefinition, type ActionSceneBinding, type ActionSceneHandlerBinding, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { LocalActionGatewayClient, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { withFunctionsService, type FunctionsHostOptions } from "../apps/local-host/dist/judgment-rules-host.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { functionContextActions, ruleFunctionAction } from "@molis-ai/molis-work-module-judgment-rules";
import { createActionMcpPorts, actionMcpToolName, handleMcpMessage } from "@molis-ai/molis-work-app-mcp";
import { grantMcpActions, revokeMcpAction } from "@molis-ai/molis-work-test-kit/local-host-http";
import { reviewEvidenceUrl } from "./fixtures/review-evidence.js";
import { projectPluginRuntime } from "./fixtures/plugin-installations.js";

test("PFG-19: unknown registered scenes can be authored in the real editor, enable a saved rule in one step, retain missing references, and report actual plugin-owned usages", { timeout: 120_000 }, async t => {
  const inputs: string[] = [];
  const functions: FunctionsHostOptions = { env: { TYPESAFE_API_KEY: "fixture-only" }, provider: {
    async evaluate(_key, record, input) { inputs.push(input); return { primitive: "noul", noul: 0.9, choice: null,
      score: null, legend: null, probabilities: {}, confidence: null, model: record.model }; },
  } };
  // Its plugin is installed by hand into the project's Runtime, which runs it only as an object it was told of (S-75 ⑥).
  const admitted = new Set<PluginDefinition>();
  const browser = await openGoalBrowser(t, "seeded", undefined, null, functions, undefined, {}, { installed: admitted }); if (!browser) return;
  const { localHost, store, projectId, homeDirectory, command, sessionId, evaluate, waitFor, click, navigate, reloadPage, origin, web } = browser;
  assert.ok(localHost); assert.ok(projectId);
  const reference = molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId });
  const sceneId = `Notes.Review:${randomUUID()}`;
  const caller: ActionCallContext = { actor_id: "web-user", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["notes:read", "notes:write", "functions:invoke"] };
  store.db.exec("CREATE TABLE fixture_review_notes (id TEXT PRIMARY KEY, content TEXT NOT NULL, state TEXT NOT NULL); CREATE TABLE fixture_review_bindings (id TEXT PRIMARY KEY, value TEXT NOT NULL, revision TEXT NOT NULL)");
  store.db.prepare("INSERT INTO fixture_review_notes VALUES ('note-1', '真实插件待审笔记', 'new')").run();
  const read: ActionDefinition = { capability_id: "unknown.review.notes", version: 1, operation: "query", action: { title: "查看笔记",
    description: "读取原笔记", kind: "query", effect: "read", scope: "project", audiences: ["user", "mcp"], permissions: ["notes:read"], subject_kinds: ["review_note"],
    input_schema: { type: "object", properties: {} }, output_schema: { type: "object", properties: { content: { type: "string" }, state: { type: "string" } }, required: ["content", "state"] } } };
  const write: ActionDefinition = { ...read, capability_id: "unknown.review.write", operation: "command", action: { ...read.action,
    title: "保存审核状态", kind: "operation", effect: "local_write", permissions: ["notes:write"],
    input_schema: { type: "object", properties: { state: { enum: ["ack", "later"] } }, required: ["state"] } } };
  const scene: ActionSceneDefinition = { scene_id: sceneId, version: 1, title: "笔记审核", description: "根据原笔记更新本插件的审核状态", trigger: "笔记提交审核",
    scope: "project", subject_kinds: ["review_note"], permissions: ["notes:read", "notes:write"], configuration_permissions: ["notes:write"],
    input_schema: { type: "object", properties: { content: { type: "string", minLength: 1, maxLength: 8000 } }, required: ["content"] },
    event_schema: { type: "object", properties: { note_id: { type: "string" } }, required: ["note_id"] },
    result_type: "molis.behavior-recommendation.v1", recommendation_labels: { ack: "通过审核", later: "稍后审核" },
    result_schema: { type: "object", properties: { status: { enum: ["ok", "needs_review"] }, suggested_behavior_ids: { type: "array", items: { enum: ["ack", "later"] } } }, required: ["status", "suggested_behavior_ids"] } };
  const other = { ...scene, scene_id: sceneId + ".other", title: "另一种审核", recommendation_labels: { ack: "另一个场景的同名选项", later: "另一个稍后" } };
  const nextVersion = { ...scene, version: 2, recommendation_labels: { ack: "第二版审核通过", later: "第二版稍后" } };
  const storageKey = (definition: ActionSceneDefinition) => definition.scene_id + ":" + definition.version;
  const note = () => store.db.prepare("SELECT content,state FROM fixture_review_notes WHERE id = 'note-1'").get() as { content: string; state: string };
  const current = (definition: ActionSceneDefinition) => {
    const row = store.db.prepare("SELECT value,revision FROM fixture_review_bindings WHERE id = ?").get(storageKey(definition)) as { value: string; revision: string } | undefined;
    return row ? { ...JSON.parse(row.value), revision: row.revision } as ActionSceneBinding : null;
  };
  let onTargets: (() => Promise<void>) | undefined;
  const handler = (definition: ActionSceneDefinition): ActionSceneHandlerBinding => ({ ...definition,
    targets: async () => { await onTargets?.(); return [{ binding_id: "notes-review", title: "原笔记审核规则", href: "/projects/" + projectId + "/", revision: current(definition)?.revision ?? null }]; },
    bindings: () => { const binding = current(definition); return binding ? [binding] : []; },
    bind: (_caller, binding, options) => {
      assert.ok(options, "the real authoring editor must use optimistic configuration");
      const result = options.expected_revision === null
        ? store.db.prepare("INSERT INTO fixture_review_bindings VALUES (?,?,?) ON CONFLICT(id) DO NOTHING").run(storageKey(definition), JSON.stringify(binding), randomUUID())
        : store.db.prepare("UPDATE fixture_review_bindings SET value = ?, revision = ? WHERE id = ? AND revision = ?").run(JSON.stringify(binding), randomUUID(), storageKey(definition), options.expected_revision);
      if (result.changes !== 1) throw new ActionError("fixture.conflict", "原配置已变化");
    },
    prepare: (_caller, event) => { assert.equal((event as { note_id: string }).note_id, "note-1"); return { input: { content: note().content } }; },
    consume: async (context, _input, result) => {
      const outcome = result as { status: string; suggested_behavior_ids: string[] };
      assert.equal(outcome.status, "ok"); assert.equal(definition.scene_id, sceneId);
      return localHost.actionClient(reference).invoke(context, write, { state: outcome.suggested_behavior_ids[0]! });
    },
  });
  const plugin = definePlugin({ manifest: { plugin_uuid: "1c817dea-b85d-44d3-a5fb-14e09fffd8fc", version: "1.0.0", name: "笔记审核",
    kind: "app", publisher: { publisher_id: "example", signature: "review-scenes" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: ["notes:read", "notes:write"].map(permission => ({ permission, reason: "读写原笔记审核" })),
    capabilities: { provides: [], consumes: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [read, write], action_scenes: [scene, nextVersion, other] },
    async start() { return { kind: "app", actions: [{ ...read, handle: () => note() }, { ...write, handle: (_caller, value) => {
      store.db.prepare("UPDATE fixture_review_notes SET state = ? WHERE id = 'note-1'").run((value as { state: string }).state); return note();
    } }], action_scenes: [handler(scene), handler(nextVersion), handler(other)] }; } });
  admitted.add(plugin);
  const runtime = await projectPluginRuntime(localHost, reference);
  const install = runtime.install({ definition: plugin, deployment: "local", grants: ["notes:read", "notes:write"] }).install;
  await runtime.start(install.install_id);
  const draft = withFunctionsService(homeDirectory, service => service.create({ primitive: "noul", name: "审核新笔记", function_key: "review_note" }), functions);
  const record = () => withFunctionsService(homeDirectory, service => service.get(draft.id), functions);
  const fill = async (selector: string, value: string) => evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); node.value = ${JSON.stringify(value)}; node.dispatchEvent(new Event('input', { bubbles: true })); node.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const saved = () => waitFor("document.querySelector('[data-functions-save-status]')?.textContent === '已保存'");
  const captures = reviewEvidenceUrl("function-scenes/");
  try {
    await mkdir(captures, { recursive: true });
    await command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
    await navigate(() => command("Page.navigate", { url: origin + "/settings/judgment-rules?project=" + projectId + "&rule=" + draft.id }, sessionId));
    await waitFor(`!!document.querySelector('[data-functions-destination="${sceneId}"]')`);
    await click(`[data-functions-destination="${sceneId}"][data-scene-version="2"]`);
    await saved(); assert.equal(record().scene_version, 2); assert.equal(record().scene_provider_id, install.plugin_id);
    await click('[data-functions-step="fn"]');
    assert.equal(await evaluate("document.querySelector('[data-map-key=true] option[value=ack]').textContent"), "第二版审核通过");
    await click('[data-functions-step="look"]');
    await click(`[data-functions-destination="${sceneId}"][data-scene-version="1"]`);
    await saved(); assert.equal(record().scene_id, sceneId);
    assert.equal(record().scene_version, 1); assert.equal(record().scene_provider_id, install.plugin_id);
    assert.equal(await evaluate("document.querySelectorAll('[data-functions-destination].is-current').length"), 1);
    const versions = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
    await writeFile(new URL("version-selection.png", captures), Buffer.from(versions.data, "base64"));
    await evaluate("document.querySelector('[data-functions-subject-details]').open = true");
    await click('[data-functions-source="review_note"]');
    await saved(); assert.deepEqual(record().subject_kinds, ["review_note"]);
    await click('[data-functions-step="fn"]');
    await fill('[data-functions-instructions]', "按原文审核");
    await fill('[data-noul-true]', "笔记符合要求"); await fill('[data-noul-false]', "需要补充信息");
    await fill('[data-map-key="true"]', "ack"); await fill('[data-map-key="false"]', "later");
    await saved();
    assert.equal(await evaluate("document.querySelector('[data-map-key=true]').selectedOptions[0].textContent"), "通过审核", "same symbolic output in another scene cannot override this consumer's label");
    assert.deepEqual(record().scene_map, { true: "ack", false: "later" });
    await runtime.stop(install.install_id); await reloadPage();
    await waitFor(`document.querySelector('[data-functions-destination="${sceneId}"]')?.disabled === true`);
    await click('[data-functions-step="fn"]');
    await fill('[data-functions-instructions]', "按原文审核，保留失效配置"); await saved();
    assert.equal(record().scene_id, sceneId); assert.deepEqual(record().scene_map, { true: "ack", false: "later" });
    assert.equal(record().scene_version, 1); assert.equal(record().scene_provider_id, install.plugin_id, "unavailable references survive unrelated edits");
    const missing = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
    await writeFile(new URL("missing-scene.png", captures), Buffer.from(missing.data, "base64"));
    await runtime.start(install.install_id); await reloadPage();
    await waitFor(`document.querySelector('[data-functions-destination="${sceneId}"]')?.disabled === false`);
    // Opened from a project, the trial and the samples go through that project too, as the saves do: the caller is in this project's
    // partition, so its work record is this project's (user decision 12-04, #2600 follow-up 1).
    const trialWrites: { method: string; path: string }[] = [];
    t.after(browser.on("Network.requestWillBeSent", ({ request }, session) => {
      const { url, method } = request as { url: string; method: string };
      const path = new URL(url).pathname;
      if (session === sessionId && method !== "GET" && /\/api\/functions\/[^/]+\/(samples|preview)/u.test(path)) trialWrites.push({ method, path });
    }));
    await command("Network.enable", {}, sessionId);
    await click('[data-functions-step="use"]');
    await fill('[data-functions-preview-input]', "真实插件待审笔记"); await click('[data-functions-preview]');
    // D-16: the saved rule is already in effect; the trial only shows what it would answer.
    await waitFor("document.querySelector('[data-functions-last-preview]')?.hidden === false");
    await click("[data-functions-save-sample]"); await waitFor("!!document.querySelector('[data-sample-id] [data-sample-remove]')");
    await click("[data-sample-id] [data-sample-remove]"); await waitFor("!document.querySelector('[data-sample-id]')");
    const rulePath = `/projects/${projectId}/api/functions/${draft.id}`;
    assert.deepEqual(trialWrites, [{ method: "POST", path: `${rulePath}/preview` }, { method: "POST", path: `${rulePath}/samples` },
      { method: "POST", path: `${rulePath}/samples/delete` }], "the trial and the samples go through the project");
    assert.deepEqual(record().samples, [], "the sample was added and removed in the Home's one rule store");
    const published = record(); assert.ok(published.last_preview);
    assert.equal(published.scene_version, 1); assert.equal(published.scene_provider_id, install.plugin_id);
    const enableButton = `[data-functions-scene-id="${sceneId}"][data-functions-scene-version="1"][data-functions-scene-bind="on"]`;
    const disableButton = `[data-functions-scene-id="${sceneId}"][data-functions-scene-version="1"][data-functions-scene-bind="off"]`;
    await waitFor(`!!document.querySelector('${enableButton}') && !document.querySelector('${enableButton}').disabled`);
    assert.equal(current(scene), null, "discovery does not create a plugin configuration");
    await click(enableButton);
    await waitFor(`!!document.querySelector('${disableButton}')`);
    const binding = current(scene)!;
    assert.equal(binding.function.provider_id, "system.functions"); assert.equal(binding.function.version, ruleFunctionAction(published).version);
    const scenes = localHost.sceneClient(reference);
    assert.deepEqual(await scenes.runScene(caller, scene, binding.binding_id, { note_id: "note-1" }), { content: "真实插件待审笔记", state: "ack" });
    assert.equal(note().state, "ack"); assert.equal(inputs.at(-1), "真实插件待审笔记");
    // The rules page opened from Home sees only Home's bindings, not this project's. A save that would leave a rule that evaluates now
    // unable to evaluate is refused for every rule, so the last saved rule stays in effect for the binding here all the same.
    await navigate(() => command("Page.navigate", { url: origin + "/settings/judgment-rules?rule=" + draft.id }, sessionId));
    await waitFor("!!document.querySelector('[data-functions-step=\"fn\"]')");
    await click('[data-functions-step="fn"]');
    await fill('[data-functions-instructions]', "");
    await waitFor("document.querySelector('[data-functions-save-status]')?.textContent === '未保存 · 还没填完'");
    // The note says which part is missing, and that input is marked.
    assert.deepEqual(await evaluate(`[document.querySelector('[data-functions-note]').textContent, document.querySelector('[data-functions-instructions]').getAttribute('aria-invalid')]`),
      ["判断说明还没填，生效的仍是上次保存的内容。", "true"]);
    assert.deepEqual(record(), published);
    await navigate(() => command("Page.navigate", { url: origin + "/settings/judgment-rules?project=" + projectId + "&rule=" + draft.id }, sessionId));
    await waitFor(`!!document.querySelector('[data-functions-destination="${sceneId}"]')`);
    const manager = { ...caller, permissions: [...caller.permissions, "functions:manage"] };
    const actions = localHost.actionClient(reference);
    assert.equal((await bindActionClient(actions, () => manager).invoke(functionContextActions.catalog, {})).catalog.destinations.find(row => row.destination_id === sceneId)?.title, "笔记审核");
    await assert.rejects(actions.invoke(caller, functionContextActions.catalog, {}), { code: "actions.forbidden" });
    // A project named in the input is dropped before the handler (W1-b): the catalog is this project's own, the same as without it.
    assert.deepEqual(await actions.invoke(manager, functionContextActions.catalog, { project_id: "foreign" } as never), await actions.invoke(manager, functionContextActions.catalog, {}));
    assert.deepEqual((await bindActionClient(localHost.homeActionClient(), () => ({ ...manager, project_id: null })).invoke(functionContextActions.usages, { id: published.id })).usages, [], "global context must not borrow this project's usages");
    const mcpCaller: ActionCallContext = { actor_id: "runtime:scene-author", project_id: projectId, audience: "mcp", principal: { kind: "mcp_client", client_id: "runtime:scene-author" }, permissions: [] };
    const views = await localHost.inspectActions(mcpCaller, reference);
    const viewOf = (definition: ActionDefinition) => views.find(row => row.capability_id === definition.capability_id)!;
    // The MCP client is granted through the access settings, as a person grants it; the Host checks each grant against what the client can really use.
    await grantMcpActions(web, { clientId: mcpCaller.actor_id, projectId, actions: [functionContextActions.catalog, functionContextActions.usages, functionContextActions.targets,
      functionContextActions.configure, ...Object.values(sceneConfigurationActions(scene)), ruleFunctionAction(published), read, write].map(viewOf) });
    // The cross-process gateway an MCP client process uses; the Host rereads the grants on every call.
    changeMcpClientCredential(homeDirectory, mcpCaller.actor_id, "connect");
    const gateway = new LocalActionGatewayClient({ url: origin, homeDirectory, clientId: mcpCaller.actor_id, projectId, controlToken: browser.controlToken });
    await gateway.discover(mcpCaller);
    const mcpQuery = async <I, O>(definition: ActionDefinition<I, O>, args: I): Promise<O> => {
      const ports = createActionMcpPorts({ service: gateway, context: () => mcpCaller, serverInfo: { name: "scene-authoring", version: "1" } });
      const response = await handleMcpMessage({ id: 1, method: "tools/call", params: { name: actionMcpToolName(definition), arguments: args } }, ports);
      const result = response!.result as { isError: boolean; content: { text: string }[] };
      assert.equal(result.isError, false, JSON.stringify(response));
      return JSON.parse(result.content[0]!.text);
    };
    assert.equal((await mcpQuery(functionContextActions.catalog, {})).catalog.destinations.find(row => row.destination_id === sceneId)?.availability?.available, true);
    const mcpUsage = (await mcpQuery(functionContextActions.usages, { id: published.id })).usages[0];
    assert.ok(mcpUsage && "binding_id" in mcpUsage); assert.equal(mcpUsage.binding_id, binding.binding_id);
    const target = (await mcpQuery(functionContextActions.targets, { id: published.id })).targets.find(row => row.scene_id === sceneId)!;
    assert.equal(target.binding?.revision, binding.revision);
    const configure = { id: published.id, scene_id: sceneId, scene_version: target.scene_version, provider_id: target.provider_id,
      binding_id: target.binding_id, expected_revision: target.revision, enabled: false };
    assert.deepEqual(await mcpQuery(functionContextActions.configure, configure), { ok: true });
    assert.equal(current(scene)?.enabled, false, "MCP changes the original plugin-owned configuration");
    await reloadPage();
    await waitFor(`!!document.querySelector('${enableButton}')`);
    await click('[data-functions-step="use"]');
    await waitFor(`!!document.querySelector('${enableButton}') && !document.querySelector('${enableButton}').disabled`);
    await click(enableButton); await waitFor(`!!document.querySelector('${disableButton}')`);
    assert.equal(current(scene)?.enabled, true, "the web editor observes MCP changes and re-enables the same owner record");
    let targetReads = 0;
    onTargets = async () => {
      if (++targetReads === 2) {
        const disable = viewOf(sceneConfigurationActions(scene).disable);
        await revokeMcpAction(web, { clientId: mcpCaller.actor_id, projectId, action: { capability_id: disable.capability_id, version: disable.version, provider_id: disable.provider.provider_id } });
      }
    };
    const beforeRevocation = current(scene)!;
    await assert.rejects(gateway.invoke(mcpCaller, functionContextActions.configure,
      { ...configure, expected_revision: beforeRevocation.revision, enabled: false }), { code: "mcp.action_revoked" });
    onTargets = undefined;
    assert.equal(current(scene)?.enabled, true, "a write grant revoked after discovery prevents disabling the original binding");
    assert.equal(current(scene)?.revision, beforeRevocation.revision);

    const revokedTarget = (await mcpQuery(functionContextActions.targets, { id: published.id })).targets.find(row => row.scene_id === sceneId)!;
    assert.equal(revokedTarget.configuration_availability.available, false, "the exact disabled grant is reflected even while other actions retain the same named permission");
    assert.equal(record().scene_id, sceneId, "revocation must preserve the original author's reference");
    await reloadPage(); await waitFor("document.querySelector('[data-functions-usages]')?.textContent.includes('原笔记审核规则')");
    await click('[data-functions-step="use"]');
    assert.equal(await evaluate("document.querySelector('[data-functions-usages] a')?.getAttribute('href')"), binding.href);
    assert.equal(await evaluate("document.querySelector('[data-functions-usages]').textContent.includes('已启用')"), true);
    // A place written for another scene says so in the shared words, never with the internal mismatch code.
    assert.deepEqual(await evaluate("({ words: document.querySelector('[data-functions-usages]').textContent.includes(globalThis.t.text('common.scene-mismatch.other_scene')), code: document.querySelector('[data-functions-usages]').textContent.includes('scene mismatch:') })"),
      { words: true, code: false });
    await evaluate("document.querySelector('[data-functions-usages]').scrollIntoView({block:'center'})");
    await waitFor("document.getAnimations().every(animation => animation.playState !== 'running')");
    const bound = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
    await writeFile(new URL("real-usage.png", captures), Buffer.from(bound.data, "base64"));
    await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false }, sessionId);
    await click(disableButton); await waitFor(`!!document.querySelector('${enableButton}')`);
    assert.equal(current(scene)?.enabled, false, "narrow-screen controls change the original binding");
    await click(enableButton); await waitFor(`!!document.querySelector('${disableButton}')`);
    assert.equal(current(scene)?.enabled, true);
    await evaluate("document.querySelector('[data-functions-usages]').scrollIntoView({block:'center'})");
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true, "usage links must fit the narrow system panel");
    const narrow = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
    await writeFile(new URL("real-usage-narrow.png", captures), Buffer.from(narrow.data, "base64"));
    await click('[data-functions-step="look"]');
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    assert.equal(await evaluate("document.querySelector('[data-functions-destination].is-current')?.dataset.sceneVersion"), "1");
    const narrowVersions = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
    await writeFile(new URL("version-selection-narrow.png", captures), Buffer.from(narrowVersions.data, "base64"));
    await runtime.stop(install.install_id); await runtime.start(install.install_id);
    assert.equal((await scenes.usages(caller)).find(use => use.binding_id === binding.binding_id)?.function.provider_id, "system.functions");
    assert.equal(record().scene_version, 1); assert.equal(record().scene_provider_id, install.plugin_id);

    // PFG-19 / PF-A12: a saved rule is enabled in one step, without a trial (D-16); it binds the single matching target without widening scope,
    // and the rule the binding had before is left as it was.
    const earlier = record();
    await command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
    const oneStep = withFunctionsService(homeDirectory, service => service.create({ primitive: "noul", name: "一步启用审核", function_key: "review_note_one_step" }), functions);
    await navigate(() => command("Page.navigate", { url: origin + "/settings/judgment-rules?project=" + projectId + "&rule=" + oneStep.id }, sessionId));
    await waitFor(`!!document.querySelector('[data-functions-destination="${sceneId}"][data-scene-version="1"]')`);
    await click(`[data-functions-destination="${sceneId}"][data-scene-version="1"]`);
    await saved();
    await click('[data-functions-source="review_note"]');
    await saved();
    await click('[data-functions-step="fn"]');
    await fill('[data-functions-instructions]', "一步启用直接判断");
    await fill('[data-noul-true]', "内容完整");
    await fill('[data-noul-false]', "缺少信息");
    await saved();
    await click('[data-functions-step="use"]');
    await waitFor(`!!document.querySelector('${enableButton}') && !document.querySelector('${enableButton}').disabled`);
    assert.ok(await evaluate<boolean>("document.querySelectorAll('[data-functions-release-facts] .mw-fact-row').length >= 2"), "facts stay visible before enabling");
    assert.equal(await evaluate("document.querySelector('[data-functions-trial-hint]')?.hidden"), false, "not having tried the rule is mentioned, not asked for");
    await click(enableButton);
    try {
      await waitFor(`!!document.querySelector('${disableButton}') && document.querySelector('[data-functions-usages]')?.textContent.includes('已启用')`);
    } catch (err) {
      const diag = await evaluate("({ note: document.querySelector('[data-functions-note]')?.textContent, usages: document.querySelector('[data-functions-usages]')?.textContent })");
      throw new Error(`oneStep enable timed out: ${JSON.stringify(diag)}`, { cause: err });
    }
    const activated = current(scene)!;
    assert.equal(activated.enabled, true);
    assert.equal(activated.function.capability_id, "functions.rule.review_note_one_step");
    assert.equal(activated.function.version, 1);
    assert.deepEqual(record(), earlier, "the rule the binding had before is left as it was");
    assert.deepEqual(await scenes.runScene(caller, scene, activated.binding_id, { note_id: "note-1" }), { content: "真实插件待审笔记", state: "ack" });
    // Coming back to the third step redraws the use from its owner: switched off elsewhere while the page showed another step, it reads as off.
    await click('[data-functions-step="look"]');
    store.db.prepare("UPDATE fixture_review_bindings SET value = ?, revision = ? WHERE id = ?").run(JSON.stringify({ ...activated, revision: undefined, enabled: false }), randomUUID(), storageKey(scene));
    await click('[data-functions-step="use"]');
    await waitFor(`!!document.querySelector('${enableButton}') && !document.querySelector('${disableButton}')`);
    await click(enableButton); await waitFor(`!!document.querySelector('${disableButton}')`);
    const reenabled = current(scene)!;
    assert.equal(reenabled.enabled, true);

    // A rule in use is not moved to another scene by a save: the pick stays on the page with the reason, and the rule as saved stays in effect.
    // Making it unfinished first is refused the same way, so there is no way round in steps; turning the use off first is how it moves.
    const inUse = withFunctionsService(homeDirectory, service => service.get(oneStep.id), functions);
    const otherButton = `[data-functions-destination="${sceneId}.other"]`;
    const page = () => evaluate<{ status: string; note: string; picked: string | undefined }>(`({ status: document.querySelector('[data-functions-save-status]')?.textContent ?? '',
      note: document.querySelector('[data-functions-note]')?.hidden ? '' : document.querySelector('[data-functions-note]')?.textContent ?? '',
      picked: document.querySelector('[data-functions-destination].is-current')?.dataset.functionsDestination })`);
    await click('[data-functions-step="look"]');
    await click(otherButton);
    await waitFor("document.querySelector('[data-functions-save-status]')?.textContent === '未保存 · 请修正后重试'");
    const moved = await page();
    assert.match(moved.note, /正在别的用途里使用/, "the reason is said");
    assert.equal(moved.picked, sceneId + ".other", "the pick stays on the page");
    assert.deepEqual(withFunctionsService(homeDirectory, service => service.get(oneStep.id), functions), inUse, "the rule as saved stays in effect");
    assert.equal(current(scene)?.revision, reenabled.revision);
    await click('[data-functions-step="fn"]');
    await fill('[data-functions-instructions]', "");
    await waitFor("document.querySelector('[data-functions-save-status]')?.textContent === '未保存 · 还没填完'");
    assert.deepEqual(await page(), { status: "未保存 · 还没填完", note: "判断说明还没填，生效的仍是上次保存的内容。", picked: sceneId + ".other" });
    assert.deepEqual(withFunctionsService(homeDirectory, service => service.get(oneStep.id), functions), inUse);
    await reloadPage(); await waitFor(`!!document.querySelector('${disableButton}')`);
    await click('[data-functions-step="use"]');
    await click(disableButton); await waitFor(`!!document.querySelector('${enableButton}')`);
    await click('[data-functions-step="look"]');
    await click(otherButton); await saved();
    assert.equal(withFunctionsService(homeDirectory, service => service.get(oneStep.id), functions).scene_id, sceneId + ".other", "with its use off, the rule moves");
    await click(`[data-functions-destination="${sceneId}"][data-scene-version="1"]`); await saved();
    await click('[data-functions-step="use"]');
    // The panel is redrawn from the saved rule: back in this scene, the use can be switched on again.
    await waitFor(`document.querySelector('${enableButton}')?.disabled === false`);
    await click(enableButton); await waitFor(`!!document.querySelector('${disableButton}')`);
    assert.equal(current(scene)?.enabled, true); assert.equal(current(scene)?.function.capability_id, "functions.rule.review_note_one_step");

    // Opened from a project, the page creates, saves and deletes through that project: the scene is found among the project's own, which
    // the Home's rules page cannot see.
    const writes: { method: string; path: string }[] = [];
    t.after(browser.on("Network.requestWillBeSent", ({ request }, session) => {
      if (session !== sessionId) return;
      const { url, method } = request as { url: string; method: string };
      const path = new URL(url).pathname;
      if (method !== "GET" && path.includes("/api/functions")) writes.push({ method, path });
    }));
    await command("Network.enable", {}, sessionId);
    const before = new Set(withFunctionsService(homeDirectory, service => service.list(), functions).map(rule => rule.id));
    await click("[data-functions-back]"); await waitFor("document.querySelector('[data-functions=workbench]').dataset.expanded === 'false'");
    await click("[data-functions-new]");
    await click('[data-functions-create-form] button[value="noul"]');
    await waitFor(`!!document.querySelector('[data-functions-destination="${sceneId}"][data-scene-version="1"]') && !document.querySelector('[data-functions-create-dialog]').open`);
    const created = withFunctionsService(homeDirectory, service => service.list(), functions).find(rule => !before.has(rule.id))!;
    assert.ok(created);
    await click(`[data-functions-destination="${sceneId}"][data-scene-version="1"]`); await saved();
    assert.equal(withFunctionsService(homeDirectory, service => service.get(created.id), functions).scene_provider_id, install.plugin_id, "pinned to the scene this project has");
    await click("[data-functions-delete]");
    await waitFor("!!document.querySelector('[data-functions-undo-act]')");
    assert.equal(withFunctionsService(homeDirectory, service => service.list(), functions).some(rule => rule.id === created.id), false);
    const projectPath = `/projects/${projectId}/api/functions`;
    assert.deepEqual(writes, [
      { method: "POST", path: projectPath },
      { method: "POST", path: `${projectPath}/${created.id}` },
      { method: "POST", path: `${projectPath}/${created.id}/delete` },
    ], "every write goes through the project");

    // User decision 94: another plugin offers a scene of the same id, version and name. The editor offers both; the title stays the scene's name and
    // version, a line under it says which plugin each is from, and the choice keeps the plugin the person picked.
    const twin = definePlugin({ manifest: { plugin_uuid: "6f0e1d2c-3b4a-4596-8a7b-c8d9e0f1a2b3", version: "1.0.0", name: "团队审核",
      kind: "app", publisher: { publisher_id: "example", signature: "review-scenes-twin" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: ["notes:read", "notes:write"].map(permission => ({ permission, reason: "读写原笔记审核" })),
      capabilities: { provides: [], consumes: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [], action_scenes: [scene] },
      async start() { return { kind: "app", actions: [], action_scenes: [{ ...scene, bindings: () => [], bind: () => {}, consume: () => ({}) }] }; } });
    admitted.add(twin);
    const twinInstall = runtime.install({ definition: twin, deployment: "local", grants: ["notes:read", "notes:write"] }).install;
    await runtime.start(twinInstall.install_id);
    try {
      const shared = withFunctionsService(homeDirectory, service => service.create({ primitive: "noul", name: "同名场景", function_key: "review_note_same_name" }), functions);
      await navigate(() => command("Page.navigate", { url: origin + "/settings/judgment-rules?project=" + projectId + "&rule=" + shared.id }, sessionId));
      const twinButton = `[data-functions-destination="${sceneId}"][data-scene-version="1"][data-scene-provider="${twinInstall.plugin_id}"]`;
      await waitFor(`!!document.querySelector('${twinButton}')`);
      const card = (selector: string) => evaluate<{ provider: string; title: string; from: string | null }[]>(`[...document.querySelectorAll('${selector}')]
        .map(node => ({ provider: node.dataset.sceneProvider, title: node.querySelector('strong').textContent, from: node.querySelector('.functions-dest-from')?.textContent ?? null }))`);
      assert.deepEqual((await card(`[data-functions-destination="${sceneId}"][data-scene-version="1"]`)).toSorted((x, y) => x.provider.localeCompare(y.provider)), [
        { provider: install.plugin_id, title: "笔记审核 · v1", from: "来自插件「笔记审核」" }, { provider: twinInstall.plugin_id, title: "笔记审核 · v1", from: "来自插件「团队审核」" },
      ].toSorted((x, y) => x.provider.localeCompare(y.provider)), "each same-named destination says which plugin it is from");
      assert.deepEqual(await card(`[data-functions-destination="${sceneId}"][data-scene-version="2"]`), [{ provider: install.plugin_id, title: "笔记审核 · v2", from: "来自插件「笔记审核」" }],
        "another version under a name another plugin also uses says its plugin too");
      assert.deepEqual(await card(`[data-functions-destination="${sceneId}.other"]`), [{ provider: install.plugin_id, title: "另一种审核 · v1", from: null }],
        "a destination no other plugin shares has no plugin line");
      await click(twinButton);
      await saved();
      const chosen = withFunctionsService(homeDirectory, service => service.get(shared.id), functions);
      assert.equal(chosen.scene_id, sceneId); assert.equal(chosen.scene_version, 1);
      assert.equal(chosen.scene_provider_id, twinInstall.plugin_id, "the rule keeps the plugin the person picked");
      assert.equal(await evaluate("document.querySelector('[data-functions-destination].is-current')?.dataset.sceneProvider"), twinInstall.plugin_id);
      // The capability page lists the same scenes and tells them apart the same way.
      await navigate(() => command("Page.navigate", { url: origin + "/settings/library?action=functions.rule.review_note_one_step&version=1&project=" + projectId }, sessionId));
      await waitFor(`[...document.querySelectorAll('.capability-scene-from')].some(n => n.textContent.includes('团队审核'))`);
      const listed = await evaluate<string[]>(`[...document.querySelectorAll('.capability-uses li')].filter(li => /审核/.test(li.querySelector('strong')?.textContent ?? ''))
        .map(li => li.querySelector('strong').textContent + ' | ' + (li.querySelector('.capability-scene-from')?.textContent ?? '-'))`);
      assert.equal(await evaluate("document.body.textContent.includes('scene mismatch:')"), false, "the capability page shows mismatches in words");
      assert.deepEqual(listed.toSorted(), ["原笔记审核规则 | -", "另一种审核 | -", "笔记审核 · v1 | 来自插件「团队审核」", "笔记审核 · v1 | 来自插件「笔记审核」", "笔记审核 · v2 | 来自插件「笔记审核」"].toSorted(),
        "the capability page names the version and the plugin where scenes read alike");
    } finally { await runtime.stop(twinInstall.install_id); }
  } finally { await runtime.stop(install.install_id); }
});
