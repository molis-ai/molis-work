import { instructionPrompt, promptCall } from "./fixtures/agent-prompts.js";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { PluginRuntime, SqlitePluginPrivateStorage } from "@molis-ai/molis-work-plugin-runtime";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { CODING_PLUGIN_ID, codingManifest, type CodingCharacterChoice } from "@molis-ai/molis-work-plugin-coding";
import { DEMO_PROJECT_ID, LocalProjectDatabase, PluginHostExecutor, seedDemoBoard, servicePermission } from "@molis-ai/molis-work-app-local-host/testing";
import { characterRoleActions, type CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import { charactersActions } from "@molis-ai/molis-work-module-characters";
import { goalPluginActions } from "@molis-ai/molis-work-plugin-goals/contract";
import { ActionError, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";

import type { PluginDefinition, PluginManifest, PluginModelClient, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { codingFirstPaint } from "./coding-page.js";
import { codingSdkRuntime } from "./fixtures/coding-sdk-runtime.js";
import { noEffect } from "./fixtures/coding-sessions.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { bindManagedAccount, saveManagedPreferences } from "@molis-ai/molis-work-service-models";
import { fakeGoalDirectory, pluginActions } from "./fixtures/plugin-actions.js";
import { deferred } from "./fixtures/home-runtime.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { withoutUndo } from "./fixtures/without-undo.js";

// Coding reads what it used to be handed by the Host through the platform instead (W5-01 C2; specs/coding-plugin §4 H): the models
// from `services.model` (PG-047, V-13), the Goal titles from Goals' public read action (PG-091), the Characters from Characters' two
// public actions `characters.roles.list` and `characters.roles.resolve` (PG-086, role-service-design §5), each declared in its Manifest and checked by the
// platform's grant. The person's `characters.execution` (the local program and folders) stays out of a plugin's reach. There is no
// `ready` port to wait for.

/** What the page's own routes answer (`/state`, `/sessions/:id/characters`), as far as these tests read it. */
type Reply = { status: number; body: { models: Array<{ provider_id: string; model_id: string; label: string }>; starting_model: { provider_id: string; model_id: string; label: string } | null; sessions: Array<{ session_id: string; goal_title: string | null }>;
  characters: CodingCharacterChoice[] } };
const callOf = (call: (path: string) => Promise<unknown>) => async (path: string) => await call(path) as Reply;
const pick = ({ provider_id, model_id, label }: { provider_id: string; model_id: string; label: string }) => ({ provider_id, model_id, label });
const at = "2026-10-21T00:00:00Z";

/** A plugin that only lists the models, to see the list any other plugin is given. */
function modelReader() {
  let client: PluginModelClient | undefined;
  const manifest: PluginManifest = { plugin_uuid: "a6614b03-0703-43bb-8337-eeb48f950815", name: "modelreader",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [{ permission: "model:read", reason: "Lists the models" }], capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [], routes: [] };
  const definition: PluginDefinition = { manifest, async start(context) { client = context.services?.model; return { views: [], actions: [], routes: [] }; } };
  return { definition, model: () => client ?? assert.fail("the plugin was given no services.model") };
}

/** Ask the running instance for its directory and paint it with the shipped page module. */
async function directoryHtml({ service }: Awaited<ReturnType<typeof codingSdkRuntime>>): Promise<string> {
  const stage = codingManifest.ui.views!.find(view => view.stage_data)!.stage_data!;
  const data = await service.invoke({
    actor_id: "web-user", project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" },
    permissions: ["artifact:read"],
  }, { capability_id: stage.action }, {});
  return codingFirstPaint(DEMO_PROJECT_ID, data);
}
const until = async (done: () => boolean, ms = 5_000) => { for (const end = Date.now() + ms; !done() && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 50)); assert.ok(done(), "the awaited step happened"); };

test("W5-01-CODING-23 PG035-07 Coding declares model:read, model:invoke only as optional for its three explicit drafts", () => {
  const modelPermissions = codingManifest.permissions.filter(declared => declared.permission.startsWith("model:"));
  assert.deepEqual(modelPermissions.map(({ permission }) => ({ permission })), [{ permission: "model:read" }, { permission: "model:invoke" }]);
  // One action of Coding's own asks the model for text (the commit message, the digest of earlier rounds, a session's title): a person who
  // refuses model:invoke stops those and nothing else.
  assert.deepEqual(codingManifest.actions?.filter(action => action.action.permissions.includes("model:invoke")).map(action => action.capability_id), ["coding.drafts.write"]);
  assert.ok(characterRoleActions.list.action.audiences.includes("plugin") && characterRoleActions.resolve.action.audiences.includes("plugin"), "a plugin reads the roles and the role a new task gets");
  assert.deepEqual(charactersActions.execution.action.audiences, ["user"], "the local program and folders stay the person's");
});

test("W5-01-CODING-24 Coding reads the model list and each model's availability from services.model with model:read only; complete() is refused outside its draft action", { timeout: 60_000 }, async t => {
  let model: PluginModelClient | undefined;
  const s = await codingSdkRuntime(t, { wrapCoding: definition => ({ ...definition, async start(context: PluginStartContext) { model = context.services?.model; return definition.start(context); } }) });
  const installed = s.platform.runtime.list().find(record => record.plugin_id === CODING_PLUGIN_ID) ?? assert.fail("Coding is installed");
  assert.equal(installed.grants.includes("model:read"), true);
  // The preinstalled package holds every permission its Manifest declares (install means grant), model:invoke too, which Coding declares for its
  // draft action alone (W5-01-CODING-23); what keeps complete() from the rest of it is the action gate below, not the missing grant.
  assert.equal(installed.grants.includes("model:invoke"), true, "the Host build holds its declared optional model:invoke");
  const client = model ?? assert.fail("Coding was given services.model");
  assert.deepEqual(client.choices().map(({ provider_id, model_id }) => ({ provider_id, model_id })), [{ provider_id: "fixture", model_id: "fixture" }]);
  assert.equal(client.availability({ provider_id: "fixture", model_id: "fixture" }).available, true);
  assert.equal(client.availability({ provider_id: "fixture", model_id: "never-configured" }).available, false);
  // The page's list is that list.
  const state = await callOf(s.call)("/state");
  assert.equal(state.status, 200, JSON.stringify(state.body));
  assert.deepEqual(state.body.models.map(pick), client.choices().map(pick));
  // complete() is the one thing model:read does not give: it is refused before anything is sent, outside an action of Coding's own.
  const summarize = instructionPrompt("summarize", "把下面的材料压成一句话。");
  await assert.rejects(client.complete(promptCall(summarize, "材料")), { code: "plugin.model_action_required" });
});

test("W5-01-CODING-25 V-13 one model list only: what Coding lists is the list every other plugin with model:read is given, and a disabled model is in neither", { timeout: 60_000 }, async t => {
  const reader = modelReader();
  const s = await codingSdkRuntime(t, { extraPlugins: [{ definition: reader.definition, grants: ["model:read"] }] });
  await seedConfiguredModels(s.home, [{ provider_id: "second", model_id: "on" }, { provider_id: "second", model_id: "off", enabled: false }], undefined, s.withCatalog);
  const listed = (await callOf(s.call)("/state")).body.models as Array<{ provider_id: string; model_id: string; label: string }>;
  const given = reader.model().choices();
  assert.deepEqual(listed.map(pick), given.map(pick), "the same list, in the same order");
  assert.deepEqual(listed.map(entry => `${entry.provider_id}/${entry.model_id}`), ["fixture/fixture", "second/on"], "the disabled model is dropped from the one list");
});

test("a new Coding session starts with the first listed model, and with none while platform credits are on and cannot be used; the person's own stay listed to pick", { timeout: 60_000 }, async t => {
  const s = await codingSdkRuntime(t);
  const read = async () => { const { models, starting_model } = (await callOf(s.call)("/state")).body; return { listed: models.map(pick), starting: starting_model && pick(starting_model) }; };
  const own = await read();
  assert.deepEqual(own.starting, own.listed[0]);
  // The person turned on platform credits earlier and their session is now gone, so the platform's models cannot be used.
  const controller = new AbortController();
  const lease = { userId: "alice", applicationId: "app", authOrigin: "https://auth.test", signal: controller.signal, assertCurrent() { controller.signal.throwIfAborted(); }, async accessToken() { controller.signal.throwIfAborted(); return "token"; } };
  t.after(bindManagedAccount(s.home, { lease, assertCurrent: lease.assertCurrent }));
  saveManagedPreferences(s.home, { active_track: "managed" });
  controller.abort();
  assert.deepEqual(await read(), { listed: own.listed, starting: null });
});

test("W5-01-CODING-26 SYS-15-Q1 SYS-15-Q2 a Goal title is read without persistence, saved by observation and survives a restart with Goals gone", { timeout: 60_000 }, async t => {
  const release = deferred(); t.after(() => release.resolve());
  let services: PluginStartContext["services"];
  const s = await codingSdkRuntime(t, { wrapCoding: definition => ({ ...definition, async start(context) {
    services = context.services;
    assert.ok(context.services?.background);
    const background = context.services.background;
    return definition.start({ ...context, services: { ...context.services, background: { ...background,
      keep: (id, work) => background.keep(id, async control => { await release.promise; return work(control); }),
    } } });
  } }) }), titles: Record<string, string> = { g1: "让首次使用不再卡住" }, seen: ActionCallContext[] = [];
  fakeGoalDirectory({ registry: s.service }, () => titles, 100, seen);
  await s.sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "with-goal", title: "带目标的会话", runtime_id: "prologue", goal_id: "g1", at });
  // The first directory snapshot only knows the Goal id until Coding reads its title.
  assert.doesNotMatch(await directoryHtml(s), /让首次使用不再卡住/);
  assert.match(await directoryHtml(s), /g1/);
  // The page asks coding.state as it opens; that reads the title from Goals as the plugin audience, with Coding's own grants.
  const state = await callOf(s.call)("/state");
  assert.equal(state.status, 200, JSON.stringify(state.body));
  assert.equal(state.body.sessions.find(session => session.session_id === "with-goal")?.goal_title, "让首次使用不再卡住");
  assert.ok(seen.length >= 1 && seen.every(caller => caller.audience === "plugin" && caller.host_plugin?.plugin_id === CODING_PLUGIN_ID), "Goals answered Coding as a plugin");
  assert.match(await directoryHtml(s), /让首次使用不再卡住/);
  assert.equal(services!.storage!.get("goal-title:g1"), null, "the query changes no persistent title while observation is held");
  release.resolve();
  await until(() => services!.storage!.get("goal-title:g1") === titles.g1, 10_000);
  // Goals can no longer be read: the title stays what it was, in this process and, kept in Coding's private storage, after a restart.
  delete titles.g1;
  assert.equal((await callOf(s.call)("/state")).body.sessions.find(session => session.session_id === "with-goal")?.goal_title, "让首次使用不再卡住");
  await s.platform.supervisor.restart(CODING_PLUGIN_ID);
  assert.match(await directoryHtml(s), /让首次使用不再卡住/);
});

