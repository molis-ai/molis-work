import { projectInstallation } from "./fixtures/signed-package-host.js";
import type { ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { execFileSync } from "node:child_process";
import { openTestHome } from "./fixtures/test-home.js";
import { PluginSupervisor } from "@molis-ai/molis-work-plugin-runtime";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { signedAgentPackage, newPublisher, PACKAGE_PLUGIN_ID } from "./fixtures/sandbox-package.js";
import { person } from "./fixtures/home-sandbox.js";
import { AgentHost, AgentReviewQueue } from "@molis-ai/molis-work-service-agent-host";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { assistantServiceFor, MolisWorkLocalHost, pluginInstallActions, pluginControlActions, SandboxPackageStore, registerHostCode } from "@molis-ai/molis-work-app-local-host";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync, chmodSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginMethodDeclaration, PluginMethodDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { ensureStorageSpace, readStorageSpace, openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import { DEMO_PROJECT_ID, LocalProjectDatabase, createPluginPlatform, homeAgentDefinitions, homeStores, seedDemoBoard } from "@molis-ai/molis-work-app-local-host";
import { pagesManifest, pagesSkills } from "@molis-ai/molis-work-plugin-pages";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { roleOf } from "./fixtures/assistant-roles.js";
import { PROJECT_WORKSPACE_PROVIDER_ID, projectPluginActions, type VersionedProjectPluginMembership } from "@molis-ai/molis-work-contracts/modules/projects";

/**
 * W4-02 (decision #18): the methods a Runtime or installed plugin's Manifest declares take effect as a built-in Plugin's do. The Host
 * registers them, with the bodies the definition ships, when the plugin starts, so other Agents (the Assistant, a Character) list and
 * read them by id and version; they are withdrawn when it is disabled or uninstalled, and an upgrade registers the new version's.
 */

const PLUGIN_ID = "b92afcb7-f449-4fcc-8278-8b2cd8d3f9c7";
const declared = (skill_id: string, version = 1): PluginMethodDeclaration => ({ skill_id, version, name: `方法 ${skill_id}`, summary: `何时用 ${skill_id}`, tools: ["read-capability"],
  description: `用户要 ${skill_id} 时使用。`, applies_to: "assistant" });
const body = (skill_id: string, version = 1, text = `${skill_id} 第 ${version} 版的做法`): PluginMethodDefinition => ({ ...declared(skill_id, version), body: text });

function probe(options: { pluginId?: string; version?: string; methods?: PluginMethodDeclaration[]; bodies?: PluginMethodDefinition[]; execution?: "sandbox"; signature?: string } = {}) {
  const { pluginId = PLUGIN_ID, version = "1.0.0", methods = [declared("triage")], bodies = [body("triage")], execution, signature = "probe-methods" } = options;
  const manifest: PluginManifest = { plugin_uuid: pluginId, version, name: "方法探针", kind: "app",
    publisher: { publisher_id: "molis", signature }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [], capabilities: { provides: [], consumes: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, methods,
    upgrade_compatibility: { compatible_from_versions: ["1.0.0"], migratable_from_versions: [] } };
  let started = 0;
  const definition: PluginDefinition = { manifest, methods: bodies, ...(execution ? { execution } : {}),
    async start() { started += 1; return { kind: "app", views: [] }; } };
  return { definition, started: () => started };
}

function platformIn(home: string) {
  const file = join(mkdtempSync(join(home, "board-")), "board.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file);
  const platform = createPluginPlatform({ actions: pluginActions(store, DEMO_PROJECT_ID), project_id: DEMO_PROJECT_ID, actor_id: "tester", db: store.db, journal: store,
    artifacts: new ArtifactsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }),
    processItems: new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }),
    ui: new UiHost(), privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }),
    home: { directory: home, completeText: () => undefined, stores: homeStores() } });
  const installId = (pluginId = PLUGIN_ID) => platform.runtime.list().find(record => record.plugin_id === pluginId)!.install_id;
  return { store, platform, installId };
}

function withHome(run: (home: string) => Promise<void>) {
  return async () => {
    const home = mkdtempSync(join(tmpdir(), "plugin-methods-runtime-"));
    try { await run(home); } finally { rmSync(home, { recursive: true, force: true }); }
  };
}

/** The body one installation registered for a method, as the shared Skill catalog reads it; undefined when it registered none. */
const registeredBody = (home: string, ownerId: string, installId: string, skillId: string, version?: number) => homeAgentDefinitions(home).installation(ownerId, installId)?.methods
  ?.find(method => method.skill_id === skillId && (version === undefined || method.version === version))?.body;
const listed = (home: string, ownerId = PLUGIN_ID) => homeAgentDefinitions(home).methods().filter(method => method.owner_id === ownerId)
  .map(method => `${method.skill_id}@${method.version}`);

