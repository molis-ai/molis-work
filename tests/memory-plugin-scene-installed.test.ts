// PEQ-09 equal standing: an installed plugin's declared `memory_scene` counts the same as a built-in's, per project, and only
// while it is installed there; an undeclared or unknown plugin stays "common".
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openHomePluginStore, PluginPackageStore, readKeptPackage } from "@molis-ai/molis-work-app-local-host";
import { PluginRuntime, SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { codeBundle } from "./fixtures/code-package.js";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import { forgetInstalledMemoryScene, memoryRuntimePolicy, pluginInstallActions, memorySceneChoices, memorySceneTaxonomy, pluginMemoryScene, rememberInstalledMemoryScene, sceneAfterRestart, skillConsumerOf, type MemoryRuntimePolicyOwner } from "@molis-ai/molis-work-app-local-host";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";

const THIRD_PARTY = "90610723-36d9-4d3d-8623-a3c0f603a1e0";
const owner = (): MemoryRuntimePolicyOwner => ({
  alive: () => true, projectExists: async () => true, deletingProject: () => undefined,
  forgettingPhase: () => { throw new Error("not read by callerForSession"); },
  prefsFor: () => { throw new Error("not read by callerForSession"); }, owners: () => [], candidateOwners: () => [],
});

test("PEQ-09 an installed plugin's declared memory scene is honoured like a built-in's, per project and while installed", async t => {
  t.after(() => { forgetInstalledMemoryScene("p-one", THIRD_PARTY); forgetInstalledMemoryScene("p-two", THIRD_PARTY); });
  const policy = memoryRuntimePolicy(owner);
  const session = (project_id: string) => policy.callerForSession({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id, plugin_id: THIRD_PARTY, install_id: "inst-1" }, "s-1");

  assert.equal(pluginMemoryScene(THIRD_PARTY, undefined, "p-one"), "common", "not installed: common");
  assert.equal((await session("p-one"))?.current_scene, "common");

  rememberInstalledMemoryScene("p-one", THIRD_PARTY, "coding");
  assert.equal(pluginMemoryScene(THIRD_PARTY, undefined, "p-one"), "coding");
  const caller = await session("p-one");
  assert.ok(caller, "the policy accepts the installed plugin's own coding session");
  assert.equal(caller.current_scene, "coding");
  assert.equal(pluginMemoryScene(THIRD_PARTY, undefined, "p-two"), "common", "a declaration in one project says nothing about another");
  assert.equal(pluginMemoryScene(THIRD_PARTY), "common", "without a project there is no installation to read");

  forgetInstalledMemoryScene("p-one", THIRD_PARTY);
  assert.equal(pluginMemoryScene(THIRD_PARTY, undefined, "p-one"), "common", "removed: back to common");
  rememberInstalledMemoryScene("p-two", THIRD_PARTY, undefined);
  assert.equal(pluginMemoryScene(THIRD_PARTY, undefined, "p-two"), "common", "an undeclared scene is common");
});

// BL-b44-coding-scene-enum (用户 2026-11-21 定): a scene is a name a plugin declares; the Host lists the built-ins' and the installed
// packages' when it starts, and a package installed later whose scene is new keeps memories in it after the next start.
test("BL-b44-coding-scene-enum memory scenes are what plugins declare, listed when the Host starts", async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "molis-scenes-")));
  t.after(() => { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); });
  // Decision 70: a package counts once it is installed, under its plugin UUID and the digest of the package it was installed from.
  const keep = (name: string, memoryScene: string) => {
    const bundle = codeBundle(undefined, undefined, { pluginId: randomUUID(), name, memoryScene: memoryScene as never }), pkg = readKeptPackage(bundle.payload);
    const kept = new PluginPackageStore(home).save(bundle, pkg);
    const { db } = openHomePluginStore(home);
    try {
      new PluginRuntime(new SqlitePluginRuntimeRepository(db), undefined, { owners: ISOLATED_OWNERS, scope: "project" }).install({
        definition: { manifest: pkg.manifest, execution: "sandbox", package_digest: kept.digest, start() { assert.fail("listing scenes must not start the plugin"); } },
        deployment: "local", grants: ["storage:private"] });
    } finally { db.close(); }
  };
  keep("Notes", "notes");
  assert.throws(() => keep("Odd", "Not A Scene"), { code: "plugin.declaration_invalid" }, "a name that is not a scene is no package at all");
  keep("Second Coder", "coding");

  const listed = memorySceneTaxonomy(home);
  assert.deepEqual(listed.slice(-2), ["assistant", "common"], "the platform's own scenes close the list");
  assert.ok(listed.includes("coding"), "Coding declares its scene; the platform does not name it");
  assert.ok(listed.includes("notes"), "a kept package's scene is listed");
  assert.ok(!listed.includes("Not A Scene"), "a name that is not a scene is not listed");
  assert.equal(listed.filter(scene => scene === "coding").length, 1, "plugins that declare the same name share one scene");
  assert.deepEqual(memorySceneChoices(home).find(row => row.scene === "notes"), { scene: "notes", name: "Notes" });
  assert.equal(memorySceneChoices(home).find(row => row.scene === "coding")?.name, "Coding", "a shared scene is named by the built-in");
  assert.ok(!memorySceneChoices(home).some(row => row.scene === "assistant" || row.scene === "common"));

  keep("Later", "later");
  assert.ok(!memorySceneTaxonomy(home).includes("later"), "read once: a scene kept after the start waits for the next one");
  assert.equal(sceneAfterRestart(home, "later"), true);
  assert.equal(sceneAfterRestart(home, "notes"), false);
  assert.equal(sceneAfterRestart(home, "common"), false);
  assert.equal(sceneAfterRestart(home, undefined), false);
  // The preview says so (`memory_scene_after_restart`), and the preview action's closed output schema admits it: a preview that hits it is not refused.
  const previewOutput = pluginInstallActions.preview.action.output_schema as { properties: Record<string, unknown> };
  assert.deepEqual(previewOutput.properties.memory_scene_after_restart, { const: true });

  const plugin = "75f87359-07aa-43c6-9ff9-fdaea1f6618e";
  t.after(() => forgetInstalledMemoryScene("p-one", plugin));
  const policy = memoryRuntimePolicy(owner, undefined, memorySceneTaxonomy(home));
  const session = () => policy.callerForSession({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "p-one", plugin_id: plugin, install_id: "inst-1" }, "s-1");
  rememberInstalledMemoryScene("p-one", plugin, "later");
  assert.equal(await session(), undefined, "a scene the running memory does not list is refused until the next start");
  rememberInstalledMemoryScene("p-one", plugin, "notes");
  assert.equal((await session())?.current_scene, "notes");

  assert.equal(skillConsumerOf("4195638c-0ef3-4d89-9f95-e97baad5e8c8"), "coding", "a plugin's workspace rounds read Skills for its scene");
  assert.equal(skillConsumerOf("aabbc78b-e3fb-468e-9c10-b9e81ae7a13a"), "agent", "a plugin without a scene reads plugin-work Skills");
});
