import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { compileActionSchema } from "@molis-ai/molis-work-kernel";
import { formActions } from "@molis-ai/molis-work-plugin-form";
import { pptActions } from "@molis-ai/molis-work-plugin-ppt";
import { datasetActions } from "@molis-ai/molis-work-plugin-dataset";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import * as module from "@molis-ai/molis-work-module-artifacts";
import { catalogProblems, homeStores } from "@molis-ai/molis-work-app-local-host/testing";
import { createWorkbenchUiHost } from "@molis-ai/molis-work-app-workbench";
import { artifactBrowserUiContribution, artifactReferenceUiContribution, clientPluginDirectory, railEntries } from "@molis-ai/molis-work-app-workbench/testing";
import { withPageText } from "./fixtures/page-text.js";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("RAC-2340 platform Artifact navigation and declared surfaces remain reachable without any project Plugins", () => withPageText("zh", [], () => {
  assert.equal(PAGE_REGISTRATIONS.some(entry => entry.manifest.plugin_uuid === "artifacts"), false);
  assert.deepEqual(railEntries([], []), []);
  const tabs = clientPluginDirectory([], ["artifacts", "sessions", "memory"]);
  assert.deepEqual(tabs.map(entry => entry.id).sort(), ["artifacts", "home", "market", "memory", "sessions"]);
  const directory = new Map(tabs.map(entry => [entry.id, entry]));
  assert.equal(directory.get("home")?.icon, "home");
  assert.equal(directory.get("market")?.icon, "grid");
  for (const [id, icon, acceptsObjects] of [["artifacts", "package", true], ["sessions", "history", true], ["memory", "note", false]] as const) {
    const entry = directory.get(id);
    assert.ok(entry);
    assert.equal(entry.platform, true);
    assert.equal(entry.order, undefined, "an offered plugin ID cannot turn a platform page into a plugin");
    assert.deepEqual([entry.icon, entry.accepts_objects], [icon, acceptsObjects]);
  }
  const host = createWorkbenchUiHost([]);
  assert.equal(host.list().length, 2);
  const html = host.mountDeclared({ contribution_id: "io.molis.work.native.artifacts.reference.v1", surface: "reference",
    model: { value: "result", label: "kept" } }).html;
  assert.match(html, /data-copy-value="result"/u);
}));

test("RAC-2341 resolved registrations cannot take the platform key or replace its declared UI", () => {
  assert.deepEqual(catalogProblems(PAGE_REGISTRATIONS), []);
  const alias = ["arti", "facts"].join("");
  const first = PAGE_REGISTRATIONS[0]!;
  assert.match(catalogProblems([{ ...first, manifest: { ...first.manifest, plugin_uuid: alias } }]).join("\n"), /id belongs to the platform/u);
  const host = createWorkbenchUiHost([]), before = host.list();
  assert.throws(() => host.register({ ...artifactBrowserUiContribution, descriptor: { ...artifactBrowserUiContribution.descriptor, plugin_id: "ea99aaa1-4179-4f08-861a-8ad6299c344d" } }), { code: "ui_host.contribution_conflict" });
  assert.deepEqual(host.list(), before);
});

test("pinning a form, presentation or dataset returns a version UUID independent of display numbering", () => {
  for (const { artifactPin } of [formActions, pptActions, datasetActions]) {
    const { artifact } = artifactPin.action.output_schema!.properties as Record<string, Record<string, unknown>>;
    const valid = compileActionSchema(artifact!);
    assert.equal(valid({ version_uuid: "18102f22-c91e-49df-8a7b-597bd5125478" }), true, artifactPin.capability_id);
    assert.equal(valid({ artifact_id: "example", version: 1 }), false, artifactPin.capability_id);
    assert.equal(valid({ version_uuid: "example" }), false, artifactPin.capability_id);
  }
});

test("RAC-2344 the 成果库 keeps no Home folder of its own: its bodies and big originals are Home assets, snapshotted and purged with them", () => {
  const stores = homeStores().stores;
  assert.deepEqual(stores.filter(store => store.path === "artifacts"), [], "batch 111-3b: the originals folder is gone");
  assert.equal(stores.find(store => store.path === "blobs")?.owner, "packages/storage");
});

