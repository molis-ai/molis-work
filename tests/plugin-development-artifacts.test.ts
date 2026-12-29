import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { runLocalPluginDevelopment } from "@molis-ai/molis-work-app-local-host";
import {
  bindProjectArtifacts, DEMO_PROJECT_ID, LocalProjectDatabase, openProjectVersionStores, pluginInstallRecords, runPluginDevelopment,
  seedDemoBoard,
} from "@molis-ai/molis-work-app-local-host/testing";
import { CODING_REPORT_TYPE } from "@molis-ai/molis-work-plugin-coding";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { SqlitePluginPrivateStorage, SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { homeSqlitePath, openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { libraryBodyOf, ownerLineId } from "@molis-ai/molis-work-module-artifacts";
import { MEMORY_LEDGER_STORE } from "@molis-ai/molis-work-service-memory";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { writeSavedResultsPlugin } from "./fixtures/saved-results.js";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { withBody } from "./fixtures/artifacts.js";

// `molis-work plugin dev` lists the 成果 versions the run's plugin published. A personal 成果 belongs to the Home's person whoever
// produced it (specs/artifact-positioning, 2026-10-07), so the run is told apart by the producing actor in `created_by`, not by owner.
const root = dirname(dirname(fileURLToPath(import.meta.url)));

/** A plugin whose one poll publishes a 成果, as its author has it on disk. */
function writeSample(sample: string): string {
  const pluginId = writeSavedResultsPlugin(sample, randomUUID());
  mkdirSync(join(sample, "node_modules/@molis-ai"), { recursive: true });
  symlinkSync(join(root, "packages/plugin-sdk"), join(sample, "node_modules/@molis-ai/molis-work-plugin-sdk"), "dir");
  symlinkSync(join(root, "packages/contracts"), join(sample, "node_modules/@molis-ai/molis-work-contracts"), "dir");
  return pluginId;
}

test("W3-07-6-01: plugin dev lists the 成果 versions the plugin published although the person owns them", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-plugin-dev-artifacts-"));
  try {
    const sample = join(directory, "sample");
    writeSample(sample);
    const manifest = JSON.parse(readFileSync(join(sample, "manifest.json"), "utf8")) as { permissions: Array<{ permission: string }> };
    const run = () => runLocalPluginDevelopment({ directory: sample, state_directory: join(directory, "state"),
      grants: manifest.permissions.map(value => value.permission) });

    const first = await run();
    assert.equal(first.poll.ok, true);
    assert.equal(first.artifacts.length, 1, "the version the plugin published is listed");
    assert.deepEqual([first.artifacts[0].owner_actor_id, first.artifacts[0].created_by], [LOCAL_PERSON_ACTOR_ID, "local-plugin-developer"]);
    // The sample keeps its result itself (`services.fixedVersions`): the 成果库 lists a reference to the plugin's own version, by its UUID.
    assert.deepEqual([first.artifacts[0].content_kind, first.artifacts[0].content_ref, first.artifacts[0].payload], ["reference", first.artifacts[0].version_uuid, null]);

    // Versions from earlier runs on the same development state stay listed.
    const second = await run();
    assert.deepEqual(second.artifacts.map(value => value.version).sort(), [1, 2]);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});


// A3-DEV-01: this complete developer-door path reaches the Host's fixed-version service first (it keeps only types the Manifest produces). It does
// not prove declaredOnly rejected it.
test("W3-07-6-01 A3-DEV-01: Runtime refuses an undeclared development publication before the version owner", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-plugin-dev-undeclared-"));
  try {
    const sample = join(directory, "sample");
    const pluginId = writeSample(sample);
    const manifest = JSON.parse(readFileSync(join(sample, "manifest.json"), "utf8")) as { permissions: Array<{ permission: string }>; artifacts: { produces: Array<{ artifact_type_id: string; schema_version: number }> } };
    const produced = manifest.artifacts.produces[0]!;
    const source = readFileSync(join(sample, "index.mjs"), "utf8");
    writeFileSync(join(sample, "index.mjs"), source.replace("const resultType = manifest.artifacts.produces[0];", `const resultType = ${JSON.stringify(produced)};`));
    // The Manifest produces the type at another schema version than the one the code fixes.
    manifest.artifacts.produces = [{ ...produced, schema_version: produced.schema_version + 1 }];
    writeFileSync(join(sample, "manifest.json"), JSON.stringify(manifest));
    const run = () => runLocalPluginDevelopment({ directory: sample, state_directory: join(directory, "state"),
      grants: manifest.permissions.map(value => value.permission) });
    await assert.rejects(run(), { code: "actions.forbidden", text_key: "common.error.forbidden" });
    const file = join(directory, "state", "development.db");
    assert.equal(existsSync(file), true, "inspect the actual developer state, not a new empty database");
    const store = new LocalProjectDatabase(file);
    try {
      const versions = openProjectVersionStores(store);
      assert.deepEqual(versions.artifacts.query.listArtifacts("plugin-development"), []);
      // The run's installation is kept in the development state's Home install table (batch 109), not in its library.
      const installs = openTestSqlite(homeSqlitePath(join(directory, "state", "home"), "home"));
      const installed = (() => {
        try { return new SqlitePluginRuntimeRepository(installs).list().filter(row => row.plugin_id === pluginId); } finally { installs.close(); }
      })();
      assert.equal(installed.length, 1);
      assert.equal(installed[0].state, "uninstalled");
      assert.deepEqual(versions.artifacts.query.listArtifactVersions("plugin-development", ownerLineId(pluginId, "counter", "sample")), []);
    } finally { store.close(); }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

// Public Host ports with real SQLite owners, ActionService, private storage and a real polling source. No simulated declaration
// view: every new test receives the view made by runPluginDevelopment for the installation it actually creates.
async function developmentRig(directory: string, failure?: "start" | "stop") {
  let store: LocalProjectDatabase | undefined;
  try {
    const sample = join(directory, "sample");
    writeSample(sample);
    if (failure) {
      const file = join(sample, "index.mjs"), source = readFileSync(file, "utf8");
      const needle = failure === "start" ? "async start(context) {" : "definePlugin({";
      assert.ok(source.includes(needle));
      writeFileSync(file, source.replace(needle, failure === "start" ? 'async start(context) { throw new Error("development start failed");'
        : 'definePlugin({ async stop() { throw new Error("development stop failed"); },'));
    }
    const manifest = JSON.parse(readFileSync(join(sample, "manifest.json"), "utf8")) as PluginManifest;
    const file = join(directory, "project.db");
    seedDemoBoard(file);
    store = new LocalProjectDatabase(file);
    const versions = openProjectVersionStores(store);
    // A Home-less library's installations are kept in the install store beside it (batch 109).
    const repository = pluginInstallRecords(store.db), privateStorage = new SqlitePluginPrivateStorage(store.db);
    const actions = pluginActions(store, DEMO_PROJECT_ID), ui = new UiHost();
    const options = { project_id: DEMO_PROJECT_ID, actor_id: "local-plugin-developer", repository, ...versions, actions, ui,
      projectLibrary: { db: store.db, path: file },
      privateStorageFor: (context, declaration) => privateStorage.forPlugin(context, declaration),
      deleteInstallationData: (id: string) => privateStorage.deleteInstallationData(id) } satisfies Parameters<typeof runPluginDevelopment>[1];
    const input = { directory: sample, project_id: DEMO_PROJECT_ID, grants: manifest.permissions.map(value => value.permission) };
    return { manifest, store, versions, repository, actions, ui, input, options };
  } catch (error) {
    store?.close();
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

test("W3-07-6-01 A3-DEV-02: the real development installation view makes the version owner refuse undeclared types", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-dev-owner-layer-"));
  const rig = await developmentRig(directory);
  let bound = 0, released = 0, readsAfterRelease = 0;
  // A 成果 is a reference to its body (batch 111-3b): the body of the one the owner accepts is kept in the directory's asset store first, since the
  // trusted owner entry below runs inside the synchronous binding callback; a refused one is never kept.
  const body = (id: string, version_uuid: string) => libraryBodyOf({ project_id: DEMO_PROJECT_ID, version_uuid, artifact_id: id }, { title: "Owner boundary" });
  const declared = randomUUID();
  await openAssetBlobStore(directory).put(body("owner-declared", declared).asset);
  const write = (type: string, id: string, version_uuid: string = randomUUID()) => rig.versions.artifacts.commands.registerVersion({ project_id: DEMO_PROJECT_ID,
    actor_id: rig.options.actor_id, artifact_id: id, version: 1, version_uuid, artifact_type_id: type, schema_version: 1,
    producer: { plugin_id: rig.manifest.plugin_uuid },
    content: body(id, version_uuid).content, title: "Owner boundary", media_type: "application/json",
    origin: { kind: "pinned", subject: { kind: "item", id }, revision: "1" } });
  try {
    const result = await runPluginDevelopment(rig.input, { ...rig.options, bindInstallation: view => {
      bound++;
      assert.deepEqual(view.knownPluginIds(), [rig.manifest.plugin_uuid]);
      assert.deepEqual(view.effectiveManifests().map(value => [value.plugin_uuid, value.artifacts.produces]),
        [[rig.manifest.plugin_uuid, rig.manifest.artifacts.produces]]);
      assert.equal(rig.repository.list()[0].state, "installed");
      const unbind = bindProjectArtifacts(rig.store.db, {
        ...view,
        effectiveManifests: () => {
          if (released) readsAfterRelease++;
          return view.effectiveManifests();
        },
      });
      try {
        const before = rig.store.eventCursor(DEMO_PROJECT_ID);
        assert.deepEqual(rig.versions.artifacts.query.listArtifacts(DEMO_PROJECT_ID), []);
        // Direct trusted owner entry deliberately isolates A3. A plugin-facing publish of this type would be refused earlier
        // by the Runtime client, so this assertion does not claim that an undeclared publication passed through that client.
        assert.throws(() => write("example.undeclared", "owner-refused"), { code: "artifacts.artifact.type_undeclared",
          kind: "invalid", text_key: "common.error.invalid",
          details: { artifact_type_id: "example.undeclared", producer_plugin_id: rig.manifest.plugin_uuid } });
        assert.deepEqual(rig.versions.artifacts.query.listArtifacts(DEMO_PROJECT_ID), []);
        assert.deepEqual(rig.versions.artifacts.query.listArtifactVersions(DEMO_PROJECT_ID, "owner-refused"), []);
        assert.equal(rig.store.eventCursor(DEMO_PROJECT_ID), before, "A3 refusal records no version or business event");
        const { artifact } = write(rig.manifest.artifacts.produces[0].artifact_type_id, "owner-declared", declared);
        assert.deepEqual(withBody(directory, rig.versions.artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, { version_uuid: artifact.version_uuid }))?.payload,
          { title: "Owner boundary" }, "the same real owner accepts this run's legitimate declaration");
      } catch (error) { unbind(); throw error; }
      return () => {
        released++;
        assert.equal(rig.repository.list()[0].state, "uninstalled", "uninstall happens before releasing the bound view");
        assert.deepEqual(view.effectiveManifests(), []);
        unbind();
      };
    } });
    assert.equal(result.poll.ok, true);
    assert.deepEqual([bound, released], [1, 1]);
    assert.throws(() => write(rig.manifest.artifacts.produces[0].artifact_type_id, "after-release"), {
      code: "artifacts.artifact.type_undeclared",
      kind: "invalid", text_key: "common.error.invalid",
      details: { artifact_type_id: rig.manifest.artifacts.produces[0].artifact_type_id, producer_plugin_id: rig.manifest.plugin_uuid },
    });
    assert.equal(readsAfterRelease, 0, "the view was actually removed, not merely made ineffective");
    assert.deepEqual(rig.versions.artifacts.query.listArtifactVersions(DEMO_PROJECT_ID, "after-release"), []);
  } finally { rig.store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("W3-07-6-01 A3-DEV-03: a throwing binding callback preserves its error and uninstalls before any plugin effects", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-dev-bind-failure-"));
  const rig = await developmentRig(directory), expected = new Error("development installation binding failed");
  let captured: Parameters<NonNullable<Parameters<typeof runPluginDevelopment>[1]["bindInstallation"]>>[0] | undefined;
  try {
    await assert.rejects(runPluginDevelopment(rig.input, { ...rig.options, bindInstallation: view => {
      captured = view;
      assert.equal(rig.repository.list()[0].state, "installed", "installation actually happened before the callback failed");
      assert.equal(view.effectiveManifests()[0].plugin_uuid, rig.manifest.plugin_uuid);
      throw expected; // No release function was acquired; cleanup must not invent one.
    } }), error => error === expected);
    assert.ok(captured);
    assert.equal(rig.repository.list()[0].state, "uninstalled");
    assert.deepEqual(captured.effectiveManifests(), []);
    assert.deepEqual(rig.versions.artifacts.query.listArtifacts(DEMO_PROJECT_ID), []);
    assert.deepEqual(rig.ui.list(), []);
    assert.deepEqual(rig.actions.registry.registry.descriptors(), []);
    const reopened = new LocalProjectDatabase(join(directory, "project.db"));
    try {
      assert.equal(pluginInstallRecords(reopened.db).list()[0].state, "uninstalled", "the cleanup survives reopening the real installation owner");
      assert.deepEqual(openProjectVersionStores(reopened).artifacts.query.listArtifacts(DEMO_PROJECT_ID), []);
    } finally { reopened.close(); }
  } finally { rig.store.close(); rmSync(directory, { recursive: true, force: true }); }
});

for (const failure of [undefined, "start", "stop"] as const) {
  test(`W3-07-6-01 A3-DEV-03: uninstall precedes one release on ${failure ?? "success"}`, async () => {
    const directory = mkdtempSync(join(tmpdir(), "molis-dev-release-order-"));
    const rig = await developmentRig(directory, failure), order: string[] = [];
    try {
      const result = runPluginDevelopment(rig.input, { ...rig.options, bindInstallation: view => {
        order.push(`bind:${rig.repository.list()[0].state}`);
        const unbind = bindProjectArtifacts(rig.store.db, view);
        return () => { order.push(`release:${rig.repository.list()[0].state}`); unbind(); };
      } });
      if (failure) await assert.rejects(result, (error: unknown) => error instanceof ActionError && error.code === "plugin.executor_failed");
      else assert.equal((await result).poll.ok, true);
      const state = failure === "stop" ? "crashed" : "uninstalled";
      assert.deepEqual(order, ["bind:installed", `release:${state}`]);
      assert.equal(rig.repository.list()[0].state, state);
      assert.deepEqual(rig.ui.list(), []);
      assert.deepEqual(rig.actions.registry.registry.descriptors(), []);
      assert.equal(rig.versions.artifacts.query.listArtifacts(DEMO_PROJECT_ID).length, failure === "start" ? 0 : 1,
        "start failure stores nothing; success and failed uninstall keep the published version under the existing retention contract");
    } finally { rig.store.close(); rmSync(directory, { recursive: true, force: true }); }
  });
}

test("W3-07-6-01: nonempty and unsupported development state are refused before loading code", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-dev-state-refusal-"));
  try {
    const ordinary = join(directory, "ordinary"), marked = join(directory, "marked"); mkdirSync(ordinary); mkdirSync(marked);
    writeFileSync(join(ordinary, "keep.txt"), "preserve this ordinary directory");
    writeFileSync(join(marked, ".molis-work-plugin-development.json"), JSON.stringify({ kind: "foreign", schema_version: 1 }));
    // #2053 reads the language files before it touches the state directory, so the door needs a plugin to read. This copy has no
    // entrypoint yet: if the state-directory refusal ever moved after loading code, the load would fail first and the two
    // refusals below would stop matching, so they still prove the state directory is checked before any plugin code runs.
    const plugin = join(directory, "plugin");
    mkdirSync(plugin);
    for (const file of ["manifest.json", "package.json", "locales", "prompts"]) cpSync(join(root, "examples/plugin-sample", file), join(plugin, file), { recursive: true });
    mkdirSync(join(plugin, "node_modules/@molis-ai"), { recursive: true });
    symlinkSync(join(root, "packages/plugin-sdk"), join(plugin, "node_modules/@molis-ai/molis-work-plugin-sdk"), "dir");
    const input = { directory: plugin, grants: [] };
    await assert.rejects(runLocalPluginDevelopment({ ...input, state_directory: ordinary }), { code: "host.plugin_development_directory_occupied", text_key: "workbench.local.error.development-occupied", details: { state_directory: ordinary } });
    await assert.rejects(runLocalPluginDevelopment({ ...input, state_directory: marked }), { code: "host.plugin_development_directory_unsupported", text_key: "workbench.local.error.development-unsupported", details: { state_directory: marked } });
    assert.equal(readFileSync(join(ordinary, "keep.txt"), "utf8"), "preserve this ordinary directory");
    assert.equal(existsSync(join(ordinary, "development.db")), false); assert.equal(existsSync(join(marked, "development.db")), false);
    // The valid-state case goes on to open the Host and may load the plugin, so it gets the entrypoint.
    cpSync(join(root, "examples/plugin-sample/index.mjs"), join(plugin, "index.mjs"));
    // #1064: a valid developer-state marker does not adopt unknown pre-existing Home contents.
    const owned = join(directory, "owned"), home = join(owned, "home"); mkdirSync(home, { recursive: true });
    writeFileSync(join(owned, ".molis-work-plugin-development.json"), JSON.stringify({ kind: "molis-work-plugin-development", schema_version: 1 }));
    writeFileSync(join(home, "keep.txt"), "unadopted Home");
    await assert.rejects(runLocalPluginDevelopment({ ...input, state_directory: owned }), { code: "memory.unavailable" });
    assert.equal(readFileSync(join(home, "keep.txt"), "utf8"), "unadopted Home");
    assert.equal(existsSync(homeSqlitePath(home, MEMORY_LEDGER_STORE)), false, "no automatic adoption ledger was written");
    assert.equal(existsSync(join(owned, "development.db")), false);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

// S-82 (User 2026-12-08 ruling, Decision 70): artifact types are scoped by `(plugin_uuid, artifact_type_id)`, so a development plugin declaring a shipped type under its own UUID runs cleanly.
test("RAC-417 S-82 a development plugin declaring a shipped artifact type under its own UUID runs cleanly without cross-UUID conflict", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-plugin-dev-owned-type-"));
  try {
    const sample = join(directory, "sample");
    mkdirSync(sample);
    for (const file of ["index.mjs", "package.json", "locales", "prompts"]) cpSync(join(root, "examples/plugin-sample", file), join(sample, file), { recursive: true });
    const manifest = JSON.parse(readFileSync(join(root, "examples/plugin-sample/manifest.json"), "utf8")) as {
      permissions: Array<{ permission: string }>; artifacts: { produces: Array<{ artifact_type_id: string }>; consumes: Array<{ artifact_type_id: string }> } };
    manifest.artifacts.produces[0]!.artifact_type_id = CODING_REPORT_TYPE;
    manifest.artifacts.consumes = [];
    writeFileSync(join(sample, "manifest.json"), JSON.stringify(manifest));
    mkdirSync(join(sample, "node_modules/@molis-ai"), { recursive: true });
    symlinkSync(join(root, "packages/plugin-sdk"), join(sample, "node_modules/@molis-ai/molis-work-plugin-sdk"), "dir");
    const result = await runLocalPluginDevelopment({ directory: sample, state_directory: join(directory, "state"),
      grants: manifest.permissions.map(value => value.permission) });
    assert.equal(result.health.ok, true);
    assert.equal(result.poll.ok, true);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