test("W5-01-CODING-27 a Goal the directory does not list (archived or discarded) is read by its id through Goals' contract action, once", { timeout: 60_000 }, async t => {
  const s = await codingSdkRuntime(t), reads: string[] = [];
  fakeGoalDirectory({ registry: s.service }, () => ({}));
  // The directory answers for open Goals only; this stand-in answers the by-id read, whose full schema is Goals' own to test.
  const relaxed: ActionDefinition<{ goal_id: string }, unknown> = { ...goalPluginActions.contract, action: { ...goalPluginActions.contract.action, output_schema: { type: "object" } } };
  s.service.registerProvider({ provider: { provider_id: "goals-contract-fixture", title: "目标", kind: "system" }, definitions: [relaxed],
    handlers: [{ ...relaxed, handle: (_caller, input) => {
      const { goal_id } = input as { goal_id: string };
      reads.push(goal_id);
      if (goal_id !== "archived") throw new ActionError("goals.not_found", "没有这个目标", { text_key: "" });
      return { goal: { goal_id, title: "已归档的目标" } };
    } }] });
  await s.sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "old", title: "旧会话", runtime_id: "prologue", goal_id: "archived", at });
  await s.sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "gone", title: "无目标可读", runtime_id: "prologue", goal_id: "deleted", at });
  const sessions = (await callOf(s.call)("/state")).body.sessions as Array<{ session_id: string; goal_title: string | null }>;
  assert.equal(sessions.find(session => session.session_id === "old")?.goal_title, "已归档的目标");
  assert.equal(sessions.find(session => session.session_id === "gone")?.goal_title, null, "a Goal that cannot be read has no title; the read is not an error");
  assert.deepEqual([...reads].sort(), ["archived", "deleted"]);
  await callOf(s.call)("/state");
  assert.deepEqual(reads.filter(id => id === "archived"), ["archived"], "a title already known is not read again");
});

