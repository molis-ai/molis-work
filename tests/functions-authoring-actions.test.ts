import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bindActionClient, type ActionCallContext, type ActionSceneDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JudgmentRuleRecord, TypeSafeProvider } from "@molis-ai/molis-work-contracts/modules/functions";
import { withConnectorConnections, LocalMcpServer, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { functionAuthoringActions as authoring, functionContextActions, functionsActions, publishedFunctionAction, createFunctionsService } from "@molis-ai/molis-work-module-judgment-rules";
import { serveTestHost } from "./fixtures/test-home.js";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { ConnectorConnectionStore } from "@molis-ai/molis-work-service-connector-host";
import { functionsActionProvider } from "@molis-ai/molis-work-module-judgment-rules";
import { functionsConnectionSnapshot, withFunctionsService, withFunctionsServiceAsync } from "../apps/local-host/dist/judgment-rules-host.js";

const owner: ActionCallContext = { actor_id: "owner", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["functions:manage", "functions:invoke"] };

// D-16: a saved rule is in effect, so whether it fits a scene is checked where it is used (choosing it for a scene, binding it), not
// when it is saved. A rule written for a scene that is missing, offline or a different version is kept as written; the place that would
// use it refuses it with the scene's own answer.
test("D-16 scene compatibility is checked where a rule is used: saving keeps what was written, binding refuses what does not fit", async () => {
  const home = await mkdtemp(join(tmpdir(), "rule-scene-use-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, functions: { env: { TYPESAFE_API_KEY: "fixture-only" }, provider: {
    async evaluate(_key, record) { return { primitive: "noul", noul: .9, choice: null, score: null, legend: null, probabilities: {}, confidence: null, model: record.model }; },
  } } });
  const actions = bindActionClient(host.homeActionClient(), () => owner);
  const providerId = "884fd18d-8ea6-41e0-a481-49b57b410149";
  const scene: ActionSceneDefinition = { scene_id: providerId, version: 1, title: "Review", description: "Review original notes", trigger: "Note submitted",
    scope: "home", permissions: [], subject_kinds: ["note"], result_type: "molis.behavior-recommendation.v1",
    input_schema: { type: "object", properties: { content: { type: "string", minLength: 1, maxLength: 8000 } }, required: ["content"] },
    result_schema: { type: "object", properties: { suggested_behavior_ids: { type: "array", items: { enum: ["ack", "later"] } } }, required: ["suggested_behavior_ids"] } };
  const register = (definition: ActionSceneDefinition, id = providerId) => host.actionRegistry().registerProvider({ provider: { provider_id: id, title: "Review", kind: "system" },
    definitions: [], handlers: [], scenes: [definition], scene_handlers: [{ ...definition, bindings: () => [], bind: () => {}, consume: () => ({}) }] });
  const bind = (rule: JudgmentRuleRecord, version: number) => host.sceneClient().bind(owner, { binding_id: `bind-${rule.id}-${version}`, scene_id: scene.scene_id,
    scene_version: version, project_id: null, title: "Review", function: { ...publishedFunctionAction(rule), provider_id: "system.functions" }, enabled: true });
  try {
    // Written for a scene no one offers yet, and for the wrong kind of object: saved as written, in effect, callable on its own.
    const { function: created } = await actions.invoke(authoring.create, { primitive: "noul", name: "Review" });
    const unfit = (await actions.invoke(authoring.update, { id: created.id, patch: { instructions: "Review", scene_id: scene.scene_id, scene_version: 1,
      scene_provider_id: providerId, subject_kinds: ["wrong"], criteria: { true_description: "Accept", false_description: "Later" }, scene_map: { true: "ack", false: "later" } } })).function;
    assert.deepEqual(unfit.subject_kinds, ["wrong"]);
    assert.equal((await actions.invoke(publishedFunctionAction(unfit), { content: "A note" })).status, "ok");
    const remove = register(scene);
    await assert.rejects(bind(unfit, 1), { code: "actions.scene_incompatible" });
    const fit = (await actions.invoke(authoring.update, { id: created.id, patch: { subject_kinds: ["note"] } })).function;
    await bind(fit, 1);
    // A mapping to a behaviour the scene does not accept is saved, and refused where it would be used.
    const { function: other } = await actions.invoke(authoring.create, { primitive: "noul", name: "Other" });
    const unaccepted = (await actions.invoke(authoring.update, { id: other.id, patch: { instructions: "Review", scene_id: scene.scene_id, scene_version: 1,
      scene_provider_id: providerId, subject_kinds: ["note"], criteria: { true_description: "Accept", false_description: "Later" }, scene_map: { true: "not-accepted", false: "later" } } })).function;
    assert.equal(unaccepted.scene_map.true, "not-accepted");
    await assert.rejects(bind(unaccepted, 1), { code: "actions.scene_incompatible" });

    const removeSecond = register({ ...scene, version: 2, recommendation_labels: { ack: "Version two approval", later: "Version two deferral" } });
    const catalog = (await actions.invoke(functionContextActions.catalog, {})).catalog;
    // Both versions are listed under one scene id, so a selection by id alone matches two destinations and the page (see
    // tests/functions-plugin.test.ts) suggests nothing; a pinned version and provider match one, whose first suggestion is its own label.
    const destinations = catalog.destinations.filter(row => row.destination_id === scene.scene_id);
    assert.deepEqual(destinations.map(row => [row.scene_version, row.provider_id]), [[1, providerId], [2, providerId]], "old ID-only selection must not guess among versions");
    const labelled = (version: number) => catalog.options.filter(row => row.destination_id === scene.scene_id && row.scene_version === version && row.provider_id === providerId);
    assert.equal(destinations.find(row => row.scene_version === 2)?.option_ids[0], "ack");
    assert.equal(labelled(2).find(row => row.option_id === "ack")?.title, "Version two approval");
    assert.equal(labelled(1).find(row => row.option_id === "ack")?.title, "ack", "version one declares no label");
    const { function: pinned } = await actions.invoke(authoring.create, { primitive: "noul", name: "Pinned version" });
    await assert.rejects(actions.invoke(authoring.update, { id: pinned.id, patch: { scene_id: scene.scene_id, scene_version: 2 } }), { code: "functions.invalid" });
    const exact = (await actions.invoke(authoring.update, { id: pinned.id, patch: { instructions: "Review", scene_id: scene.scene_id, scene_version: 2, scene_provider_id: providerId,
      subject_kinds: ["note"], criteria: { true_description: "Accept", false_description: "Later" }, scene_map: { true: "ack", false: "later" } } })).function;
    assert.deepEqual(publishedFunctionAction(exact).action.result_scene, { scene_id: scene.scene_id, version: 2, provider_id: providerId });
    let compatible = await host.sceneClient().discoverScenes(owner, publishedFunctionAction(exact));
    assert.equal(compatible.find(row => row.definition.version === 1)?.compatible, false);
    assert.equal(compatible.find(row => row.definition.version === 2)?.compatible, true);
    await assert.rejects(bind(exact, 1), { code: "actions.scene_incompatible" });
    removeSecond();
    const removeReplacement = register({ ...scene, version: 2 }, "replacement-provider");
    compatible = await host.sceneClient().discoverScenes(owner, publishedFunctionAction(exact));
    assert.equal(compatible.find(row => row.definition.version === 2)?.compatible, false, "a matching schema does not redirect an authored provider reference");
    const standalone = await actions.invoke(publishedFunctionAction(exact), { content: "Still callable without its consumer" });
    assert.equal(standalone.status, "ok");
    removeReplacement(); remove();
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("system rule authoring shares the real Host across HTTP and internal calls, preserves data on restart and enforces grants", async () => {
  const home = await mkdtemp(join(tmpdir(), "rule-authoring-"));
  const calls: string[] = [];
  const provider: TypeSafeProvider = { async evaluate(_key, record, input) {
    calls.push(input);
    return { primitive: record.primitive, choice: record.primitive === "choice" ? "yes" : null,
      noul: record.primitive === "noul" ? .8 : null, score: record.primitive === "score" ? 1 : null,
      legend: record.primitive === "score" ? ["low", "high"] : null, probabilities: {}, confidence: null, model: "jev-1.13.0" };
  } };
  const functions = { env: { TYPESAFE_API_KEY: "test-only-not-a-real-key" }, provider };
  let host = new MolisWorkLocalHost({ homeDirectory: home, functions });
  const first = await serveTestHost(null, { home, host });
  let second: Awaited<ReturnType<typeof serveTestHost>> | undefined;
  try {
    const { origin, controlToken } = first;
    const http = async (path: string, body?: unknown, status = 200) => {
      const response = await fetch(origin + path, { method: body === undefined ? "GET" : "POST", body: body === undefined ? undefined : JSON.stringify(body),
        headers: { origin, "content-type": "application/json", "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": crypto.randomUUID() } });
      const payload = await response.json(); assert.equal(response.status, status, JSON.stringify(payload)); return payload as { function: JudgmentRuleRecord; code?: string };
    };
    const client = host.homeActionClient(), actions = bindActionClient(client, () => owner);
    await assert.rejects(client.invoke({ ...owner, permissions: ["functions:invoke"] }, authoring.create, {}), { code: "actions.forbidden" });
    await assert.rejects(client.invoke(owner, authoring.create, { primitive: "bogus" }), { code: "actions.input_invalid" });
    const published: JudgmentRuleRecord[] = []; // in effect as soon as saved
    for (const primitive of ["choice", "noul", "score"] as const) {
      const draft = (await http("/api/functions", { primitive, function_key: `auth_${primitive}`, name: `Rule ${primitive}` })).function;
      assert.equal((await actions.invoke(authoring.get, { id: draft.id })).function.function_key, draft.function_key);
      const criteria = primitive === "choice" ? [{ key: "yes", description: "yes" }, { key: "no", description: "no" }]
        : primitive === "score" ? ["low", "high"] : { true_description: "yes", false_description: "no" };
      // Before it says what it decides, a saved rule is not offered; once it does, the save puts it in effect.
      assert.ok(!(await client.discover(owner)).some(row => row.capability_id === publishedFunctionAction(draft).capability_id));
      const live = (await actions.invoke(authoring.update, { id: draft.id, patch: { instructions: "Check the input", criteria } })).function;
      published.push(live);
      assert.ok((await client.discover(owner)).some(row => row.capability_id === publishedFunctionAction(live).capability_id && row.version === publishedFunctionAction(live).version));
      await actions.invoke(publishedFunctionAction(live), { content: `invoke-${primitive}` });
      await assert.rejects(client.invoke({ ...owner, permissions: ["functions:manage"] }, authoring.preview, { id: draft.id, input: "denied" }), { code: "actions.forbidden" });
      const preview = (await http(`/api/functions/${draft.id}/preview`, { input: `preview-${primitive}` })).function;
      assert.equal(preview.last_preview?.primitive, primitive, "HTTP preview must use the Host-injected provider");
      published[published.length - 1] = preview;
    }
    assert.deepEqual(calls, ["invoke-choice", "preview-choice", "invoke-noul", "preview-noul", "invoke-score", "preview-score"]);
    const draft = (await actions.invoke(authoring.create, { name: "Samples" })).function;
    const sampled = (await actions.invoke(authoring.addSample, { id: draft.id, input: "example" })).function;
    assert.equal(sampled.samples[0]?.input, "example");
    assert.equal((await actions.invoke(authoring.removeSample, { id: draft.id, sample_id: sampled.samples[0]!.id })).function.samples.length, 0);
    await http(`/api/functions/${draft.id}/delete`, {});
    await assert.rejects(actions.invoke(authoring.get, { id: draft.id }), { code: "functions.not_found" });
    assert.deepEqual(host.status().projects, [], "authoring does not create an artificial project");
    await first.close();
    await host.close();
    host = new MolisWorkLocalHost({ homeDirectory: home, functions });
    // The reopened Host is served again: the MCP client below is granted through the access settings, as a person grants it.
    second = await serveTestHost(null, { home, host });
    const reopened = bindActionClient(host.homeActionClient(), () => owner);
    for (const live of published) assert.deepEqual((await reopened.invoke(authoring.get, { id: live.id })).function, live);
    const library = createFunctionsService({ home, credential: () => null });
    try { assert.equal(library.listJudgments().filter(row => row.function_key.startsWith("auth_")).length, 3); } finally { library.close(); }
    await second.grant("runtime:codex", null, [functionsActions.invoke]);
    for (const projectId of ["client-project-a", "client-project-b"]) {
      const mcp = new LocalMcpServer(withMolisWorkProjectCatalog, "runtime", {
        projectId, databasePath: join(home, `${projectId}.sqlite`), webBaseUrl: second.origin,
      }, { homeDirectory: home, runtimeContext: { runtime_id: "codex", stable_work_context_id: projectId, host_declares_stable: true } }, host);
      try {
        const result = JSON.parse(await mcp.callTool("molis_work_v1_action_functions.invoke__v1", { function_key: published[0]!.function_key, input: projectId }));
        assert.equal(result.data.choice, "yes");
      } finally { await mcp.close(); }
    }
    const history = createFunctionsService({ home, credential: () => null });
    try {
      assert.deepEqual(history.listJudgments().filter(row => row.subject.project_id).map(row => row.subject.project_id).sort(), ["client-project-a", "client-project-b"]);
    } finally { history.close(); }
  } finally {
    await second?.close(); await first.close();
    await host.close(); await rm(home, { recursive: true, force: true });
  }
});

test("cancelling a registered trial forwards cancellation and does not persist a preview", async () => {
  const home = await mkdtemp(join(tmpdir(), "rule-trial-cancel-"));
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const provider: TypeSafeProvider = { async evaluate(_key, _record, _input, signal) {
    assert.ok(signal); entered();
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  } };
  const host = new MolisWorkLocalHost({ homeDirectory: home, functions: { env: { TYPESAFE_API_KEY: "fixture" }, provider } });
  try {
    const actions = bindActionClient(host.homeActionClient(), () => owner);
    const draft = (await actions.invoke(authoring.create, { primitive: "noul" })).function;
    await actions.invoke(authoring.update, { id: draft.id, patch: { instructions: "Decide", criteria: { true_description: "yes", false_description: "no" } } });
    const controller = new AbortController();
    const pending = host.homeActionClient().invoke({ ...owner, signal: controller.signal }, authoring.preview, { id: draft.id, input: "cancel" });
    const rejected = assert.rejects(pending, { name: "AbortError" });
    await started; controller.abort(); await rejected;
    assert.equal((await actions.invoke(authoring.get, { id: draft.id })).function.last_preview, null);
    let finish!: () => void, enterLate!: () => void;
    const lateStarted = new Promise<void>(resolve => { enterLate = resolve; });
    provider.evaluate = async () => {
      enterLate(); await new Promise<void>(resolve => { finish = resolve; });
      return { primitive: "noul", choice: null, noul: .8, score: null, legend: null, probabilities: {}, confidence: null, model: "jev-1.13.0" };
    };
    const lateController = new AbortController();
    const late = host.homeActionClient().invoke({ ...owner, signal: lateController.signal }, authoring.preview, { id: draft.id, input: "late result" });
    const lateRejected = assert.rejects(late, { name: "AbortError" });
    await lateStarted; lateController.abort(); finish(); await lateRejected;
    assert.equal((await actions.invoke(authoring.get, { id: draft.id })).function.last_preview, null, "a provider ignoring cancellation cannot persist a late result");
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});


test("D0289 one fresh Host snapshot serves zero, one or many published usage rows", async t => {
  const home = await mkdtemp(join(tmpdir(), "rule-usage-snapshot-"));
  const rules = createFunctionsService({ home, env: {}, credential: () => null });
  let snapshots = 0, available = true;
  const service = new ActionService();
  service.registerProvider(functionsActionProvider({
    read: operation => operation(rules), run: operation => operation(rules),
    credentialAvailable: () => { assert.fail("a usage row must reuse the Host snapshot"); },
    connectionStatus: () => { snapshots++; return { connection_id: "account-a", available }; },
  }));
  const actions = bindActionClient(service, () => owner);
  try {
    for (const count of [0, 1, 50]) {
      const records = Array.from({ length: count }, (_, i) => ({ function_key: `rule_${i}`, name: `Rule ${i}`, primitive: "noul" as const, version: 1, model: "test-model" }));
      const list = t.mock.method(rules, "summaries", () => records);
      const before = snapshots;
      const result = await actions.invoke(functionsActions.connectionUsages, { connection_id: "account-a" });
      assert.equal(snapshots - before, 1, "one read regardless of rule count");
      assert.equal(result.usages.length, count);
      assert.ok(result.usages.every(row => row.enabled === available));
      available = !available;
      const next = await actions.invoke(functionsActions.connectionUsages, { connection_id: "account-a" });
      assert.equal(snapshots - before, 2, "the next request refreshes, rather than reusing authority");
      assert.ok(next.usages.every(row => row.enabled === available));
      const beforeOther = list.mock.callCount();
      assert.deepEqual((await actions.invoke(functionsActions.connectionUsages, { connection_id: "another-account" })).usages, []);
      assert.equal(list.mock.callCount(), beforeOther, "an unrelated account does not read rules");
      list.mock.restore();
    }
  } finally { rules.close(); await rm(home, { recursive: true, force: true }); }
});

test("D0289 Host reads the bound connection once and refreshes disabled and overridden credentials", async t => {
  const home = await mkdtemp(join(tmpdir(), "rule-connection-snapshot-"));
  try {
    const account = withConnectorConnections(home, store => {
      const row = store.createToken({ serviceId: "typesafe", displayName: "Snapshot account", token: "fixture-snapshot-key" });
      store.bind({ scopeId: "home", pluginId: "functions", slotId: "typesafe", serviceId: "typesafe", connectionId: row.connection_id });
      return row;
    });
    const binding = t.mock.method(ConnectorConnectionStore.prototype, "binding");
    const get = t.mock.method(ConnectorConnectionStore.prototype, "get");
    assert.deepEqual(functionsConnectionSnapshot(home, { env: {} }), { connection_id: account.connection_id, available: true });
    assert.equal(binding.mock.callCount(), 1);
    assert.equal(get.mock.callCount(), 0, "binding already joins the connection; do not open it again");
    withConnectorConnections(home, store => store.setEnabled(account.connection_id, false));
    assert.deepEqual(functionsConnectionSnapshot(home, { env: {} }), { connection_id: account.connection_id, available: false });
    assert.equal(binding.mock.callCount(), 2);
    assert.deepEqual(functionsConnectionSnapshot(home, { env: { TYPESAFE_API_KEY: "fixture-env-key" } }), { connection_id: null, available: true });
    assert.deepEqual(functionsConnectionSnapshot(home, { env: {}, credential: () => null }), { connection_id: null, available: false });
    assert.equal(binding.mock.callCount(), 2, "overrides never read or claim a saved account");
    withConnectorConnections(home, store => store.unbind("home", "functions", "typesafe"));
    assert.deepEqual(functionsConnectionSnapshot(home, { env: {} }), { connection_id: null, available: false });
  } finally { await rm(home, { recursive: true, force: true }); }
});
