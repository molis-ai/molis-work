import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { captureRuntimeStageOwner, runningPluginDirectory, effectivePluginManifests, exportPluginData, installedPluginDeclarations, homeAgentDefinitions, molisWorkHostProjectReference, pluginControlActions, pluginInstallActions } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError, type ActionCallContext, type ActionDefinition, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginExecutor } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { capability, permissionScopeKey } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { PLUGIN_VCS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import { PROMPT_COMMANDS_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/prompt-commands";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import { ensureStorageSpace, homeSqlitePath, personalStorageSpace } from "@molis-ai/molis-work-storage";
import { SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { deferred, partitionInstallation, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { person, ref, SECOND_PLUGIN_ID } from "./fixtures/home-sandbox.js";
import { PACKAGE_ACTIONS, PACKAGE_PLUGIN_ID, packageAuthor, methodBundle, codeBundle } from "./fixtures/code-package.js";
import { installedPackageHost, sandboxTimeout, observePackageLifecycle, projectInstallation } from "./fixtures/installed-package-host.js";

const target = { plugin_id: PACKAGE_PLUGIN_ID };
const empty = { type: "object" } as const;
const denied = () => new ActionError("actions.forbidden", "fixture withdrew the original enable permission", { text_key: "" });
const hold = () => ({ entered: deferred(), release: deferred() });
const enteredBefore = (pending: Promise<unknown>, marker: Promise<void>) =>
  Promise.race([marker, pending.then(() => assert.fail("the operation finished before its real wait point"))]);
/** The Home's one install table (batch 109-3), where a replacement of the installation is written, as another writer of that row would. */
function homeInstallRecords(t: TestContext, home: string) {
  const db = new DatabaseSync(homeSqlitePath(home, "home"));
  t.after(() => db.close());
  return new SqlitePluginRuntimeRepository(db);
}

function projectPackage(f: Awaited<ReturnType<typeof serveHomeRuntime>>, project: Awaited<ReturnType<typeof f.project>>) {
  const client = f.host.actionClient(project.reference), caller = person(project.project_id);
  return {
    client, caller,
    async install(bundle: ReturnType<typeof codeBundle>) {
      const { preview_id } = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
      await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id, consent: true });
    },
    async row() {
      const { plugins } = await client.invoke(caller, ref(pluginInstallActions.installed), {}) as { plugins: ProjectPluginInstalledView[] };
      const row = plugins.find(plugin => plugin.plugin_id === PACKAGE_PLUGIN_ID);
      assert.ok(row);
      return row;
    },
    disable: () => client.invoke(caller, ref(pluginControlActions.disable), target),
    enable: (input: unknown, control?: Partial<ActionCallContext>) => client.invoke({ ...caller, ...control }, ref(pluginControlActions.enable), input),
  };
}

test("A3 S-15 S-84 enabling in an unopened project grants only the confirmed installation there and preserves its denials", sandboxTimeout, async t => {
  const opened = new Set<string>();
  const f = await serveHomeRuntime(t, { onRuntimeOpen: project => { opened.add(project.project_id); } });
  const a = await f.project("Install here"), b = await f.project("Enable here"), c = await f.project("No enable here");
  const source = projectPackage(f, a), service = f.host.permissions!.service;
  const scope = { kind: "partition", partitionId: b.project_id } as const;
  const subjectKey = pluginSubjectKey(PACKAGE_PLUGIN_ID);
  const rows = (project: string | null, id = PACKAGE_PLUGIN_ID) => service.listGrantsSync({
    scopeKey: permissionScopeKey(project === null ? { kind: "home" } : { kind: "partition", partitionId: project }), subjectKey: pluginSubjectKey(id),
  });
  const bundle = (id: string, permissions: string[]) => codeBundle(packageAuthor(), (_files, manifest) => ({
    ...manifest, permissions: [...manifest.permissions, ...permissions.map(permission => ({ permission, reason: permission }))],
  }), { pluginId: id });
  const confirmed = ["terminal:run", "connections:use", "local-tools:read"];
  await source.install(bundle(PACKAGE_PLUGIN_ID, confirmed));
  const preview = (id: string, permissions: string[]) =>
    source.client.invoke(source.caller, ref(pluginInstallActions.preview), { bundle: bundle(id, permissions) });
  await assert.rejects(preview(codingManifest.plugin_uuid, confirmed), { code: "plugin.id_namespace_conflict" });
  assert.deepEqual(rows(b.project_id, codingManifest.plugin_uuid), []);
  // An unconfirmed upgrade of the same UUID and a preview of another UUID are both outside this installation.
  const upgrade = await preview(PACKAGE_PLUGIN_ID, [...confirmed, "vcs:run"]) as { preview_id: string };
  await preview(SECOND_PLUGIN_ID, confirmed);
  await assert.rejects(addProjectPlugin(f.web, b.project_id, SECOND_PLUGIN_ID), { code: "catalog.plugin_not_found" });
  await f.host.recordPersonEnabledConsent(b.project_id, [SECOND_PLUGIN_ID]);
  assert.deepEqual(rows(b.project_id, SECOND_PLUGIN_ID), []);
  assert.deepEqual(rows(b.project_id), []);
  const deniedItem = capability.service("connections:use"), reader = { ...person(b.project_id), locale: "ja" as const };
  // Give the exact decision an entire page of earlier, similarly named neighbors.
  service.applySync(reader, Array.from({ length: 24 }, (_, index) => ({
    kind: "store", grantId: `!neighbor-${index}`,
    input: { scope, subjectKey, capability: `${deniedItem}:fixture-${index}`, origin: "explicit_grant" },
  })));
  await service.patchToggle(reader, { scope, subjectKey, capability: deniedItem, enabled: false });
  const prior = rows(b.project_id), priorIds = new Set(prior.map(row => row.grantId));
  const page = await service.listGrants(reader, { scopeKey: permissionScopeKey(scope), subjectKey, capabilityPrefix: deniedItem }, { page_size: 8 });
  assert.ok(page.next_cursor);
  assert.ok(page.items.every(row => row.capability !== deniedItem));
  const homeBefore = rows(null), aBefore = rows(a.project_id);

  assert.ok((await addProjectPlugin(f.web, b.project_id, PACKAGE_PLUGIN_ID)).includes(PACKAGE_PLUGIN_ID));
  assert.equal(opened.has(b.project_id), false);
  const inB = rows(b.project_id);
  assert.deepEqual(inB.filter(row => priorIds.has(row.grantId)), prior);
  assert.deepEqual(inB.filter(row => !priorIds.has(row.grantId)).map(row => [row.capability, row.effect]).sort(),
    [[capability.service("local-tools:read"), "allow"], [capability.service("terminal:run"), "allow"]]);
  assert.deepEqual(rows(c.project_id), []);
  assert.deepEqual(rows(null), homeBefore);
  assert.deepEqual(rows(a.project_id), aBefore);
  assert.deepEqual(rows(b.project_id, SECOND_PLUGIN_ID), []);

  const owner = await f.host.localPersonContext(b.reference);
  const list = { capability_id: PACKAGE_ACTIONS.list, provider_id: PACKAGE_PLUGIN_ID };
  assert.deepEqual(await f.host.actionClient(b.reference).invoke(owner, list, {}), []);
  const use = (permission: string, effect: "exec" | "external_send") => service.check({ scope,
    subject: { kind: "plugin", pluginUuid: PACKAGE_PLUGIN_ID }, caller: { principal: { kind: "plugin", plugin_uuid: PACKAGE_PLUGIN_ID },
      project_id: b.project_id }, capability: capability.service(permission), effect });
  assert.equal(use("terminal:run", "exec").verdict, "allow");
  assert.equal(use("connections:use", "external_send").verdict, "deny");
  assert.equal(use("vcs:run", "exec").verdict, "deny");
  assert.ok(!owner.allowed_actions?.some(action => action.provider_id === SECOND_PLUGIN_ID));

  await source.client.invoke(source.caller, ref(pluginInstallActions.confirm), { preview_id: upgrade.preview_id, consent: true });
  const installedInB = projectPackage(f, b);
  await installedInB.disable();
  const selected = projectInstallation(await installedInB.row());
  assert.ok(!rows(b.project_id).some(row => row.capability === capability.service("vcs:run")));
  await installedInB.enable({ ...target, expected_installation: selected });
  assert.equal(use("vcs:run", "exec").verdict, "allow");
  assert.equal(use("connections:use", "external_send").verdict, "deny");
  assert.throws(() => owner.assert_authority_current!(list), { code: "actions.forbidden" });
});

test("A5 C-10/C-11 a replaced installation cannot acquire the old stage, declaration or build grants", sandboxTimeout, async t => {
  const f = await serveHomeRuntime(t);
  const pluginId = codingManifest.plugin_uuid;
  const a = await f.project("Running installation", [pluginId]), b = await f.project("Separate grant scope");
  await f.host.localPersonContext(a.reference);
  const { platform, install } = await partitionInstallation(f.host, a, pluginId);
  const stage = { manifest: codingManifest };
  const owner = captureRuntimeStageOwner(platform, "project", stage);
  assert.ok(owner);
  const records = homeInstallRecords(t, f.home);
  // A replaced row can be visible before the old partition activation has been stopped.
  records.save({ ...install, installation_generation: randomUUID() });
  try {
    assert.throws(owner.assertCurrent, { code: "actions.provider_changed" });
    assert.equal(runningPluginDirectory(platform.supervisor, f.home).some(entry => entry.plugin_id === stage.manifest.plugin_uuid), false);
    assert.equal(captureRuntimeStageOwner(platform, "project", stage), undefined);
    assert.ok(!effectivePluginManifests(a.project_id, f.home).some(manifest => manifest.plugin_uuid === pluginId));

    // A package installed in an earlier build now collides with a build-owned UUID (S-75).
    const external = projectPackage(f, b);
    await external.install(codeBundle());
    const stored = records.get((await external.row()).install_id)!;
    records.save(install);
    records.save({ ...stored, plugin_id: pluginId });
    try {
      const selected = installedPluginDeclarations(f.home).find(entry => entry.plugin_id === pluginId);
      assert.equal(selected?.record?.install_id, install.install_id);
      assert.deepEqual(selected?.manifest, codingManifest);
      assert.ok(!installedPluginDeclarations(f.home).some(entry => entry.record?.install_id === stored.install_id));
      assert.equal(captureRuntimeStageOwner(platform, "project", stage)?.install_id, install.install_id);
    } finally { records.save(stored); }
    records.save({ ...install, package_digest: stored.package_digest });
    assert.throws(owner.assertCurrent, { code: "actions.provider_changed" });
    const declaration = installedPluginDeclarations(f.home).find(entry => entry.plugin_id === pluginId);
    assert.ok(declaration?.record);
    assert.equal(declaration.manifest, undefined);
    await assert.rejects(exportPluginData({ homeDirectory: f.home, resolveProject: async () => a.reference },
      { plugin_id: pluginId, project_id: a.project_id }), { code: "host.plugin_data_not_found" });
    await assert.rejects(addProjectPlugin(f.web, b.project_id, pluginId), { code: "catalog.plugin_not_found" });
    assert.deepEqual(f.host.permissions!.service.listGrantsSync({ scopeKey: permissionScopeKey({ kind: "partition", partitionId: b.project_id }),
      subjectKey: pluginSubjectKey(pluginId) }), []);
  } finally { records.save(install); }
});

test("A3 S-15 enabling a build-confirmed plugin records its machine service only in the selected project", sandboxTimeout, async t => {
  const opened = new Set<string>();
  const f = await serveHomeRuntime(t, { onRuntimeOpen: project => { opened.add(project.project_id); } });
  const b = await f.project("Enable a bundled plugin");
  const service = f.host.permissions!.service, subjectKey = pluginSubjectKey(codingManifest.plugin_uuid);
  const item = capability.service(PROMPT_COMMANDS_READ_PERMISSION);
  const decisions = () => service.listGrantsSync({ subjectKey, capabilityPrefix: item })
    .filter(row => row.capability === item).map(row => [row.scope, row.effect]);
  assert.deepEqual(decisions(), []);
  await addProjectPlugin(f.web, b.project_id, builtinPluginUuid("coding"));
  assert.equal(opened.has(b.project_id), false);
  assert.deepEqual(decisions(), [[{ kind: "partition", partitionId: b.project_id }, "allow"]]);
});

test("A3 S-15 S-84 a synced project member holds build permissions only there, respects denials and cannot confirm an installed package", sandboxTimeout, async t => {
  const home = await mkdtemp(join(tmpdir(), "a3-synced-members-"));
  ensureStorageSpace(home, personalStorageSpace("https://auth.example.test", "work", "alice"));
  const f = await serveHomeRuntime(t, { homeDirectory: home });
  const a = await f.project("Local install");
  await projectPackage(f, a).install(codeBundle(packageAuthor(), (_files, manifest) => ({
    ...manifest, permissions: [...manifest.permissions, { permission: PLUGIN_VCS_PERMISSION, reason: "Use Git" }],
  })));

  // Restore actual catalog members through the sync provisioner and catalog, without either local enable action.
  const catalog = f.host.ensureWebCatalog(home, openMolisWorkProjectCatalog);
  const b = await catalog.withCatalog({ homeDirectory: home }, async projects => {
    const project = await projects.ensureSyncedProject({ project_id: `project-${randomUUID()}`, display_name: "Synced project", actor_id: "alice" }, () => {});
    for (const plugin_id of [builtinPluginUuid("coding"), PACKAGE_PLUGIN_ID]) projects.addProjectPlugin({ project_id: project.project_id, plugin_id, actor_id: "alice" });
    return { ...project, reference: molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path }) };
  });
  const service = f.host.permissions!.service, scope = { kind: "partition", partitionId: b.project_id } as const;
  const forPlugin = (id: string) => ({ scopeKey: permissionScopeKey(scope), subjectKey: pluginSubjectKey(id) });
  const coding = codingManifest.plugin_uuid, commands = PROMPT_COMMANDS_READ_PERMISSION;
  assert.deepEqual(service.listGrantsSync(forPlugin(coding)), []);
  assert.deepEqual(service.listGrantsSync(forPlugin(PACKAGE_PLUGIN_ID)), []);
  await f.host.localPersonContext(b.reference);
  const bundled = await partitionInstallation(f.host, b, coding);
  bundled.platform.runtime.capturePermission(bundled.install.install_id, commands)();
  bundled.platform.runtime.capturePermission(bundled.install.install_id, PLUGIN_VCS_PERMISSION)();
  for (const space of [a.project_id, null]) {
    assert.equal(service.holdsService({ plugin_uuid: coding, space, permission: commands, effect: "read" }), false);
    assert.deepEqual(service.listGrantsSync({ subjectKey: pluginSubjectKey(coding),
      scopeKey: permissionScopeKey(space === null ? { kind: "home" } : { kind: "partition", partitionId: space }) }), []);
  }

  const external = await partitionInstallation(f.host, b, PACKAGE_PLUGIN_ID);
  assert.equal(external.install.state, "running");
  assert.throws(() => external.platform.runtime.capturePermission(external.install.install_id, PLUGIN_VCS_PERMISSION), { code: "plugin.grant_denied" });
  assert.deepEqual(service.listGrantsSync(forPlugin(PACKAGE_PLUGIN_ID)), []);
  const control = projectPackage(f, b);
  await control.disable();
  await control.enable({ ...target, expected_installation: projectInstallation(await control.row()) });
  const enabled = await partitionInstallation(f.host, b, PACKAGE_PLUGIN_ID);
  enabled.platform.runtime.capturePermission(enabled.install.install_id, PLUGIN_VCS_PERMISSION)();

  await f.host.closeProject(b.reference);
  await service.patchToggle(person(b.project_id), { scope, subjectKey: pluginSubjectKey(coding), capability: capability.service(commands), enabled: false });
  const decisions = service.listGrantsSync(forPlugin(coding));
  await f.host.localPersonContext(b.reference);
  const reopened = await partitionInstallation(f.host, b, coding);
  assert.throws(() => reopened.platform.runtime.capturePermission(reopened.install.install_id, commands), { code: "plugin.grant_denied" });
  reopened.platform.runtime.capturePermission(reopened.install.install_id, PLUGIN_VCS_PERMISSION)();
  assert.deepEqual(service.listGrantsSync(forPlugin(coding)), decisions);
});

