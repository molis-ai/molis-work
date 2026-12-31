import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginInputGroupDeclaration, PluginInputPortDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-wiring";
import { FILE_SNAPSHOT_SCHEMA_VERSION, FILE_SNAPSHOT_TYPE } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime/testing";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { DEMO_PROJECT_ID, LocalProjectDatabase, bindDeclaredDefaults, createPluginPlatform, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { createCodingPlugin } from "@molis-ai/molis-work-plugin-coding";
import { createDiffPlugin } from "@molis-ai/molis-work-plugin-diff";
import { createGitPlugin } from "@molis-ai/molis-work-plugin-git";
import { snapshotReaderPlugin } from "./fixtures/snapshot-reader-plugin.js";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { SNAPSHOT_SOURCE, snapshotSourcePlugin } from "./fixtures/snapshot-source-plugin.js";
import { preinstalledEntry, standInConsents } from "./fixtures/preinstalled-fixture.js";

/**
 * W4-03 (BL-087, D-04 A): an input port's default source is declared in its own plugin's Manifest (`default_source`, and a
 * default input group), and the Host binds what the running plugins declare. There is no list of names in the Host: a plugin the
 * old table never named gets its default the same way as Coding's family, and only where nothing was chosen. A default applies
 * on a standing agreement in the consent ledger (installing the application agrees for the plugins it preinstalls, 129-6 ②): a plugin
 * nobody agreed for is read as if it declared none (tests/security-invariants-default-consent.test.ts holds the agreement rules). The test
 * plugins standing for preinstalled ones get the consents that install gives (`standInConsents`).
 */

/** A plugin that hands on snapshots, started by the Host like any of its own (the retired Files plugin was the one before). */
const FILES = SNAPSHOT_SOURCE.plugin_id;
const PROBE = "b5eac135-88f5-4316-b5b3-682fbf9f1817";

function probe(inputs: PluginInputPortDeclaration[], groups?: PluginInputGroupDeclaration[], pluginId = PROBE): PluginDefinition {
  const manifest: PluginManifest = { plugin_uuid: pluginId, name: "字数",
    publisher: { publisher_id: "molis" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [{ permission: "artifact:read", reason: "读绑来的快照" }], capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [{ artifact_type_id: FILE_SNAPSHOT_TYPE, schema_version: FILE_SNAPSHOT_SCHEMA_VERSION }] }, ui: { contributions: [] },
    ports: { inputs, outputs: [], ...(groups ? { input_groups: groups } : {}) } };
  return { manifest, async start() { return { views: [] }; } };
}
const snapshotPort = (port: string, default_source?: PluginInputPortDeclaration["default_source"]): PluginInputPortDeclaration =>
  ({ port, artifact_type_id: FILE_SNAPSHOT_TYPE, schema_version: FILE_SNAPSHOT_SCHEMA_VERSION, optional: true, ...(default_source ? { default_source } : {}) });

function project(run: (platform: ReturnType<typeof createPluginPlatform>, consents: MemoryPluginConsentLedger) => Promise<void>) {
  return async () => {
    const directory = mkdtempSync(join(tmpdir(), "plugin-default-bindings-"));
    const file = join(directory, "board.db");
    seedDemoBoard(file);
    const store = new LocalProjectDatabase(file), consents = new MemoryPluginConsentLedger();
    const platform = createPluginPlatform({ actions: pluginActions(store, DEMO_PROJECT_ID), project_id: DEMO_PROJECT_ID, actor_id: "tester", db: store.db,
      artifacts: new ArtifactsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }),
      processItems: new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }),
      ui: new UiHost(), home: null, consents, privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }) });
    try { await run(platform, consents); } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
  };
}

const port = (platform: ReturnType<typeof createPluginPlatform>, pluginId: string, name: string) =>
  platform.wiring.view().plugins.find(plugin => plugin.plugin_id === pluginId)?.ports.find(item => item.port === name);
