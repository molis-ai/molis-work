import { declarationRefusal } from "./fixtures/declaration-manifest.js";
import { randomUUID } from "node:crypto";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import type { ArtifactReference, ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { FILE_SNAPSHOT_SCHEMA_VERSION, FILE_SNAPSHOT_TYPE } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { PLUGIN_PACKAGE_FILES, PluginWiringError, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { MATERIALS_PROVIDER_ID, SYSTEM_MATERIALS_SOURCE, SYSTEM_OUTPUT_SOURCES } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { MemoryPluginConsentLedger, MemoryPluginWiringRepository, PluginInputGraph, consentSubject, type PluginHostLifecycle } from "@molis-ai/molis-work-plugin-runtime";

// Files retirement S1 (specs/batch-06-shared-tools §3, BSH-05): the platform's materials service is a registered producer, not a plugin.
// A Manifest may name it as a default source only with a port it offers; a binding may read it; a version on its output must be one it
// wrote under its current signature; and the Host agrees for its own build to read it by default only on a target's first install here.

const PROJECT = "project-materials";
const DIFF = "c89263ad-d611-448e-8308-21121ba1a216";

function consumerManifest(port = "before"): PluginManifest {
  return {
    plugin_uuid: DIFF, name: "Reader",
    publisher: { publisher_id: "fixture" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [{ permission: "artifact:read", reason: "Read the snapshot" }], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    process_items: { produces: [], consumes: [{ artifact_type_id: FILE_SNAPSHOT_TYPE, schema_version: FILE_SNAPSHOT_SCHEMA_VERSION }] },
    ports: { inputs: [{ port: "before", artifact_type_id: FILE_SNAPSHOT_TYPE, schema_version: FILE_SNAPSHOT_SCHEMA_VERSION,
      default_source: { plugin_id: MATERIALS_PROVIDER_ID, port } }], outputs: [] },
  };
}

test("BSH-05 a Manifest names system.materials as a default source only with a port the platform offers", () => {
  assert.doesNotThrow(() => parsePluginManifest(consumerManifest("before")));
  assert.throws(() => parsePluginManifest(consumerManifest("diagram")), declarationRefusal(/system\.materials/u));
});

function graphOver(versions: Map<string, ArtifactVersionRecord>) {
  const manifest = consumerManifest();
  const lifecycle: PluginHostLifecycle = {
    manifest: id => id === DIFF ? manifest : undefined, contract: () => undefined, generation: id => id === DIFF ? 1 : undefined,
    installation: () => undefined, enabledPluginIds: () => [DIFF], ensureStarted: async () => undefined,
  };
  const read = (reference: ArtifactReference) => versions.get(reference.version_uuid) ?? null;
  return new PluginInputGraph({ projectId: PROJECT, lifecycle, repository: new MemoryPluginWiringRepository(), artifacts: { read },
    systemSources: SYSTEM_OUTPUT_SOURCES });
}

function snapshot(artifact_id: string, producer: string, signature: string): ArtifactVersionRecord {
  return { version_uuid: randomUUID(), artifact_id, version: 1, artifact_type_id: FILE_SNAPSHOT_TYPE, schema_version: FILE_SNAPSHOT_SCHEMA_VERSION, producer_plugin_id: producer,
    producer_binding_signature: signature, availability: "available", lifecycle_state: "active" } as ArtifactVersionRecord;
}

test("BSH-05 a binding reads system.materials; a version on its output that another producer or an old signature wrote is not handed on", () => {
  const versions = new Map<string, ArtifactVersionRecord>();
  const graph = graphOver(versions);
  assert.throws(() => graph.bind({ project_id: PROJECT, actor_id: "owner", target_plugin_id: DIFF, target_port: "before", source_plugin_id: MATERIALS_PROVIDER_ID,
    source_port: "files", origin: "user" }), (error: unknown) => error instanceof PluginWiringError && error.code === "plugin.port_type_mismatch");
  graph.bind({ project_id: PROJECT, actor_id: "owner", target_plugin_id: DIFF, target_port: "before", source_plugin_id: MATERIALS_PROVIDER_ID, source_port: "before", origin: "user" });
  assert.ok(graph.view().plugins[0]?.ports[0]?.candidates.some(candidate => candidate.source_plugin_id === MATERIALS_PROVIDER_ID && candidate.source_port === "before"));

  const own = snapshot("own", MATERIALS_PROVIDER_ID, SYSTEM_MATERIALS_SOURCE.signature);
  versions.set(own.version_uuid, own);
  graph.publish({ plugin_id: MATERIALS_PROVIDER_ID, port: "before", reference: { version_uuid: own.version_uuid } });
  assert.deepEqual(graph.reference(DIFF, "before"), { version_uuid: own.version_uuid });

  // BSH-07: after adoption the retired Files producer id/signature is not the platform's current registration; the same subject
  // (fixed version or snapshot) cannot be handed on or read back under the old identity.
  for (const [id, producer, signature] of [["forged", "4d58cf59-d69d-4fb8-8bfe-246a66520f93", SYSTEM_MATERIALS_SOURCE.signature], ["stale", MATERIALS_PROVIDER_ID, "an-old-signature"]] as const) {
    const wrong = snapshot(id, producer, signature);
    versions.set(wrong.version_uuid, wrong);
    graph.publish({ plugin_id: MATERIALS_PROVIDER_ID, port: "before", reference: { version_uuid: wrong.version_uuid } });
    assert.equal(graph.reference(DIFF, "before"), null, `${id}: not the platform's current registration`);
  }
  assert.throws(() => graph.publish({ plugin_id: MATERIALS_PROVIDER_ID, port: "diagram", reference: { version_uuid: own.version_uuid } }),
    (error: unknown) => error instanceof PluginWiringError && error.code === "plugin.port_unknown");
});

test("BSH-06 the Host agrees for its build to read system.materials by default only on the target's first install in this Home", () => {
  const subject = consentSubject.defaultWiring("before", { plugin_id: MATERIALS_PROVIDER_ID, port: "before" });
  const grant = { kind: "default_wiring" as const, subject };
  const entry = (plugin_id: string, grants: readonly { kind: "default_wiring"; subject: string }[]) =>
    ({ plugin_id, manifest_digest: "digest", granted_by: "host_build" as const, grants, at: "2026-11-11T00:00:00.000Z" });
  const fresh = new MemoryPluginConsentLedger();
  assert.equal(fresh.record(entry(DIFF, [grant])).length, 1, "a first install in a Home with no record of the target is agreed for");
  const upgraded = new MemoryPluginConsentLedger();
  upgraded.record(entry(DIFF, [{ kind: "default_wiring", subject: "before<-io.molis.work.files:before@files-signature" }]));
  assert.equal(upgraded.record(entry(DIFF, [grant])).length, 0, "an upgrade waits for the person");
  assert.equal(upgraded.consents(DIFF).filter(row => row.subject === subject).length, 0);
  const person = upgraded.record({ ...entry(DIFF, [grant]), granted_by: "user" as const });
  assert.equal(person.length, 1, "the person's own agreement is recorded");
});

test("BSH-06 the person agrees to a shipped plugin's default from system.materials only through the Host's settings entry, and only to what its Manifest declares", { timeout: 60_000 }, async t => {
  const { openTestHome } = await import("./fixtures/test-home.js");
  const { HomeConsentLedger, PLUGIN_CONSENT_PERMISSIONS, pluginConsentActions } = await import("@molis-ai/molis-work-app-local-host");
  const { ActionError, LOCAL_PERSON_ACTOR_ID } = await import("@molis-ai/molis-work-contracts/platform/actions");
  const f = await openTestHome(t);
  const DIFF_ID = "b146d5da-fb05-4e3a-9e7a-1b1038f79ceb";
  const project = await f.createProject("Grant defaults", [DIFF_ID]);
  const overview = await f.web.get<{ plugins: import("@molis-ai/molis-work-contracts/platform/plugin-trust").ProjectPluginInstalledView[] }>(
    "/projects/" + project.project_id + "/api/plugin-trust/overview");
  const target = overview.plugins.find(row => row.plugin_id === DIFF_ID)?.uninstall_target;
  assert.ok(target);
  const grant = (input: object) => f.web.post<{ consent: { subject: string; granted_by: string; revoked_at: string | null } }>("/api/settings/plugin-consents/grant-default-source", { target, ...input });
  const subject = consentSubject.defaultWiring("before", { plugin_id: MATERIALS_PROVIDER_ID, port: "before" });
  const ledger = new HomeConsentLedger(f.home);
  const active = () => ledger.consents(DIFF_ID).filter(row => row.subject === subject && row.revoked_at === null);
  const initial = active();
  assert.deepEqual(initial.map(row => row.granted_by), ["host_build"]);
  const standing = await grant({ plugin_id: DIFF_ID, port: "before" });
  assert.equal(standing.consent.granted_by, "host_build", "an existing grant keeps its original attribution");
  assert.deepEqual(active(), initial);
  await f.web.post("/api/settings/plugin-consents/revoke", { consent_id: initial[0]!.consent_id });
  assert.deepEqual(active(), []);
  const { consent } = await grant({ plugin_id: DIFF_ID, port: "before" });
  assert.deepEqual([consent.subject, consent.granted_by, consent.revoked_at], [subject, "user", null]);
  assert.deepEqual(active().map(row => row.granted_by), ["user"]);
  // Agreeing again keeps the one standing row.
  await grant({ plugin_id: DIFF_ID, port: "before" });
  assert.deepEqual(active().map(row => row.granted_by), ["user"]);
  // A port whose default is another plugin's, a port it does not have, and a plugin the Host does not ship are refused, and nothing is written.
  const rows = new HomeConsentLedger(f.home).consents(DIFF_ID).length;
  for (const input of [{ plugin_id: DIFF_ID, port: "changeset" }, { plugin_id: DIFF_ID, port: "nothing" }, { plugin_id: "4bf7faa7-ba22-41cd-a4ff-972244eaa4b2", port: "before" }]) {
    await assert.rejects(grant(input), (error: unknown) => (error as { code?: string }).code === "actions.target_invalid", JSON.stringify(input));
  }
  assert.equal(new HomeConsentLedger(f.home).consents(DIFF_ID).length, rows);
  // Not through the settings entry (a forged audit line, or none): refused before the ledger.
  for (const user_action of [undefined, { source: "web", conversation_ref: "web:settings:plugin-consents", message_ref: "web:request:forged" }] as const) {
    await assert.rejects(f.host.homeActionClient().invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: PLUGIN_CONSENT_PERMISSIONS, ...(user_action ? { user_action } : {}) },
      pluginConsentActions.grantDefaultSource, { plugin_id: DIFF_ID, port: "after", target }), (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden");
  }
  assert.ok(!new HomeConsentLedger(f.home).consents(DIFF_ID).some(row => row.subject.startsWith("after<-system.materials") && row.granted_by === "user"));
});

test("BSH-06 the settings page lists a shipped plugin's platform default the person has not agreed to now, and agreeing through the settings entry clears it", { timeout: 60_000 }, async t => {
  const { openTestHome } = await import("./fixtures/test-home.js");
  const { HomeConsentLedger } = await import("@molis-ai/molis-work-app-local-host");
  const f = await openTestHome(t);
  const DIFF_ID = "b146d5da-fb05-4e3a-9e7a-1b1038f79ceb";
  const project = await f.createProject("Pending defaults", [builtinPluginUuid("diff")]);
  type View = { plugin_id: string; uninstall_target: object; pending_defaults: { port: string; source_plugin_id: string; source_name: string; source_port: string }[] };
  const pending = async () => (await f.web.get<{ plugins: View[] }>(`/projects/${project.project_id}/api/plugin-trust/overview`)).plugins.find(row => row.plugin_id === DIFF_ID)!.pending_defaults;
  assert.deepEqual(await pending(), [], "a true first install was agreed by the Host's build");
  // The person takes one back, as after an upgrade the Host never agrees again: that port is offered for the person's own agreement.
  const ledger = new HomeConsentLedger(f.home);
  const before = consentSubject.defaultWiring("before", { plugin_id: MATERIALS_PROVIDER_ID, port: "before" });
  const row = ledger.consents(DIFF_ID).find(item => item.subject === before && item.revoked_at === null)!;
  await f.web.post("/api/settings/plugin-consents/revoke", { consent_id: row.consent_id });
  assert.deepEqual(await pending(), [{ port: "before", source_plugin_id: MATERIALS_PROVIDER_ID, source_name: SYSTEM_MATERIALS_SOURCE.name, source_port: "before" }]);
  const target = (await f.web.get<{ plugins: View[] }>("/projects/" + project.project_id + "/api/plugin-trust/overview"))
    .plugins.find(item => item.plugin_id === DIFF_ID)!.uninstall_target;
  await f.web.post("/api/settings/plugin-consents/grant-default-source", { plugin_id: DIFF_ID, port: "before", target });
  assert.deepEqual(await pending(), []);
  assert.ok(ledger.consents(DIFF_ID).some(item => item.subject === before && item.granted_by === "user" && item.revoked_at === null));
});

test("129-6 a manually installed reader can reapprove only the platform default of the exact installation shown", { timeout: 60_000 }, async t => {
  const { createPackageProject, openTestHome } = await import("./fixtures/test-home.js");
  const { codeBundle } = await import("./fixtures/code-package.js");
  const { HomeConsentLedger } = await import("@molis-ai/molis-work-app-local-host");
  const f = await openTestHome(t);
  const project = await createPackageProject(f, "Reader");
  const bundle = codeBundle(undefined, (files, { plugin_uuid, publisher, entrypoints }) => {
    // An input port needs a receiver, including when the person has not yet accepted its default wiring.
    files[PLUGIN_PACKAGE_FILES.entry] = `export default {
      start() {
        return { views: [], onUpstreamReady(inputs) {
          if (!inputs.before?.version_uuid) throw new Error("Expected the before snapshot");
        } };
      }
    };`;
    return { ...consumerManifest(), plugin_uuid, publisher, entrypoints };
  });
  const id = bundle.payload.manifest.plugin_uuid;
  await project.install(bundle);
  const ledger = new HomeConsentLedger(f.home);
  const subject = consentSubject.defaultWiring("before", { plugin_id: MATERIALS_PROVIDER_ID, port: "before" });
  const active = () => ledger.consents(id).find(item => item.subject === subject && item.revoked_at === null);
  if (active()) await f.web.post("/api/settings/plugin-consents/revoke", { consent_id: active()!.consent_id });
  const row = async () => (await project.overview()).find(item => item.plugin_id === id)!;
  const { uninstall_target: target, pending_defaults } = await row();
  assert.ok(target);
  assert.deepEqual(pending_defaults.map(item => [item.port, item.source_plugin_id]), [["before", MATERIALS_PROVIDER_ID]]);
  const grant = () => f.web.post("/api/settings/plugin-consents/grant-default-source", { plugin_id: id, target, port: "before" });
  await grant();
  assert.equal(active()?.granted_by, "user");
  assert.deepEqual((await row()).pending_defaults, []);
  await f.web.post("/api/settings/plugin-consents/revoke", { consent_id: active()!.consent_id });
  await project.uninstall(id);
  await assert.rejects(grant(), { code: "actions.target_invalid" });
  await project.install(bundle);
  if (active()) await f.web.post("/api/settings/plugin-consents/revoke", { consent_id: active()!.consent_id });
  await assert.rejects(grant(), { code: "actions.provider_changed" });
  assert.equal(active(), undefined);
});