test("S-84 SCS-08 project enable requires the displayed disabled installation even across projects", sandboxTimeout, async t => {
  // Batch 109-3: a signed package is installed once in the Home's one install table and runs in each partition that enables it, so both projects
  // show the same installation (one generation); a person's 停用 is that partition's. What the enable must still prove is the exact row shown,
  // and that switching it on in one project starts it there only.
  const f = await serveHomeRuntime(t), observe = observePackageLifecycle(t);
  const a = projectPackage(f, await f.project("Original installation")), b = projectPackage(f, await f.project("Other installation"));
  const bundle = codeBundle(packageAuthor());
  await a.install(bundle); const first = observe();
  await b.install(bundle); const second = observe();
  assert.notEqual(first.runtime, second.runtime, "each project runs the installation on its own platform");
  await a.disable(); await b.disable();
  const selected = projectInstallation(await a.row()), other = projectInstallation(await b.row());
  assert.deepEqual(selected, other, "one installation, shown alike in both projects");
  const before = first.runtime.get(selected.install_id), otherBefore = second.runtime.get(other.install_id);
  const firstStart = t.mock.method(first.runtime, "start"), secondStart = t.mock.method(second.runtime, "start");

  await assert.rejects(a.enable(target), { code: "actions.input_invalid" });
  await assert.rejects(a.enable({ ...target, expected_installation: { ...selected, scope: "home" } }), { code: "actions.input_invalid" });
  for (const changed of [{ install_id: "a-forged-install" }, { installation_generation: "a-forged-generation" }, { manifest_digest: "0".repeat(64) }]) {
    await assert.rejects(a.enable({ ...target, expected_installation: { ...selected, ...changed } }), { code: "actions.provider_replaced" });
    await assert.rejects(b.enable({ ...target, expected_installation: { ...other, ...changed } }), { code: "actions.provider_replaced" });
  }
  assert.equal(firstStart.mock.callCount() + secondStart.mock.callCount(), 0);
  assert.deepEqual(first.runtime.get(selected.install_id), before);
  assert.deepEqual(second.runtime.get(other.install_id), otherBefore);
  assert.deepEqual(await a.enable({ ...target, expected_installation: selected }), { ...target, state: "running" });
  assert.ok(first.runtime.contribution(selected.install_id));
  assert.equal(secondStart.mock.callCount(), 0, "switched on in one project, it does not start in the other");
  assert.equal((await b.row()).state, "disabled", "the other project's 停用 stays");
  await assert.rejects(a.enable({ ...target, expected_installation: selected }), { code: "plugin.state_invalid" });
  assert.equal(firstStart.mock.callCount(), 1, "a second click cannot restart a running installation");
});

