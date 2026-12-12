import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bindActionClient, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionSceneBinding, type ActionSceneDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JudgmentRuleRecord, TypeSafeProvider } from "@molis-ai/molis-work-contracts/modules/functions";
import { actionPermission, createHostPermissions, hostEnabledPlugins, hostJudgmentRuleEditPermission, withConnectorConnections, LocalMcpServer, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { capability, type PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { functionAuthoringActions as authoring, functionContextActions, functionsActions, ruleFunctionAction, createFunctionsService } from "@molis-ai/molis-work-module-judgment-rules";
import { serveTestHost } from "./fixtures/test-home.js";
import { setClientSwitch } from "./fixtures/mcp-client-grants.js";
import { ActionService } from "@molis-ai/molis-work-kernel";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PluginRuntime, PluginSupervisor } from "@molis-ai/molis-work-plugin-runtime";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import { ConnectorConnectionStore } from "@molis-ai/molis-work-app-local-host";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import { FUNCTIONS_HOME_TABLES, functionsActionProvider } from "@molis-ai/molis-work-module-judgment-rules";
import { functionsConnectionSnapshot, withFunctionsService } from "../apps/local-host/dist/judgment-rules-host.js";
import { withFunctionsServiceAsync } from "./fixtures/functions-service.js";

const owner: ActionCallContext = { actor_id: "owner", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["functions:manage", "functions:invoke"] };

test("a rule changed while its save was being checked does not save the unchecked edit", async () => {
  const home = await mkdtemp(join(tmpdir(), "rule-save-race-"));
  let enter!: () => void, release!: () => void, held = false;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const released = new Promise<void>(resolve => { release = resolve; });
  const options = { env: { TYPESAFE_API_KEY: "fixture-only" }, provider: {
    async evaluate(_key, record) { return { primitive: record.primitive, noul: .8, choice: null, score: null, legend: null, probabilities: {}, confidence: null, model: record.model }; },
  } satisfies TypeSafeProvider };
  const service = new ActionService();
  service.registerProvider(functionsActionProvider({ read: operation => withFunctionsService(home, operation, options),
    run: operation => withFunctionsServiceAsync(home, operation, options), credentialAvailable: () => true, holdEdit: () => () => true,
    checkSave: async () => { if (!held) return {}; held = false; enter(); await released; return {}; },
  }));
  const actions = bindActionClient(service, () => owner);
  try {
    const { function: rule } = await actions.invoke(authoring.create, { primitive: "noul" });
    await actions.invoke(authoring.update, { id: rule.id, patch: { instructions: "Original", criteria: { true_description: "Yes", false_description: "No" } } });
    held = true;
    const saving = actions.invoke(authoring.update, { id: rule.id, patch: { criteria: { true_description: "Checked", false_description: "No" } } });
    const rejected = assert.rejects(saving, { code: "functions.conflict" });
    await entered;
    // Object restrictions do not change what the rule says, but do change whether it fits a scene.
    await actions.invoke(authoring.update, { id: rule.id, patch: { subject_kinds: ["unchecked-new-kind"] } });
    release(); await rejected;
    const kept = (await actions.invoke(authoring.get, { id: rule.id })).function;
    assert.deepEqual(kept.subject_kinds, ["unchecked-new-kind"]); assert.deepEqual(kept.criteria, { true_description: "Yes", false_description: "No" });
  } finally { release(); await rm(home, { recursive: true, force: true }); }
});

// M0 (coordinator ruling 2026-12-04): changing or deleting a saved rule asks the Host's one permission service for
// `asset:edit:judgment-rule:<id>`. The person passes; an enabled plugin whose installation holds `functions:manage` passes on any rule (user
// decision 103); any other caller needs the person's grant for that rule. Disabling the plugin or revoking the grant is heard at the very
// next save (C-09). A rule a plugin declared stays fixed for everyone (M3), decided before. Creating a rule and trying one out are not asked.
test("D-16 M0 a saved rule is changed or deleted by the person, a plugin granted functions:manage, or a caller the person allowed; disabling or revoking refuses the next save", async t => {
  const home = await mkdtemp(join(tmpdir(), "rule-edit-permission-"));
  const plugin = "0c4b7a52-3a51-4f0b-9a3e-1d9f1b6b7c11", manager = "5d2e8f14-7b3c-4a9e-8f21-6c0d9e3b4a57", enabled = [plugin, manager];
  // What each installation was granted: `plugin` only runs rules, `manager` manages them (both declared in the Manifest).
  const grants: Record<string, readonly string[]> = { [plugin]: ["functions:invoke"], [manager]: ["functions:manage", "functions:invoke"] };
  const supervisor = { enabledPluginIds: () => enabled,
    manifest: (id: string) => enabled.includes(id) ? { permissions: [{ permission: "functions:manage", reason: "" }, { permission: "functions:invoke", reason: "" }] } : undefined,
    grantsOf: (id: string) => enabled.includes(id) ? grants[id] ?? [] : undefined };
  // The person's rules are kept in the personal space (统筹 12-05 ruling 2, batch 113 P3): the plugins here are enabled there and call from
  // there; the same plugin enabled at Home is served too, so its call from the Home shows the ruling's refusal.
  const { service: permissions, close } = createHostPermissions(home, hostEnabledPlugins({ projects: { openRuntimes: () => [] },
    shelf: () => ({ lifecycle: supervisor }), beside: id => id === PERSONAL_SPACE_PROJECT_ID ? [supervisor] : [] }));
  const rules = createFunctionsService({ home, credential: () => "fixture-only", provider: {
    async evaluate(_key, record) { return { primitive: record.primitive, noul: .8, choice: null, score: null, legend: null, probabilities: {}, confidence: null, model: record.model }; },
  } });
  t.after(async () => { rules.close(); close(); await rm(home, { recursive: true, force: true }); });
  const service = new ActionService(undefined, { pluginPermits: actionPermission(() => permissions) });
  service.registerProvider(functionsActionProvider({ read: operation => operation(rules), run: operation => operation(rules), credentialAvailable: () => true,
    holdEdit: hostJudgmentRuleEditPermission(permissions) }));
  const as = (caller: ActionCallContext) => bindActionClient(service, () => caller);
  const granted = { ...owner, actor_id: "caller" };
  const others: Record<string, ActionCallContext> = {
    plugin: { ...granted, project_id: PERSONAL_SPACE_PROJECT_ID, audience: "plugin", principal: { kind: "plugin", plugin_uuid: plugin } },
    assistant: { ...granted, audience: "agent", principal: { kind: "assistant" } },
    mcp: { ...granted, audience: "mcp", principal: { kind: "mcp_client", client_id: "outside" } },
    workflow: { ...granted, audience: "workflow", principal: { kind: "workflow", workflow_id: "nightly" } },
    // As the Host builds a call a plugin's action directory hands on from the person's direct entry (P0-B: it carries the entry's proof).
    "handed in for the person": { ...owner, audience: "plugin", delegated_by: plugin, delegated_audience: "user", delegated_from_person: true },
  };
  const person = as(owner);
  const { function: rule } = await person.invoke(authoring.create, { primitive: "noul" });
  const kept = (await person.invoke(authoring.addSample, { id: rule.id, input: "Kept" })).function;
  for (const [name, caller] of Object.entries(others)) {
    const edits = [[authoring.update, { id: rule.id, patch: { name: "Changed" } }], [authoring.addSample, { id: rule.id, input: "More" }],
      [authoring.removeSample, { id: rule.id, sample_id: kept.samples[0]!.id }], [authoring.delete, { id: rule.id }]] as const;
    for (const [action, input] of edits) {
      if (!action.action.audiences.includes(caller.audience)) continue;
      // A workflow never runs a delete at all; that earlier refusal is the workflow test's in this file.
      if (caller.audience === "workflow" && action.action.effect === "destructive") continue;
      await assert.rejects(as(caller).invoke(action, input as never), { code: "functions.edit_not_allowed" }, `${name} ${action.capability_id}`);
    }
  }
  assert.deepEqual(rules.get(rule.id), kept, "nothing changed");
  // Another caller still creates its own rule under `functions:manage` alone.
  const { function: theirs } = await as(others.plugin!).invoke(authoring.create, { primitive: "noul" });
  // The person allows the plugin this one rule; it saves, and the person's other rules stay theirs.
  const me: PermissionCaller = { principal: owner.principal, project_id: null };
  const grant = await permissions.recordGrant(me, { scope: { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID }, subjectKey: `plugin:${plugin}`,
    capability: capability.assetEdit("judgment-rule", rule.id), origin: "explicit_grant" });
  assert.equal((await as(others.plugin!).invoke(authoring.update, { id: rule.id, patch: { name: "Allowed" } })).function.name, "Allowed");
  await assert.rejects(as(others.plugin!).invoke(authoring.update, { id: theirs.id, patch: { name: "Not this one" } }), { code: "functions.edit_not_allowed" });
  await assert.rejects(as(others.assistant!).invoke(authoring.update, { id: rule.id, patch: { name: "Not the assistant" } }), { code: "functions.edit_not_allowed" });
  // Disabling the plugin, then revoking the grant, each refuses its next save with nothing written (C-09). A disabled plugin is refused
  // at the gateway by the Host's permission service (batch 113 P 0a), before the rule's own edit check.
  enabled.splice(enabled.indexOf(plugin), 1);
  await assert.rejects(as(others.plugin!).invoke(authoring.update, { id: rule.id, patch: { name: "Disabled" } }), { code: "actions.plugin_permission" });
  enabled.push(plugin);
  await permissions.revoke(me, grant.grantId);
  await assert.rejects(as(others.plugin!).invoke(authoring.update, { id: rule.id, patch: { name: "Revoked" } }), { code: "functions.edit_not_allowed" });
  assert.equal(rules.get(rule.id).name, "Allowed");
  // User decision 103: a plugin granted `functions:manage` changes any rule, the person's included, with no grant for it
  // (deleting is not open to plugin callers at all, so only the save is asked here).
  const managing = as({ ...granted, project_id: PERSONAL_SPACE_PROJECT_ID, audience: "plugin", principal: { kind: "plugin", plugin_uuid: manager } });
  assert.equal((await managing.invoke(authoring.update, { id: rule.id, patch: { name: "Managed" } })).function.name, "Managed");
  // Ruling 2: the same managing plugin calling from the Home, not from the personal space, is refused before the rule is looked at.
  await assert.rejects(as({ ...granted, audience: "plugin", principal: { kind: "plugin", plugin_uuid: manager } }).invoke(authoring.update,
    { id: rule.id, patch: { name: "From the Home" } }), { code: "actions.plugin_permission" });
  // A rule a plugin declared stays fixed for it too (M3, decided before the permission service is asked).
  rules.seedDeclaredRules([{ declarer: manager, scene_id: "declared-scene", rule: { function_key: "declared.rule", name: "Declared", instructions: "Declared",
    options: [{ key: "yes", description: "Yes" }], subject_kinds: ["note"] } }], () => ({}));
  const declared = rules.getByKey("declared.rule")!;
  await assert.rejects(managing.invoke(authoring.update, { id: declared.id, patch: { name: "Mine" } }), { code: "functions.declared_fixed" });
  await assert.rejects(person.invoke(authoring.delete, { id: declared.id }), { code: "functions.declared_fixed" });
  // User decision 107: there is no per-permission switch; disabling the plugin refuses its next save, with nothing written.
  enabled.splice(enabled.indexOf(manager), 1);
  await assert.rejects(managing.invoke(authoring.update, { id: rule.id, patch: { name: "Disabled manager" } }), { code: "actions.plugin_permission" });
  assert.equal(rules.get(rule.id).name, "Managed");
  // A Host without a permission service refuses everyone, the person included.
  assert.equal(hostJudgmentRuleEditPermission(undefined)(rule.id, owner)(), false);
  assert.equal((await person.invoke(authoring.delete, { id: rule.id })).function.id, rule.id);
});

// C-09: the permission to change a rule is held until the save commits. Wherever the save waits, a cancelled call or a withdrawn permission
// writes nothing, and the person granting the permission again serves only the next request.
for (const stage of ["while the save is checked", "in the last check before the write", "right after that check"] as const) {
  for (const change of ["cancelled", "withdrawn", "withdrawn and granted again"] as const) {
    test(`C-09 a save ${change} ${stage} writes nothing to the rule`, async t => {
      const home = await mkdtemp(join(tmpdir(), "rule-edit-held-")), plugin = "0c4b7a52-3a51-4f0b-9a3e-1d9f1b6b7c11";
      const supervisor = { enabledPluginIds: () => [plugin], grantsOf: () => ["functions:invoke"],
        manifest: () => ({ permissions: [{ permission: "functions:manage", reason: "" }, { permission: "functions:invoke", reason: "" }] }) };
      const { service: permissions, close } = createHostPermissions(home, hostEnabledPlugins({ projects: { openRuntimes: () => [] },
        shelf: () => undefined, beside: id => id === PERSONAL_SPACE_PROJECT_ID ? [supervisor] : [] }));
      const rules = createFunctionsService({ home, credential: () => "fixture-only" });
      t.after(async () => { rules.close(); close(); await rm(home, { recursive: true, force: true }); });
      const me: PermissionCaller = { principal: owner.principal, project_id: null }, cancel = new AbortController();
      let grantId = "", waiting: typeof stage | null = null, ruleId = "";
      const allow = async () => {
        ({ grantId } = await permissions.recordGrant(me, { scope: { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID }, subjectKey: `plugin:${plugin}`,
          capability: capability.assetEdit("judgment-rule", ruleId), origin: "explicit_grant" }));
      };
      const reach = async (point: typeof stage) => {
        if (waiting !== point) return;
        waiting = null;
        if (change === "cancelled") { cancel.abort(); return; }
        await permissions.revoke(me, grantId);
        if (change === "withdrawn and granted again") await allow();
      };
      const service = new ActionService(undefined, { pluginPermits: actionPermission(() => permissions) });
      let checked = false;
      service.registerProvider(functionsActionProvider({ read: operation => operation(rules), run: operation => operation(rules), credentialAvailable: () => true,
        holdEdit: hostJudgmentRuleEditPermission(permissions), checkSave: async () => { checked = true; await reach("while the save is checked"); return {}; } }));
      const person = bindActionClient(service, () => owner);
      const saving = (signal?: AbortSignal) => bindActionClient(service, () => ({ ...owner, actor_id: "caller", project_id: PERSONAL_SPACE_PROJECT_ID, audience: "plugin",
        principal: { kind: "plugin", plugin_uuid: plugin }, ...(signal ? { signal } : {}),
        validate_authority: async () => { if (checked) await reach("in the last check before the write"); },
        // The final synchronous check passes, and the change lands before the handler goes on to its write.
        assert_authority_current: () => { if (checked) queueMicrotask(() => void reach("right after that check")); } }));
      const { function: rule } = await person.invoke(authoring.create, { primitive: "noul" });
      ruleId = rule.id;
      await allow();
      const written = () => Number(rules["store"]["db"].prepare("SELECT total_changes() AS n").get()!.n);
      const before = written();
      checked = false; waiting = stage;
      await assert.rejects(saving(cancel.signal).invoke(authoring.update, { id: rule.id, patch: { name: "Late" } }),
        change === "cancelled" ? { name: "AbortError" } : { code: "functions.edit_not_allowed" });
      assert.equal(waiting, null, "the change happened while the save waited");
      assert.equal(written(), before, "no row was written");
      assert.deepEqual(rules.get(rule.id), rule);
      if (change === "withdrawn") await allow();
      assert.equal((await saving().invoke(authoring.update, { id: rule.id, patch: { name: "New request" } })).function.name, "New request");
      assert.ok(written() > before, "the count sees a save that went through");
    });
  }
}

// M0 with the Host's real supervisor: what a plugin holds is the grants the supervisor keeps in memory from its running installation, so
// switching the plugin off, or moving it to a version that no longer declares `functions:manage`, refuses its very next save with nothing
// written (C-09, user decision 107: there is no per-permission switch, only these two ways).
test("D-16 M0 C-09 a managing plugin's next save is refused once it is switched off, or once its new version no longer declares functions:manage", async t => {
  const home = await mkdtemp(join(tmpdir(), "rule-edit-supervisor-"));
  const id = "8a3f6c21-5e4d-4b7a-9c18-2f0e7d6b5a43";
  const definition = (permissions: readonly string[]): PluginDefinition => ({
    manifest: { plugin_uuid: id, name: "Manager", publisher: { publisher_id: "example" },
      entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }], permissions: permissions.map(permission => ({ permission, reason: "rules" })),
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] } },
    async start() { return {}; }, async stop() {},
  }) as PluginDefinition;
  const runtime = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS }), supervisor = new PluginSupervisor(runtime);
  assert.deepEqual((await supervisor.start([{ definition: definition(["functions:manage"]) }])).running, [id]);
  // The person's rules are kept in the personal space (统筹 12-05 ruling 2): the managing plugin runs and calls there.
  const { service: permissions, close } = createHostPermissions(home, hostEnabledPlugins({ projects: { openRuntimes: () => [] },
    shelf: () => undefined, beside: partition => partition === PERSONAL_SPACE_PROJECT_ID ? [supervisor] : [] }));
  const rules = createFunctionsService({ home, credential: () => "fixture-only", provider: {
    async evaluate(_key, record) { return { primitive: record.primitive, noul: .8, choice: null, score: null, legend: null, probabilities: {}, confidence: null, model: record.model }; },
  } });
  t.after(async () => { rules.close(); close(); await rm(home, { recursive: true, force: true }); });
  const service = new ActionService(undefined, { pluginPermits: actionPermission(() => permissions) });
  service.registerProvider(functionsActionProvider({ read: operation => operation(rules), run: operation => operation(rules), credentialAvailable: () => true,
    holdEdit: hostJudgmentRuleEditPermission(permissions) }));
  const { function: rule } = await bindActionClient(service, () => owner).invoke(authoring.create, { primitive: "noul" });
  const managing = bindActionClient(service, () => ({ ...owner, actor_id: "caller", project_id: PERSONAL_SPACE_PROJECT_ID, audience: "plugin", principal: { kind: "plugin", plugin_uuid: id } }));
  const save = (name: string) => managing.invoke(authoring.update, { id: rule.id, patch: { name } });
  // What the store holds on disk: the database and its write-ahead log, byte for byte. A refusal leaves both, and the rule's version, as they were.
  const file = homeSqlitePath(home, FUNCTIONS_HOME_TABLES.block);
  const onDisk = async () => Promise.all([file, `${file}-wal`].map(path => readFile(path).catch(() => null)));
  const refusedUntouched = async (name: string, code = "functions.edit_not_allowed") => {
    const [before, kept] = [await onDisk(), rules.get(rule.id)];
    await assert.rejects(save(name), { code });
    assert.deepEqual(rules.get(rule.id), kept, "nothing written: the rule and its version (updated_at) stay");
    assert.deepEqual(await onDisk(), before, "nothing written: the database and its log are unchanged on disk");
  };
  assert.equal((await save("Managed")).function.name, "Managed");
  supervisor.revoke(id);
  // Switched off, it is refused at the gateway (batch 113 P 0a) before the rule's own edit check; a held-permission change reaches that check.
  await refusedUntouched("Switched off", "actions.plugin_permission");
  await supervisor.enable(id);
  assert.equal((await save("On again")).function.name, "On again");
  // The person confirms a replacement package that no longer asks for `functions:manage`; its installation no longer holds it.
  assert.equal((await supervisor.upgrade(id, definition([]), { grants: [] })).status, "running");
  await refusedUntouched("Old permission");
  assert.equal(rules.get(rule.id).name, "On again");
  await runtime.stop(runtime.list()[0]!.install_id);
});

