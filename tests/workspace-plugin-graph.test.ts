import { pluginActions } from "./fixtures/plugin-actions.js";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { DEMO_PROJECT_ID, LocalProjectDatabase, MolisWorkLocalHost, PartitionPeers, openHomePluginStore, openProjectVersionStores, partitionPluginScope, startPartitionPluginInstance, seedDemoBoard } from "@molis-ai/molis-work-app-local-host";
import { CODING_PLUGIN_ID, codingManifest, createCodingPlugin } from "@molis-ai/molis-work-plugin-coding";
import { installIdentity } from "@molis-ai/molis-work-plugin-runtime";
import { ArtifactsModule } from "@molis-ai/molis-work-module-artifacts";
import { DIFF_PLUGIN_ID, createDiffPlugin } from "@molis-ai/molis-work-plugin-diff";
import { GIT_PLUGIN_ID, createGitPlugin } from "@molis-ai/molis-work-plugin-git";
import { SNAPSHOT_READER, snapshotReaderPlugin } from "./fixtures/snapshot-reader-plugin.js";
import { SYSTEM_MATERIALS_SOURCE } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pinnedArtifact } from "./fixtures/artifacts.js";
import { keepLibraryVersion } from "./fixtures/library-versions.js";
import { pagePack } from "./fixtures/page-text.js";
import { preinstalledEntry } from "./fixtures/preinstalled-fixture.js";

/** Artifact companions run independently of the retired Workspace plugin. */

/** Wrap a definition so the test can reach the services the Host handed it. */
function capturing(
  definition: PluginDefinition,
  onStart: (context: PluginStartContext) => void,
): PluginDefinition {
  return {
    ...definition,
    async start(context) {
      onStart(context);
      return await definition.start(context);
    },
  };
}

/**
 * One partition of a Home as the Host's assembly runs it (113-4): every plugin runs as its own (plugin, partition) instance, joined to
 * the partition's `PartitionPeers`. Called again on the same directory after `close`, it opens the project again: the peers start in order
 * and Coding joins after.
 */
async function partition(directory: string, { reader = false, coding = createCodingPlugin() }: { reader?: boolean; coding?: PluginDefinition } = {}) {
  const file = join(directory, "board.db");
  if (!existsSync(file)) {
    await new MolisWorkLocalHost({ homeDirectory: directory, completeText: null }).close();
    seedDemoBoard(file);
  }
  const store = new LocalProjectDatabase(file), installs = openHomePluginStore(directory), versions = openProjectVersionStores(store);
  const ports = { store, ...versions, projectId: DEMO_PROJECT_ID, actorId: "tester", homeDirectory: directory, membersWithoutCatalog: "every shipped plugin" as const,
    // Only the test's snapshot reader is supplied by hand. The other three must match their preinstalled packages.
    installedByHand: new Set(others.filter(plugin => plugin.manifest.plugin_uuid === SNAPSHOT_READER.plugin_id)),
    actions: pluginActions(store, DEMO_PROJECT_ID) };
  const peers = new PartitionPeers();
  const started = new Map<string, Awaited<ReturnType<typeof startPartitionPluginInstance>>>();
  // C-09: a library opens only in a partition that exists. A Host with a catalog finds the project's directory made; this bare Home has no
  // catalog, so the test makes it, as the Host's own `openPartition` does for a Host built without one.
  const codingScope = partitionPluginScope(directory, DEMO_PROJECT_ID, CODING_PLUGIN_ID, installIdentity(codingManifest));
  mkdirSync(codingScope.root, { recursive: true });
  const others = [preinstalledEntry(installs.db, createDiffPlugin()), preinstalledEntry(installs.db, createGitPlugin())];
  // The test reader is an ordinary sandbox installation with the one grant it needs.
  if (reader) others.push({ definition: { ...snapshotReaderPlugin(), execution: "sandbox" }, grants: ["artifact:read"] });
  for (const entry of others) {
    const { definition } = entry;
    const id = definition.manifest.plugin_uuid;
    started.set(id, await startPartitionPluginInstance(ports, partitionPluginScope(directory, DEMO_PROJECT_ID, id, installIdentity(definition.manifest)),
      [entry], installs.db, peers));
  }
  const codingInstance = await startPartitionPluginInstance(ports, codingScope, [preinstalledEntry(installs.db, coding)], installs.db, peers);
  started.set(CODING_PLUGIN_ID, codingInstance);
  // The test's own writer of 成果 versions over the same library, as before the instances split: it seeds the version a person gives an input.
  const artifacts = new ArtifactsModule({ db: store.db, appendEvent: (event) => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) });
  return {
    store,
    platform: started.get(DIFF_PLUGIN_ID)!.platform,
    coding: codingInstance.platform,
    platforms: [...started.values()].map(instance => instance.platform),
    artifacts,
    async close() {
      for (const instance of [...started.values()].reverse()) await instance.stop();
      store.close();
      installs.db.close();
    },
  };
}

