import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import { pluginActions } from "./fixtures/plugin-actions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import type { IntegrationProviderPort, PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { MemoryPluginRuntimeRepository, PluginRuntime, PluginSupervisor, pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import { createGithubIntegrationPlugin } from "@molis-ai/molis-work-integration-catalog";
import { CODING_PLUGIN_ID, createCodingPlugin } from "@molis-ai/molis-work-plugin-coding";
import { DEMO_PROJECT_ID, LocalProjectDatabase, MolisWorkLocalHost, existingPartitionPluginHost, openHomePluginStore, pluginInstallRecords, seedDemoBoard, handleProjectPluginHttp, releaseProjectPlugins, openProjectVersionStores, registerHostCode, HOST_CODE_OWNERS } from "@molis-ai/molis-work-app-local-host";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A real ServerResponse whose `writeHead` and `end` record the status and body instead of writing to a socket. */
function recordedResponse(): { response: ServerResponse; recorded: { statusCode: number; body: string } } {
  const recorded = { statusCode: 0, body: "" };
  const response = new ServerResponse(new IncomingMessage(new Socket()));
  response.writeHead = (status: number) => { recorded.statusCode = status; return response; };
  response.end = (body?: unknown) => { recorded.body = String(body); return response; };
  return { response, recorded };
}

const provider: IntegrationProviderPort = {
  type: "upgrade-fixture",
  async health() { return { ok: true, status: "connected", message: "ready" }; },
  async sync() { return { ok: true, mode: "fixture", items: [], cursor: null }; },
};

// Coding declares a presentation; these tests seed its earlier installs straight into the runtime, where the Host's own
// catalog check (assertSurfacePresentation) has nothing to read. They test the version follow, so the declaration is admitted.
const admitPresentation = () => undefined;

/**
 * A project's library in a Home the Host has opened once, and the Home's one install table (batch 109). Coding keeps a library in each
 * partition (batch 113 B1), so it starts as its own instance there and its lifecycle is that instance's (`lifecycle`); the install row
 * keeps the installation's durable fields.
 */
async function homeProject(directory: string) {
  await new MolisWorkLocalHost({ homeDirectory: directory, completeText: null }).close();
  const databasePath = join(directory, "project.db");
  seedDemoBoard(databasePath);
  const store = new LocalProjectDatabase(databasePath), installs = openHomePluginStore(directory);
  return { store, records: pluginInstallRecords(installs.db), homeDirectory: directory, membersWithoutCatalog: "every shipped plugin" as const,
    lifecycle: (installId: string) => existingPartitionPluginHost(directory)?.platform(CODING_PLUGIN_ID, DEMO_PROJECT_ID)?.installRecords.get(installId),
    close: () => { store.close(); installs.db.close(); } };
}

test("other content does not start over an installation; the person's confirmed replacement switches the same installation", async () => {
  const original = createGithubIntegrationPlugin({ providerFor: () => provider });
  const repository = new MemoryPluginRuntimeRepository();
  let v1Starts = 0, v2Starts = 0;
  const old: PluginDefinition = {
    ...original,
    manifest: { ...original.manifest },
    async start(context) { v1Starts += 1; return original.start(context); },
  };
  const next: PluginDefinition = {
    ...original,
    manifest: { ...original.manifest, summary: "Other content under the same UUID" },
    async start(context) { v2Starts += 1; return original.start(context); },
  };

  const firstRuntime = new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS });
  const firstSupervisor = new PluginSupervisor(firstRuntime);
  const first = await firstSupervisor.start([{ definition: old }]);
  assert.deepEqual(first.running, [old.manifest.plugin_uuid]);
  const installId = firstRuntime.list()[0]!.install_id;
  const generation = firstRuntime.get(installId).installation_generation;
  assert.equal(v1Starts, 1);

  const reopenedRuntime = new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS });
  const reopenedSupervisor = new PluginSupervisor(reopenedRuntime);
  const reopened = await reopenedSupervisor.start([{ definition: next }]);
  // Decision 70: other content is a replacement to confirm.
  assert.deepEqual(reopened.running, []);
  assert.equal(reopened.failed[0]?.code, "plugin.upgrade_required");
  assert.equal(v2Starts, 0, "the other content's code does not run before the person confirms it");
  assert.equal(reopenedRuntime.get(installId).manifest_digest, pluginManifestDigest(old.manifest), "opening a project does not replace its install record");
  assert.deepEqual(reopenedRuntime.get(installId).grants, firstRuntime.get(installId).grants);
  assert.deepEqual(reopenedSupervisor.upgradeCandidates(), [{
    plugin_id: next.manifest.plugin_uuid,
    install_id: installId,
  }]);

  const upgraded = await reopenedSupervisor.upgrade(next.manifest.plugin_uuid);
  assert.equal(upgraded.status, "running");
  assert.equal(reopenedRuntime.get(installId).manifest_digest, pluginManifestDigest(next.manifest));
  assert.equal(reopenedRuntime.get(installId).installation_generation, generation, 'a code upgrade does not transfer task ownership to a new installation');
  assert.deepEqual(reopenedSupervisor.upgradeCandidates(), []);
  await reopenedRuntime.stop(installId);
});