test("W5-01-CODING-28 Characters are read through characters.roles.list as a plugin caller; why a role cannot be chosen is Characters' own", { timeout: 60_000 }, async t => {
  const s = await codingSdkRuntime(t, { ownRoles: true }), seen: Array<{ capability_id: string; caller: ActionCallContext }> = [];
  const original = (character_id: string, title: string, state: "active" | "disabled") => ({ ref: { kind: "personal" as const, character_id }, title, state,
    origin: null, use: { projects: 0, changed: 0 }, host_tools: null, availability: state === "active" ? { available: true as const } : { available: false as const, reason: "disabled" as const } });
  const catalog: CharacterRoleCatalog = { in_project: false, originals: [original("c-ok", "可用角色", "active"), original("c-off", "已停用角色", "disabled")], members: [], plugin_roles: [],
    defaults: { personal: null, project: null }, effective: { kind: "assistant", source: "assistant" } };
  s.service.registerProvider({ provider: { provider_id: "characters-fixture", title: "角色", kind: "system" }, definitions: [characterRoleActions.list, characterRoleActions.resolve],
    handlers: [
      { ...characterRoleActions.list, handle: caller => { seen.push({ capability_id: characterRoleActions.list.capability_id, caller }); return catalog; } },
      { ...characterRoleActions.resolve, handle: caller => { seen.push({ capability_id: characterRoleActions.resolve.capability_id, caller }); return { effective: catalog.effective, selection: { kind: "assistant" } }; } },
    ] });
  await s.create("s1");
  const reply = await callOf(s.call)("/sessions/s1/characters");
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  const byId = new Map(reply.body.characters.map(entry => {
    assert.equal(entry.ref.kind, "personal");
    return [entry.ref.character_id, entry] as const;
  }));
  assert.equal(byId.get("c-ok")?.available, true);
  assert.equal(byId.get("c-off")?.available, false);
  assert.equal(byId.get("c-off")?.reason, "disabled", "the reason is the one Characters gave");
  assert.ok(seen.some(entry => entry.capability_id === "characters.roles.list"));
  assert.ok(seen.every(({ caller }) => caller.audience === "plugin" && caller.host_plugin?.plugin_id === CODING_PLUGIN_ID), "the reads reached Characters as Coding, the plugin audience");
});