test("S-84 SCS-08 project enable rechecks after the project line and supervisor gate", sandboxTimeout, async t => {
  const observe = observePackageLifecycle(t), h = await installedPackageHost();
  t.after(() => h.close());
  await h.install(codeBundle());
  const { runtime, supervisor } = observe();
  await h.control("disable", target);
  const selected = projectInstallation((await h.plugins())[0]!);
  const before = runtime.get(selected.install_id);
  const records = homeInstallRecords(t, h.home);
  const blocker = hold(), enqueued = deferred();
  const action: ActionDefinition = { capability_id: "fixture.hold_enable_line", operation: "command",
    action: { title: "Hold project line", description: "Hold the real project line", scope: "project", kind: "operation", effect: "local_write", audiences: ["user"], permissions: [], subject_kinds: [], input_schema: empty, output_schema: { type: "null" } } };
  t.after(h.host.actionRegistry(h.reference).registerProvider({
    provider: { provider_id: "d03b3d43-410d-4000-8da5-b34a3dc41c87", title: "Hold project line", kind: "system" },
    definitions: [action],
    handlers: [{ ...action, async handle() { blocker.entered.resolve(); await blocker.release.promise; return null; } }],
  }));
  const owner = Reflect.get(h.host, "host"), line = Reflect.get(owner, "line") as {
    enqueue(reference: LocalHostProjectReference, capability: ActionReference, invoke: () => Promise<unknown>, step?: boolean): Promise<unknown>;
  };
  const enqueue = line.enqueue;
  t.mock.method(line, "enqueue", function(this: typeof line, ...args: Parameters<typeof enqueue>) {
    const pending = enqueue.apply(this, args);
    if (args[1].capability_id === pluginControlActions.enable.capability_id) enqueued.resolve();
    return pending;
  });
  const start = t.mock.method(runtime, "start");
  const holding = h.client.invoke(h.person, action, {});
  try {
    await blocker.entered.promise;
    const pending = h.client.invoke(h.person, pluginControlActions.enable, { ...target, expected_installation: selected });
    await enteredBefore(pending, enqueued.promise);
    const replacement = { ...before, installation_generation: "replacement-while-queued" };
    records.save(replacement); blocker.release.resolve();
    await assert.rejects(pending, { code: "actions.provider_replaced" });
    assert.equal(start.mock.callCount(), 0);
    assert.deepEqual(runtime.get(selected.install_id), replacement);
  } finally { blocker.release.resolve(); await holding; records.save(before); }

  await h.control("enable", target);
  const gate = hold(), enableEntered = deferred(), stop = runtime.stop;
  t.mock.method(runtime, "stop", async function(this: typeof runtime, ...args: Parameters<typeof stop>) {
    const stopped = await stop.apply(this, args);
    gate.entered.resolve(); await gate.release.promise;
    return stopped;
  });
  const enable = supervisor.enable;
  t.mock.method(supervisor, "enable", function(this: typeof supervisor, ...args: Parameters<typeof enable>) {
    const pending = enable.apply(this, args); enableEntered.resolve(); return pending;
  });
  let allowed = true;
  supervisor.revoke(PACKAGE_PLUGIN_ID);
  try {
    await gate.entered.promise;
    const stopped = runtime.get(selected.install_id);
    assert.equal(stopped.state, "disabled", "the real stop has committed and still holds the Supervisor gate");
    const pending = h.client.invoke({ ...h.person, validate_authority: async () => { if (!allowed) throw denied(); } },
      pluginControlActions.enable, { ...target, expected_installation: selected });
    await enteredBefore(pending, enableEntered.promise);
    allowed = false; gate.release.resolve();
    await assert.rejects(pending, { code: "actions.forbidden" });
    assert.equal(start.mock.callCount(), 1, "only the earlier valid enable reached Runtime.start");
    assert.deepEqual(runtime.get(selected.install_id), stopped);
    assert.equal(await supervisor.ensureStarted(PACKAGE_PLUGIN_ID), undefined);
  } finally { gate.release.resolve(); }
});

