import { agentPrompt, declarationsOf, bodiesOf, allowedEditor } from "./fixtures/agent-prompts.js";
import { projectInstallation } from "./fixtures/installed-package-host.js";
import type { ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { execFileSync } from "node:child_process";
import { openTestHome } from "./fixtures/test-home.js";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { packageMethod, methodBundle, codeBundle, packageAuthor, PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { person } from "./fixtures/home-sandbox.js";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { pluginInstallActions, pluginControlActions, PluginPackageStore } from "@molis-ai/molis-work-app-local-host/testing";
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
import { DEMO_PROJECT_ID, LocalProjectDatabase, createPluginPlatform, homeAgentDefinitions, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { pagesManifest, pagesSkills } from "@molis-ai/molis-work-plugin-pages";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime/testing";
import { preinstalledEntry } from "./fixtures/preinstalled-fixture.js";

/**
 * W4-02 (decision #18): the methods a Runtime or installed plugin's Manifest declares take effect as a built-in Plugin's do. The Host
 * registers them, with the bodies the definition ships, when the plugin starts, so other Agents (the Assistant, a Character) list and
 * read them by installation and id; they are withdrawn when it is disabled or uninstalled, and an upgrade registers the new version's.
 */

const PLUGIN_ID = "b92afcb7-f449-4fcc-8278-8b2cd8d3f9c7";
const declared = (skill_id: string): PluginMethodDeclaration => ({ skill_id, name: `方法 ${skill_id}`, summary: `何时用 ${skill_id}`, tools: ["read-capability"],
  description: `用户要 ${skill_id} 时使用。`, applies_to: "assistant" });
const body = (skill_id: string, text = `${skill_id} 第 1 版的做法`): PluginMethodDefinition => ({ ...declared(skill_id), body: text });

function probe(options: { pluginId?: string; version?: string; methods?: PluginMethodDeclaration[]; bodies?: PluginMethodDefinition[]; execution?: "sandbox"; author?: string } = {}) {
  const { pluginId = PLUGIN_ID, version = "1.0.0", methods = [declared("triage")], bodies = [body("triage")], execution, author = "probe-methods" } = options;
  const manifest: PluginManifest = { plugin_uuid: pluginId, name: "方法探针", summary: "Revision " + version,
    publisher: { publisher_id: author }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, methods,
};
  let started = 0;
  const definition: PluginDefinition = { manifest, methods: bodies, ...(execution ? { execution } : {}),
    async start() { started += 1; return { views: [] }; } };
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
    home: { directory: home, completeText: () => undefined, consents: new MemoryPluginConsentLedger(),
      assertStorageOwner: () => { throw new Error("this platform holds no Home storage owner"); }, storedServiceAllows: () => undefined } });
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
const registeredBody = (home: string, ownerId: string, installId: string, skillId: string) => homeAgentDefinitions(home).installation(ownerId, installId)?.methods
  ?.find(method => method.skill_id === skillId)?.body;
const listed = (home: string, ownerId = PLUGIN_ID) => homeAgentDefinitions(home).methods().filter(method => method.owner_id === ownerId)
  .map(method => method.skill_id);

test("W4-02-01 a Runtime plugin's methods are registered when it starts, exactly as declared, and the last of its projects to stop withdraws them", { timeout: 60_000 },
  withHome(async home => {
    assert.deepEqual(listed(home), [], "nothing of the plugin's before it runs");
    const first = platformIn(home), second = platformIn(home);
    // Two declared, one shipped with a body: the one without is not registered, and the developer diagnostics say so.
    const plugin = probe({ methods: [declared("triage"), declared("handoff")], bodies: [body("triage"), body("unlisted")] });
    try {
      assert.deepEqual((await first.platform.start([{ definition: plugin.definition }])).running, [PLUGIN_ID]);
      assert.deepEqual(listed(home), ["triage"], "a body nobody declared is not registered either");
      const registry = homeAgentDefinitions(home);
      assert.equal(registeredBody(home, PLUGIN_ID, first.installId(), "triage"), "triage 第 1 版的做法");
      assert.equal(registeredBody(home, PLUGIN_ID, first.installId(), "handoff"), undefined);
      const owner = registry.diagnostics().owners.find(row => row.owner_id === PLUGIN_ID);
      assert.equal(owner?.methods, 1);
      assert.ok(owner?.issues.some(issue => issue.text === "Method handoff is declared without a body in the package and was not registered"));
      const [view] = registry.methods().filter(method => method.owner_id === PLUGIN_ID);
      assert.deepEqual(view?.source, { kind: "plugin", plugin_id: PLUGIN_ID, title: "方法探针", state: "enabled" });
      // The same installation in a second project: still one registration; one project stopping leaves it with the other.
      assert.deepEqual((await second.platform.start([{ definition: probe().definition }])).running, [PLUGIN_ID]);
      await first.platform.runtime.stop(first.installId());
      assert.deepEqual(listed(home), ["triage"]);
      await second.platform.runtime.stop(second.installId());
      assert.deepEqual(listed(home), [], "the last instance out withdraws them");
    } finally { first.store.close(); second.store.close(); }
  }));

test("W4-02-02 disabling withdraws a plugin's methods and enabling brings them back; uninstalling withdraws them; an upgrade registers the new version's", { timeout: 60_000 },
  withHome(async home => {
    const project = platformIn(home);
    try {
      await project.platform.start([{ definition: probe().definition }]);
      assert.deepEqual(listed(home), ["triage"]);
      await project.platform.runtime.stop(project.installId());
      assert.deepEqual(listed(home), [], "disabled: other Agents no longer see them");
      await project.platform.runtime.start(project.installId());
      assert.deepEqual(listed(home), ["triage"], "enabled again");
      const upgraded = await project.platform.upgrade(PLUGIN_ID, probe({ version: "1.1.0", methods: [declared("triage"), declared("handoff")],
        bodies: [body("triage", "第 2 版的做法"), body("handoff")] }).definition);
      assert.equal(upgraded?.status, "running", upgraded?.message ?? "");
      assert.deepEqual(listed(home).sort(), ["handoff", "triage"], "the new version's methods, not the old one's");
      assert.equal(registeredBody(home, PLUGIN_ID, project.installId(), "triage"), "第 2 版的做法");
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
      await first.platform.upgrade(PLUGIN_ID, probe({ version: "1.1.0", methods: [declared("triage")], bodies: [body("triage", "第 2 版的做法")] }).definition);
      assert.deepEqual(listed(home), ["triage"], "the installation's newest body is the one registered");
      assert.equal(registeredBody(home, PLUGIN_ID, first.installId(), "triage"), "第 2 版的做法");
      await second.platform.runtime.stop(second.installId());
      assert.deepEqual(listed(home), ["triage"], "the upgraded project still runs it");
      await first.platform.runtime.stop(first.installId());
      assert.deepEqual(listed(home), []);
    } finally { first.store.close(); second.store.close(); }
  }));

test("W4-02-04 RAC-192 RAC-194 a built-in plugin's methods come with its running definition and only then; a definition for an owner the platform registers itself is refused; a definition the Host does not run itself registers its methods as every plugin's", { timeout: 60_000 },
  withHome(async home => {
    // Pages is built in, and nothing of it is offered until it runs (PG-051): no catalog registers it at start.
    assert.deepEqual(listed(home, "94020ba8-1177-4976-a21a-f2ee58b702e2"), [], "not running: no method for other Agents");
    const pages = platformIn(home), own = probe({ pluginId: "94020ba8-1177-4976-a21a-f2ee58b702e2", methods: [...pagesManifest.methods ?? []], bodies: [...pagesSkills] });
    try {
      assert.deepEqual((await pages.platform.start([preinstalledEntry(pages.platform, own.definition)])).running, ["94020ba8-1177-4976-a21a-f2ee58b702e2"]);
      assert.equal(own.started(), 1);
      const meetingNotes = pagesManifest.methods?.find(method => method.skill_id === "meeting-notes");
      assert.ok(meetingNotes);
      assert.equal(registeredBody(home, "94020ba8-1177-4976-a21a-f2ee58b702e2", pages.installId("94020ba8-1177-4976-a21a-f2ee58b702e2"), "meeting-notes"), pagesSkills.find(skill => skill.skill_id === meetingNotes.skill_id)!.body, "the current body its definition ships");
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
    // Plugins are equal (decision 70, X-2a): a definition marked as not run by the Host itself starts and registers the methods it declares,
    // exactly as a built-in's are (refusal map 21b: methods are ordinary definition fields).
    const sandboxed = platformIn(home), generated = probe({ pluginId: "bd6899d5-6347-48e4-9e31-470ff3492e16", execution: "sandbox" });
    try {
      assert.deepEqual((await sandboxed.platform.start([{ definition: generated.definition, grants: [] }])).running, ["bd6899d5-6347-48e4-9e31-470ff3492e16"]);
      assert.equal(generated.started(), 1, "the plugin started");
      assert.deepEqual(listed(home, "bd6899d5-6347-48e4-9e31-470ff3492e16"), ["triage"], "its methods are registered");
    } finally { sandboxed.store.close(); }
  }));

test("RAC-191 PG-051 V-05 a running definition's Agent block registers its roles and prompts; the person's edit is what a run gets, and outlives a stop", { timeout: 60_000 },
  withHome(async home => {
    const AGENT_ID = "05e18120-be75-4bdc-b6cb-f4b939f26c24";
    const text = agentPrompt("probe-role", "按清单逐项核对");
    const plugin = probe({ pluginId: AGENT_ID, methods: [], bodies: [] });
    const definition: PluginDefinition = { ...plugin.definition, prompt_bodies: bodiesOf([text]),
      manifest: { prompts: declarationsOf([text]), ...plugin.definition.manifest, agent: { roles: [{ role_id: "checker", name: "核对员", prompts: ["probe-role"] }] } } };
    const first = platformIn(home);
    try {
      const started = await first.platform.start([{ definition }]);
      assert.deepEqual(started.running, [AGENT_ID], JSON.stringify(started.failed));
      const registry = homeAgentDefinitions(home);
      assert.deepEqual(registry.roles().filter(role => role.owner_id === AGENT_ID).map(role => [role.role_id, role.name, role.prompt_keys]), [["checker", "核对员", [`${AGENT_ID}/probe-role`]]]);
      const [prompt] = registry.prompts.views().filter(view => view.owner_id === AGENT_ID);
      assert.equal(prompt?.kind, "agent");
      registry.prompts.save(prompt!.key, "按清单逐项核对，先列出缺的", allowedEditor("tester"));
      assert.equal(registry.prompts.inForce(AGENT_ID, text.prompt_id, text).body, "按清单逐项核对，先列出缺的", "a run gets the person's version");
      await first.platform.runtime.stop(first.installId(AGENT_ID));
      // Stopped, it stays in the person's settings as not running (PG-051 Q1 b), with the edit kept.
      assert.deepEqual(registry.roles().filter(role => role.owner_id === AGENT_ID).map(role => role.source.kind === "plugin" && role.source.state), ["disabled"]);
    } finally { first.store.close(); }
    const again = platformIn(home);
    try {
      assert.deepEqual((await again.platform.start([{ definition }])).running, [AGENT_ID]);
      assert.equal(homeAgentDefinitions(home).prompts.inForce(AGENT_ID, text.prompt_id, text).body, "按清单逐项核对，先列出缺的", "the edit is back with the registration");
    } finally { again.store.close(); }
  }));

/** An Agent probe for PG-051 Q1 b: one role with its prompt, and one method. */
function agentProbe(options: { version?: string; prompt?: string; author?: string } = {}) {
  const { version = "1.0.0", prompt = "probe-role", author } = options;
  const plugin = probe({ pluginId: AGENT_PROBE, version, ...(author ? { author } : {}) });
  const definition: PluginDefinition = { ...plugin.definition, prompt_bodies: bodiesOf([agentPrompt(prompt, `${prompt} 的默认做法`)]),
    manifest: { prompts: declarationsOf([agentPrompt(prompt, `${prompt} 的默认做法`)]), ...plugin.definition.manifest, agent: { roles: [{ role_id: "checker", name: "核对员", prompts: [prompt] }] } } };
  return definition;
}
const AGENT_PROBE = "05e18120-be75-4bdc-b6cb-f4b939f26c24";
const promptsOf = (home: string) => homeAgentDefinitions(home).prompts.views().filter(view => view.owner_id === AGENT_PROBE)
  .map(view => `${view.prompt_id}:${view.source.kind === "plugin" ? view.source.state : "system"}`);

test("RAC-193 PG-051 two installations side by side: one stopping leaves the other's; the last out keeps them as not running, the person's edit with them", { timeout: 60_000 },
  withHome(async home => {
    const first = platformIn(home), second = platformIn(home);
    try {
      assert.deepEqual((await first.platform.start([{ definition: agentProbe() }])).running, [AGENT_PROBE]);
      assert.deepEqual((await second.platform.start([{ definition: agentProbe({ author: "probe-second" }) }])).running, [AGENT_PROBE]);
      const ids = (platform: ReturnType<typeof platformIn>) => platform.platform.runtime.list().filter(record => record.plugin_id === AGENT_PROBE).map(record => record.install_id);
      // Decision 70: the installation is the plugin UUID, whoever the Manifest names as its author; the two projects each run that one installation.
      assert.deepEqual([...ids(first), ...ids(second)], [AGENT_PROBE, AGENT_PROBE], "one installation per plugin UUID, in each project");
      const registry = homeAgentDefinitions(home);
      const [view] = registry.prompts.views().filter(item => item.owner_id === AGENT_PROBE);
      registry.prompts.save(view!.key, "先列出缺的", allowedEditor("tester"));
      await first.platform.runtime.stop(ids(first)[0]!);
      assert.deepEqual(listed(home, AGENT_PROBE), ["triage"], "the other installation still runs: its method stays");
      assert.deepEqual(promptsOf(home), ["probe-role:enabled"]);
      await second.platform.runtime.stop(ids(second)[0]!);
      assert.deepEqual(listed(home, AGENT_PROBE), [], "the last out: no method for other Agents");
      assert.deepEqual(promptsOf(home), ["probe-role:disabled"], "still in the person's settings, as not running");
      assert.equal(registry.prompts.inForce(AGENT_PROBE, "probe-role", agentPrompt("probe-role", "probe-role 的默认做法")).body, "先列出缺的");
      assert.deepEqual((await second.platform.runtime.start(ids(second)[0]!)).install.state, "running");
      assert.deepEqual(promptsOf(home), ["probe-role:enabled"], "registered again, with the edit in force");
      assert.equal(registry.prompts.inForce(AGENT_PROBE, "probe-role", agentPrompt("probe-role", "probe-role 的默认做法")).body, "先列出缺的");
    } finally { first.store.close(); second.store.close(); }
  }));

/** A recovery fixture is a second image of this logical Home, including the owner of both databases. */
function copyRestartRegisters(home: string, target: string): void {
  const space = readStorageSpace(home);
  assert.ok(space, "the original Home must already have a storage identity");
  ensureStorageSpace(target, space);
  for (const store of ["home"]) cpSync(join(home, store), join(target, store), { recursive: true });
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
      const blocker = openHomeSqliteDatabase(home, "home");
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
      const blocker = openHomeSqliteDatabase(home, "home");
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
      // Decision 70: there is no version order; the content that starts holding last is the one shown.
      await b.platform.runtime.start(b.installId(AGENT_PROBE));
      await a.platform.runtime.start(a.installId(AGENT_PROBE));
      assert.deepEqual(promptsOf(home), ["probe-role:enabled"]);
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
      assert.equal(result?.status, "running", result?.message ?? "");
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
      assert.equal(result?.status, "running", result?.message ?? "");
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
test("RAC-2636/2641/2643 packaged mixed registrations survive two projects, cold recovery and failed upgrades", { timeout: 120_000 }, async t => {
  // A code package ships methods (Skills) with their bodies; the role-body form went with the old package format (X-2a), so what is
  // registered here is the method, alone, through every lifecycle step.
  const h = await openTestHome(t), a = await h.createProject("正文 A"), b = await h.createProject("正文 B"), publisher = packageAuthor();
  let host = h.host;
  const initial = methodBundle(publisher, { version: "1.1.0" });
  // A later version that names the one it upgrades from, its method body changed and so its method version one up.
  const later = (version: string, _from: string, _method: number, text: string, broken = false) => codeBundle(publisher, (files, manifest) => {
    files["skills/proofread/SKILL.md"] = text;
    if (broken) files[PLUGIN_PACKAGE_FILES.entry] = "throw new Error('signed-method startup failed');\n";
    return { ...manifest, methods: [packageMethod("proofread", "校对", "逐项核对事实")] };
  }, { version });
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
  const methods = () => homeAgentDefinitions(h.home).methods().filter(item => item.owner_id === PACKAGE_PLUGIN_ID);
  const complete = () => assert.equal(methods().length, 1, "the method is registered once");
  const bodyNow = () => { const [view] = methods(); return view && registeredBody(h.home, PACKAGE_PLUGIN_ID, view.install_id!, "proofread"); };
  try {
    await install(a, initial); await install(b, initial); complete();
    await control(a, "disable");
    complete();
    await control(b, "disable");
    assert.equal(methods().length, 0, "the last running installation out withdraws it");
    await control(a, "enable"); complete();
    await install(a, later("1.2.0", "1.1.0", 2, "新的默认做法"));
    complete(); assert.equal(bodyNow(), "新的默认做法");
    await assert.rejects(install(a, later("1.3.0", "1.2.0", 3, "失败的新正文", true)), { code: "actions.execution_failed" });
    // SLIM-14 (Decision 70): no automatic rollback engine; a failed broken replacement registers no broken method.
    assert.equal(methods().length, 0, "a failed broken replacement exposes no broken method");
    await install(a, later("1.4.0", "1.3.0", 4, "新的默认做法"));
    complete(); assert.equal(bodyNow(), "新的默认做法");
    await h.close(); await host.close();
    // Like the resident Host's next start, each later Host binds the Home's project catalog, so the partition reads its members (UPP-21).
    const reopened = () => { const next = new MolisWorkLocalHost({ homeDirectory: h.home, completeText: null }); next.configurePersonalPlanning(h.home, withMolisWorkProjectCatalog); return next; };
    const cold = execFileSync(process.execPath, ["--input-type=module", "-e", `
      import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
      import { homeAgentDefinitions } from "@molis-ai/molis-work-app-local-host/testing";
      import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
      const [home, reference] = process.argv.slice(1);
      const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
      host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
      try {
        const ref = JSON.parse(reference);
        await host.inspectActions({ actor_id: "web-user", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: ref.project_id, permissions: [] }, ref);
        console.log(JSON.stringify({ recovered: true, methods: homeAgentDefinitions(home).methods() }));
      } finally { await host.close(); }
    `, h.home, JSON.stringify(a.reference)], { encoding: "utf8", timeout: 30_000, maxBuffer: 4 * 1024 * 1024 });
    const persisted = JSON.parse(cold.split("\n").find(line => line.startsWith('{"recovered":'))!);
    assert.equal(persisted.methods.filter((item: { owner_id: string }) => item.owner_id === PACKAGE_PLUGIN_ID).length, 1);
    host = reopened();
    await host.inspectActions(person(a.project_id), a.reference); complete(); assert.equal(bodyNow(), "新的默认做法");
    const directory = new PluginPackageStore(h.home).load(PACKAGE_PLUGIN_ID).directory;
    await host.close();
    const stored = join(directory, "bundle.json"); chmodSync(stored, 0o600);
    const changed = JSON.parse(readFileSync(stored, "utf8")); changed.payload.files.find((item: { path: string }) => item.path === "skills/proofread/SKILL.md").content_base64 = Buffer.from("被篡改的正文").toString("base64"); writeFileSync(stored, JSON.stringify(changed)); chmodSync(stored, 0o400);
    host = reopened(); await host.inspectActions(person(a.project_id), a.reference);
    assert.equal(methods().length, 0, "a tampered kept package registers no method");
  } finally { await host.close(); }
});