test("W4-02-01 a Runtime plugin's methods are registered when it starts, exactly as declared, and the last of its projects to stop withdraws them", { timeout: 60_000 },
  withHome(async home => {
    assert.deepEqual(listed(home), [], "nothing of the plugin's before it runs");
    const first = platformIn(home), second = platformIn(home);
    // Two declared, one shipped with a body: the one without is not registered, and the developer diagnostics say so.
    const plugin = probe({ methods: [declared("triage"), declared("handoff")], bodies: [body("triage"), body("unlisted")] });
    try {
      assert.deepEqual((await first.platform.start([{ definition: plugin.definition }])).running, [PLUGIN_ID]);
      assert.deepEqual(listed(home), ["triage@1"], "a body nobody declared is not registered either");
      const registry = homeAgentDefinitions(home);
      assert.equal(registeredBody(home, PLUGIN_ID, first.installId(), "triage", 1), "triage 第 1 版的做法");
      assert.equal(registeredBody(home, PLUGIN_ID, first.installId(), "handoff"), undefined);
      const owner = registry.diagnostics().owners.find(row => row.owner_id === PLUGIN_ID);
      assert.equal(owner?.methods, 1);
      assert.ok(owner?.issues.some(issue => issue.text === "方法 handoff 声明了但包里没有正文，未登记"));
      const [view] = registry.methods().filter(method => method.owner_id === PLUGIN_ID);
      assert.deepEqual(view?.source, { kind: "plugin", plugin_id: PLUGIN_ID, plugin_version: "1.0.0", title: "方法探针", state: "enabled" });
      // The same installation in a second project: still one registration; one project stopping leaves it with the other.
      assert.deepEqual((await second.platform.start([{ definition: probe().definition }])).running, [PLUGIN_ID]);
      await first.platform.runtime.stop(first.installId());
      assert.deepEqual(listed(home), ["triage@1"]);
      await second.platform.runtime.stop(second.installId());
      assert.deepEqual(listed(home), [], "the last instance out withdraws them");
    } finally { first.store.close(); second.store.close(); }
  }));

test("W4-02-02 disabling withdraws a plugin's methods and enabling brings them back; uninstalling withdraws them; an upgrade registers the new version's", { timeout: 60_000 },
  withHome(async home => {
    const project = platformIn(home);
    try {
      await project.platform.start([{ definition: probe().definition }]);
      assert.deepEqual(listed(home), ["triage@1"]);
      await project.platform.runtime.stop(project.installId());
      assert.deepEqual(listed(home), [], "disabled: other Agents no longer see them");
      await project.platform.runtime.start(project.installId());
      assert.deepEqual(listed(home), ["triage@1"], "enabled again");
      const upgraded = await project.platform.upgrade(PLUGIN_ID, probe({ version: "1.1.0", methods: [declared("triage", 2), declared("handoff")],
        bodies: [body("triage", 2, "第 2 版的做法"), body("handoff")] }).definition);
      assert.equal(upgraded.status, "running", upgraded.message ?? "");
      assert.deepEqual(listed(home).sort(), ["handoff@1", "triage@2"], "the new version's methods, not the old one's");
      assert.equal(registeredBody(home, PLUGIN_ID, project.installId(), "triage", 2), "第 2 版的做法");
      assert.equal(registeredBody(home, PLUGIN_ID, project.installId(), "triage", 1), undefined);
      await project.platform.runtime.uninstall(project.installId());
      assert.deepEqual(listed(home), [], "uninstalled: withdrawn");
    } finally { project.store.close(); }
  }));

test("W4-02-03 an upgrade that starts while another project still runs the earlier version replaces the registration; the last instance out withdraws it", { timeout: 60_000 },
  withHome(async home => {
    const first = platformIn(home), second = platformIn(home);
    try {
      await first.platform.start([{ definition: probe().definition }]);
      await second.platform.start([{ definition: probe().definition }]);
      await first.platform.upgrade(PLUGIN_ID, probe({ version: "1.1.0", methods: [declared("triage", 2)], bodies: [body("triage", 2)] }).definition);
      assert.deepEqual(listed(home), ["triage@2"], "the installation's newest version is the one registered");
      await second.platform.runtime.stop(second.installId());
      assert.deepEqual(listed(home), ["triage@2"], "the upgraded project still runs it");
      await first.platform.runtime.stop(first.installId());
      assert.deepEqual(listed(home), []);
    } finally { first.store.close(); second.store.close(); }
  }));

test("W4-02-04 RAC-192 RAC-194 a built-in plugin's methods come with its running definition and only then; a definition for an owner the platform registers itself is refused; a sandboxed definition that carries methods does not start", { timeout: 60_000 },
  withHome(async home => {
    // Pages is built in, and nothing of it is offered until it runs (PG-051): no catalog registers it at start.
    assert.deepEqual(listed(home, "94020ba8-1177-4976-a21a-f2ee58b702e2"), [], "not running: no method for other Agents");
    const pages = platformIn(home), own = probe({ pluginId: "94020ba8-1177-4976-a21a-f2ee58b702e2", methods: [...pagesManifest.methods ?? []], bodies: [...pagesSkills] });
    try {
      assert.deepEqual((await pages.platform.start([{ definition: registerHostCode(own.definition) }])).running, ["94020ba8-1177-4976-a21a-f2ee58b702e2"]);
      assert.equal(own.started(), 1);
      const meetingNotes = pagesManifest.methods?.find(method => method.skill_id === "meeting-notes");
      assert.ok(meetingNotes);
      assert.match(registeredBody(home, "94020ba8-1177-4976-a21a-f2ee58b702e2", pages.installId("94020ba8-1177-4976-a21a-f2ee58b702e2"), "meeting-notes", meetingNotes.version) ?? "", /待定问题/, "the current body its definition ships");
    } finally { pages.store.close(); }
    // The studio's identity is the platform's own (PG-051 Q2): a definition naming that owner does not start. (Its Agents and instructions
    // went with the old studio in 113-5 K1, so there is no registration of its to compare.)
    const project = platformIn(home), shadow = probe({ pluginId: "0ccdd6ec-f0b0-4a1b-b7b6-f0755d8a81ca" });
    try {
      const refused = await project.platform.start([{ definition: shadow.definition }]);
      assert.deepEqual(refused.running, []);
      assert.deepEqual(refused.failed.map(entry => entry.plugin_id), ["0ccdd6ec-f0b0-4a1b-b7b6-f0755d8a81ca"]);
      assert.equal(shadow.started(), 0, "the plugin never started");
    } finally { project.store.close(); }
    // A method's body goes into another Agent's round: only a plugin the Host runs itself registers one, and a sandboxed package that carries methods
    // does not start until an install can show the person what it adds (S-60, PG-017 BL-493).
    const sandboxed = platformIn(home), generated = probe({ pluginId: "bd6899d5-6347-48e4-9e31-470ff3492e16", execution: "sandbox" });
    try {
      assert.deepEqual((await sandboxed.platform.start([{ definition: generated.definition, grants: [] }])).running, []);
      assert.equal(generated.started(), 0, "the plugin never started");
      assert.equal(sandboxed.platform.runtime.get(sandboxed.platform.runtime.list()[0]!.install_id).last_error_code, "sandbox.service_not_given");
      assert.deepEqual(listed(home, "bd6899d5-6347-48e4-9e31-470ff3492e16"), [], "its methods are not registered");
    } finally { sandboxed.store.close(); }
  }));