test("S-84 SCS-08 a project enable cancelled or replaced during real executor startup commits nothing", sandboxTimeout, async t => {
  const observe = observePackageLifecycle(t), h = await installedPackageHost();
  t.after(() => h.close());
  await h.install(methodBundle()); await h.control("disable", target);
  const { runtime, supervisor } = observe();
  const before = runtime.get((await h.plugins())[0]!.install_id), expected_installation = projectInstallation(before);
  const declarations = new DatabaseSync(homeSqlitePath(h.home, "home"), { readOnly: true });
  t.after(() => declarations.close());
  const remembered = () => declarations.prepare("SELECT registration, updated_at FROM agent_declarations WHERE install_id = ? AND owner_id = ?")
    .get(before.install_id, PACKAGE_PLUGIN_ID);
  const originalWords = remembered();
  assert.ok(originalWords, "the original signed method is remembered");
  const agent = homeAgentDefinitions(h.home);
  // Live material: the roles a round may be handed (a code package ships none), then the methods, each with the installation that offers it.
  const offered = () => [
    ...agent.offeredRoles().filter(role => role.owner_id === PACKAGE_PLUGIN_ID).map(({ name, install_id }) => ({ kind: "role", name, install_id })),
    ...agent.methods().filter(method => method.owner_id === PACKAGE_PLUGIN_ID).map(({ name, install_id }) => ({ kind: "method", name, install_id })),
  ];
  const editable = () => agent.registrations().find(registration => registration.owner_id === PACKAGE_PLUGIN_ID);
  const disabled = editable();
  assert.equal(disabled?.source.kind === "plugin" && disabled.source.state, "disabled");
  assert.deepEqual(offered(), []);
  const records = homeInstallRecords(t, h.home);
  const executor = Reflect.get(runtime, "executor") as PluginExecutor, start = executor.start;
  const stop = t.mock.method(executor, "stop");
  let gate = hold(), atRedemption = false;
  t.mock.method(executor, "start", async function(this: PluginExecutor, ...args: Parameters<PluginExecutor["start"]>) {
    const started = await start.apply(this, args);
    if (!atRedemption) { gate.entered.resolve(); await gate.release.promise; }
    return started;
  });
  const prototype: { redeem(...args: unknown[]): Promise<void> } = Object.getPrototypeOf(runtime);
  const redeem = prototype.redeem;
  t.mock.method(prototype, "redeem", async function(this: object, ...args: unknown[]) {
    await redeem.apply(this, args);
    if (this === runtime && atRedemption) { gate.entered.resolve(); await gate.release.promise; }
  });
  for (const change of ["cancel", "digest", "authority"] as const) {
    gate = hold();
    atRedemption = change === "authority";
    let allowed = true;
    const controller = new AbortController(), replacement = { ...before, manifest_digest: "0".repeat(64) };
    const pending = h.client.invoke({ ...h.person, signal: controller.signal, validate_authority: async () => { if (!allowed) throw denied(); } },
      pluginControlActions.enable, { ...target, expected_installation });
    try {
      await enteredBefore(pending, gate.entered.promise);
      assert.equal(supervisor.generation(PACKAGE_PLUGIN_ID), undefined, "the in-flight enable does not admit a lazy start");
      assert.equal(await supervisor.ensureStarted(PACKAGE_PLUGIN_ID), undefined);
      assert.deepEqual(runtime.get(before.install_id), before, "the original row is disabled at the real startup or redemption boundary");
      if (change === "cancel") controller.abort(new ActionError("actions.cancelled", "left the settings page", { text_key: "" }));
      else if (change === "digest") records.save(replacement);
      else allowed = false;
      gate.release.resolve();
      const code = change === "cancel" ? "actions.cancelled" : change === "digest" ? "actions.provider_replaced" : "actions.forbidden";
      await assert.rejects(pending, { code });
      assert.deepEqual(runtime.get(before.install_id), change === "digest" ? replacement : before);
      assert.equal(runtime.contribution(before.install_id), null);
      assert.deepEqual(offered(), [], "the stopped candidate leaves no live material");
      assert.deepEqual(editable(), disabled, "the disabled declaration stays editable");
      assert.deepEqual(remembered(), originalWords, "the rejected start does not write the remembered declaration");
      assert.equal(supervisor.generation(PACKAGE_PLUGIN_ID), undefined);
      assert.equal(await supervisor.ensureStarted(PACKAGE_PLUGIN_ID), undefined);
    } finally { gate.release.resolve(); if (change === "digest") records.save(before); }
  }
  assert.equal(stop.mock.callCount(), 3, "the successful worker starts were released without a new crash or recovery write");
  assert.deepEqual(await h.control("enable", target), { ...target, state: "running" });
  assert.deepEqual(offered().map(({ kind, name, install_id }) => ({ kind, name, install_id })), [
    { kind: "method", name: "校对", install_id: before.install_id },
  ], "the real method is offered by the installation after successful enable");
});