/** Lets the peers' reads run: they wait for the partition's library to be out of any transaction (`afterTransaction`, one turn of the loop). */
const settled = async () => { for (let turn = 0; turn < 3; turn += 1) await new Promise<void>(resolve => setImmediate(resolve)); };


test("四个插件在真平台上一起起来，没有一个被依赖挡住", async () => {
  const directory = mkdtempSync(join(tmpdir(), "workspace-graph-"));
  try {
    // Every plugin runs as its own (plugin, partition) instance (113-4); each instance's supervisor reports what it started.
    const instances = await partition(directory, { reader: true });
    const states = instances.platforms.flatMap(platform => platform.supervisor.enabledPluginIds().map(id => platform.supervisor.state(id)!));
    const report = { running: states.filter(state => state.status === "running").map(state => state.plugin_id),
      failed: states.filter(state => state.status === "failed"), blocked: states.filter(state => state.status === "blocked") };
    assert.deepEqual(report.failed, []);
    assert.deepEqual(report.blocked, []);
    assert.equal(report.running.includes("3e87f140-196c-40c1-afe6-0d25d1fd00c2"), false);
    assert.equal(report.running.includes(DIFF_PLUGIN_ID), true);
    assert.equal(report.running.includes(GIT_PLUGIN_ID), true);
    assert.equal(report.running.includes(CODING_PLUGIN_ID), true);
    assert.equal(report.running.includes(SNAPSHOT_READER.plugin_id), true, "an app with a required input starts before anything is bound");
    await instances.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("Coding fixed output reaches Diff through the production default binding without replacing the selected group", async t => {
  t.after(installTextForTest({ locale: "zh", packs: [pagePack("diff", "zh")] }));
  const directory = mkdtempSync(join(tmpdir(), "coding-diff-graph-"));
  let coding: PluginStartContext | undefined;
  // As the Host's assembly starts them: Coding in its own instance of the partition, Git and Diff in its main-library group, the two joined
  // as peers (batch 113 B1). Default wiring applies only between plugins that ship with the Host (W4-03), across the partition's instances too.
  const open = () => partition(directory, { coding: capturing(createCodingPlugin(), context => { coding = context; }) });
  let instances = await open();
  const changesetSource = () => instances.platform.wiring.view().plugins.find(plugin => plugin.plugin_id === DIFF_PLUGIN_ID)!.ports.find(port => port.port === "changeset")!.source?.source_plugin_id;
  try {
    // Bound by the assembly itself: Coding's start, after the group's, has the group bind its defaults again.
    await settled();
    assert.equal(changesetSource(), CODING_PLUGIN_ID, "Diff's change-set input reads Coding's output by default, though Coding runs in another instance of the partition");
    // Opened again: the group starts before Coding is there and takes the default off (S-78); Coding's start has it bound again.
    await instances.close();
    instances = await open();
    await settled();
    assert.equal(changesetSource(), CODING_PLUGIN_ID, "the default is back once its source has started in its own instance");
    const { platform } = instances;
    assert.equal(platform.wiring.selectedGroup(DIFF_PLUGIN_ID), "snapshots", "publishing must not change the user's comparison group");
    // Coding records its change set as a process item (artifact-positioning A2), then selects it into the port.
    const saved = coding!.services!.processItems!.record({ artifact_id: "fixed-coding", version: 1, artifact_type_id: "coding.changeset.v1", schema_version: 1,
      content: { kind: "inline", payload: { scope: "run-frozen", run_id: "run", applied: true, coverage: "text-reviews", origin: { session_id: "s", runtime_session_id: "r", workspace_id: "w", workspace_name: "w" }, files: [{ path: "a.ts", kind: "modified", added_lines: 1, removed_lines: 1,
        review: { review_id: "review", before_text: "original\r\n", after_text: "fixed\n", decision: "approved", execution: "applied" } }] } } });
    coding!.services!.outputs!.select({ port: "changeset", reference: { version_uuid: saved.artifact.version_uuid }, expected_reference: null });
    await settled();
    await platform.wiring.drain();
    platform.wiring.selectInputGroup(DIFF_PLUGIN_ID, "change-set");
    await platform.wiring.drain();
    const response = await platform.router().dispatch({ method: "GET", pathname: "/api/plugins/b146d5da-fb05-4e3a-9e7a-1b1038f79ceb/state", actor_id: "tester", query: {} });
    assert.equal(response?.status, 200, JSON.stringify(response?.body));
    const view = (response?.body as { view: { rows: Array<{ text: string }>; group: string; partial: boolean } }).view;
    assert.equal(view.group, "change-set"); assert.equal(view.partial, false);
    assert.deepEqual(view.rows.map(row => row.text), ["original", "fixed"]);
  } finally { await instances.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("the default wiring leaves a 成果 version the person gave an input in place, on every project open and when another port is put back", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pinned-input-graph-"));
  const open = () => partition(directory);
  let instances = await open();
  // The project is opened again as the Host opens it: its instances stop, then start again and bind their defaults on their own.
  const reopen = async () => { await instances.close(); instances = await open(); await settled(); };
  try {
    await settled();
    const diffPort = (name: string) => instances.platform.wiring.view().plugins.find(plugin => plugin.plugin_id === DIFF_PLUGIN_ID)!.ports.find(port => port.port === name)!;
    const changeset = () => diffPort("changeset");
    const { artifacts } = instances;
    assert.equal(changeset().source?.source_plugin_id, "4195638c-0ef3-4d89-9f95-e97baad5e8c8", "an input that reads nothing follows the default source");
    // A 成果 version references its body, which the 成果库 keeps in this Home's asset store (batch 111-3b).
    const { artifact } = await keepLibraryVersion(directory, artifacts, { ...pinnedArtifact("固定的修改"), project_id: DEMO_PROJECT_ID, actor_id: "tester", artifact_id: "changes-1", version: 2,
      artifact_type_id: "coding.changeset.v1", schema_version: 1, producer: { plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", binding_signature: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" },
      payload: { scope: "run-frozen", run_id: "run", applied: true, coverage: "text-reviews", origin: { session_id: "s", runtime_session_id: "r", workspace_id: "w", workspace_name: "w" }, files: [{ path: "a.ts", kind: "modified", added_lines: 1, removed_lines: 1,
        review: { review_id: "review", before_text: "original\r\n", after_text: "fixed\n", decision: "approved", execution: "applied" } }] } });
    const pinned = { version_uuid: artifact.version_uuid };
    instances.platform.wiring.bindArtifact({ target_plugin_id: DIFF_PLUGIN_ID, target_port: "changeset", ...pinned, actor_id: "tester" });
    assert.deepEqual(changeset().artifact, pinned);

    await reopen();
    assert.deepEqual(changeset().artifact, pinned, "opening the project does not replace the given version");
    assert.equal(changeset().source, undefined);
    assert.equal(changeset().origin, "user");

    instances.platform.wiring.unbind(DIFF_PLUGIN_ID, "git-changeset");               // another port is put back to its default
    await reopen();
    assert.deepEqual(changeset().artifact, pinned, "putting back another port does not replace the given version");
    assert.equal(diffPort("git-changeset").source?.source_plugin_id, "920e5488-c8d1-41dc-a336-5bcfd3581a69", "the port that was put back follows its default source again");
  } finally { await instances.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("端口声明里的类型两两对得上，连线才可能是合法的", () => {
  // The platform's materials source hands on what the person fixes from the project's folders (Diff's snapshots).
  const outputs = new Map<string, { type: string; version: number }>(SYSTEM_MATERIALS_SOURCE.outputs.map(port =>
    [`${SYSTEM_MATERIALS_SOURCE.plugin_id}:${port.port}`, { type: port.artifact_type_id, version: port.schema_version }]));
  const manifests = [
    createDiffPlugin().manifest,
    createGitPlugin().manifest,
    createCodingPlugin().manifest,
  ];
  for (const manifest of manifests) {
    for (const port of manifest.ports?.outputs ?? []) {
      outputs.set(`${manifest.plugin_uuid}:${port.port}`, {
        type: port.artifact_type_id,
        version: port.schema_version,
      });
    }
  }
  // Every input type must be produced by somebody; an input for a type nothing
  // publishes is a connection that can never be bound.
  const produced = new Set([...outputs.values()].map((entry) => `${entry.type}@${entry.version}`));
  for (const manifest of manifests) {
    for (const port of manifest.ports?.inputs ?? []) {
      assert.equal(
        produced.has(`${port.artifact_type_id}@${port.schema_version}`),
        true,
        `${manifest.plugin_uuid}.${port.port} 等的是没人发布的 ${port.artifact_type_id}`,
      );
    }
  }
});

test("每个插件声明的视图都有对应的 contribution", () => {
  for (const definition of [
    createDiffPlugin(),
    createGitPlugin(),
  ]) {
    const manifest = definition.manifest;
    const declared = new Set(manifest.ui.contributions);
    for (const view of manifest.ui.views ?? []) {
      assert.equal(
        declared.has(view.contribution_id ?? `${manifest.plugin_uuid}.${view.view_id}`),
        true,
        `${manifest.plugin_uuid} 的视图 ${view.view_id} 没有对应的 contribution`,
      );
    }
  }
});
