import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginInputGroupDeclaration, PluginInputPortDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-wiring";
import type { PluginConsentRecord } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { FILE_SNAPSHOT_SCHEMA_VERSION, FILE_SNAPSHOT_TYPE } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { consentSubject, type PluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime/testing";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { DEMO_PROJECT_ID, LocalProjectDatabase, bindDeclaredDefaults, createPluginPlatform, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { SNAPSHOT_SOURCE, snapshotSourcePlugin } from "./fixtures/snapshot-source-plugin.js";
import m_blueprint_consent_assert from "node:assert/strict";
import m_blueprint_consent_test from "node:test";
import { type ActionCallContext, type ActionReference, bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_INSTALL_PROVIDER_ID } from "@molis-ai/molis-work-contracts/platform/plugin";
import { projectSettingsCapabilities } from "@molis-ai/molis-work-contracts/modules/projects";
import { blueprintActions } from "@molis-ai/molis-work-contracts/services/blueprints";
import { pluginInstallActions } from "@molis-ai/molis-work-app-local-host/testing";
import { readRecords } from "@molis-ai/molis-work-service-observation";
import { openTestHome } from "./fixtures/test-home.js";
import { observed } from "./fixtures/observation-block.js";
import { preinstalled, preinstalledEntry, standInConsents } from "./fixtures/preinstalled-fixture.js";
import { createCodingPlugin } from "@molis-ai/molis-work-plugin-coding";
import { createDiffPlugin } from "@molis-ai/molis-work-plugin-diff";

// S-76 (ac-trust T4, PG-005): a default wiring or default input group binds only on a standing agreement in the Home's consent ledger.
// The agreement is the declaring plugin's own publisher agreeing to this port reading that source, for the publisher the source runs
// under now; a revoked one takes the bound default off and leaves what the person chose alone.

/** The source the defaults read: a plugin that hands on snapshots (the retired Files plugin was the one before). */
const FILES = SNAPSHOT_SOURCE.plugin_id;
const PROBE = "b5eac135-88f5-4316-b5b3-682fbf9f1817";

function probe(inputs: PluginInputPortDeclaration[], groups?: PluginInputGroupDeclaration[]): PluginDefinition {
  const manifest: PluginManifest = { plugin_uuid: PROBE, name: "字数",
    publisher: { publisher_id: "molis" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [{ permission: "artifact:read", reason: "读绑来的快照" }], capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [{ artifact_type_id: FILE_SNAPSHOT_TYPE, schema_version: FILE_SNAPSHOT_SCHEMA_VERSION }] }, ui: { contributions: [] },
    ports: { inputs, outputs: [], ...(groups ? { input_groups: groups } : {}) } };
  return { manifest, async start() { return { views: [] }; } };
}
const snapshotPort = (port: string, default_source?: PluginInputPortDeclaration["default_source"]): PluginInputPortDeclaration =>
  ({ port, artifact_type_id: FILE_SNAPSHOT_TYPE, schema_version: FILE_SNAPSHOT_SCHEMA_VERSION, optional: true, ...(default_source ? { default_source } : {}) });
const GROUP: PluginInputGroupDeclaration[] = [{ group_id: "one", title: "一份", ports: ["text"], default: true }];

/** The ledger a person revokes rows of: the rows are never rewritten, so the revocation is laid over them. */
class RevokableLedger extends MemoryPluginConsentLedger {
  readonly revoked = new Set<string>();
  override consents(pluginId: string): PluginConsentRecord[] {
    return super.consents(pluginId).map(row => this.revoked.has(row.consent_id) ? { ...row, revoked_at: "2026-10-25T00:00:00.000Z" } : row);
  }
  revokeAll(pluginId: string): void { for (const row of this.consents(pluginId)) this.revoked.add(row.consent_id); }
}

type Platform = ReturnType<typeof createPluginPlatform>;
type Restart = (entries: Parameters<Platform["start"]>[0]) => Promise<Platform>;
function project(run: (platform: Platform, ledger: RevokableLedger, restart: Restart) => Promise<void>, ledger = new RevokableLedger(), withLedger = true) {
  return async () => {
    const directory = mkdtempSync(join(tmpdir(), "default-consent-"));
    const file = join(directory, "board.db");
    seedDemoBoard(file);
    let store = new LocalProjectDatabase(file);
    const create = () => createPluginPlatform({ actions: pluginActions(store, DEMO_PROJECT_ID), project_id: DEMO_PROJECT_ID, actor_id: "tester", db: store.db,
      artifacts: new ArtifactsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }),
      processItems: new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }),
      ui: new UiHost(), home: null, ...(withLedger ? { consents: ledger as PluginConsentLedger } : {}), privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }) });
    let platform = create();
    const close = async () => {
      await platform.closeCoordination();
      for (const record of platform.runtime.list()) if (record.state === "running") await platform.runtime.stop(record.install_id);
    };
    const restart: Restart = async entries => {
      await close();
      store.close();
      store = new LocalProjectDatabase(file);
      platform = create();
      await platform.start(entries);
      return platform;
    };
    try { await run(platform, ledger, restart); }
    finally { try { await close(); } finally { store.close(); rmSync(directory, { recursive: true, force: true }); } }
  };
}
const port = (platform: Platform, name: string) => platform.wiring.view().plugins.find(plugin => plugin.plugin_id === PROBE)?.ports.find(item => item.port === name);
const agree = (ledger: PluginConsentLedger, grants: Array<{ kind: "default_wiring" | "default_group"; subject: string }>) =>
  ledger.record({ plugin_id: PROBE, manifest_digest: "digest", granted_by: "user", grants, at: "2026-10-25T00:00:00.000Z" });