// D-16: a saved rule is in effect, so the scene it names is checked when it is saved, as publication checked it before: a scene that is
// missing, offline or ambiguous refuses the save, and the save pins the one scene version and provider it checked. Whether the rule fits
// is answered where it is used (binding); once a binding uses it, a save that would no longer fit or no longer evaluate is refused.
test("D-16 saving checks and pins the rule's scene; a rule in use keeps fitting it", async () => {
  const home = await mkdtemp(join(tmpdir(), "rule-scene-save-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, functions: { env: { TYPESAFE_API_KEY: "fixture-only" }, provider: {
    async evaluate(_key, record) { return { primitive: "noul", noul: .9, choice: null, score: null, legend: null, probabilities: {}, confidence: null, model: record.model }; },
  } } });
  const actions = bindActionClient(host.homeActionClient(), () => owner);
  const providerId = "884fd18d-8ea6-41e0-a481-49b57b410149";
  const scene: ActionSceneDefinition = { scene_id: providerId, version: 1, title: "Review", description: "Review original notes", trigger: "Note submitted",
    scope: "home", permissions: [], subject_kinds: ["note"], result_type: "molis.behavior-recommendation.v1",
    input_schema: { type: "object", properties: { content: { type: "string", minLength: 1 } }, required: ["content"] },
    result_schema: { type: "object", properties: { suggested_behavior_ids: { type: "array", items: { enum: ["ack", "later"] } } }, required: ["suggested_behavior_ids"] } };
  let available = true;
  const stored: ActionSceneBinding[] = [];
  const register = (definition: ActionSceneDefinition, id = providerId) => host.actionRegistry().registerProvider({ provider: { provider_id: id, title: "Review", kind: "system" },
    definitions: [], handlers: [], scenes: [definition], scene_handlers: [{ ...definition, bindings: () => stored.filter(row => row.scene_version === definition.version),
      bind: (_context, binding) => { stored.push(binding); }, consume: () => ({}) }],
    availability: () => available ? { available: true } : { available: false, code: "example.offline", reason: "Review unavailable" } });
  const bind = (rule: JudgmentRuleRecord, version: number) => host.sceneClient().bind(owner, { binding_id: `bind-${rule.id}-${version}`, scene_id: scene.scene_id,
    scene_version: version, project_id: null, title: "Review", function: { ...ruleFunctionAction(rule), provider_id: "system.functions" }, enabled: true });
  const review = { instructions: "Review", scene_id: scene.scene_id, criteria: { true_description: "Accept", false_description: "Later" }, scene_map: { true: "ack", false: "later" } };
  const get = async (id: string) => (await actions.invoke(authoring.get, { id })).function;
  try {
    const { function: created } = await actions.invoke(authoring.create, { primitive: "noul", name: "Review" });
    await assert.rejects(actions.invoke(authoring.update, { id: created.id, patch: { ...review, subject_kinds: ["wrong"] } }), { code: "actions.scene_missing" });
    assert.equal((await get(created.id)).scene_id, null, "a refused save keeps the last saved rule");
    const remove = register(scene);
    available = false;
    await assert.rejects(actions.invoke(authoring.update, { id: created.id, patch: { ...review, subject_kinds: ["wrong"] } }), { code: "example.offline" });
    available = true;
    // Saved for the wrong kind of object: kept as written and in effect; the place that would use it refuses it.
    const unfit = (await actions.invoke(authoring.update, { id: created.id, patch: { ...review, subject_kinds: ["wrong"] } })).function;
    assert.equal(unfit.scene_version, 1); assert.equal(unfit.scene_provider_id, providerId, "the save pins the sole scene it checked");
    assert.equal((await actions.invoke(ruleFunctionAction(unfit), { content: "A note" })).status, "ok");
    await assert.rejects(bind(unfit, 1), { code: "actions.scene_incompatible" });
    const fit = (await actions.invoke(authoring.update, { id: created.id, patch: { subject_kinds: ["note"] } })).function;
    await bind(fit, 1);
    // In use: a save that would no longer fit, or no longer evaluate, is refused and the last saved rule stays in effect.
    await assert.rejects(actions.invoke(authoring.update, { id: created.id, patch: { subject_kinds: ["wrong"] } }), { code: "actions.scene_incompatible" });
    await assert.rejects(actions.invoke(authoring.update, { id: created.id, patch: { scene_map: { true: "not-accepted", false: "later" } } }), { code: "actions.scene_incompatible" });
    await assert.rejects(actions.invoke(authoring.update, { id: created.id, patch: { instructions: "" } }), { code: "functions.would_become_incomplete" });
    assert.deepEqual(await get(created.id), fit);
    assert.equal((await actions.invoke(authoring.update, { id: created.id, patch: { name: "Renamed in use" } })).function.name, "Renamed in use");
    // Not in use: a mapping to a behaviour the scene does not accept is saved, and refused where it would be used.
    const { function: other } = await actions.invoke(authoring.create, { primitive: "noul", name: "Other" });
    const unaccepted = (await actions.invoke(authoring.update, { id: other.id, patch: { ...review, subject_kinds: ["note"], scene_map: { true: "not-accepted", false: "later" } } })).function;
    assert.equal(unaccepted.scene_map.true, "not-accepted");
    await assert.rejects(bind(unaccepted, 1), { code: "actions.scene_incompatible" });
    // Not in use either: a rule that evaluates now is not saved as one that cannot, and the last saved rule stays in effect.
    await assert.rejects(actions.invoke(authoring.update, { id: other.id, patch: { instructions: "" } }), { code: "functions.would_become_incomplete" });
    assert.deepEqual(await get(other.id), unaccepted);
    // A rule that could not evaluate yet saves each partial step as written.
    const { function: started } = await actions.invoke(authoring.create, { primitive: "noul", name: "Half written" });
    assert.equal((await actions.invoke(authoring.update, { id: started.id, patch: { instructions: "Only the question so far" } })).function.instructions, "Only the question so far");

    const removeSecond = register({ ...scene, version: 2, recommendation_labels: { ack: "Version two approval", later: "Version two deferral" } });
    const { function: unpinned } = await actions.invoke(authoring.create, { primitive: "noul", name: "By id only" });
    await assert.rejects(actions.invoke(authoring.update, { id: unpinned.id, patch: { ...review, subject_kinds: ["note"] } }), { code: "actions.scene_ambiguous" });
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
    await assert.rejects(actions.invoke(authoring.update, { id: pinned.id, patch: { ...review, scene_version: 2, scene_provider_id: "wrong-provider", subject_kinds: ["note"] } }), { code: "actions.scene_missing" });
    const exact = (await actions.invoke(authoring.update, { id: pinned.id, patch: { ...review, scene_version: 2, scene_provider_id: providerId, subject_kinds: ["note"] } })).function;
    assert.deepEqual(ruleFunctionAction(exact).action.result_scene, { scene_id: scene.scene_id, version: 2, provider_id: providerId });
    let compatible = await host.sceneClient().discoverScenes(owner, ruleFunctionAction(exact));
    assert.equal(compatible.find(row => row.definition.version === 1)?.compatible, false);
    assert.equal(compatible.find(row => row.definition.version === 2)?.compatible, true);
    await assert.rejects(bind(exact, 1), { code: "actions.scene_incompatible" });
    removeSecond();
    const removeReplacement = register({ ...scene, version: 2 }, "replacement-provider");
    compatible = await host.sceneClient().discoverScenes(owner, ruleFunctionAction(exact));
    assert.equal(compatible.find(row => row.definition.version === 2)?.compatible, false, "a matching schema does not redirect an authored provider reference");
    const standalone = await actions.invoke(ruleFunctionAction(exact), { content: "Still callable without its consumer" });
    assert.equal(standalone.status, "ok");
    // Saving a pinned rule again does not look its scene up again: an edit that leaves the scene alone saves while the scene is away.
    assert.equal((await actions.invoke(authoring.update, { id: exact.id, patch: { name: "Renamed while away" } })).function.scene_version, 2);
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
      assert.ok(!(await client.discover(owner)).some(row => row.capability_id === ruleFunctionAction(draft).capability_id));
      const live = (await actions.invoke(authoring.update, { id: draft.id, patch: { instructions: "Check the input", criteria } })).function;
      published.push(live);
      assert.ok((await client.discover(owner)).some(row => row.capability_id === ruleFunctionAction(live).capability_id));
      await actions.invoke(ruleFunctionAction(live), { content: `invoke-${primitive}` });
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
    // S-08 (batch 113 P3a, user 12-06 「每个空间一个开关（推荐）」): an external MCP client only reaches actions in a space once its
    // switch (`client:use`) is turned on there; granting the Home action leaves each project closed until its per-space switch is turned on.
    await second.grant("runtime:codex", null, [functionsActions.invoke]);
    for (const projectId of ["client-project-a", "client-project-b"]) {
      const closedMcp = new LocalMcpServer(withMolisWorkProjectCatalog, "runtime", {
        projectId, databasePath: join(home, `${projectId}.sqlite`), webBaseUrl: second.origin,
      }, { homeDirectory: home, runtimeContext: { runtime_id: "codex", stable_work_context_id: projectId, host_declares_stable: true } }, host);
      try {
        await assert.rejects(
          closedMcp.callTool("molis_work_v1_action_functions.invoke", { function_key: published[0]!.function_key, input: projectId }),
          { code: "mcp.tool_unknown" },
          `runtime:codex must not invoke functions.invoke in ${projectId} before its per-space switch is turned on`,
        );
      } finally { await closedMcp.close(); }
      await setClientSwitch(host, "runtime:codex", projectId, true);
      const mcp = new LocalMcpServer(withMolisWorkProjectCatalog, "runtime", {
        projectId, databasePath: join(home, `${projectId}.sqlite`), webBaseUrl: second.origin,
      }, { homeDirectory: home, runtimeContext: { runtime_id: "codex", stable_work_context_id: projectId, host_declares_stable: true } }, host);
      try {
        const result = JSON.parse(await mcp.callTool("molis_work_v1_action_functions.invoke", { function_key: published[0]!.function_key, input: projectId }));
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
  const rules = createFunctionsService({ home, credential: () => null });
  let snapshots = 0, available = true;
  const service = new ActionService();
  service.registerProvider(functionsActionProvider({
    read: operation => operation(rules), run: operation => operation(rules), holdEdit: () => () => true,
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

test("D0289 Host reads the bound connection once and respects a disabled binding even with a development key", async t => {
  const home = await mkdtemp(join(tmpdir(), "rule-connection-snapshot-"));
  try {
    const account = withConnectorConnections(home, store => {
      const row = store.createToken({ serviceId: "model-api", displayName: "Snapshot account", token: "fixture-snapshot-key" });
      store.bind({ scopeId: "home", pluginId: "functions", slotId: "typesafe", serviceId: "model-api", connectionId: row.connection_id });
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
    assert.deepEqual(functionsConnectionSnapshot(home, { env: { TYPESAFE_API_KEY: "fixture-env-key" } }), { connection_id: account.connection_id, available: false });
    assert.deepEqual(functionsConnectionSnapshot(home, { env: {}, credential: () => null }), { connection_id: null, available: false });
    withConnectorConnections(home, store => store.unbind("home", "functions", "typesafe"));
    assert.deepEqual(functionsConnectionSnapshot(home, { env: {} }), { connection_id: null, available: false });
  } finally { await rm(home, { recursive: true, force: true }); }
});