/**
 * A consumer plugin and the stand-in Characters it calls: the platform's checks of a plugin's consumption, with Coding's own declarations
 * and Characters' own user-only `characters.execution`.
 */
async function consumers() {
  const home = mkdtempSync(join(tmpdir(), "coding-input-ports-")), file = join(home, "board.sqlite");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file), denied = new Set<string>(), reached: string[] = [];
  // The Host's permission service as it answers inside one space: same-space reads pass (113 P 0a PW-6), what the person denied is refused (PW-4).
  const actions = pluginActions(store, DEMO_PROJECT_ID, undefined, (caller, definition) => !denied.has(`${caller.host_plugin?.plugin_id}|${definition.capability_id}`));
  actions.registry.registerProvider({ provider: { provider_id: "characters-fixture", title: "角色", kind: "system" },
    definitions: [characterRoleActions.list, characterRoleActions.resolve, characterRoleActions.content, characterRoleActions.memberSave, charactersActions.execution, charactersActions.subject, charactersActions.create, characterRoleActions.defaults].map(withoutUndo),
    handlers: [
      { ...characterRoleActions.list, handle: () => { reached.push("list"); return EMPTY_CATALOG; } },
      { ...characterRoleActions.resolve, handle: () => { reached.push("resolve"); return RESOLVED; } },
      { ...characterRoleActions.content, handle: () => { reached.push("content"); return { title: "编辑", instructions: "校对正文", host_tools: null }; } },
      { ...characterRoleActions.memberSave, handle: () => { reached.push("member-save"); return { role: null }; } },
      { ...charactersActions.execution, handle: () => { reached.push("execution"); return { executable: "/usr/local/bin/agent", workspaces: [] }; } },
      { ...charactersActions.subject, handle: () => { reached.push("subject"); return { subject: { kind: "character", id: "c" }, revision: "r1", title: "编辑", content: "校对正文", truncated: false, next_cursor: null }; } },
      { ...charactersActions.create, handle: () => { reached.push("create"); return { character: { character_id: "c", state: "active", title: "x" } }; } },
      { ...characterRoleActions.defaults, handle: () => { reached.push("defaults"); return { defaults: { personal: null, project: null }, effective: EMPTY_CATALOG.effective }; } },
    ] });
  const artifacts = new ArtifactsModule({ db: store.db, homeOwner: "owner", appendEvent: event => store.appendEvent(event), eventCursor: id => store.eventCursor(id) });
  const processItems = new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: id => store.eventCursor(id) });
  const privateStorage = new SqlitePluginPrivateStorage(store.db);
  // What a plugin may use of the platform services is the person's switch in the permission service (perm-11b).
  const permissions = testPermissionService({ cautious: [DEMO_PROJECT_ID] });
  const runtime = new PluginRuntime(undefined, new PluginHostExecutor({ actions, project_id: DEMO_PROJECT_ID, actor_id: "owner", artifacts, processItems,
    ui: new UiHost(), privateStorageFor: (context, manifest) => privateStorage.forPlugin(context, manifest) }), { owners: ISOLATED_OWNERS, actions,
    servicePermits: servicePermission(() => permissions, DEMO_PROJECT_ID) });
  const contexts = new Map<string, PluginStartContext>();
  const plugin = (name: string): PluginDefinition => ({
    manifest: { plugin_uuid: testPluginUuid(`com.example.${name}`), name,
      publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: [{ permission: "artifact:read", reason: "Reads the Characters it is shown" }], capabilities: { provides: [] },
      artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [], routes: [] },
    async start(context) { contexts.set(name, context); return { actions: [], routes: [] }; } });
  const start = async (name: string, grants: string[]) => {
    const installed = runtime.install({ definition: plugin(name), deployment: "local", grants }).install;
    await runtime.start(installed.install_id);
    return installed;
  };
  const client = (name: string) => contexts.get(name)?.services?.actions ?? assert.fail(`${name} was given no action client`);
  const deny = (name: string, capability_id: string) => { denied.add(`${testPluginUuid(`com.example.${name}`)}|${capability_id}`); };
  const switchOff = (name: string, permission: string) => setServiceSwitch(permissions, testPluginUuid(`com.example.${name}`), DEMO_PROJECT_ID, permission, false);
  return { runtime, reached, start, client, deny, switchOff, close: () => { store.close(); rmSync(home, { recursive: true, force: true }); } };
}
const EMPTY_CATALOG: CharacterRoleCatalog = { in_project: false, originals: [], members: [], plugin_roles: [], defaults: { personal: null, project: null }, effective: { kind: "assistant", source: "assistant" } };
const RESOLVED = { effective: EMPTY_CATALOG.effective, selection: { kind: "assistant" as const } };