const wiringOf = (port: string, sourceId: string = FILES) => ({ kind: "default_wiring" as const, subject: consentSubject.defaultWiring(port, { plugin_id: sourceId, port: "before" }) });

test("RAC-388 S-76 a package default binds only after the person grants consent", project(async (platform, ledger) => {
  await platform.start([preinstalledEntry(platform, snapshotSourcePlugin()), { definition: probe([snapshotPort("text", { plugin_id: FILES, port: "before" })], GROUP) }]);
  bindDeclaredDefaults(platform, DEMO_PROJECT_ID, "tester");
  assert.equal(port(platform, "text")?.source, undefined, "no agreement, no default");
  assert.equal(platform.wiring.selectedGroup(PROBE), undefined, "nor its default group");
  agree(ledger, [wiringOf("text"), { kind: "default_group", subject: "one" }]);
  bindDeclaredDefaults(platform, DEMO_PROJECT_ID, "tester");
  assert.deepEqual([port(platform, "text")?.source, port(platform, "text")?.origin], [{ source_plugin_id: FILES, source_port: "before" }, "default"]);
  assert.equal(platform.wiring.selectedGroup(PROBE), "one");
}));

test("RAC-388 S-76 129-6 installing the application agrees for the plugins it preinstalls, to read from the platform or another preinstalled plugin", project(async (platform, ledger) => {
  const diff = createDiffPlugin(), diffId = diff.manifest.plugin_uuid;
  // The Home's reconciliation installs the release's package (`installPreinstalled`), which records what installing the app agrees to.
  await platform.start([preinstalledEntry(platform, createCodingPlugin()), preinstalledEntry(platform, diff)]);
  const wired = ledger.consents(diffId).filter(row => row.kind === "default_wiring");
  assert.ok(wired.length > 0 && wired.every(row => row.granted_by === "host_build"));
  assert.deepEqual(wired.map(row => row.subject).sort(), (diff.manifest.ports?.inputs ?? []).flatMap(input => input.default_source
    ? [consentSubject.defaultWiring(input.port, input.default_source)] : []).sort(), "every declared default reads the platform or a preinstalled plugin");
  bindDeclaredDefaults(platform, DEMO_PROJECT_ID, "tester");
  assert.equal(platform.wiring.view().plugins.find(plugin => plugin.plugin_id === diffId)?.ports.find(item => item.port === "changeset")?.origin, "default");
}));

test("RAC-388 S-76 129-6 a preinstalled plugin is not agreed to read a default from a source the release does not preinstall", project(async (platform, ledger) => {
  // The probe stands for a preinstalled plugin (`standInConsents`); its source does not.
  await platform.start([{ definition: snapshotSourcePlugin() }, ...standInConsents(ledger, [probe([snapshotPort("text", { plugin_id: FILES, port: "before" })])])]);
  assert.deepEqual(ledger.consents(PROBE), [], "the source is not the release's: there is nothing installing the app agrees to");
  bindDeclaredDefaults(platform, DEMO_PROJECT_ID, "tester");
  assert.equal(port(platform, "text")?.source, undefined);
}));