test("RAC-2342: platform Artifact UI has no Plugin Manifest or registration; the Module serves the actions and the Host declares the type", () => {
  assert.equal(existsSync(new URL("../plugins/native/artifacts", import.meta.url)), false, "no Plugin shell, duplicate actions or schemas");
  assert.equal(artifactBrowserUiContribution.descriptor.contribution_id, "io.molis.work.native.artifacts.browser.v1");
  assert.equal(artifactReferenceUiContribution.descriptor.contribution_id, "io.molis.work.native.artifacts.reference.v1");
  // The type the 成果库 writes is the Host's own producer's declaration, with the preview action that type names.
  assert.deepEqual(module.ARTIFACTS_HOST_PRODUCER.produces.map(type => type.artifact_type_id), ["io.molis.work.document"]);
  assert.deepEqual(module.ARTIFACTS_HOST_PRODUCER.actions.map(action => action.capability_id), ["artifacts.documents.preview"]);
  assert.ok(module.ARTIFACT_ACTIONS.some(action => action === module.ARTIFACTS_HOST_PRODUCER.actions[0]), "and it is one of the 19 the module serves");
});

test("RAC-2342: the Module keeps all 19 actions and the platform provider and producer identities", () => {
  assert.equal(module.ARTIFACT_ACTIONS.length, 19);
  // RAC-1047 (PG-077): the id the actions are called by and the identity a version carries are two constants with one value each, pinned.
  assert.equal(module.ARTIFACTS_PROVIDER_ID, "system.artifacts");
  assert.equal(module.ARTIFACTS_PROVIDER_TITLE, "Artifacts");
  assert.deepEqual({ ...module.ARTIFACT_PRODUCER }, { plugin_id: "system.artifacts" });
  assert.equal(module.ARTIFACTS_PLUGIN_ID, "system.artifacts");
  const version_uuid = "1de46e12-502c-4534-a71a-4e200aab62dc";
  const url = module.artifactVersionPath({ version_uuid });
  assert.equal(url, "/artifacts/versions/1de46e12-502c-4534-a71a-4e200aab62dc");
  const result = { artifact_id: "a b", version: 3, url, title: "Report", reused: false, warnings: [], text_available: true };
  for (const action of [module.artifactsActions.importFile, module.artifactsActions.importExternal]) {
    const valid = compileActionSchema(action.action.output_schema!);
    assert.equal(valid({ ...result, version_uuid }), true);
    assert.equal(valid(result), false, action.capability_id);
    assert.equal(valid({ ...result, version_uuid: "a b" }), false);
  }
});

// Batch 111-3b: every 成果 is a reference to its body (its owner's version, or the body the 成果库 keeps), so the version the module's actions hand
// out says so; a record with inline content does not match their contract. A reader that read the body fills `payload`, still a reference.
test("RAC-2342: a 成果 the module's actions hand out is a reference to its body; a record with inline content does not match their contract", () => {
  const valid = compileActionSchema(module.artifactsActions.read.action.output_schema!);
  const version_uuid = "5b4f3f0e-2c1d-4e8a-9b7c-6d5e4f3a2b1c";
  const record = { version_uuid, artifact_id: "report", version: 1, project_id: "project", artifact_type_id: "io.molis.work.document", schema_version: 1,
    producer_plugin_id: "system.artifacts", owner_actor_id: "person",
    content_kind: "reference", payload: { content: "Body" }, content_ref: module.libraryBodyUuid("project", version_uuid), content_digest: `sha256:${"a".repeat(64)}`,
    size_bytes: 20, metadata: {}, scope: "personal", availability: "available", unavailable_reason: null, lifecycle_state: "active", supersedes_version: null,
    created_by: "person", created_at: "2026-12-18T00:00:00.000Z", archived_at: null, archived_by: null,
    origin: { kind: "imported", file_name: "report.md" }, title: "Report", media_type: "text/markdown", trace: [] };
  const view = (selected: unknown) => ({ selected, requested: { version_uuid }, compatibility: null });
  assert.equal(valid(view(record)), true);
  assert.equal(valid(view({ ...record, content_kind: "inline", content_ref: null })), false);
});

test("RAC-2342: the Host and workspace plugin packages import no retired 成果库 Plugin code", () => {
  const importers = ["apps/local-host/src/", "horizontal/connectors/src/", "horizontal/models/src/", "horizontal/sessions/src/", "horizontal/assistant/src/"].flatMap(directory => readdirSync(new URL(`../${directory}`, import.meta.url), { recursive: true, encoding: "utf8" })
    .map(file => directory + file)).filter(file => file.endsWith(".ts") && read(file).includes("@molis-ai/molis-work-plugin-artifacts"));
  assert.deepEqual(importers, []);
  assert.equal(PAGE_REGISTRATIONS.some(entry => entry.package_name === "@molis-ai/molis-work-plugin-artifacts"), false);
});