test("RAC-191 PG-051 V-05 a running definition's Agent block registers its roles and prompts; the person's edit is what a run gets, and outlives a stop", { timeout: 60_000 },
  withHome(async home => {
    const AGENT_ID = "05e18120-be75-4bdc-b6cb-f4b939f26c24";
    const text = { prompt_id: "probe-role", version: 1, body: "按清单逐项核对" };
    const plugin = probe({ pluginId: AGENT_ID, methods: [], bodies: [] });
    const definition: PluginDefinition = { ...plugin.definition, agent_prompts: [text],
      manifest: { ...plugin.definition.manifest, agent: { roles: [{ role_id: "checker", version: 1, name: "核对员", workspace: "none", prompts: ["probe-role"] }], prompts: [{ prompt_id: "probe-role", version: 1 }] } } };
    const first = platformIn(home);
    try {
      const started = await first.platform.start([{ definition }]);
      assert.deepEqual(started.running, [AGENT_ID], JSON.stringify(started.failed));
      const registry = homeAgentDefinitions(home);
      assert.deepEqual(registry.roles().filter(role => role.owner_id === AGENT_ID).map(role => [role.role_id, role.name, role.prompt_keys]), [["checker", "核对员", [`${AGENT_ID}/probe-role`]]]);
      const [prompt] = registry.prompts().filter(view => view.owner_id === AGENT_ID);
      assert.equal(prompt?.kind, "agent");
      registry.save(prompt!.key, "按清单逐项核对，先列出缺的", null, "tester");
      assert.equal(registry.effective(AGENT_ID, text).body, "按清单逐项核对，先列出缺的", "a run gets the person's version");
      await first.platform.runtime.stop(first.installId(AGENT_ID));
      // Stopped, it stays in the person's settings as not running (PG-051 Q1 b), with the edit kept.
      assert.deepEqual(registry.roles().filter(role => role.owner_id === AGENT_ID).map(role => role.source.kind === "plugin" && role.source.state), ["disabled"]);
    } finally { first.store.close(); }
    const again = platformIn(home);
    try {
      assert.deepEqual((await again.platform.start([{ definition }])).running, [AGENT_ID]);
      assert.equal(homeAgentDefinitions(home).effective(AGENT_ID, text).body, "按清单逐项核对，先列出缺的", "the edit is back with the registration");
    } finally { again.store.close(); }
  }));

/** An Agent probe for PG-051 Q1 b: one role with its prompt, and one method. */
function agentProbe(options: { version?: string; prompt?: string; signature?: string } = {}) {
  const { version = "1.0.0", prompt = "probe-role", signature } = options;
  const plugin = probe({ pluginId: AGENT_PROBE, version, ...(signature ? { signature } : {}) });
  const definition: PluginDefinition = { ...plugin.definition, agent_prompts: [{ prompt_id: prompt, version: 1, body: `${prompt} 的默认做法` }],
    manifest: { ...plugin.definition.manifest, agent: { roles: [{ role_id: "checker", version: 1, name: "核对员", workspace: "none", prompts: [prompt] }], prompts: [{ prompt_id: prompt, version: 1 }] } } };
  return definition;
}
const AGENT_PROBE = "05e18120-be75-4bdc-b6cb-f4b939f26c24";
const promptsOf = (home: string) => homeAgentDefinitions(home).prompts().filter(view => view.owner_id === AGENT_PROBE)
  .map(view => `${view.prompt_id}:${view.source.kind === "plugin" ? view.source.state : "system"}`);