test("S-84 BL-b47-prompt-register-newest-fallback cancelling a second project's enable preserves the confirmed declarations", sandboxTimeout, async t => {
  // Batch 109-3: the package is installed once (one version for every project) and runs in each project that enables it; what was two
  // installations at two versions is one installation, running in A and switched off in B. Cancelling B's enable while A keeps it, switches
  // it off or takes it off must leave the remembered declarations and the offered methods as A's confirmed state says.
  const f = await serveHomeRuntime(t), observe = observePackageLifecycle(t);
  const a = projectPackage(f, await f.project("Running")), b = projectPackage(f, await f.project("Switched off"));
  const bundle = methodBundle(packageAuthor(), { version: "1.0.0" });
  await a.install(bundle);
  const first = observe().runtime;
  await b.install(bundle);
  const { runtime } = observe();
  await b.disable();
  const selected = projectInstallation(await b.row());
  const db = new DatabaseSync(homeSqlitePath(f.home, "home"), { readOnly: true });
  t.after(() => db.close());
  const stored = () => db.prepare("SELECT registration, updated_at FROM agent_declarations WHERE install_id = ? AND owner_id = ?").get(selected.install_id, PACKAGE_PLUGIN_ID);
  const registry = homeAgentDefinitions(f.home);
  // The confirmed declarations of the package, with the state the register holds them in: its method, as a code package ships no roles.
  const declared = () => registry.registrations().filter(row => row.owner_id === PACKAGE_PLUGIN_ID)
    .flatMap(row => (row.methods ?? []).map(method => [method.name, row.source.kind === "plugin" && row.source.state]));
  const executor = Reflect.get(runtime, "executor") as PluginExecutor, start = executor.start;
  let gate = hold();
  t.mock.method(executor, "start", async function(this: PluginExecutor, ...args: Parameters<PluginExecutor["start"]>) {
    const started = await start.apply(this, args);
    gate.entered.resolve(); await gate.release.promise;
    return started;
  });
  const cancelled = async (change: "keep" | "disable" | "uninstall") => {
    gate = hold();
    const controller = new AbortController();
    const pending = b.enable({ ...target, expected_installation: selected }, { signal: controller.signal });
    try {
      await enteredBefore(pending, gate.entered.promise);
      if (change === "disable") await a.disable();
      if (change === "uninstall") await first.uninstall(selected.install_id);
      const beforeCancel = stored(), pendingDeclared = declared();
      controller.abort(new ActionError("actions.cancelled", "left the settings page", { text_key: "" }));
      gate.release.resolve();
      await assert.rejects(pending, { code: "actions.cancelled" });
      assert.deepEqual(stored(), beforeCancel, "cancelling the candidate must not rewrite the remembered row");
      if (change === "uninstall") assert.equal(beforeCancel, undefined, "a candidate cannot keep an uninstalled declaration");
      else assert.ok(beforeCancel);
      assert.deepEqual(pendingDeclared, change === "uninstall" ? [] : [["校对", change === "disable" ? "disabled" : "enabled"]], "a candidate is not offered to another project");
      assert.deepEqual(declared(), pendingDeclared, "only the confirmed declaration is visible after cancellation");
    } finally { gate.release.resolve(); }
  };
  for (const change of ["keep", "disable"] as const) {
    assert.deepEqual(declared(), [["校对", "enabled"]]);
    await cancelled(change);
    if (change === "disable") await a.enable({ ...target, expected_installation: projectInstallation(await a.row()) });
  }
  gate = hold(); gate.release.resolve();
  await b.enable({ ...target, expected_installation: selected });
  assert.deepEqual(declared(), [["校对", "enabled"]]);
  assert.ok(stored());
  await b.disable();
  await cancelled("uninstall");
});