// Plugins are named by their UUIDs (batch 113 W1-c); the rows below read them by the names their packages give them.
const SHORT = new Map([[createCodingPlugin(), "coding"], [createGitPlugin(), "git"], [createDiffPlugin(), "diff"]].map(([definition, name]) =>
  [(definition as PluginDefinition).manifest.plugin_uuid, name as string]));
const short = (id: string) => SHORT.get(id) ?? id;
const defaults = (platform: ReturnType<typeof createPluginPlatform>) => platform.wiring.view().plugins.flatMap(plugin => plugin.ports
  .filter(item => item.origin === "default" && item.source).map(item => `${short(plugin.plugin_id)}.${item.port} ← ${short(item.source!.source_plugin_id)}.${item.source!.source_port}`)).sort();

test("W4-03-01 Coding's family is wired from its own Manifests, and Diff's snapshots group is its declared default", project(async (platform, consents) => {
  // As the Home's reconciliation leaves them: every one is preinstalled. The snapshot reader is a test fixture standing for a preinstalled
  // plugin whose required input defaults to the platform's materials.
  await platform.start([preinstalledEntry(platform, createCodingPlugin()), preinstalledEntry(platform, createGitPlugin()),
    ...standInConsents(consents, [snapshotReaderPlugin()]), preinstalledEntry(platform, createDiffPlugin())]);
  bindDeclaredDefaults(platform, DEMO_PROJECT_ID, "tester");
  // The rows of the table this replaced (apps/local-host/src/workspace-plugin-bindings.ts before W4-03), less Coding's six inputs:
  // what the person brings into a round is now picked from project knowledge (specs/project-knowledge PMAT-18), not wired. Snapshots come
  // from the platform's materials service since Files retired (specs/batch-06-shared-tools §3, BSH-06).
  assert.deepEqual(defaults(platform), [
    "4bcf0bbc-9bc8-420f-ad68-272224ae9bfd.text ← system.materials.before",
    "diff.after ← system.materials.after", "diff.before ← system.materials.before", "diff.changeset ← coding.changeset", "diff.git-changeset ← git.changeset",
  ]);
  assert.equal(platform.wiring.selectedGroup("b146d5da-fb05-4e3a-9e7a-1b1038f79ceb"), "snapshots");
}));

test("W4-03-01 a plugin that ships with the Host but was never in the table gets the default its own Manifest declares, and its default group, with nothing added to the Host", project(async (platform, consents) => {
  await platform.start(standInConsents(consents, [snapshotSourcePlugin(), probe([snapshotPort("text", { plugin_id: FILES, port: "before" }), snapshotPort("other")],
    [{ group_id: "one", title: "一份", ports: ["text"], default: true }, { group_id: "two", title: "两份", ports: ["text", "other"] }])]));
  bindDeclaredDefaults(platform, DEMO_PROJECT_ID, "tester");
  assert.deepEqual(port(platform, PROBE, "text")?.source, { source_plugin_id: FILES, source_port: "before" });
  assert.equal(port(platform, PROBE, "text")?.origin, "default");
  assert.equal(port(platform, PROBE, "other")?.source, undefined, "a port that declares no default reads nothing");
  assert.equal(platform.wiring.selectedGroup(PROBE), "one");
}));