test("RAC-193 PG-051 two installations side by side: one stopping leaves the other's; the last out keeps them as not running, the person's edit with them", { timeout: 60_000 },
  withHome(async home => {
    const first = platformIn(home), second = platformIn(home);
    try {
      assert.deepEqual((await first.platform.start([{ definition: agentProbe() }])).running, [AGENT_PROBE]);
      assert.deepEqual((await second.platform.start([{ definition: agentProbe({ signature: "probe-second" }) }])).running, [AGENT_PROBE]);
      const ids = (platform: ReturnType<typeof platformIn>) => platform.platform.runtime.list().filter(record => record.plugin_id === AGENT_PROBE).map(record => record.install_id);
      assert.equal(new Set([...ids(first), ...ids(second)]).size, 2, "two installations, one per signature");
      const registry = homeAgentDefinitions(home);
      // RAC-198: two installations are what the “多个安装” notice is for.
      const notes = () => registry.registrations().find(row => row.owner_id === AGENT_PROBE)?.notes ?? [];
      assert.ok(notes().some(note => note.includes("此插件有多个安装")), JSON.stringify(notes()));
      const [view] = registry.prompts().filter(item => item.owner_id === AGENT_PROBE);
      registry.save(view!.key, "先列出缺的", null, "tester");
      await first.platform.runtime.stop(ids(first)[0]!);
      assert.deepEqual(listed(home, AGENT_PROBE), ["triage@1"], "the other installation still runs: its method stays");
      assert.deepEqual(promptsOf(home), ["probe-role:enabled"]);
      await second.platform.runtime.stop(ids(second)[0]!);
      assert.deepEqual(listed(home, AGENT_PROBE), [], "the last out: no method for other Agents");
      assert.deepEqual(promptsOf(home), ["probe-role:disabled"], "still in the person's settings, as not running");
      assert.equal(registry.effective(AGENT_PROBE, { prompt_id: "probe-role", version: 1, body: "probe-role 的默认做法" }).body, "先列出缺的");
      assert.deepEqual((await second.platform.runtime.start(ids(second)[0]!)).install.state, "running");
      assert.deepEqual(promptsOf(home), ["probe-role:enabled"], "registered again, with the edit in force");
      assert.equal(registry.effective(AGENT_PROBE, { prompt_id: "probe-role", version: 1, body: "probe-role 的默认做法" }).body, "先列出缺的");
    } finally { first.store.close(); second.store.close(); }
  }));

/** A recovery fixture is a second image of this logical Home, including the owner of both databases. */
function copyRestartRegisters(home: string, target: string): void {
  const space = readStorageSpace(home);
  assert.ok(space, "the original Home must already have a storage identity");
  ensureStorageSpace(target, space);
  for (const store of ["agent-definitions", "agent-declarations"]) cpSync(join(home, store), join(target, store), { recursive: true });
}

/** The Host starting again on a copy of the Home: what the register shows for the Agent probe then. */
function promptsAfterRestart(home: string) {
  const restarted = mkdtempSync(join(tmpdir(), "plugin-methods-restart-"));
  try {
    copyRestartRegisters(home, restarted);
    return { prompts: promptsOf(restarted), roles: homeAgentDefinitions(restarted).roles().filter(role => role.owner_id === AGENT_PROBE).map(role => role.role_id) };
  } finally { rmSync(restarted, { recursive: true, force: true }); }
}

test("RAC-196-U1 an uninstall whose declaration cleanup hits a database lock finishes that cleanup on retry", { timeout: 60_000 },
  withHome(async home => {
    const project = platformIn(home), definition = agentProbe();
    try {
      assert.deepEqual((await project.platform.start([{ definition }])).running, [AGENT_PROBE]);
      const id = project.installId(AGENT_PROBE), runtime = project.platform.runtime;
      await runtime.stop(id);
      assert.deepEqual(promptsOf(home), ["probe-role:disabled"]);
      const blocker = openHomeSqliteDatabase(home, "agent-declarations");
      try {
        blocker.exec("BEGIN IMMEDIATE");
        await assert.rejects(runtime.uninstall(id, { retain_private_data: true }), /database is locked/);
      } finally { blocker.close(); }
      const uninstalled = runtime.get(id);
      assert.equal(uninstalled.state, "uninstalled", "the installation fact was saved before the failed cleanup");
      assert.equal(uninstalled.retain_private_data, true);
      assert.equal(runtime.contribution(id), null);
      assert.deepEqual(listed(home, AGENT_PROBE), [], "failed cleanup never restores an Agent method");
      assert.deepEqual(promptsOf(home), ["probe-role:disabled"], "the failed delete left the remembered declaration");
      assert.deepEqual(promptsAfterRestart(home).prompts, ["probe-role:disabled"], "it is still persisted, not just cached");

      const retried = await runtime.uninstall(id, { retain_private_data: false });
      assert.equal(retried.replayed, true);
      assert.deepEqual(retried.install, uninstalled, "retry preserves the original data choice, generation and timestamps");
      assert.deepEqual(runtime.get(id), uninstalled);
      assert.deepEqual(promptsOf(home), [], "retry really removed the in-memory declaration");
      assert.deepEqual(promptsAfterRestart(home), { prompts: [], roles: [] }, "retry really removed the persisted declaration");
      assert.deepEqual((await runtime.uninstall(id)).install, uninstalled, "completed cleanup is safe to repeat");
      assert.doesNotThrow(() => runtime.register({ ...definition }), "successful retry releases the old implementation too");
    } finally { project.store.close(); }
  }));

test("RAC-196-U1 BL-b47-prompt-register-newest-fallback retrying a locked fallback persists the running project", { timeout: 60_000 },
  withHome(async home => {
    const a = platformIn(home), b = platformIn(home);
    try {
      await a.platform.start([{ definition: agentProbe() }]);
      await b.platform.start([{ definition: agentProbe({ version: "2.0.0", prompt: "v2-only" }) }]);
      const id = b.installId(AGENT_PROBE), runtime = b.platform.runtime;
      assert.deepEqual(promptsOf(home), ["v2-only:enabled"]);
      const blocker = openHomeSqliteDatabase(home, "agent-declarations");
      try {
        blocker.exec("BEGIN IMMEDIATE");
        await assert.rejects(runtime.uninstall(id), { code: "plugin.executor_failed" });
      } finally { blocker.close(); }
      assert.equal(runtime.get(id).state, "crashed");
      assert.deepEqual(promptsOf(home), ["probe-role:enabled"], "the failed persistence cannot keep the removed version running");
      assert.equal((await runtime.uninstall(id)).install.state, "uninstalled");
      assert.deepEqual(promptsAfterRestart(home).prompts, ["probe-role:disabled"], "a fresh register reads v1 after the retry");
      assert.deepEqual(promptsOf(home), ["probe-role:enabled"], "A still runs");
      await a.platform.runtime.stop(id);
      await a.platform.runtime.uninstall(id);
    } finally { a.store.close(); b.store.close(); }
  }));