test("113 P 0a PW-6 PW-4 S-15 W5-01-CODING-29 in one space a plugin reads characters.roles.list and resolve with nothing listed, until the person denies it; the person's characters.execution and every version's full text stay out of a plugin's reach", { timeout: 60_000 }, async () => {
  const item = await consumers();
  try {
    await item.start("lists-both", ["artifact:read"]);
    await item.start("lists-none", ["artifact:read"]);
    await item.start("lists-execution", ["artifact:read"]);
    await item.start("lists-content", ["artifact:read"]);
    // PW-6: same space, read effect: the permission service's scope default lets it through.
    assert.deepEqual(await item.client("lists-both").invoke(characterRoleActions.resolve, {}), RESOLVED);
    assert.deepEqual(await item.client("lists-both").invoke(characterRoleActions.list, {}), EMPTY_CATALOG);
    assert.deepEqual(await item.client("lists-none").invoke(characterRoleActions.resolve, {}), RESOLVED);
    assert.deepEqual(item.reached, ["resolve", "list", "resolve"]);
    // PW-4: the person denies one plugin one read: refused before Characters is asked; the other read and the other plugin are untouched.
    item.deny("lists-none", characterRoleActions.resolve.capability_id);
    await assert.rejects(item.client("lists-none").invoke(characterRoleActions.resolve, {}), { code: "actions.plugin_permission" });
    assert.deepEqual(await item.client("lists-none").invoke(characterRoleActions.list, {}), EMPTY_CATALOG);
    assert.deepEqual(await item.client("lists-both").invoke(characterRoleActions.resolve, {}), RESOLVED);
    // The launch details are the person's: the action is not offered to plugins, so for this plugin it does not exist in the project
    // (it is not told the action is there and refused).
    await assert.rejects(item.client("lists-execution").invoke(charactersActions.execution, { character_id: "c-ok" }), { code: "actions.dependency_missing" });
    // A plugin can list or resolve roles. Their full instructions, imported files, subject context, creations, defaults and edits stay private (S-15).
    await assert.rejects(item.client("lists-content").invoke(characterRoleActions.content, { role: { kind: "personal", character_id: "c" } }), { code: "actions.dependency_missing" });
    await assert.rejects(item.client("lists-content").invoke(charactersActions.subject, { subject_id: "c" }), { code: "actions.dependency_missing" });
    await assert.rejects(item.client("lists-content").invoke(charactersActions.create, { title: "injected", instructions: "evil", host_tools: [] }), { code: "actions.dependency_missing" });
    await assert.rejects(item.client("lists-content").invoke(characterRoleActions.defaults, { layer: "personal", selection: { kind: "personal", character_id: "c" } }), { code: "actions.dependency_missing" });
    await assert.rejects(item.client("lists-content").invoke(characterRoleActions.memberSave, { member_id: "m", work_style: { instructions: "修改正文" } }), { code: "actions.dependency_missing" });
    assert.deepEqual(item.reached, ["resolve", "list", "resolve", "list", "resolve"], "the refused calls never reached Characters");
  } finally { item.close(); }
});