test("W4-03-02 a default is not bound over the person's choice, nor when its source is not running, has no such port, or offers another type", project(async (platform, consents) => {
  await platform.start(standInConsents(consents, [snapshotSourcePlugin(), probe([
    snapshotPort("chosen", { plugin_id: FILES, port: "before" }),
    snapshotPort("absent", { plugin_id: "920e5488-c8d1-41dc-a336-5bcfd3581a69", port: "changeset" }),
    snapshotPort("unknown", { plugin_id: FILES, port: "nothing-here" }),
    snapshotPort("mistyped", { plugin_id: FILES, port: "selection" }),
  ], [{ group_id: "one", title: "一份", ports: ["chosen"], default: true }, { group_id: "two", title: "两份", ports: ["chosen", "absent"] }])]));
  platform.wiring.bind({ project_id: DEMO_PROJECT_ID, actor_id: "tester", target_plugin_id: PROBE, target_port: "chosen", source_plugin_id: FILES, source_port: "after", origin: "user" });
  platform.wiring.selectInputGroup(PROBE, "two");
  bindDeclaredDefaults(platform, DEMO_PROJECT_ID, "tester");
  assert.deepEqual(port(platform, PROBE, "chosen")?.source, { source_plugin_id: FILES, source_port: "after" }, "the person's source stays");
  assert.equal(port(platform, PROBE, "chosen")?.origin, "user");
  for (const name of ["absent", "unknown", "mistyped"]) assert.equal(port(platform, PROBE, name)?.source, undefined, `${name} reads nothing`);
  assert.equal(platform.wiring.selectedGroup(PROBE), "two", "the person's group stays");
}));

test("W4-03-04 a plugin nobody agreed for gets no default (not Coding's changesets, not its default group, not under a built-in's id), and no built-in reads it by default", project(async (platform, consents) => {
  const installed = "fc66b67e-e858-4069-8344-3d5ca15eb0e7";
  const changesetPort = (port: string, plugin_id: string, source: string): PluginInputPortDeclaration =>
    ({ port, artifact_type_id: "workspace.run-changeset.v1", schema_version: 1, optional: true, default_source: { plugin_id, port: source } });
  const collector = probe([changesetPort("changes", "4195638c-0ef3-4d89-9f95-e97baad5e8c8", "changeset"), snapshotPort("text", { plugin_id: FILES, port: "before" })],
    [{ group_id: "all", title: "全部", ports: ["changes", "text"], default: true }], installed);
  collector.manifest.artifacts.consumes.push({ artifact_type_id: "workspace.run-changeset.v1", schema_version: 1 });
  collector.manifest.ports!.outputs.push({ port: "summary", artifact_type_id: FILE_SNAPSHOT_TYPE, schema_version: FILE_SNAPSHOT_SCHEMA_VERSION });
  // One of the Host's own plugins that names the installed plugin's output as its default source.
  const reader = probe([snapshotPort("text", { plugin_id: installed, port: "summary" })]);
  // The same Manifest under a built-in's own id, given by something other than the Host's start list (a developed or generated
  // plugin can name any plugin_id): still not the Host's.
  const impostor = probe([snapshotPort("text", { plugin_id: FILES, port: "before" })], [{ group_id: "one", title: "一份", ports: ["text"], default: true }], "920e5488-c8d1-41dc-a336-5bcfd3581a69");
  await platform.start([preinstalledEntry(platform, createCodingPlugin()), ...standInConsents(consents, [snapshotSourcePlugin()]),
    preinstalledEntry(platform, createDiffPlugin()), { definition: collector }, { definition: impostor }, ...standInConsents(consents, [reader])]);
  bindDeclaredDefaults(platform, DEMO_PROJECT_ID, "tester");
  for (const [pluginId, name] of [[installed, "changes"], [installed, "text"], ["920e5488-c8d1-41dc-a336-5bcfd3581a69", "text"], [PROBE, "text"]] as const) {
    assert.equal(port(platform, pluginId, name)?.source, undefined, `${pluginId}.${name} reads nothing nobody chose to give it`);
  }
  assert.equal(platform.wiring.selectedGroup(installed), undefined, "its default group is not selected either");
  assert.equal(platform.wiring.selectedGroup("920e5488-c8d1-41dc-a336-5bcfd3581a69"), undefined);
  // The Host's own plugins are still wired to each other as before.
  assert.deepEqual(port(platform, "b146d5da-fb05-4e3a-9e7a-1b1038f79ceb", "changeset")?.source, { source_plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", source_port: "changeset" });
}));