test("RAC-196 PG-051 Q1 b the last instance out leaves its version visible after other projects stop", { timeout: 60_000 },
  withHome(async home => {
    // One installation, two projects: A still runs 1.0.0 when B starts the upgraded 1.1.0; B stops first, A last.
    const a = platformIn(home), b = platformIn(home);
    try {
      assert.deepEqual((await a.platform.start([{ definition: agentProbe() }])).running, [AGENT_PROBE]);
      assert.deepEqual((await b.platform.start([{ definition: agentProbe({ version: "1.1.0", prompt: "probe-role-2" }) }])).running, [AGENT_PROBE]);
      assert.equal(a.installId(AGENT_PROBE), b.installId(AGENT_PROBE), "one installation in both projects");
      assert.deepEqual(promptsOf(home), ["probe-role-2:enabled"], "the register shows the newest version");
      await b.platform.runtime.stop(b.installId(AGENT_PROBE));
      assert.deepEqual(promptsOf(home), ["probe-role:enabled"], "A still runs 1.0.0, so its declaration replaces B's");
      await a.platform.runtime.stop(a.installId(AGENT_PROBE));
      assert.deepEqual(promptsOf(home), ["probe-role:disabled"], "A stops last, so its 1.0.0 is remembered as not running");
      // An earlier version starting while a newer one runs does not take its place either.
      await b.platform.runtime.start(b.installId(AGENT_PROBE));
      await a.platform.runtime.start(a.installId(AGENT_PROBE));
      assert.deepEqual(promptsOf(home), ["probe-role-2:enabled"]);
      await a.platform.runtime.stop(a.installId(AGENT_PROBE));
      await b.platform.runtime.stop(b.installId(AGENT_PROBE));
    } finally { a.store.close(); b.store.close(); }
    assert.deepEqual(promptsAfterRestart(home).prompts, ["probe-role-2:disabled"], "and so when the Host starts again");
  }));

test("RAC-196 PG-051 Q1 b a new version that declares nothing for Agents replaces the remembered declaration with nothing", { timeout: 60_000 },
  withHome(async home => {
    const project = platformIn(home);
    try {
      await project.platform.start([{ definition: agentProbe() }]);
      await project.platform.runtime.stop(project.installId(AGENT_PROBE));
      assert.deepEqual(promptsOf(home), ["probe-role:disabled"]);
      await project.platform.runtime.start(project.installId(AGENT_PROBE));
      const bare = probe({ pluginId: AGENT_PROBE, version: "1.1.0", methods: [], bodies: [] }).definition;
      const result = await project.platform.upgrade(AGENT_PROBE, bare);
      assert.equal(result.status, "running", result.message ?? "");
      assert.deepEqual(promptsOf(home), [], "1.1.0 declares no prompt, role or method: none of 1.0.0's is shown");
      await project.platform.runtime.stop(project.installId(AGENT_PROBE));
      assert.deepEqual(promptsOf(home), []);
      assert.deepEqual(homeAgentDefinitions(home).roles().filter(role => role.owner_id === AGENT_PROBE), []);
    } finally { project.store.close(); }
    assert.deepEqual(promptsAfterRestart(home), { prompts: [], roles: [] }, "nor when the Host starts again");
  }));

test("RAC-196 PG-051 Q1 b a stopped installation's declaration comes back as not running when the Host starts again, offers no method, is replaced whole by a new version and goes with the uninstall", { timeout: 60_000 },
  withHome(async home => {
    const project = platformIn(home);
    try {
      await project.platform.start([{ definition: agentProbe() }]);
      await project.platform.runtime.stop(project.installId(AGENT_PROBE));
    } finally { project.store.close(); }
    // The Host starting again: a fresh process opens the Home's register from disk (a copy of the Home stands in for it here).
    const restarted = mkdtempSync(join(tmpdir(), "plugin-methods-restart-"));
    try {
      copyRestartRegisters(home, restarted);
      assert.deepEqual(promptsOf(restarted), ["probe-role:disabled"], "shown as not running before it starts");
      assert.deepEqual(homeAgentDefinitions(restarted).roles().filter(role => role.owner_id === AGENT_PROBE).map(role => role.role_id), ["checker"]);
      assert.deepEqual(listed(restarted, AGENT_PROBE), [], "its method is not offered to other Agents");
    } finally { rmSync(restarted, { recursive: true, force: true }); }
    // A new version replaces the remembered record whole: the earlier prompt is not kept beside the new one.
    const upgraded = platformIn(home);
    try {
      await upgraded.platform.start([{ definition: agentProbe() }]);
      const result = await upgraded.platform.upgrade(AGENT_PROBE, agentProbe({ version: "1.1.0", prompt: "probe-role-2" }));
      assert.equal(result.status, "running", result.message ?? "");
      await upgraded.platform.runtime.stop(upgraded.installId(AGENT_PROBE));
      assert.deepEqual(promptsOf(home), ["probe-role-2:disabled"]);
      await upgraded.platform.runtime.uninstall(upgraded.installId(AGENT_PROBE));
      assert.deepEqual(promptsOf(home), [], "uninstalled: gone from the register");
    } finally { upgraded.store.close(); }
    const afterUninstall = mkdtempSync(join(tmpdir(), "plugin-methods-restart-"));
    try {
      copyRestartRegisters(home, afterUninstall);
      assert.deepEqual(promptsOf(afterUninstall), [], "and from the Home");
    } finally { rmSync(afterUninstall, { recursive: true, force: true }); }
  }));