test("RAC-388 S-76 a platform with no ledger binds no default, not even a Host-built plugin's", project(async platform => {
  await platform.start([preinstalledEntry(platform, snapshotSourcePlugin()), preinstalledEntry(platform, probe([snapshotPort("text", { plugin_id: FILES, port: "before" })], GROUP))]);
  assert.equal(platform.consents, null);
  bindDeclaredDefaults(platform, DEMO_PROJECT_ID, "tester");
  assert.equal(port(platform, "text")?.source, undefined);
  assert.equal(platform.wiring.selectedGroup(PROBE), undefined);
}, new RevokableLedger(), false));

test("RAC-389 S-76 an agreement names the source UUID and cannot bind another source", project(async (platform, ledger) => {
  await platform.start([preinstalledEntry(platform, snapshotSourcePlugin()), { definition: probe([snapshotPort("text", { plugin_id: FILES, port: "before" })]) }]);
  agree(ledger, [wiringOf("text", "someone-elses-files")]);
  bindDeclaredDefaults(platform, DEMO_PROJECT_ID, "tester");
  assert.equal(port(platform, "text")?.source, undefined, "the agreement names a different source UUID");
  agree(ledger, [wiringOf("text")]);
  bindDeclaredDefaults(platform, DEMO_PROJECT_ID, "tester");
  assert.equal(port(platform, "text")?.origin, "default");
}));

test("RAC-390 S-76 revoking an agreement takes off that default only: the person's own source stays, and the default is not bound again", project(async (platform, ledger) => {
  await platform.start([preinstalledEntry(platform, snapshotSourcePlugin()), { definition: probe([
    snapshotPort("text", { plugin_id: FILES, port: "before" }), snapshotPort("chosen", { plugin_id: FILES, port: "before" })]) }]);
  platform.wiring.bind({ project_id: DEMO_PROJECT_ID, actor_id: "tester", target_plugin_id: PROBE, target_port: "chosen", source_plugin_id: FILES, source_port: "after", origin: "user" });
  agree(ledger, [wiringOf("text"), wiringOf("chosen")]);
  bindDeclaredDefaults(platform, DEMO_PROJECT_ID, "tester");
  assert.equal(port(platform, "text")?.origin, "default");
  assert.deepEqual([port(platform, "chosen")?.source, port(platform, "chosen")?.origin], [{ source_plugin_id: FILES, source_port: "after" }, "user"]);
  ledger.revokeAll(PROBE);
  for (let round = 0; round < 2; round += 1) {
    bindDeclaredDefaults(platform, DEMO_PROJECT_ID, "tester");
    assert.equal(port(platform, "text")?.source, undefined, `round ${round}: the revoked default is off and stays off`);
    assert.deepEqual([port(platform, "chosen")?.source, port(platform, "chosen")?.origin], [{ source_plugin_id: FILES, source_port: "after" }, "user"], "what the person chose is not touched");
  }
}));