test("S-84 SCS-08 a committed start still closes after caller withdrawal and cannot undo a newer disable", sandboxTimeout, async t => {
  const observe = observePackageLifecycle(t), h = await installedPackageHost();
  try {
    await h.install(codeBundle()); await h.control("disable", target);
    const { runtime, supervisor } = observe();
    const row = (await h.plugins())[0]!, expected_installation = projectInstallation(row);
    const executor = Reflect.get(runtime, "executor") as PluginExecutor;
    const stop = t.mock.method(executor, "stop"), start = runtime.start;
    let gate = hold(), notifications = 0;
    const detach = supervisor.observeActivation(() => { notifications++; });
    t.after(detach);
    t.mock.method(runtime, "start", async function(this: typeof runtime, ...args: Parameters<typeof start>) {
      const receipt = await start.apply(this, args);
      gate.entered.resolve(); await gate.release.promise;
      return receipt;
    });
    for (const change of ["disable", "withdraw"] as const) {
      gate = hold();
      let allowed = true;
      const pending = h.client.invoke({ ...h.person, validate_authority: async () => { if (!allowed) throw denied(); } },
        pluginControlActions.enable, { ...target, expected_installation });
      try {
        await enteredBefore(pending, gate.entered.promise);
        assert.equal(runtime.get(row.install_id).state, "running", "Runtime committed before Supervisor resumes");
        if (change === "disable") supervisor.revoke(PACKAGE_PLUGIN_ID);
        else allowed = false;
        gate.release.resolve();
        if (change === "disable") await assert.rejects(pending, { code: "plugin.revoked", text_key: "workbench.installed.error.enable-failed" });
        else await assert.rejects(pending, { code: "actions.forbidden" });
        // The Runtime registers the package's actions as it starts it: a refused enable takes its committed start back (user decision
        // 2026-11-28), so the installation is off again and the rejected request leaves no action published.
        assert.equal(runtime.get(row.install_id).state, "disabled");
        assert.equal(await h.operation("notes.list"), undefined, "the rejected request publishes no action");
        await assert.rejects(h.client.invoke(h.person, { capability_id: PACKAGE_ACTIONS.list }, {}), { code: "actions.plugin_disabled" });
        assert.equal(notifications, 0);
      } finally { gate.release.resolve(); }
    }
    assert.deepEqual(stop.mock.calls.map(call => call.arguments[1].install_id), [row.install_id, row.install_id],
      "each committed start is released once: the newer disable's own, then the withdrawn enable's");
    await h.close();
    assert.equal(stop.mock.calls.filter(call => call.arguments[1].install_id === row.install_id).length, 2, "and closing the Host finds no start of this installation left to release");
  } finally { await h.close(); }
});