// Batch 109-3: a signed package is installed in partitions only, so the Home-scope package and the Home settings door this test also drove
// are gone with the mechanism; its personal edit, cold recovery and tampered-package checks run on the partition package.
test("RAC-2636/2641/2643 signed mixed registrations survive two projects, cold recovery and failed upgrades", { skip: process.platform !== "darwin", timeout: 120_000 }, async t => {
  const h = await openTestHome(t), a = await h.createProject("正文 A"), b = await h.createProject("正文 B"), publisher = newPublisher();
  let host = h.host;
  const initial = signedAgentPackage(publisher, { version: "1.1.0" });
  const install = async (project: typeof a, bundle: typeof initial) => {
    const client = host.actionClient(project.reference), caller = person(project.project_id);
    const preview = await client.invoke(caller, pluginInstallActions.preview, { bundle }) as { preview_id: string };
    return client.invoke(caller, pluginInstallActions.confirm, { preview_id: preview.preview_id, consent: true });
  };
  const control = async (project: typeof a, action: "disable" | "enable") => {
    const client = host.actionClient(project.reference), caller = person(project.project_id), base = { plugin_id: PACKAGE_PLUGIN_ID };
    if (action === "disable") return client.invoke(caller, pluginControlActions.disable, base);
    const { plugins } = await client.invoke(caller, pluginInstallActions.installed, {}) as { plugins: ProjectPluginInstalledView[] };
    const row = plugins.find(item => item.plugin_id === PACKAGE_PLUGIN_ID);
    assert.ok(row);
    return client.invoke(caller, pluginControlActions.enable, { ...base, expected_installation: projectInstallation(row) });
  };
  const consumer = () => assistantServiceFor({ localHost: host, homeDirectory: h.home, agentHost: new AgentHost({ reviews: new AgentReviewQueue() }), agentReady: async () => {}, projectTitle: async () => "正文", pages: async () => [] });
  const complete = (pluginId: string) => {
    const registry = homeAgentDefinitions(h.home);
    assert.equal(registry.roles().filter(item => item.owner_id === pluginId).length, 1);
    assert.equal(registry.prompts().filter(item => item.owner_id === pluginId).length, 2, "instructions and role prompt coexist after all lifecycle callbacks");
    // A signed role is listed once, as role material; the method is registered once and offered by the shared Skill catalog (09 §2.2).
    assert.equal(registry.signedRoles().filter(item => item.owner_id === pluginId).length, 1, "role material is offered");
    assert.equal(registry.methods().filter(item => item.owner_id === pluginId).length, 1, "the method is registered");
  };
  try {
    await install(a, initial); await install(b, initial); complete(PACKAGE_PLUGIN_ID);
    const reg = homeAgentDefinitions(h.home), role = reg.signedRoles().find(item => item.owner_id === PACKAGE_PLUGIN_ID)!;
    const prompt = reg.prompts().find(item => item.default_ref?.entry_id === role.default_ref?.entry_id)!;
    reg.save(prompt.key, "我的角色修订", null, LOCAL_PERSON_ACTOR_ID);
    await control(a, "disable");
    assert.equal((await consumer().service.reads.methods(null, { project_ref: a.reference })).some(roleOf(PACKAGE_PLUGIN_ID)), false);
    // SKP-02 (expected change, not a looser check): role material is offered where its installation runs, not where its plugin has an available action.
    const bOffered = (await consumer().service.reads.methods(null, { project_ref: b.reference })).filter(roleOf(PACKAGE_PLUGIN_ID));
    assert.equal(bOffered.length, 1, JSON.stringify({ registered: reg.methods().filter(item => item.owner_id === PACKAGE_PLUGIN_ID), providers: (await host.inspectActions(person(b.project_id), b.reference)).filter(item => item.provider.plugin_id === PACKAGE_PLUGIN_ID).map(item => ({ provider: item.provider, availability: item.availability })) }));
    complete(PACKAGE_PLUGIN_ID);
    await control(b, "disable");
    assert.equal(reg.methods().some(item => item.owner_id === PACKAGE_PLUGIN_ID), false);
    assert.equal(reg.signedRoles().some(item => item.owner_id === PACKAGE_PLUGIN_ID), false);
    assert.ok(reg.prompts().filter(item => item.owner_id === PACKAGE_PLUGIN_ID).every(item => item.source.kind === "plugin" && item.source.state === "disabled"));
    await control(a, "enable"); complete(PACKAGE_PLUGIN_ID);
    await install(a, signedAgentPackage(publisher, { version: "1.2.0", compatibleFrom: ["1.1.0"], bodies: { "agent/role.md": "新的默认角色" } }));
    complete(PACKAGE_PLUGIN_ID); assert.equal(reg.prompt(prompt.key).default_updated, true);
    await assert.rejects(install(a, signedAgentPackage(publisher, { version: "1.3.0", compatibleFrom: ["1.2.0"], broken: true, bodies: { "agent/role.md": "失败的新正文" } })));
    complete(PACKAGE_PLUGIN_ID);
    const restored = reg.signedRoles().find(item => item.owner_id === PACKAGE_PLUGIN_ID)!;
    assert.equal(restored.default_ref.source.plugin_version, "1.2.0"); assert.equal(reg.signedMaterial(restored.install_id, restored.default_ref).body, "我的角色修订");
    await h.close(); await host.close();
    // A Host reopened over this Home reads its project catalog, as the served Home does; without it no partition's membership is known
    // and no plugin starts there (#2501, UPP-21).
    const catalogHost = () => {
      const made = new MolisWorkLocalHost({ homeDirectory: h.home, completeText: null });
      made.configurePersonalPlanning(h.home, made.ensureWebCatalog(h.home, openMolisWorkProjectCatalog).withCatalog);
      return made;
    };
    const cold = execFileSync(process.execPath, ["--input-type=module", "-e", `
      import { MolisWorkLocalHost, homeAgentDefinitions } from "@molis-ai/molis-work-app-local-host";
      import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
      const [home, reference, promptKey] = process.argv.slice(1);
      const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
      host.configurePersonalPlanning(home, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
      try {
        const ref = JSON.parse(reference);
        await host.inspectActions({ actor_id: "web-user", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: ref.project_id, permissions: [] }, ref);
        const registry = homeAgentDefinitions(home);
        console.log(JSON.stringify({ recovered: true, project: registry.prompt(promptKey), methods: registry.methods() }));
      } finally { await host.close(); }
    `, h.home, JSON.stringify(a.reference), prompt.key], { encoding: "utf8", timeout: 30_000, maxBuffer: 4 * 1024 * 1024 });
    const persisted = JSON.parse(cold.split("\n").find(line => line.startsWith('{"recovered":'))!);
    assert.equal(persisted.project.body, "我的角色修订"); assert.equal(persisted.project.default_ref.source.plugin_version, "1.2.0");
    assert.equal(persisted.methods.filter((item: { owner_id: string }) => item.owner_id === PACKAGE_PLUGIN_ID).length, 1);
    host = catalogHost();
    await host.inspectActions(person(a.project_id), a.reference); complete(PACKAGE_PLUGIN_ID);
    const recovered = homeAgentDefinitions(h.home);
    assert.equal(recovered.prompt(prompt.key).body, "我的角色修订"); assert.equal(recovered.prompt(prompt.key).default_ref!.source.plugin_version, "1.2.0");
    const offered = () => consumer().service.reads.methods(null, { project_ref: a.reference });
    assert.ok((await offered()).some(roleOf(PACKAGE_PLUGIN_ID)), "its role is offered before the kept package is changed");
    const directory = new SandboxPackageStore(h.home).load(PACKAGE_PLUGIN_ID, publisher.identity, "1.2.0").directory;
    await host.close();
    const stored = join(directory, "bundle.json"); chmodSync(stored, 0o600);
    const changed = JSON.parse(readFileSync(stored, "utf8")); changed.payload.files.find((item: { path: string }) => item.path === "agent/role.md").content_base64 = Buffer.from("被篡改的正文").toString("base64"); writeFileSync(stored, JSON.stringify(changed)); chmodSync(stored, 0o400);
    host = catalogHost(); await host.inspectActions(person(a.project_id), a.reference);
    assert.equal((await offered()).some(roleOf(PACKAGE_PLUGIN_ID)), false, "a tampered kept package offers no role");
  } finally { await host.close(); }
});