test("RAC-389-T4-SWITCH S-78 a bound default follows the source UUID through an author change and restart; the person's source stays", project(async (platform, ledger, restart) => {
  const source = { definition: preinstalled(snapshotSourcePlugin()) };
  const reader = { definition: probe([
    snapshotPort("text", { plugin_id: FILES, port: "before" }), snapshotPort("chosen", { plugin_id: FILES, port: "before" })]) };
  await platform.start([source, reader]);
  platform.runtime.install({ definition: reader.definition, deployment: "local", grants: ["artifact:read"], consents: [wiringOf("text"), wiringOf("chosen")] });
  const consents = ledger.consents(PROBE);
  platform.wiring.bind({ project_id: DEMO_PROJECT_ID, actor_id: "tester", target_plugin_id: PROBE, target_port: "chosen", source_plugin_id: FILES, source_port: "after", origin: "user" });
  bindDeclaredDefaults(platform, DEMO_PROJECT_ID, "tester");
  assert.deepEqual([port(platform, "text")?.source, port(platform, "text")?.origin], [{ source_plugin_id: FILES, source_port: "before" }, "default"]);

  let current = await restart([source, reader]);
  // Another author's content for the same source UUID, as a later release lists it: the person confirms the replacement (decision 70),
  // then the Host restarts.
  const replacement: PluginDefinition = preinstalled({ ...snapshotSourcePlugin(), manifest: { ...source.definition.manifest,
    publisher: { ...source.definition.manifest.publisher, publisher_id: "Another author" } } });
  await current.supervisor.upgrade(FILES, replacement);
  current = await restart([{ ...source, definition: replacement }, reader]);
  assert.equal(current.supervisor.state(FILES)?.status, "running");
  assert.equal(current.supervisor.manifest(FILES)?.publisher?.publisher_id, "Another author");
  assert.equal(port(current, "text")?.origin, "default", "the previously bound default was loaded from the project database before reconciliation");
  for (let round = 0; round < 2; round += 1) {
    bindDeclaredDefaults(current, DEMO_PROJECT_ID, "tester");
    assert.deepEqual(port(current, "text")?.source, { source_plugin_id: FILES, source_port: "before" }, `round ${round}: the agreement follows the source UUID`);
    assert.deepEqual([port(current, "chosen")?.source, port(current, "chosen")?.origin], [{ source_plugin_id: FILES, source_port: "after" }, "user"]);
  }
  current = await restart([{ ...source, definition: replacement }, reader]);
  assert.deepEqual(port(current, "text")?.source, { source_plugin_id: FILES, source_port: "before" }, "the UUID binding survived restart");
  bindDeclaredDefaults(current, DEMO_PROJECT_ID, "tester");
  assert.deepEqual(port(current, "text")?.source, { source_plugin_id: FILES, source_port: "before" });
  assert.deepEqual([port(current, "chosen")?.source, port(current, "chosen")?.origin], [{ source_plugin_id: FILES, source_port: "after" }, "user"]);
  assert.deepEqual(ledger.consents(PROBE), consents, "source replacement neither grants a new agreement nor rewrites the old one");
}));

test("RAC-389-T4-RETURN S-78 a bound default is removed while its source is absent from the start list and restored when the same source returns under the standing agreement; the person's source stays", project(async (platform, ledger, restart) => {
  const source = { definition: preinstalled(snapshotSourcePlugin()) };
  const reader = { definition: probe([
    snapshotPort("text", { plugin_id: FILES, port: "before" }), snapshotPort("chosen", { plugin_id: FILES, port: "before" })]) };
  await platform.start([source, reader]);
  platform.runtime.install({ definition: reader.definition, deployment: "local", grants: ["artifact:read"], consents: [wiringOf("text"), wiringOf("chosen")] });
  const consents = ledger.consents(PROBE);
  platform.wiring.bind({ project_id: DEMO_PROJECT_ID, actor_id: "tester", target_plugin_id: PROBE, target_port: "chosen", source_plugin_id: FILES, source_port: "after", origin: "user" });
  bindDeclaredDefaults(platform, DEMO_PROJECT_ID, "tester");
  assert.equal(port(platform, "text")?.origin, "default");

  let current = await restart([reader]);
  assert.equal(current.supervisor.manifest(FILES), undefined, "the source is absent from the actual new supervisor, not just marked in a fixture");
  assert.ok(current.runtime.list().some(record => record.plugin_id === FILES), "its old installation record alone cannot keep a default alive");
  assert.equal(port(current, "text")?.origin, "default", "the previous binding survived the platform restart");
  for (let round = 0; round < 2; round += 1) {
    bindDeclaredDefaults(current, DEMO_PROJECT_ID, "tester");
    assert.equal(port(current, "text")?.source, undefined, `round ${round}: no default while the source is absent`);
    assert.deepEqual([port(current, "chosen")?.source, port(current, "chosen")?.origin], [{ source_plugin_id: FILES, source_port: "after" }, "user"]);
  }
  current = await restart([source, reader]);
  assert.equal(current.supervisor.state(FILES)?.status, "running");
  assert.equal(current.supervisor.manifest(FILES)?.plugin_uuid, FILES);
  assert.equal(port(current, "text")?.source, undefined, "the removal was persisted; restoring the default still requires evaluation");
  for (let round = 0; round < 2; round += 1) {
    bindDeclaredDefaults(current, DEMO_PROJECT_ID, "tester");
    assert.deepEqual([port(current, "text")?.source, port(current, "text")?.origin], [{ source_plugin_id: FILES, source_port: "before" }, "default"]);
    assert.deepEqual([port(current, "chosen")?.source, port(current, "chosen")?.origin], [{ source_plugin_id: FILES, source_port: "after" }, "user"]);
  }
  assert.deepEqual(ledger.consents(PROBE), consents, "the original agreement survived absence and return without a new grant");
}));