test("other content under the same UUID cannot start or alter the installation until the person confirms it", async () => {
  const original = createGithubIntegrationPlugin({ providerFor: () => provider });
  const repository = new MemoryPluginRuntimeRepository();
  const old: PluginDefinition = { ...original, manifest: { ...original.manifest } };
  const next: PluginDefinition = { ...original, manifest: { ...original.manifest, summary: "Other content under the same UUID" } };
  const first = new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS });
  const installed = first.install({ definition: old, deployment: "local", grants: ["network:github.com", "secret:github"] });
  await first.start(installed.install.install_id);

  const reopened = new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS });
  const supervisor = new PluginSupervisor(reopened);
  const report = await supervisor.start([{ definition: next }]);
  assert.deepEqual(report.running, []);
  assert.equal(report.failed[0]?.code, "plugin.upgrade_required");
  assert.equal(reopened.get(installed.install.install_id).manifest_digest, pluginManifestDigest(old.manifest));
  assert.equal(reopened.get(installed.install.install_id).state, "running");
  // Decision 70: it is offered as a replacement the person may confirm.
  assert.equal(supervisor.upgradeCandidates()[0]?.install_id, installed.install.install_id);
});

test("a bundled plugin's earlier install moves to the build when the project starts, so the market has no update pending for it", async () => {
  const directory = mkdtempSync(join(tmpdir(), "plugin-market-upgrade-"));
  const project = await homeProject(directory), { store } = project;
  try {
    const currentDefinition = createCodingPlugin();
    const olderDefinition: PluginDefinition = {
      ...currentDefinition,
      execution: "sandbox",
      manifest: { ...currentDefinition.manifest, name: "An earlier build" },
    };
    const oldRuntime = new PluginRuntime(project.records, undefined, { owners: HOST_CODE_OWNERS, assertPresentation: admitPresentation });
    const oldInstall = oldRuntime.install({ definition: registerHostCode(olderDefinition),
      deployment: "local",
      grants: currentDefinition.manifest.permissions.map(item => item.permission),
    });
    const ports = {
      store,
      ...openProjectVersionStores(store),
      projectId: DEMO_PROJECT_ID, actions: pluginActions(store, DEMO_PROJECT_ID), homeDirectory: project.homeDirectory, membersWithoutCatalog: project.membersWithoutCatalog,
      actorId: "market-test",
      escapeHtml: String,
      translate: String,
      workspaces: [],
    };
    const request = { method: "GET" } as IncomingMessage;
    const { response, recorded } = recordedResponse();
    const handled = await handleProjectPluginHttp(request, response, new URL("http://localhost/api/plugins/runtime/updates"), ports);
    assert.equal(handled, true);
    assert.equal(recorded.statusCode, 200);
    const updates = JSON.parse(recorded.body).updates as Array<{ plugin_id: string; project_plugin_id: string }>;
    // Coding ships with the Host (2026-10-04): its earlier install moved to the Host's build when the project started.
    assert.equal(updates.find(item => item.plugin_id === CODING_PLUGIN_ID), undefined);
    assert.equal(new PluginRuntime(project.records, undefined, { owners: HOST_CODE_OWNERS }).get(oldInstall.install.install_id).manifest_digest, pluginManifestDigest(currentDefinition.manifest));
  } finally {
    await releaseProjectPlugins(store, DEMO_PROJECT_ID);
    project.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

// docs/releases/POLICY.md section 7 (decision A, 2026-10-08): the Host's build wins in every direction. The records below are what a
// development Home can hold after a built-in Manifest changed under the same UUID, and no
// stored release exists for them, so before this rule the plugin did not start (`plugin_release_artifact_missing`).
{
  test("a bundled plugin's install with another Manifest is moved to the build when the project starts: same install, no market update, no stored release needed", async () => {
    const directory = mkdtempSync(join(tmpdir(), "plugin-bundled-follow-"));
    const project = await homeProject(directory), { store } = project;
    try {
      const currentDefinition = createCodingPlugin();
      const earlierDefinition: PluginDefinition = {
        ...currentDefinition,
        execution: "sandbox",
        manifest: { ...currentDefinition.manifest, name: "An earlier build" },
      };
      assert.notEqual(pluginManifestDigest(earlierDefinition.manifest), pluginManifestDigest(currentDefinition.manifest));
      const earlier = new PluginRuntime(project.records, undefined, { owners: HOST_CODE_OWNERS, assertPresentation: admitPresentation }).install({ definition: registerHostCode(earlierDefinition),
        deployment: "local",
        grants: currentDefinition.manifest.permissions.map(item => item.permission),
      }).install;
      const ports = {
        store, ...openProjectVersionStores(store), projectId: DEMO_PROJECT_ID, actions: pluginActions(store, DEMO_PROJECT_ID), actorId: "follow-test",
        homeDirectory: project.homeDirectory, membersWithoutCatalog: project.membersWithoutCatalog,
        escapeHtml: String, translate: String, workspaces: [],
      };
      const { response, recorded } = recordedResponse();
      const handled = await handleProjectPluginHttp({ method: "GET" } as IncomingMessage, response,
        new URL("http://localhost/api/plugins/runtime/updates"), ports);
      assert.equal(handled, true);
      assert.equal(recorded.statusCode, 200);
      const updates = JSON.parse(recorded.body).updates as Array<{ plugin_id: string }>;
      assert.equal(updates.find(item => item.plugin_id === CODING_PLUGIN_ID), undefined, "the market has nothing to confirm for a bundled plugin");

      const installs = project.records.list().filter(item => item.plugin_id === CODING_PLUGIN_ID);
      assert.deepEqual(installs.map(item => item.install_id), [earlier.install_id], "the same install, so its private data stays attached");
      const record = installs[0]!;
      // Running is the instance's state; the install row keeps the installation (batch 109-3).
      assert.equal(project.lifecycle(record.install_id)?.state, "running", "the plugin starts on the Host's build");
      assert.equal(record.manifest_digest, pluginManifestDigest(currentDefinition.manifest), "the record equals the build, which docs/releases/CHECKLIST.md 4.5 checks");
      assert.equal(record.installation_generation, earlier.installation_generation, "still the same installation");
    } finally {
      await releaseProjectPlugins(store, DEMO_PROJECT_ID);
      project.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
}

test("SKC-10 S-skill-import cancellation during a Runtime replacement restores the old release without recording a failed new package", async () => {
  const original = createGithubIntegrationPlugin({ providerFor: () => provider });
  const repository = new MemoryPluginRuntimeRepository(), runtime = new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS });
  let entered!: () => void, resume!: () => void, holdStop = false;
  const reached = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { resume = resolve; });
  const old: PluginDefinition = {
    ...original,
    manifest: { ...original.manifest },
    async stop(context) { if (holdStop) { holdStop = false; entered(); await held; } await original.stop?.(context); },
  };
  const supervisor = new PluginSupervisor(runtime);
  await supervisor.start([{ definition: old }]);
  const before = runtime.list()[0]!, oldDigest = pluginManifestDigest(old.manifest);
  const writes: Array<{ digest: string; error: string | null }> = [];
  const save = repository.save.bind(repository);
  repository.save = record => { writes.push({ digest: record.manifest_digest, error: record.last_error_code }); save(record); };
  const controller = new AbortController(), cancelled = new Error("cancelled upgrade");
  const next: PluginDefinition = { ...original, manifest: { ...original.manifest, summary: "Other content under the same UUID" } };
  holdStop = true;
  try {
    const pending = supervisor.upgrade(old.manifest.plugin_uuid, next, { assertCurrent: () => controller.signal.throwIfAborted() });
    const rejected = assert.rejects(pending, error => error === cancelled);
    await reached; controller.abort(cancelled); resume(); await rejected;
    const restored = runtime.get(before.install_id);
    assert.equal(restored.manifest_digest, oldDigest); assert.equal(restored.state, "running"); assert.equal(restored.last_error_code, before.last_error_code);
    assert.equal(restored.installation_generation, before.installation_generation);
    assert.ok(writes.every(row => row.digest === oldDigest && row.error === null), "no candidate digest or cancellation failure accounting was saved");
  } finally { resume(); await runtime.stop(before.install_id); }
});

test("SKC-10 cancellation while starting a replacement rolls back to the old release without recording failure accounting", async () => {
  const original = createGithubIntegrationPlugin({ providerFor: () => provider });
  const repository = new MemoryPluginRuntimeRepository(), runtime = new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS });
  const old: PluginDefinition = { ...original, manifest: { ...original.manifest } };
  const supervisor = new PluginSupervisor(runtime);
  await supervisor.start([{ definition: old }]);
  const before = runtime.list()[0]!, writes: Array<{ error: string | null }> = [];
  const save = repository.save.bind(repository);
  repository.save = record => { writes.push({ error: record.last_error_code }); save(record); };
  let entered!: () => void, resume!: () => void;
  const reached = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { resume = resolve; });
  const controller = new AbortController(), cancelled = new Error("cancelled upgrade start");
  const next: PluginDefinition = { ...original, manifest: { ...original.manifest, summary: "Other content under the same UUID" },
    async start(context) { entered(); await held; return original.start(context); } };
  try {
    const pending = supervisor.upgrade(old.manifest.plugin_uuid, next, { assertCurrent: () => controller.signal.throwIfAborted() });
    const rejected = assert.rejects(pending, error => error === cancelled);
    await reached; controller.abort(cancelled); resume(); await rejected;
    const restored = runtime.get(before.install_id);
    assert.equal(restored.manifest_digest, pluginManifestDigest(old.manifest)); assert.equal(restored.state, "running"); assert.equal(restored.last_error_code, before.last_error_code);
    assert.equal(restored.installation_generation, before.installation_generation);
    assert.ok(writes.every(row => row.error === null), "no cancellation failure accounting was saved");
  } finally { resume(); await runtime.stop(before.install_id); }
});

test("SKC-10 a cancelled Runtime start waits out the lock but cannot write running or crashed", async () => {
  const original = createGithubIntegrationPlugin({ providerFor: () => provider });
  let entered!: () => void, resume!: () => void, holdStop = false;
  const reached = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { resume = resolve; });
  const definition: PluginDefinition = { ...original, async stop(context) { if (holdStop) { entered(); await held; } await original.stop?.(context); } };
  const repository = new MemoryPluginRuntimeRepository(), runtime = new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS });
  const supervisor = new PluginSupervisor(runtime); await supervisor.start([{ definition }]);
  const id = runtime.list()[0]!.install_id, controller = new AbortController(), cancelled = new Error("cancelled queued start");
  holdStop = true;
  const stopping = runtime.stop(id); await reached;
  const starting = runtime.start(id, { assertCurrent: () => controller.signal.throwIfAborted() });
  const rejected = assert.rejects(starting, error => error === cancelled);
  controller.abort(cancelled); resume(); await stopping; await rejected;
  assert.equal(runtime.get(id).state, "disabled"); assert.equal(runtime.get(id).last_error_code, null);
});