test("P1-10 a signed package taken out of a project stops offering its role there at once, and the project it stays in keeps offering it", { skip: process.platform !== "darwin", timeout: 600_000 }, async t => {
  // DIAGNOSTIC ONLY (not for merge): observe every supervisor and each enable/revoke of the package, without changing what they do.
  const started = Date.now(), supervisors: PluginSupervisor[] = [], calls: unknown[] = [];
  const stackLimit = Error.stackTraceLimit; Error.stackTraceLimit = 60; t.after(() => { Error.stackTraceLimit = stackLimit; });
  const startSupervisor = PluginSupervisor.prototype.start, enableOf = PluginSupervisor.prototype.enable, revokeOf = PluginSupervisor.prototype.revoke;
  t.mock.method(PluginSupervisor.prototype, "start", function(this: PluginSupervisor, ...args: Parameters<PluginSupervisor["start"]>) {
    if (!supervisors.includes(this)) supervisors.push(this);
    return startSupervisor.apply(this, args);
  });
  t.mock.method(PluginSupervisor.prototype, "enable", async function(this: PluginSupervisor, ...args: Parameters<PluginSupervisor["enable"]>) {
    const at = Date.now() - started, which = supervisors.indexOf(this), stack = (new Error().stack ?? "").split("\n").slice(2).map(line => line.trim()).filter(line => !line.includes("node:internal") && !line.includes("node_modules")).slice(0, 40);
    try {
      const state = await enableOf.apply(this, args);
      if (args[0] === PACKAGE_PLUGIN_ID) calls.push({ call: "enable", supervisor: which, at, took: Date.now() - started - at, status: state.status, message: state.message, stack });
      return state;
    } catch (error) { if (args[0] === PACKAGE_PLUGIN_ID) calls.push({ call: "enable", supervisor: which, at, threw: String(error), stack }); throw error; }
  });
  t.mock.method(PluginSupervisor.prototype, "revoke", function(this: PluginSupervisor, ...args: Parameters<PluginSupervisor["revoke"]>) {
    if (args[0] === PACKAGE_PLUGIN_ID) calls.push({ call: "revoke", supervisor: supervisors.indexOf(this), at: Date.now() - started, stack: (new Error().stack ?? "").split("\n").slice(2).map(line => line.trim()).filter(line => !line.includes("node:internal") && !line.includes("node_modules")).slice(0, 40) });
    return revokeOf.apply(this, args);
  });
  const h = await openTestHome(t), a = await h.createProject("正文 A"), b = await h.createProject("正文 B"), publisher = newPublisher();
  const bundle = signedAgentPackage(publisher, { version: "1.1.0" });
  for (const project of [a, b]) {
    const client = h.host.actionClient(project.reference), caller = person(project.project_id);
    const preview = await client.invoke(caller, pluginInstallActions.preview, { bundle }) as { preview_id: string };
    await client.invoke(caller, pluginInstallActions.confirm, { preview_id: preview.preview_id, consent: true });
  }
  const consumer = assistantServiceFor({ localHost: h.host, homeDirectory: h.home, agentHost: new AgentHost({ reviews: new AgentReviewQueue() }), agentReady: async () => {}, projectTitle: async () => "正文", pages: async () => [] });
  const offered = async (project: typeof a) => (await consumer.service.reads.methods(null, { project_ref: project.reference })).some(roleOf(PACKAGE_PLUGIN_ID));
  assert.equal(await offered(a), true);
  // The person takes it out of A in the project's plugin settings: a membership write, not an uninstall.
  const catalog = h.host.projectCatalogActions.passiveClient(a.reference), caller = { ...person(a.project_id), permissions: ["projects:settings"] };
  const exact = <A extends object>(action: A) => ({ ...action, provider_id: PROJECT_WORKSPACE_PROVIDER_ID });
  const membership = await catalog.invoke(caller, exact(projectPluginActions.get), {}) as VersionedProjectPluginMembership;
  assert.ok(membership.plugins.includes(PACKAGE_PLUGIN_ID), JSON.stringify(membership.plugins));
  await catalog.invoke(caller, exact(projectPluginActions.set), { plugin_id: PACKAGE_PLUGIN_ID, enabled: false, expected_revision: membership.revision });
  assert.equal(await offered(a), false, "its role goes from the project it was taken out of");
  assert.equal(await offered(b), true, "and stays where it is still a member");
  const removed = await catalog.invoke(caller, exact(projectPluginActions.get), {}) as VersionedProjectPluginMembership;
  // DIAGNOSTIC ONLY: what the Host shows of the package right now, to tell a role that is late from one that never comes.
  const snapshot = async (project: typeof a) => {
    const { plugins } = await h.host.actionClient(project.reference).invoke(person(project.project_id), pluginInstallActions.installed, {}) as { plugins: ProjectPluginInstalledView[] };
    const installed = plugins.filter(plugin => plugin.plugin_id === PACKAGE_PLUGIN_ID);
    const registry = homeAgentDefinitions(h.home);
    return {
      at: Date.now() - started,
      installed,
      registered: installed.map(plugin => { const row = registry.installation(PACKAGE_PLUGIN_ID, (plugin as { install_id?: string }).install_id ?? "");
        return row ? JSON.parse(JSON.stringify(row, (key, value) => typeof value === "string" && value.length > 80 ? `${value.slice(0, 80)}…` : value)) : null; }),
      supervisors: supervisors.map((supervisor, index) => ({ index, state: supervisor.state(PACKAGE_PLUGIN_ID), active: supervisor.enabledPluginIds().includes(PACKAGE_PLUGIN_ID), generation: supervisor.generation(PACKAGE_PLUGIN_ID) })),
      membership: (await catalog.invoke(caller, exact(projectPluginActions.get), {}) as VersionedProjectPluginMembership).plugins.includes(PACKAGE_PLUGIN_ID),
    };
  };
  const misses: unknown[] = [];
  const addBack = async (round: number, revision: VersionedProjectPluginMembership["revision"]) => {
    calls.length = 0;
    const setStarted = Date.now() - started;
    const saved = await catalog.invoke(caller, exact(projectPluginActions.set), { plugin_id: PACKAGE_PLUGIN_ID, enabled: true, expected_revision: revision }) as VersionedProjectPluginMembership;
    const setReturned = Date.now() - started;
    if (await offered(a)) return;
    const first = await snapshot(a), since = Date.now();
    let arrived: number | null = null;
    while (Date.now() - since < 8_000) {
      await new Promise(resolve => setTimeout(resolve, 100));
      if (await offered(a)) { arrived = Date.now() - since; break; }
    }
    const miss = { round, set_started: setStarted, set_returned: setReturned, saved_has_it: saved.plugins?.includes(PACKAGE_PLUGIN_ID), calls: [...calls], first, arrived_after_ms: arrived, last: arrived === null ? await snapshot(a) : undefined };
    console.error(`P1-10 DIAGNOSTIC ${JSON.stringify(miss)}`);
    misses.push(miss);
  };
  await addBack(0, removed.revision);
  // DIAGNOSTIC ONLY: the same take-out and add-back, again, to raise the odds of catching a miss on a CI runner.
  for (let round = 1; round <= 20; round++) {
    const before = await catalog.invoke(caller, exact(projectPluginActions.get), {}) as VersionedProjectPluginMembership;
    await catalog.invoke(caller, exact(projectPluginActions.set), { plugin_id: PACKAGE_PLUGIN_ID, enabled: false, expected_revision: before.revision });
    assert.equal(await offered(a), false, `round ${round}: its role goes from the project it was taken out of`);
    assert.equal(await offered(b), true, `round ${round}: and stays where it is still a member`);
    const out = await catalog.invoke(caller, exact(projectPluginActions.get), {}) as VersionedProjectPluginMembership;
    await addBack(round, out.revision);
  }
  assert.deepEqual(misses, [], "added back, it offers its role there again");
});
