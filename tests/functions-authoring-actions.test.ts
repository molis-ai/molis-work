import { judgeWith, NO_JUDGE } from "./fixtures/judgment-provider.js";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bindActionClient, PERSONAL_SPACE_PROJECT_ID, defineJudgmentSlotActions, bindActionHandler, type ActionCallContext, type ActionDefinition, type JudgmentSlot, type JudgmentUse } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JudgmentRuleRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import { LocalMcpServer, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { actionPermission, createHostPermissions, hostEnabledPlugins, hostJudgmentRuleEditPermission } from "@molis-ai/molis-work-app-local-host/testing";
import { capability, type PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { functionAuthoringActions as authoring, functionContextActions, functionsActions, ruleFunctionAction, createFunctionsService } from "@molis-ai/molis-work-module-judgment-rules";
import { openTestHome, serveTestHost } from "./fixtures/test-home.js";
import { setClientSwitch } from "./fixtures/mcp-client-grants.js";
import { ActionService } from "@molis-ai/molis-work-kernel";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PluginRuntime, PluginSupervisor } from "@molis-ai/molis-work-plugin-runtime";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import { FUNCTIONS_HOME_TABLES, functionsActionProvider } from "@molis-ai/molis-work-module-judgment-rules";
import { withFunctionsService } from "../apps/local-host/dist/judgment-rules-host.js";
import { withFunctionsServiceAsync } from "./fixtures/functions-service.js";

const owner: ActionCallContext = { actor_id: "owner", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["functions:manage", "functions:invoke"] };

test("a rule changed while its save was being checked does not save the unchecked edit", async () => {
  const home = await mkdtemp(join(tmpdir(), "rule-save-race-"));
  let enter!: () => void, release!: () => void, held = false;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const released = new Promise<void>(resolve => { release = resolve; });
  const options = { provider: judgeWith(() => ({ holds: true, probability: .8 })) };
  const service = new ActionService();
  service.registerProvider(functionsActionProvider({ read: operation => withFunctionsService(home, operation, options),
    run: operation => withFunctionsServiceAsync(home, operation, options), modelAvailable: () => true, holdEdit: () => () => true,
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
    // Object restrictions do not change what the rule says, but do change whether it fits where it is used.
    await actions.invoke(authoring.update, { id: rule.id, patch: { subject_kinds: ["unchecked-new-kind"] } });
    release(); await rejected;
    const kept = (await actions.invoke(authoring.get, { id: rule.id })).function;
    assert.deepEqual(kept.subject_kinds, ["unchecked-new-kind"]); assert.deepEqual(kept.criteria, { true_description: "Yes", false_description: "No" });
  } finally { release(); await rm(home, { recursive: true, force: true }); }
});

test("a concurrent rename is kept when saving the rule instructions", async t => {
  const home = await mkdtemp(join(tmpdir(), "rule-rename-"));
  const rules = createFunctionsService({ home, provider: NO_JUDGE });
  t.after(async () => { rules.close(); await rm(home, { recursive: true, force: true }); });
  const mine = rules.update(rules.create({ name: "Urgent", primitive: "noul" }).id, {
    instructions: "Original", criteria: { true_description: "Yes", false_description: "No" },
  });
  const actions = new ActionService();
  t.after(actions.registerProvider(functionsActionProvider({
    read: operation => operation(rules), run: operation => operation(rules), modelAvailable: () => true, holdEdit: () => () => true,
    checkSave: async () => { rules.update(mine.id, { name: "Respond today" }); return {}; },
  })));
  await actions.invoke(owner, authoring.update, { id: mine.id, patch: { instructions: "Check the deadline" } });
  const saved = rules.get(mine.id);
  assert.equal(saved.name, "Respond today");
  assert.equal(saved.instructions, "Check the deadline");
});

for (const mode of ["use owner", "recommendation", "new namesake"] as const) test("changing only the " + mode + " during a check cannot validate another binding", async t => {
  const home = await mkdtemp(join(tmpdir(), "rule-check-binding-"));
  const rules = createFunctionsService({ home, provider: NO_JUDGE });
  t.after(async () => { rules.close(); await rm(home, { recursive: true, force: true }); });
  const criteria = [{ key: "keep", description: "Keep it" }, { key: "skip", description: "Skip it" }];
  const declared = { declarer: "system.demo", use_id: "demo.note", rule: { function_key: "note_rule", name: "Note", instructions: "Decide", options: criteria, subject_kinds: ["note"] } };
  rules.seedDeclaredRules([declared]);
  const mine = rules.update(rules.createChoice({ name: "Note" }).id, {
    instructions: "Original", criteria, ...(mode === "recommendation" ? { use_id: "agent.mcp" } : { use_id: declared.use_id, use_owner: declared.declarer }),
  });
  const actions = new ActionService();
  const cleanup = actions.registerProvider(functionsActionProvider({
    read: operation => operation(rules), run: operation => operation(rules), modelAvailable: () => true, holdEdit: () => () => true,
    checkSave: async () => {
      if (mode === "use owner") rules.update(mine.id, { use_owner: "system.elsewhere" });
      if (mode === "recommendation") rules.update(mine.id, { action_map: { keep: { capability_id: "notes.keep", provider_id: "system.notes" } } });
      if (mode === "new namesake") rules.chooseNamesake(declared.rule.function_key, mine.id, true);
      return {};
    },
  }));
  t.after(cleanup);
  const patch = { instructions: "Unchecked", ...(mode === "new namesake" ? { subject_kinds: ["elsewhere"] } : {}) };
  await assert.rejects(actions.invoke(owner, authoring.update, { id: mine.id, patch }), { code: "functions.conflict" });
  assert.equal(rules.get(mine.id).instructions, "Original");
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
  const rules = createFunctionsService({ home, provider: judgeWith(() => ({ holds: true, probability: .8 })) });
  t.after(async () => { rules.close(); close(); await rm(home, { recursive: true, force: true }); });
  const service = new ActionService(undefined, { pluginPermits: actionPermission(() => permissions) });
  service.registerProvider(functionsActionProvider({ read: operation => operation(rules), run: operation => operation(rules), modelAvailable: () => true,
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
      await assert.rejects(as(caller).invoke(action as ActionDefinition, input), { code: "functions.edit_not_allowed" }, `${name} ${action.capability_id}`);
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
  rules.seedDeclaredRules([{ declarer: manager, use_id: "declared-use", rule: { function_key: "declared.rule", name: "Declared", instructions: "Declared",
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
      const rules = createFunctionsService({ home, provider: NO_JUDGE });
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
      service.registerProvider(functionsActionProvider({ read: operation => operation(rules), run: operation => operation(rules), modelAvailable: () => true,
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
      const written = () => Number(rules["db"].prepare("SELECT total_changes() AS n").get()!.n);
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
  const rules = createFunctionsService({ home, provider: judgeWith(() => ({ holds: true, probability: .8 })) });
  t.after(async () => { rules.close(); close(); await rm(home, { recursive: true, force: true }); });
  const service = new ActionService(undefined, { pluginPermits: actionPermission(() => permissions) });
  service.registerProvider(functionsActionProvider({ read: operation => operation(rules), run: operation => operation(rules), modelAvailable: () => true,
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
test("D-16 saving checks whose use the rule is written for and pins it; a rule in use keeps fitting it", async t => {
  const home = await openTestHome(t, { host: { functions: { provider: judgeWith(() => ({ holds: true })) } } });
  const project = await home.createProject("Reviews", []), host = home.host;
  const person: ActionCallContext = { ...owner, project_id: project.project_id, permissions: [...owner.permissions, "reviews:write"] };
  const actions = bindActionClient(host.actionClient(project.reference), () => person);
  const use: JudgmentUse = { use_id: "example.review", title: "Review", description: "Review original notes", trigger: "Note submitted", subject_kinds: ["note"], options: [{ key: "ack", title: "Accept" }, { key: "later", title: "Later" }] };
  const register = (id: string) => {
    let row: Omit<JudgmentSlot, "slot_id" | "title"> = { rule: null, enabled: false, revision: null };
    const words = { title: "Places", description: "Places", permissions: ["reviews:write"] };
    const { slots, change } = defineJudgmentSlotActions(use, { ...words, capability_id: `${id}.slots` }, { ...words, capability_id: `${id}.change`, scheduling: "concurrent" });
    const list = () => ({ use_id: use.use_id, slots: [{ slot_id: "page", title: "Review page", ...row }] });
    return host.actionRegistry(project.reference).registerProvider({ provider: { provider_id: id, title: id, kind: "system", project_id: project.project_id }, definitions: [slots, change], judgment_uses: [use],
      handlers: [bindActionHandler(slots, list), bindActionHandler(change, input => { row = { rule: input.rule ?? row.rule, enabled: input.enabled, revision: crypto.randomUUID() }; return list(); })] });
  };
  const useAt = (id: string, provider_id = "reviews-a", enabled = true) => actions.invoke(functionContextActions.configure, { id, use_id: use.use_id, provider_id, slot_id: "page", enabled });
  const review = { instructions: "Review", use_id: use.use_id, criteria: { true_description: "Accept", false_description: "Later" }, option_map: { true: "ack", false: "later" } };
  const get = async (id: string) => (await actions.invoke(authoring.get, { id })).function;
  const update = async (id: string, patch: object) => (await actions.invoke(authoring.update, { id, patch })).function;
  const { function: created } = await actions.invoke(authoring.create, { primitive: "noul", name: "Review" });
  await assert.rejects(update(created.id, review), { code: "actions.judgment_use_missing" });
  assert.equal((await get(created.id)).use_id, null, "a refused save keeps the last saved rule");
  const remove = register("reviews-a");
  // Saved for the wrong kind of object: kept as written and in effect; the place that would use it refuses it.
  const unfit = await update(created.id, { ...review, subject_kinds: ["wrong"] });
  assert.equal(unfit.use_owner, "reviews-a", "the save pins the sole owner it found");
  assert.equal((await actions.invoke(ruleFunctionAction(unfit), { content: "A note" })).status, "ok");
  await assert.rejects(useAt(unfit.id), { code: "actions.judgment_incompatible" });
  const fit = await update(created.id, { subject_kinds: ["note"] });
  await useAt(fit.id);
  // In use: a save that would no longer fit, or no longer evaluate, is refused and the last saved rule stays in effect.
  await assert.rejects(update(created.id, { subject_kinds: ["wrong"] }), { code: "actions.judgment_incompatible" });
  await assert.rejects(update(created.id, { option_map: { true: "not-offered", false: "later" } }), { code: "actions.judgment_incompatible" });
  await assert.rejects(update(created.id, { instructions: "" }), { code: "functions.would_become_incomplete" });
  assert.deepEqual(await get(created.id), fit);
  assert.equal((await update(created.id, { name: "Renamed in use" })).name, "Renamed in use");
  // Not in use: an answer the use does not offer is saved, and refused where it would be used.
  const { function: other } = await actions.invoke(authoring.create, { primitive: "noul", name: "Other" });
  const unoffered = await update(other.id, { ...review, subject_kinds: ["note"], option_map: { true: "not-offered", false: "later" } });
  assert.equal(unoffered.option_map.true, "not-offered");
  await assert.rejects(useAt(unoffered.id), { code: "actions.judgment_incompatible" });
  // Not in use either: a rule that evaluates now is not saved as one that cannot, and the last saved rule stays in effect.
  await assert.rejects(update(other.id, { instructions: "" }), { code: "functions.would_become_incomplete" });
  assert.deepEqual(await get(other.id), unoffered);
  // A rule that could not evaluate yet saves each partial step as written.
  const { function: started } = await actions.invoke(authoring.create, { primitive: "noul", name: "Half written" });
  assert.equal((await update(started.id, { instructions: "Only the question so far" })).instructions, "Only the question so far");

  // Two owners declare the same use id: the id alone does not say which, and a rule written for one is not the other's.
  const removeSecond = register("reviews-b");
  const { function: second } = await actions.invoke(authoring.create, { primitive: "noul", name: "By id only" });
  await assert.rejects(update(second.id, { ...review, subject_kinds: ["note"] }), { code: "actions.judgment_use_ambiguous" });
  assert.deepEqual((await actions.invoke(functionContextActions.catalog, {})).catalog.destinations.filter(row => row.destination_id === use.use_id).map(row => row.owner).sort(), ["reviews-a", "reviews-b"]);
  await assert.rejects(update(second.id, { ...review, use_owner: "nobody", subject_kinds: ["note"] }), { code: "actions.judgment_use_missing" });
  const exact = await update(second.id, { ...review, use_owner: "reviews-b", subject_kinds: ["note"] });
  assert.deepEqual(ruleFunctionAction(exact).action.result_use, { use_id: use.use_id, owner: "reviews-b" });
  await assert.rejects(useAt(exact.id, "reviews-a"), { code: "actions.judgment_incompatible" });
  await useAt(exact.id, "reviews-b");
  removeSecond();
  assert.equal((await actions.invoke(ruleFunctionAction(exact), { content: "Still callable with nobody using it" })).status, "ok");
  assert.equal((await update(exact.id, { name: "Renamed while away" })).use_owner, "reviews-b", "an edit that leaves the use alone saves while its owner is away");
  remove();
});

test("system rule authoring shares the real Host across HTTP and internal calls, preserves data on restart and enforces grants", async () => {
  const home = await mkdtemp(join(tmpdir(), "rule-authoring-"));
  const calls: string[] = [];
  const provider = judgeWith((record, input) => {
    calls.push(input);
    return record.primitive === "choice" ? { choice: "yes" } : record.primitive === "noul" ? { holds: true } : { score: 1, legend: ["low", "high"] };
  });
  const functions = { provider };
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
    const library = createFunctionsService({ home, provider: NO_JUDGE });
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
    const history = createFunctionsService({ home, provider: NO_JUDGE });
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
  let finish!: () => void, enterLate!: () => void;
  const lateStarted = new Promise<void>(resolve => { enterLate = resolve; });
  const provider = judgeWith(async (_record, input, signal) => {
    assert.ok(signal);
    if (input === "late result") { enterLate(); await new Promise<void>(resolve => { finish = resolve; }); return { holds: true }; }
    entered();
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  });
  const host = new MolisWorkLocalHost({ homeDirectory: home, functions: { provider } });
  try {
    const actions = bindActionClient(host.homeActionClient(), () => owner);
    const draft = (await actions.invoke(authoring.create, { primitive: "noul" })).function;
    await actions.invoke(authoring.update, { id: draft.id, patch: { instructions: "Decide", criteria: { true_description: "yes", false_description: "no" } } });
    const controller = new AbortController();
    const pending = host.homeActionClient().invoke({ ...owner, signal: controller.signal }, authoring.preview, { id: draft.id, input: "cancel" });
    const rejected = assert.rejects(pending, { name: "AbortError" });
    await started; controller.abort(); await rejected;
    assert.equal((await actions.invoke(authoring.get, { id: draft.id })).function.last_preview, null);
    const lateController = new AbortController();
    const late = host.homeActionClient().invoke({ ...owner, signal: lateController.signal }, authoring.preview, { id: draft.id, input: "late result" });
    const lateRejected = assert.rejects(late, { name: "AbortError" });
    await lateStarted; lateController.abort(); finish(); await lateRejected;
    assert.equal((await actions.invoke(authoring.get, { id: draft.id })).function.last_preview, null, "a provider ignoring cancellation cannot persist a late result");
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});


test("D0289 one fresh Host snapshot serves zero, one or many published usage rows", async t => {
  const home = await mkdtemp(join(tmpdir(), "rule-usage-snapshot-"));
  const rules = createFunctionsService({ home, provider: NO_JUDGE });
  let snapshots = 0, available = true;
  const service = new ActionService();
  service.registerProvider(functionsActionProvider({
    read: operation => operation(rules), run: operation => operation(rules), holdEdit: () => () => true,
    modelAvailable: () => { assert.fail("a usage row must reuse the Host snapshot"); },
    connectionStatus: () => { snapshots++; return { connection_id: "account-a", available }; },
  }));
  const actions = bindActionClient(service, () => owner);
  try {
    for (const count of [0, 1, 50]) {
      const records = Array.from({ length: count }, (_, i) => ({ function_key: `rule_${i}`, name: `Rule ${i}`, primitive: "noul" as const  }));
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