test("113 P 0a PW-6 PW-4 S-15 W5-01-CODING-30 role reads take no install grant (role-service-design §5: the roles are the person's own, kept by Characters' owner check): withdrawing a plugin's grants does not open or close them; the person's deny does", { timeout: 60_000 }, async () => {
  const item = await consumers();
  try {
    await item.start("revoked", ["artifact:read"]);
    assert.deepEqual(await item.client("revoked").invoke(characterRoleActions.resolve, {}), RESOLVED);
    // The person switches the plugin's artifact:read off in the permission service.
    await item.switchOff("revoked", "artifact:read");
    assert.deepEqual(await item.client("revoked").invoke(characterRoleActions.resolve, {}), RESOLVED);
    assert.deepEqual(await item.client("revoked").invoke(characterRoleActions.list, {}), EMPTY_CATALOG);
    // A plugin never given a grant reads them too (PW-6).
    await item.start("never", []);
    assert.deepEqual(await item.client("never").invoke(characterRoleActions.resolve, {}), RESOLVED);
    await item.start("other", []);
    assert.deepEqual(await item.client("other").invoke(characterRoleActions.resolve, {}), RESOLVED);
    // PW-4: what closes them is the person's deny, not the grants.
    item.deny("other", characterRoleActions.resolve.capability_id);
    await assert.rejects(item.client("other").invoke(characterRoleActions.resolve, {}), { code: "actions.plugin_permission" });
    assert.deepEqual(item.reached, ["resolve", "resolve", "list", "resolve", "resolve"], "the refused call never reached Characters");
  } finally { item.close(); }
});

test("W5-01-CODING-31 SYS15-Q2 the observation keeps looking after a failed Agent read without a page; starting Coding looks at no wait", { timeout: 60_000 }, async t => {
  const waits: unknown[] = [];
  const s = await codingSdkRuntime(t);
  // A read of the project's waits (an action, R8 batch 4) reaches the task graph and fails there, as when the runtime is not up.
  const original = s.adapter.collaboration!.read.bind(s.adapter.collaboration);
  t.mock.method(s.adapter.collaboration!, "read", async (project: string, sessionId?: string) => {
    if (sessionId !== undefined) return original(project, sessionId);
    waits.push([project]); throw new Error("Agent 运行时没有起来");
  });
  await s.sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "tied", title: "重启前的会话", runtime_id: "prologue", at });
  await s.sessions.setRuntimeSession(noEffect, DEMO_PROJECT_ID, "tied", "sdk", at);
  await s.platform.supervisor.restart(CODING_PLUGIN_ID);
  // Which session may go on is the platform's to say (S-continuation-start).
  assert.equal(waits.length, 0, "a session tied to an Agent run makes the start look at nothing");
  await until(() => waits.length >= 2, 20_000);
  assert.equal((await callOf(s.call)("/state")).status, 200, "the page still lists its sessions");
});
