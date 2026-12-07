import { openInstallTestDatabase } from "./fixtures/plugin-test-database.js";
import { ISOLATED_OWNERS, ownersOf } from "./fixtures/isolated-host.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { SqliteDatabase } from "@molis-ai/molis-work-test-kit/sqlite";

import {
  type PluginDefinition,
  type PluginInstanceRecord,
  type PluginManifest,
  type PluginStartContext,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { createDiffPlugin } from "@molis-ai/molis-work-plugin-diff";
import { registration as coding } from "@molis-ai/molis-work-plugin-coding/registration";
import { createShelfPart } from "@molis-ai/molis-work-module-shelf/surface";
import {
  NativePluginExecutor,
  PluginRuntime,
  PluginSupervisor,
  SqlitePluginPrivateStorage,
  SqlitePluginRuntimeReleaseArtifactRepository,
  SqlitePluginRuntimeRepository,
  pluginManifestDigest,
  type PluginSupervisorReport,
} from "@molis-ai/molis-work-plugin-runtime";
import { nativePluginReleaseArtifact, registerHostCode, HOST_CODE_OWNERS } from "@molis-ai/molis-work-app-local-host";

const PLUGIN_ID = "a22f01f5-da69-4fdb-9a87-2339699c07b1";

// Permissions the fixtures declare: two required ones, an optional one a build may drop, one that stays optional, one only a newer build declares, and one for private storage.
const READ = { permission: "artifact:read", reason: "读取绑定的文本快照" } as const;
const WRITE = { permission: "artifact:write", reason: "写入结果" } as const;
const KEPT = { permission: "feature:kept", reason: "两个构建都声明的可选能力" } as const;
const RETIRED = { permission: "feature:retired", reason: "只有旧构建声明的可选能力" } as const;
const NEWER = { permission: "feature:newer", reason: "只有新构建声明的可选能力" } as const;
const NOTE = { permission: "storage:private", reason: "保存一条私人记录" } as const;

test("SQLite release artifacts restore an installed Native build after Host restart and keep updates manual", async () => {
  const db = openInstallTestDatabase(":memory:");
  try {
    const runtimeRepository = new SqlitePluginRuntimeRepository(db);
    const releaseRepository = new SqlitePluginRuntimeReleaseArtifactRepository(db);
    const started: string[] = [];
    const oldDefinition = definition("1.0.0", started);
    const candidate = definition("2.0.0", started);

    const initialRuntime = new PluginRuntime(runtimeRepository, new NativePluginExecutor(), { owners: HOST_CODE_OWNERS });
    const initial = new PluginSupervisor(initialRuntime, {
      releaseArtifacts: releaseRepository,
    });
    const firstReport = await initial.start([{
      definition: oldDefinition,
      releaseArtifact: { capture: () => "native-v1", restore: () => oldDefinition },
    }]);
    assert.deepEqual(firstReport.running, [PLUGIN_ID]);
    const installId = initial.state(PLUGIN_ID)?.install_id;
    assert.ok(installId);
    assert.equal(releaseRepository.get(PLUGIN_ID, pluginManifestDigest(oldDefinition.manifest))?.module_source, "native-v1");
    await initialRuntime.stop(installId);

    // A fresh Runtime and Supervisor represent the next Host process. Its only
    // current definition is v2; the v1 implementation comes from SQLite.
    const restartedRuntime = new PluginRuntime(new SqlitePluginRuntimeRepository(db), new NativePluginExecutor(), { owners: HOST_CODE_OWNERS });
    const restarted = new PluginSupervisor(restartedRuntime, {
      releaseArtifacts: new SqlitePluginRuntimeReleaseArtifactRepository(db),
    });
    const restartedReport = await restarted.start([{
      definition: candidate,
      releaseArtifact: {
        capture: () => "native-v2",
        restore: source => source === "native-v1" ? oldDefinition : candidate,
      },
    }]);
    assert.deepEqual(restartedReport.running, [PLUGIN_ID]);
    assert.equal(restartedRuntime.get(installId).manifest_digest, pluginManifestDigest(oldDefinition.manifest));
    assert.equal(restarted.manifest(PLUGIN_ID)?.name, oldDefinition.manifest.name);
    assert.deepEqual(restarted.upgradeCandidates(), [{ plugin_id: PLUGIN_ID, install_id: installId }]);
    assert.equal(started.at(-1), "1.0.0");
    assert.equal(restartedRepositoryCount(new SqlitePluginRuntimeReleaseArtifactRepository(db)), 1);

    const upgraded = await restarted.upgrade(PLUGIN_ID);
    assert.equal(upgraded.status, "running");
    assert.equal(restartedRuntime.get(installId).manifest_digest, pluginManifestDigest(candidate.manifest));
    assert.equal(started.at(-1), "2.0.0");
    assert.equal(restarted.state(PLUGIN_ID)?.install_id, installId);
  } finally {
    db.close();
  }
});

test("Native plugin factory archives are bundled and rehydrated as exact definitions", async () => {
  const artifact = nativePluginReleaseArtifact<typeof createDiffPlugin>(
    "@molis-ai/molis-work-plugin-diff",
    "createDiffPlugin",
    factory => factory(),
  );
  const current = createDiffPlugin();
  const source = await artifact.capture();
  const restored = await artifact.restore(source);
  assert.deepEqual(restored.manifest, current.manifest);
  assert.equal(typeof restored.start, "function");
});

test("FSS-74 native factory archives restore the same released prompts and methods in both languages", async t => {
  const shelfPart = { package_name: "@molis-ai/molis-work-module-shelf/surface", factory_export: "createShelfPart", create: createShelfPart };
  for (const entry of [shelfPart, coding.project_runtime]) {
    assert.ok(entry);
    await t.test(entry.factory_export, async () => {
      const current = entry.create();
      const archive = nativePluginReleaseArtifact<() => PluginDefinition>(entry.package_name, entry.factory_export, factory => factory());
      const restored = await archive.restore(await archive.capture());
      assert.deepEqual(restored.manifest, current.manifest);
      assert.deepEqual(restored.instructions, current.instructions);
      assert.deepEqual(restored.agent_prompts, current.agent_prompts);
      assert.deepEqual(restored.agent_skills, current.agent_skills);
      const bodies = [...(restored.instructions ?? []), ...(restored.agent_prompts ?? []), ...(restored.agent_skills ?? [])];
      assert.ok(bodies.some(prompt => prompt.body_by_locale?.en && prompt.body !== prompt.body_by_locale.en));
    });
  }
});

// A plugin that ships with the Host follows the Host's build: an install of other content moves to it on start without any
// declaration and runs the new code; it does not fall back to its old release.
test("a bundled Native plugin's install moves to the Host's build on start, without any declaration", async () => {
  const db = openInstallTestDatabase(":memory:");
  try {
    const started: string[] = [];
    const oldDefinition = definition("1.0.0", started);
    const firstRuntime = new PluginRuntime(new SqlitePluginRuntimeRepository(db), new NativePluginExecutor(), { owners: HOST_CODE_OWNERS });
    const first = new PluginSupervisor(firstRuntime, { releaseArtifacts: new SqlitePluginRuntimeReleaseArtifactRepository(db) });
    let captured = 0;
    await first.start([{ definition: registerHostCode(oldDefinition), releaseArtifact: { capture: () => { captured += 1; return "native-v1"; }, restore: () => oldDefinition } }]);
    const installId = first.state(PLUGIN_ID)?.install_id;
    assert.ok(installId);
    // Batch 103-1: a build the Host ships is never restored, so its code is neither bundled nor kept; its Manifest still is, for the next start.
    const archived = new SqlitePluginRuntimeReleaseArtifactRepository(db).get(PLUGIN_ID, pluginManifestDigest(oldDefinition.manifest));
    assert.equal(captured, 0, "nothing is bundled for the Host's own build");
    assert.equal(archived?.module_source, undefined, "no code is kept for it");
    assert.deepEqual(archived?.manifest, oldDefinition.manifest, "its Manifest is kept");
    await firstRuntime.stop(installId);

    const candidate = definition("2.0.0", started);
    const restartedRuntime = new PluginRuntime(new SqlitePluginRuntimeRepository(db), new NativePluginExecutor(), { owners: HOST_CODE_OWNERS });
    const restarted = new PluginSupervisor(restartedRuntime, { releaseArtifacts: new SqlitePluginRuntimeReleaseArtifactRepository(db) });
    const report = await restarted.start([{ definition: registerHostCode(candidate), releaseArtifact: { capture: () => "native-v2", restore: source => source === "native-v1" ? oldDefinition : candidate } }]);
    assert.deepEqual(report.running, [PLUGIN_ID]);
    assert.equal(restartedRuntime.get(installId).manifest_digest, pluginManifestDigest(candidate.manifest), "the install record says what runs");
    assert.equal(restarted.state(PLUGIN_ID)?.install_id, installId, "the same install keeps its data");
    assert.equal(started.at(-1), "2.0.0", "the new code runs, not the old release");
  } finally {
    db.close();
  }
});

// docs/releases/POLICY.md section 7: a plugin that ships with the Host (a bundled Supervisor entry) runs the Host's build whatever
// its install record holds. Start moves the record to the build when the build's Manifest digest differs; the record keeps its
// install, its installation generation and its private data, and the stored release of the recorded content is never restored for it.
// The old bodies live on further down for a plugin that is not bundled, whose rules did not change.
test("a bundled Manifest of other content is followed: the record moves to it and the Host's code runs, with the stored release or without", async () => {
  for (const storedRelease of [true, false]) {
    const db = openInstallTestDatabase(":memory:");
    try {
      const started: string[] = [], seen: Array<string | null> = [];
      const owner = new SqlitePluginPrivateStorage(db);
      const installed = definition("1.44.0", started,
        { permissions: [NOTE], publisherId: "molis-before", entrypoint: "./before.js", onStart: remember(owner, seen) });
      const lower = definition("0.3.0", started, { permissions: [NOTE], onStart: remember(owner, seen) });
      const restart = await installThenRestart(db, installed, lower, { bundled: true, storedRelease });
      const record = restart.runtime.get(restart.installId);

      assert.deepEqual(restart.report.running, [PLUGIN_ID], "the plugin starts: nothing needs the stored release of the installed version");
      assert.deepEqual(restart.report.failed, []);
      assert.equal(record.manifest_digest, pluginManifestDigest(lower.manifest), "the install record says what runs");
      assert.equal(record.publisher_id, "fixture", "the publisher and the entrypoint are the build's");
      assert.equal(record.selected_entrypoint, "./index.js");
      assert.equal(restart.supervisor.state(PLUGIN_ID)?.install_id, restart.installId, "the same install keeps its data");
      assert.equal(record.installation_generation, restart.before.installation_generation, "and is the same installation");
      assert.equal(record.installed_at, restart.before.installed_at);
      assert.deepEqual(started, ["1.44.0", "0.3.0"], "after the restart the Host's code runs, not the installed version's");
      assert.deepEqual(seen, [null, "written by 1.44.0"], "and it reads what the installed version left in the install's private storage");
      assert.deepEqual(owner.snapshotInstallationData(restart.installId), [{ item_key: "note", item_value: "written by 0.3.0" }]);
      assert.deepEqual(restart.restored, [], "no stored release is restored");
      assert.equal(restart.supervisor.manifest(PLUGIN_ID)?.name, lower.manifest.name);
      assert.deepEqual(restart.supervisor.upgradeCandidates(), [], "a plugin that follows the Host has no market update pending");
      // docs/releases/CHECKLIST.md 4.5 compares the record's digest with the build's.
      assert.deepEqual(installedRecordsAsChecked(db), [[PLUGIN_ID, pluginManifestDigest(lower.manifest)]]);
    } finally {
      db.close();
    }
  }
});

test("a bundled Manifest changed in one field is followed: the record takes the new digest and the new build runs, with the stored build or without", async () => {
  for (const storedRelease of [true, false]) {
    const db = openInstallTestDatabase(":memory:");
    try {
      const started: string[] = [], seen: Array<string | null> = [];
      const owner = new SqlitePluginPrivateStorage(db);
      const buildA = definition("0.3.0", started, { build: "A", permissions: [NOTE], onStart: remember(owner, seen) });
      const buildB = definition("0.3.0", started, { build: "B", permissions: [NOTE], onStart: remember(owner, seen) });
      assert.notEqual(pluginManifestDigest(buildA.manifest), pluginManifestDigest(buildB.manifest), "one field of the Manifest differs");
      const restart = await installThenRestart(db, buildA, buildB, { bundled: true, storedRelease });
      const record = restart.runtime.get(restart.installId);

      assert.deepEqual(restart.report.running, [PLUGIN_ID], "the plugin starts: nothing needs the stored build");
      assert.deepEqual(restart.report.failed, []);
      assert.equal(record.manifest_digest, pluginManifestDigest(buildB.manifest), "the record takes the digest of the build that runs");
      assert.equal(record.installation_generation, restart.before.installation_generation, "it is still the same installation");
      assert.equal(restart.supervisor.state(PLUGIN_ID)?.install_id, restart.installId);
      // docs/releases/CHECKLIST.md 4.5 compares the record's digest with the build's, and finds them equal.
      assert.deepEqual(installedRecordsAsChecked(db), [[PLUGIN_ID, pluginManifestDigest(buildB.manifest)]]);
      assert.ok(new SqlitePluginRuntimeReleaseArtifactRepository(db).get(PLUGIN_ID, pluginManifestDigest(buildB.manifest)),
        "the release table has the record's own digest, which is where the Host reads the plugin's title");
      assert.deepEqual(started, ["0.3.0 A", "0.3.0 B"], "the changed build's code runs after the restart, the stored build's does not");
      assert.deepEqual(seen, [null, "written by 0.3.0 A"], "and it reads what the earlier build left in the install's private storage");
      assert.equal(restart.supervisor.manifest(PLUGIN_ID)?.name, "Release fixture 0.3.0 B");
      assert.deepEqual(restart.restored, [], "no stored release is restored");
      assert.deepEqual(restart.supervisor.upgradeCandidates(), [], "a bundled plugin is not offered a replacement");
    } finally {
      db.close();
    }
  }
});

test("a bundled plugin follows the build whichever content comes next, and the stored release of content it comes back to is no more restored than any other", async () => {
  const db = openInstallTestDatabase(":memory:");
  try {
    const started: string[] = [];
    const processes: HostProcess[] = [];
    for (const version of ["1.0.0", "0.3.0", "1.0.0"]) {
      processes.push(await startProcess(db, definition(version, started), { bundled: true, archive: [] }));
    }
    const installIds = processes.map(process => process.supervisor.state(PLUGIN_ID)?.install_id);
    assert.equal(new Set(installIds).size, 1, "one install throughout");
    assert.deepEqual(processes.map(process => process.report.running), [[PLUGIN_ID], [PLUGIN_ID], [PLUGIN_ID]]);
    assert.deepEqual(started, ["1.0.0", "0.3.0", "1.0.0"], "each start runs the Host's build");
    assert.deepEqual(processes.map(process => process.restored), [[], [], []], "the release stored for 1.0.0 is not restored when 1.0.0 comes back, nor at any other start");
    assert.equal(processes[2]!.runtime.get(installIds[0]!).manifest_digest, pluginManifestDigest(definition("1.0.0", []).manifest));
    assert.equal(new SqlitePluginRuntimeReleaseArtifactRepository(db).list(PLUGIN_ID).length, 2, "one stored release per build");
  } finally {
    db.close();
  }
});

// The grants a followed record ends with, in every direction (docs/releases/POLICY.md section 7.8, install means grant, user decision
// 2026-11-28; `hostBuildGrants`): every permission the new Manifest declares, and none it no longer declares (RETIRED).
// tests/bundled-plugin-grants.test.ts has the rule's other cases.
for (const [target, installedVersion, hostVersion] of [["a build", "0.2.0", "0.3.0"], ["another build", "1.44.0", "0.3.0"], ["a build of the same label with another Manifest", "0.3.0", "0.3.0"]] as const) {
  test(`a bundled follow to ${target} ends holding every permission the new Manifest declares, and none it no longer declares`, async () => {
    const db = openInstallTestDatabase(":memory:");
    try {
      const started: string[] = [], held: string[][] = [];
      const record = (context: PluginStartContext) => { held.push([...context.grants]); };
      const installed = definition(installedVersion, started, { permissions: [READ, KEPT, RETIRED], onStart: record });
      const host = definition(hostVersion, started, { permissions: [READ, WRITE, KEPT, NEWER], onStart: record });
      assert.notEqual(pluginManifestDigest(installed.manifest), pluginManifestDigest(host.manifest));
      const restart = await installThenRestart(db, installed, host, { bundled: true, storedRelease: true });
      const converged = ["artifact:read", "artifact:write", "feature:kept", "feature:newer"];

      assert.deepEqual(restart.before.grants, ["artifact:read", "feature:kept", "feature:retired"], "what the installed build declares");
      assert.deepEqual(restart.report.running, [PLUGIN_ID]);
      assert.deepEqual(restart.runtime.get(restart.installId).grants, converged);
      assert.deepEqual(held.at(-1), converged, "the code that runs holds exactly those");

      const again = await startProcess(db, definition(hostVersion, started, { permissions: [READ, WRITE, KEPT, NEWER], onStart: record }), { bundled: true, archive: [] });
      assert.deepEqual(again.report.failed, [], "the next start of the same build is not a silent grant change");
      assert.deepEqual(again.report.running, [PLUGIN_ID]);
      assert.deepEqual(again.runtime.get(restart.installId).grants, converged);
    } finally {
      db.close();
    }
  });
}

// Whatever the record held before the follow, and whether or not the installed build's stored release is kept, the followed record
// holds every permission the Host build declares.
for (const [label, narrowed, storedRelease] of [
  ["a record that lost a permission is given it back", true, true],
  ["with the installed build's stored release gone", false, false],
] as const) {
  test(`a bundled follow to another build holds every declared permission: ${label}`, async () => {
    const db = openInstallTestDatabase(":memory:");
    try {
      const installed = definition("0.2.0", [], { permissions: [READ, KEPT, RETIRED] });
      const host = definition("0.3.0", [], { permissions: [READ, WRITE, KEPT, NEWER] });
      const first = await startProcess(db, installed, { bundled: true, archive: [] });
      const installId = first.supervisor.state(PLUGIN_ID)!.install_id!;
      await first.runtime.stop(installId, { preserve_enabled: true });
      if (narrowed) first.runtime.grant(installId, ["artifact:read", "feature:retired"]);
      if (!storedRelease) db.exec("DELETE FROM plugin_runtime_release_artifacts");
      const second = await startProcess(db, host, { bundled: true, archive: [installed] });
      assert.deepEqual(second.report.running, [PLUGIN_ID]);
      assert.deepEqual(second.runtime.get(installId).grants, ["artifact:read", "artifact:write", "feature:kept", "feature:newer"]);
    } finally {
      db.close();
    }
  });
}

test("a bundled plugin whose new Manifest declares another permission is granted it", async () => {
  const outcome = async (version: string) => {
    const db = openInstallTestDatabase(":memory:");
    try {
      const installed = definition("0.3.0", [], { build: "A", permissions: [READ] });
      const widened = definition(version, [], { build: "B", permissions: [READ, WRITE] });
      const restart = await installThenRestart(db, installed, widened, { bundled: true, storedRelease: true });
      return { running: restart.report.running, failed: restart.report.failed, grants: restart.runtime.get(restart.installId).grants };
    } finally {
      db.close();
    }
  };
  const upward = await outcome("0.4.0");
  assert.deepEqual(upward, { running: [PLUGIN_ID], failed: [], grants: ["artifact:read", "artifact:write"] }, "a bundled follow grants what the new Manifest declares, as a fresh install would");
  assert.deepEqual(await outcome("0.3.0"), upward);
});

test("PluginRuntime.install with bundled moves the record to the build whatever its content, and keeps what is the installation's rather than the build's", async () => {
  for (const [direction, installedVersion, hostVersion] of [["first", "1.44.0", "0.3.0"], ["second", "0.2.0", "0.3.0"], ["same tag, another build", "0.3.0", "0.3.0"]] as const) {
    const db = openInstallTestDatabase(":memory:");
    try {
      const installed = definition(installedVersion, [], { build: "before", publisherId: "molis-before", entrypoint: "./before.js" });
      const host = definition(hostVersion, [], { build: "after" });
      const earlier = new PluginRuntime(new SqlitePluginRuntimeRepository(db), new NativePluginExecutor(), { owners: HOST_CODE_OWNERS });
      const first = earlier.install({ definition: registerHostCode(installed), deployment: "local" }).install;
      await earlier.start(first.install_id);
      await earlier.stop(first.install_id);
      const switchedOff = earlier.get(first.install_id);
      assert.equal(switchedOff.state, "disabled", direction);

      // The build that follows is another Host process's: one process never holds two implementations of one identity.
      const runtime = new PluginRuntime(new SqlitePluginRuntimeRepository(db), new NativePluginExecutor(), { owners: HOST_CODE_OWNERS });
      const receipt = runtime.install({ definition: registerHostCode(host), deployment: "local" });
      const record = receipt.install;
      assert.equal(receipt.replayed, false, direction);
      assert.equal(record.manifest_digest, pluginManifestDigest(host.manifest), direction);
      assert.equal(record.publisher_id, "fixture", direction);
      assert.equal(record.selected_entrypoint, "./index.js", direction);
      for (const field of ["install_id", "installation_generation", "plugin_id", "deployment", "execution", "state",
        "recovery_count", "last_error_code", "installed_at", "uninstalled_at", "retain_private_data"] as const) {
        assert.deepEqual(record[field], switchedOff[field], `${direction}: ${field} stays`);
      }
      assert.deepEqual(runtime.get(first.install_id), record, `${direction}: the repository holds the record that was returned`);
      assert.equal(runtime.install({ definition: registerHostCode(host), deployment: "local" }).replayed, true, `${direction}: the same build again changes nothing`);
      // The build is what starts, and it starts from the record it was moved onto.
      await runtime.start(first.install_id);
      assert.equal(runtime.get(first.install_id).state, "running", direction);
      await runtime.stop(first.install_id);
    } finally {
      db.close();
    }
  }
});

test("following a bundled build never changes the deployment of an installation", () => {
  const db = openInstallTestDatabase(":memory:");
  try {
    const entrypoints: PluginManifest["entrypoints"] = [{ deployment: "local", entrypoint: "./index.js" }, { deployment: "server", entrypoint: "./server.js" }];
    const runtime = new PluginRuntime(new SqlitePluginRuntimeRepository(db), new NativePluginExecutor(), { owners: HOST_CODE_OWNERS });
    const installed = runtime.install({ definition: registerHostCode(definition("1.0.0", [], { entrypoints })), deployment: "local" }).install;
    assert.throws(() => runtime.install({ definition: registerHostCode(definition("0.3.0", [], { entrypoints })), deployment: "server" }),
      (error: unknown) => (error as { code?: string }).code === "plugin.state_invalid" && /部署环境/.test((error as Error).message));
    assert.deepEqual(runtime.get(installed.install_id), installed, "the refused follow left the record as it was");
  } finally {
    db.close();
  }
});

test("a bundled plugin that could not start on the new build still has no market update pending, while a plugin that is not bundled keeps the update it is offered", async () => {
  for (const bundled of [true, false]) {
    const db = openInstallTestDatabase(":memory:");
    try {
      const installed = definition("1.0.0", []);
      const absent = [{ capability_id: "io.molis.work.absent.v1", version: 1, reason: "nobody provides it" }];
      const next = definition("2.0.0", [], { requires: absent });
      const restart = await installThenRestart(db, installed, next, { bundled, storedRelease: true });
      assert.equal(restart.runtime.get(restart.installId).manifest_digest, pluginManifestDigest(installed.manifest), "the record moves only when the build starts");
      if (bundled) {
        assert.deepEqual(restart.report.running, []);
        assert.equal(restart.report.blocked[0]?.code, "plugin.capability_missing", "the build is blocked by a requirement nobody provides");
        assert.deepEqual(restart.supervisor.upgradeCandidates(), [], "a bundled plugin follows the Host at start: the market has nothing to confirm for it");
      } else {
        assert.deepEqual(restart.supervisor.upgradeCandidates(), [{ plugin_id: PLUGIN_ID, install_id: restart.installId }], "any other plugin is offered the other content as a replacement, and can say yes");
      }
    } finally {
      db.close();
    }
  }
});

// The rules of everything that is not bundled did not change. Until a person confirms it in the market, a changed Manifest is not followed: the stored release of the
// recorded version keeps running, or, without it, the plugin does not start. These are the bodies of the two tests that used to
// pin the same behaviour for bundled entries, with the entries no longer marked bundled.
test("other content is not followed for a plugin that is not bundled: the stored release keeps running, or the plugin does not start", async () => {
  for (const storedRelease of [true, false]) {
    const db = openInstallTestDatabase(":memory:");
    try {
      const started: string[] = [];
      const installedDefinition = definition("1.44.0", started);
      const firstRuntime = new PluginRuntime(new SqlitePluginRuntimeRepository(db), new NativePluginExecutor(), { owners: HOST_CODE_OWNERS });
      const first = new PluginSupervisor(firstRuntime, { releaseArtifacts: new SqlitePluginRuntimeReleaseArtifactRepository(db) });
      await first.start([{ definition: installedDefinition,
        releaseArtifact: { capture: () => "native-1.44", restore: () => installedDefinition } }]);
      const installId = first.state(PLUGIN_ID)?.install_id;
      assert.ok(installId);
      await firstRuntime.stop(installId);
      if (!storedRelease) db.exec("DELETE FROM plugin_runtime_release_artifacts");

      const lowerDefinition = definition("0.3.0", started);
      const restartedRuntime = new PluginRuntime(new SqlitePluginRuntimeRepository(db), new NativePluginExecutor(), { owners: HOST_CODE_OWNERS });
      const restarted = new PluginSupervisor(restartedRuntime, { releaseArtifacts: new SqlitePluginRuntimeReleaseArtifactRepository(db) });
      const report = await restarted.start([{ definition: lowerDefinition,
        releaseArtifact: { capture: () => "native-0.3", restore: source => source === "native-1.44" ? installedDefinition : lowerDefinition } }]);

      assert.equal(restartedRuntime.get(installId).manifest_digest, pluginManifestDigest(installedDefinition.manifest), "the install record keeps the content it was installed from");
      // Decision 70: no version order; the other content is a replacement the person may confirm, never followed on its own.
      assert.deepEqual(restarted.upgradeCandidates(), [{ plugin_id: PLUGIN_ID, install_id: installId }], "other content is offered as a replacement");
      assert.ok(!started.includes("0.3.0"), "the lower Manifest's code never runs");
      if (storedRelease) {
        assert.deepEqual(report.running, [PLUGIN_ID], "no error: the old code keeps running");
        assert.equal(restarted.manifest(PLUGIN_ID)?.name, installedDefinition.manifest.name);
        assert.equal(started.at(-1), "1.44.0");
      } else {
        assert.deepEqual(report.running, []);
        assert.equal(report.failed[0]?.code, "plugin.release_artifact_missing");
      }
    } finally {
      db.close();
    }
  }
});

test("BRC-06 · a changed Manifest can only restore an intact stored release for a plugin that is not bundled", async () => {
  for (const storedRelease of ["intact", "missing", "tampered"] as const) {
    const db = openInstallTestDatabase(":memory:");
    try {
      const started: string[] = [];
      const buildA = definition("0.3.0", started, { build: "A" });
      const buildB = definition("0.3.0", started, { build: "B" });
      assert.notEqual(pluginManifestDigest(buildA.manifest), pluginManifestDigest(buildB.manifest), "one field of the Manifest differs");
      const firstRuntime = new PluginRuntime(new SqlitePluginRuntimeRepository(db), new NativePluginExecutor(), { owners: HOST_CODE_OWNERS });
      const first = new PluginSupervisor(firstRuntime, { releaseArtifacts: new SqlitePluginRuntimeReleaseArtifactRepository(db) });
      await first.start([{ definition: buildA, releaseArtifact: { capture: () => "native-A", restore: () => buildA } }]);
      const installId = first.state(PLUGIN_ID)?.install_id;
      assert.ok(installId);
      await firstRuntime.stop(installId);
      if (storedRelease === "missing") db.exec("DELETE FROM plugin_runtime_release_artifacts");
      if (storedRelease === "tampered") db.exec(`UPDATE plugin_runtime_release_artifacts
        SET artifact_json = json_set(artifact_json, '$.manifest.name', 'Tampered release')`);

      const restartedRuntime = new PluginRuntime(new SqlitePluginRuntimeRepository(db), new NativePluginExecutor(), { owners: HOST_CODE_OWNERS });
      const restarted = new PluginSupervisor(restartedRuntime, { releaseArtifacts: new SqlitePluginRuntimeReleaseArtifactRepository(db) });
      const restored: string[] = [];
      const report = await restarted.start([{ definition: buildB,
        releaseArtifact: { capture: () => "native-B", restore: source => { restored.push(source); return source === "native-A" ? buildA : buildB; } } }]);

      const record = restartedRuntime.get(installId);
      assert.equal(record.manifest_digest, pluginManifestDigest(buildA.manifest), "the record keeps the digest of the build it was installed from");
      // docs/releases/CHECKLIST.md 4.5 finds this by comparing the record's digest with the build's.
      assert.deepEqual(installedRecordsAsChecked(db), [[PLUGIN_ID, pluginManifestDigest(buildA.manifest)]]);
      assert.equal(new SqlitePluginRuntimeReleaseArtifactRepository(db).get(PLUGIN_ID, pluginManifestDigest(buildB.manifest)), null,
        "the changed build was never directly usable, so its release was not stored");
      assert.deepEqual(restarted.upgradeCandidates(), [{ plugin_id: PLUGIN_ID, install_id: installId }], "other content is offered as a replacement (decision 70)");
      assert.ok(!started.includes("0.3.0 B"), "the changed build's code never runs");
      if (storedRelease === "intact") {
        assert.deepEqual(report.running, [PLUGIN_ID], "no error: the old build keeps running");
        assert.deepEqual(restored, ["native-A"]);
        assert.equal(restarted.manifest(PLUGIN_ID)?.name, "Release fixture 0.3.0 A");
        assert.equal(started.at(-1), "0.3.0 A");
      } else {
        assert.deepEqual(restored, [], "the archive is rejected before its code is restored");
        assert.deepEqual(report.running, []);
        assert.equal(report.failed[0]?.code, "plugin.release_artifact_missing");
      }
    } finally {
      db.close();
    }
  }
});

test("PluginRuntime.install without bundled refuses any other content: it is a replacement to confirm", () => {
  const db = openInstallTestDatabase(":memory:");
  try {
    const runtime = new PluginRuntime(new SqlitePluginRuntimeRepository(db), new NativePluginExecutor(), { owners: HOST_CODE_OWNERS });
    const refusal = (candidate: PluginDefinition) => {
      try { runtime.install({ definition: candidate, deployment: "local" }); return undefined; }
      catch (error) { return (error as { code?: string }).code; }
    };
    runtime.install({ definition: definition("0.3.0", [], { build: "A" }), deployment: "local" });
    assert.equal(refusal(definition("0.2.0", [])), "plugin.upgrade_required", "other content needs the person's confirmation in the market");
    assert.equal(refusal(definition("0.3.0", [], { build: "B" })), "plugin.upgrade_required", "a one-field change is other content too");
    assert.equal(runtime.list()[0]?.manifest_digest, pluginManifestDigest(definition("0.3.0", [], { build: "A" }).manifest), "nothing moved");
    assert.equal(runtime.list()[0]?.manifest_digest, pluginManifestDigest(definition("0.3.0", [], { build: "A" }).manifest));
  } finally {
    db.close();
  }
});

// The query docs/releases/CHECKLIST.md 4.5 tells the releaser to run on a project database, read out of the checklist itself.
function checklistInstalledRecordsQuery(): string {
  const checklist = readFileSync(new URL("../docs/releases/CHECKLIST.md", import.meta.url), "utf8");
  const query = checklist.match(/SELECT json_extract\(record_json,'\$\.plugin_id'\)[^`]*FROM plugin_runtime_installs;/)?.[0];
  assert.ok(query, "the checklist carries the installed-record query");
  return query;
}

/** What that query returns on a project database: plugin id and digest of each installation record (the query's version column is gone). */
function installedRecordsAsChecked(db: SqliteDatabase): unknown[][] {
  return db.prepare(checklistInstalledRecordsQuery()).all().map(row => { const [id, , digest] = Object.values(row as Record<string, unknown>); return [id, digest]; });
}

function restartedRepositoryCount(repository: SqlitePluginRuntimeReleaseArtifactRepository): number {
  return repository.list(PLUGIN_ID).length;
}

/** What a build does on start: read the note an earlier build left in the install's private storage, then leave its own. */
function remember(owner: SqlitePluginPrivateStorage, seen: Array<string | null>) {
  return (context: PluginStartContext, manifest: PluginManifest, label: string) => {
    const storage = owner.forPlugin(context, manifest);
    seen.push(storage.get("note"));
    storage.set("note", `written by ${label}`);
  };
}

interface HostProcess {
  runtime: PluginRuntime;
  supervisor: PluginSupervisor;
  report: PluginSupervisorReport;
  /** The release sources this process's Supervisor was asked to restore. */
  restored: string[];
}

/**
 * One Host process over a project database: a fresh Runtime and Supervisor, the way a restart builds them, started with the
 * one entry the build carries. `archive` is every definition an earlier process stored a release of, which `restore` can return.
 */
async function startProcess(db: SqliteDatabase, candidate: PluginDefinition,
  options: { bundled: boolean; archive: PluginDefinition[] }): Promise<HostProcess> {
  const restored: string[] = [];
  const label = (definition: PluginDefinition) => `native-${definition.manifest.name}-${pluginManifestDigest(definition.manifest).slice(0, 8)}`;
  const runtime = new PluginRuntime(new SqlitePluginRuntimeRepository(db), new NativePluginExecutor(), { owners: options.bundled ? ownersOf([candidate, ...options.archive]) : ISOLATED_OWNERS });
  const supervisor = new PluginSupervisor(runtime, { releaseArtifacts: new SqlitePluginRuntimeReleaseArtifactRepository(db) });
  const report = await supervisor.start([{
    definition: candidate,
    releaseArtifact: {
      capture: () => label(candidate),
      restore: source => {
        restored.push(source);
        const found = [...options.archive, candidate].find(definition => label(definition) === source);
        if (!found) throw new Error(`no release stored as ${source}`);
        return found;
      },
    },
  }]);
  return { runtime, supervisor, report, restored };
}

interface Restart extends HostProcess {
  installId: string;
  /** The record as the first process left it. */
  before: PluginInstanceRecord;
}

/**
 * A Host process starts `installed` and shuts down normally; the next process starts `candidate` over the same database.
 * `storedRelease: false` is a database whose stored releases are gone.
 */
async function installThenRestart(db: SqliteDatabase, installed: PluginDefinition, candidate: PluginDefinition,
  options: { bundled: boolean; storedRelease: boolean }): Promise<Restart> {
  const first = await startProcess(db, installed, { bundled: options.bundled, archive: [] });
  const installId = first.supervisor.state(PLUGIN_ID)?.install_id;
  assert.ok(installId, "the first process installed and started the plugin");
  await first.runtime.stop(installId, { preserve_enabled: true });
  const before = first.runtime.get(installId);
  if (!options.storedRelease) db.exec("DELETE FROM plugin_runtime_release_artifacts");
  return { installId, before, ...await startProcess(db, candidate, { bundled: options.bundled, archive: [installed] }) };
}

// `tag` names a build: it is in the plugin's name (so another tag is another Manifest digest) and in what the start records.
// `variant` makes a second build under the same tag: another name, the build tag the start records, and optionally another permission
// list, publisher, entrypoints, requirements, or something to do on start.
function definition(
  tag: string,
  started: string[],
  variant?: {
    build?: string;
    permissions?: PluginManifest["permissions"];
    publisherId?: string;
    entrypoint?: string;
    entrypoints?: PluginManifest["entrypoints"];
    requires?: PluginManifest["requires"];
    onStart?: (context: PluginStartContext, manifest: PluginManifest, label: string) => void;
  },
): PluginDefinition {
  const label = variant?.build ? `${tag} ${variant.build}` : tag;
  const manifest: PluginManifest = {
    plugin_uuid: PLUGIN_ID,
    name: `Release fixture ${label}`,
    kind: "app",
    publisher: { publisher_id: variant?.publisherId ?? "fixture" },
    entrypoints: variant?.entrypoints ?? [{ deployment: "local", entrypoint: variant?.entrypoint ?? "./index.js" }],
    permissions: variant?.permissions ?? [],
    capabilities: { provides: []},
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
    ...(variant?.requires ? { requires: variant.requires } : {}),
  };
  return {
    manifest,
    async start(context) {
      started.push(label);
      variant?.onStart?.(context, manifest, label);
      return { kind: "app", views: [] };
    },
  };
}

test("readPluginReleaseManifest memoizes per DB write stamp and invalidates immediately on same-connection and cross-connection writes (C-10/C-12)", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { DatabaseSync } = await import("node:sqlite");
  const {
    PLUGIN_RELEASE_ARTIFACTS_SCHEMA_SQL,
    SqlitePluginRuntimeReleaseArtifactRepository,
    createPluginRuntimeReleaseArtifact,
    readPluginReleaseManifest,
  } = await import("@molis-ai/molis-work-plugin-runtime");
  const dir = mkdtempSync(join(tmpdir(), "release-manifest-cache-"));
  const file = join(dir, "releases.db");
  const db = new DatabaseSync(file);
  const external = new DatabaseSync(file);
  try {
    db.exec("PRAGMA journal_mode = WAL;" + PLUGIN_RELEASE_ARTIFACTS_SCHEMA_SQL);
    const def = definition("cache-v1", []);
    const artifact = createPluginRuntimeReleaseArtifact(def.manifest);
    new SqlitePluginRuntimeReleaseArtifactRepository(db).save(artifact);
    const rec = { plugin_id: artifact.plugin_id, manifest_digest: artifact.manifest_digest };

    const first = readPluginReleaseManifest(db, rec);
    const second = readPluginReleaseManifest(db, rec);
    assert.ok(first);
    assert.strictEqual(second, first, "unchanged DB stamp returns the memoized frozen manifest");
    assert.equal(Object.isFrozen(first), true);

    // Cross-connection tamper must invalidate immediately via PRAGMA data_version (C-10/C-12).
    external.prepare("UPDATE plugin_runtime_release_artifacts SET artifact_json = ? WHERE plugin_id = ?").run("{}", rec.plugin_id);
    assert.throws(() => readPluginReleaseManifest(db, rec));

    // Restore valid row from external connection and confirm fresh read succeeds.
    external.prepare("UPDATE plugin_runtime_release_artifacts SET artifact_json = ? WHERE plugin_id = ?").run(JSON.stringify(artifact), rec.plugin_id);
    const restored = readPluginReleaseManifest(db, rec);
    assert.equal(restored?.name, def.manifest.name);

    // Same-connection delete must invalidate immediately via total_changes().
    db.exec("DELETE FROM plugin_runtime_release_artifacts");
    assert.equal(readPluginReleaseManifest(db, rec), null);
  } finally {
    external.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