// --- Consolidated from tests/security-invariants-blueprint-consent.test.ts ---
{
m_blueprint_consent_test("S-blueprint-consent-context: adoption passes its person's settings authority and never delegates installation consent", async t => {
  const { host, createProject } = await openTestHome(t);
  const project = await createProject("Notebook"), raw = host.actionClient(project.reference);
  const person = { ...await host.localPersonContext(project.reference), user_action: { source: "web", conversation_ref: "project/settings", message_ref: "adopt-scene" } };
  const user = bindActionClient(raw, () => person), key = "projects.runtime", title = { literal: "Notebook settings" };
  const { draft } = await user.invoke(blueprintActions.draftSave, { expected_revision: null, blueprint: {
    title, purpose: { audience: title, work: title, inputs: title, outputs: title, first_result: title },
    parts: [{ part_id: "engine", layer: "project", required: true, proposal: { kind: "setting", key, value: "prologue" } },
      { part_id: "note", layer: "project", required: false, proposal: { kind: "content", type: "notes.outline.v1", body: {} } }],
    steps: [{ step_id: "prepare", title, part_ids: ["engine", "note"] }],
    example_task: { title, input: title, step_ids: ["prepare"], result: { part_id: "note", location: title } },
  } });
  const preview = await user.invoke(blueprintActions.preview, { source: draft.source, target: { kind: "current_project" }, part_ids: ["engine"] });
  const candidate = preview.parts[0]?.candidates[0];
  m_blueprint_consent_assert.ok(candidate?.kind === "owner" && candidate.current.state === "present");
  const settingWrite = candidate.action;
  const value = { key, layer: "project", expected_revision: candidate.current.revision, request_id: "system-write", change: { set: "prologue" } };
  await m_blueprint_consent_assert.rejects(raw.invoke({ ...person, actor_id: "system.blueprints" }, settingWrite, value), { code: "actions.forbidden" });
  m_blueprint_consent_assert.equal(await user.invoke(projectSettingsCapabilities.runtime, []), null);

  let checked = 0;
  const clientFor = host.actionClient.bind(host);
  t.mock.method(host, "actionClient", (...args: Parameters<typeof host.actionClient>): ReturnType<typeof host.actionClient> => {
    const client = clientFor(...args);
    return { ...client, async invoke(caller: ActionCallContext, ref: ActionReference, input: unknown) {
      if (ref.capability_id === settingWrite.capability_id) {
        m_blueprint_consent_assert.equal(caller.actor_id, person.actor_id);
        m_blueprint_consent_assert.equal(caller.project_id, project.project_id);
        m_blueprint_consent_assert.equal(caller.user_action, undefined);
        await m_blueprint_consent_assert.rejects(client.invoke(caller, { ...pluginInstallActions.confirm, provider_id: PLUGIN_INSTALL_PROVIDER_ID },
          { preview_id: "consent-not-given", consent: true }), { code: "actions.forbidden" });
        checked++;
      }
      return client.invoke(caller, ref, input);
    } };
  });
  const result = await user.invoke(blueprintActions.apply, { preview_id: preview.preview_id, part_ids: ["engine"], request_id: "real-person" });
  m_blueprint_consent_assert.equal(result.steps[0]?.state, "applied");
  m_blueprint_consent_assert.equal(checked, 1);
  const layer = host.observation!.layer; layer.flush();
  const records = observed(layer, db => readRecords(db, { limit: 5000 }))!.value;
  const parent = records.find(r => r.fact === "action.call" && r.detail.action === "blueprints.adoption.apply" && r.outcome === "succeeded");
  m_blueprint_consent_assert.ok(parent?.work.invocation_id);
  m_blueprint_consent_assert.ok(records.some(r => r.detail.action === "projects.settings.write" && r.outcome === "succeeded" &&
    r.work.parent_invocation_id === parent.work.invocation_id && r.work.call_id === parent.work.call_id));
});
}