/** The notes package, whose Manifest declares both of its actions (`notes.list`, `notes.add`). */
const projectedNotes = () => codeBundle(packageAuthor());

test("S-84 SCS-08 withdrawn project enable does not publish declared actions or fail a shared catalog read", sandboxTimeout, async t => {
  const probe = { capability_id: "fixture.catalog_probe" };
  const f = await serveHomeRuntime(t);
  const project = await f.project("Exposure after enable"), observe = observePackageLifecycle(t), owned = projectPackage(f, project);
  t.after(f.host.actionRegistry(project.reference).registerProvider({
    provider: { provider_id: "75b4893a-5c29-4c9c-aaac-ed6dc7652b5e", title: "Independent query", kind: "system" },
    definitions: [{ ...probe, operation: "query", action: { title: "Independent query", description: "Hold the shared catalog read", scope: "project",
      kind: "query", effect: "read", audiences: ["user", "plugin", "agent"], permissions: [], subject_kinds: [], input_schema: empty, output_schema: { type: "null" } } }],
    handlers: [{ ...probe, handle: () => null }],
  }));
  const bundle = projectedNotes();
  assert.equal(bundle.payload.manifest.actions?.length, 2);
  await owned.install(bundle); await owned.disable();
  // What the catalog offers of this installation while it is switched off here: a refused enable leaves exactly this (user decision 2026-11-28).
  const offered = async () => (await owned.client.discover({ ...owned.caller, permissions: [...owned.caller.permissions, "storage:private"] }))
    .filter(view => view.provider.plugin_install_id === row.install_id).map(view => [view.capability_id, view.availability.available]);
  const row = await owned.row(), { runtime } = observe(), gate = hold();
  const neverEnabled = await offered();
  // The real wait: the caller's authority check once the Runtime has committed the start (and registered the package's actions with it).
  let allowed = true, waiting: ReturnType<typeof hold> | undefined = gate;
  const pending = owned.enable({ ...target, expected_installation: projectInstallation(row) }, { validate_authority: async () => {
    if (waiting && runtime.get(row.install_id).state === "running") { const held = waiting; waiting = undefined; held.entered.resolve(); await held.release.promise; }
    if (!allowed) throw denied();
  } });
  try {
    await enteredBefore(pending, gate.entered.promise);
    assert.equal(runtime.get(row.install_id).state, "running", "the real wait is after the Runtime commit");
    const unrelated = owned.client.discover(owned.caller);
    allowed = false; gate.release.resolve();
    await assert.rejects(pending, { code: "actions.forbidden" });
    assert.ok((await unrelated).find(view => view.capability_id === probe.capability_id)?.availability.available);
    const views = await offered();
    assert.ok(views.every(([, available]) => !available), "the failed exposure publishes none of their operations");
    assert.deepEqual(views, neverEnabled, "what the enable had published is taken back: the catalog offers what it did before the enable");
    assert.equal(runtime.get(row.install_id).state, "disabled", "and the installation is off here again, as if never enabled");
    assert.equal((await owned.row()).state, "disabled");
    assert.equal((await owned.row()).recovery_error, null, "caller withdrawal is not a plugin recovery failure");
  } finally { waiting = undefined; gate.release.resolve(); }
});
