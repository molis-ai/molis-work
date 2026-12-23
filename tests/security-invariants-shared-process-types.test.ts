import { testPluginPlatformHome } from "./fixtures/plugin-home.js";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { defineArtifactPreviewAction } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginHostServices } from "@molis-ai/molis-work-contracts/platform/plugin";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { DEMO_PROJECT_ID, LocalProjectDatabase, createPluginPlatform, openProjectVersionStores, seedDemoBoard } from "@molis-ai/molis-work-app-local-host";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { keepLibraryVersion } from "./fixtures/library-versions.js";

// BL-375 (98-1) & S-82 (User 2026-12-08 ruling, Decision 70): several plugins may declare and record the same process item type or 成果 type
// under their own plugin_uuid. Each version carries the producer the platform recorded, and S-81 still refuses any plugin writing a type its own Manifest does not declare.
// Everything goes through the real project platform: the supervisor's installs, the declaration owners, the version stores that
// ask the project's own installations before they write (S-81), and the services a plugin is started with.

const RESEARCH = "3f053f91-769b-456e-9f35-ae3362b15383", WRITING = "dc19cb13-3b50-4ddb-a263-82721d2cc90f", READER = "f61be499-3519-4039-87ad-6dd8d939272b";
const EXCERPT = "example.research-excerpt", NOTE = "example.research-note";
const ACTOR = "tester";

interface Shape { records?: string[]; reads?: string[]; pins?: string[] }

/** An installed plugin of its own publisher: the process item types it records and reads, and the 成果 types it pins. */
function plugin(id: string, shape: Shape, started: Map<string, PluginHostServices>): PluginDefinition {
  const previews = (shape.pins ?? []).map(type => defineArtifactPreviewAction(`${type}.preview`, "笔记", []));
  const types = (list: string[] = []) => list.map(artifact_type_id => ({ artifact_type_id, schema_version: 1 }));
  return { manifest: { plugin_uuid: id, name: id,
    publisher: { publisher_id: id }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [{ permission: "artifact:write", reason: "记下材料" }, { permission: "artifact:read", reason: "读材料" }],
    capabilities: { provides: [] }, ui: { contributions: [], views: [] }, actions: previews,
    artifacts: { produces: (shape.pins ?? []).map(type => ({ artifact_type_id: type, schema_version: 1, title: type, preview: { capability_id: `${type}.preview` } })), consumes: [] },
    process_items: { produces: types(shape.records), consumes: types(shape.reads) } },
  async start(context) {
    started.set(id, context.services!);
    return { views: [], actions: previews.map(preview => ({ ...preview, async handle() { return { media_type: "text/plain", text: "" }; } })) };
  } } as PluginDefinition;
}
/** The entry a project's start list gives: the definition, and the release row that keeps its Manifest on disk. */
const entry = (definition: PluginDefinition) => ({ definition });

/** A project of a fresh Home with the real platform; the version stores ask its own supervisor's installs before they write. */
function project(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "molis-shared-process-types-")));
  const file = join(home, "project.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file), versions = openProjectVersionStores(store);
  const platform = createPluginPlatform({ actions: pluginActions(store, DEMO_PROJECT_ID), project_id: DEMO_PROJECT_ID, actor_id: ACTOR, db: store.db, journal: store, ...versions, ui: new UiHost(),
    privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }), home: testPluginPlatformHome(home, () => null) });
  t.after(async () => {
    try { await platform.closeCoordination(); for (const instance of platform.runtime.list()) if (instance.state === "running") await platform.runtime.stop(instance.install_id); }
    finally { store.close(); rmSync(home, { recursive: true, force: true }); }
  });
  return { home, platform, versions, supervisor: platform.supervisor,
    install: (definition: PluginDefinition) => platform.runtime.install({ definition, deployment: "local", grants: ["artifact:read", "artifact:write"] }) };
}

const excerpt = (artifact_id: string, title: string) => ({ artifact_id, version: 1, artifact_type_id: EXCERPT, schema_version: 1,
  content: { kind: "inline" as const, payload: { quote: title } }, metadata: { title } });
const rows = (listed: ReturnType<NonNullable<PluginHostServices["artifacts"]>["listConsumable"]>) =>
  listed.map(row => [row.artifact_id, row.producer_plugin_id]).sort((a, b) => a[0]!.localeCompare(b[0]!));

for (const order of [[RESEARCH, WRITING], [WRITING, RESEARCH]] as const) {
  test(`BL375-01 BL375-02 BL375-03 BL375-04 BL375-05 two plugins record one process item type, installed ${order[0] === RESEARCH ? "research first" : "writing first"}; a reader takes all, one producer's, or nothing`, { timeout: 180_000 }, async t => {
    const p = project(t), started = new Map<string, PluginHostServices>();
    const definitions = new Map([
      [RESEARCH, plugin(RESEARCH, { records: [EXCERPT], reads: [EXCERPT], pins: [NOTE] }, started)],
      [WRITING, plugin(WRITING, { records: [EXCERPT] }, started)],
      [READER, plugin(READER, { reads: [EXCERPT] }, started)],
    ]);
    // BL375-01: whichever is installed first, the second one with the same process item type is not refused (S-82 is about 成果 only).
    const [first, second] = order;
    await p.supervisor.start([entry(definitions.get(first)!)]);
    await p.supervisor.start([entry(definitions.get(first)!), entry(definitions.get(second)!), entry(definitions.get(READER)!)]);
    assert.deepEqual([RESEARCH, WRITING, READER].map(id => p.supervisor.state(id)?.status), ["running", "running", "running"]);

    // Both record; the producer is the one the platform ran, whatever the input says.
    const forged = { project_id: "forged-project", actor_id: "forged", producer: { plugin_id: READER, plugin_version: "9", binding_signature: "forged" } };
    const research = started.get(RESEARCH)!.processItems!.record({ ...excerpt("research:1", "研究摘录"), ...forged } as Parameters<NonNullable<PluginHostServices["processItems"]>["record"]>[0]);
    const writing = started.get(WRITING)!.processItems!.record({ ...excerpt("writing:1", "写作摘录"), ...forged } as Parameters<NonNullable<PluginHostServices["processItems"]>["record"]>[0]);
    assert.deepEqual([research.artifact.producer_plugin_id, writing.artifact.producer_plugin_id], [RESEARCH, WRITING]);
    assert.deepEqual([research.artifact.producer_binding_signature, writing.artifact.producer_binding_signature], [RESEARCH, WRITING]);
    assert.deepEqual([research.artifact.project_id, research.artifact.owner_actor_id], [DEMO_PROJECT_ID, ACTOR]);
    // A version another user recorded under the research plugin is personal to that user.
    const foreign = p.versions.processItems.commands.registerVersion({ ...excerpt("research:other-person", "别人的摘录"), project_id: DEMO_PROJECT_ID, actor_id: "someone-else",
      producer: { plugin_id: RESEARCH, binding_signature: RESEARCH } });

    const reader = started.get(READER)!.artifacts!;
    // BL375-02: no filter is everything the reader may read, from both producers, each named by the platform.
    assert.deepEqual(rows(reader.listConsumable()), [["research:1", RESEARCH], ["writing:1", WRITING]]);
    assert.deepEqual(reader.listConsumable().map(row => row.title).sort(), ["写作摘录", "研究摘录"]);
    // BL375-03: one producer's only, or one type.
    assert.deepEqual(rows(reader.listConsumable({ producer_plugin_id: RESEARCH })), [["research:1", RESEARCH]]);
    assert.deepEqual(rows(reader.listConsumable({ producer_plugin_id: WRITING })), [["writing:1", WRITING]]);
    assert.deepEqual(rows(reader.listConsumable({ artifact_type_id: EXCERPT, producer_plugin_id: WRITING })), [["writing:1", WRITING]]);
    assert.deepEqual(rows(reader.listConsumable({ artifact_type_id: EXCERPT })), [["research:1", RESEARCH], ["writing:1", WRITING]]);
    // The research plugin reads the writing plugin's excerpt by type, as any consumer of the type does.
    assert.deepEqual(rows(started.get(RESEARCH)!.artifacts!.listConsumable({ producer_plugin_id: WRITING })), [["writing:1", WRITING]]);
    assert.equal(reader.read({ version_uuid: writing.artifact.version_uuid })?.producer_plugin_id, WRITING);

    // BL375-04: no match is an empty list, not an error.
    assert.deepEqual(reader.listConsumable({ producer_plugin_id: READER }), [], "a producer that recorded nothing");
    assert.deepEqual(reader.listConsumable({ producer_plugin_id: "9b275d28-cb5a-423f-9856-d2f9216be303" }), [], "a producer never installed");
    assert.deepEqual(reader.listConsumable({ artifact_type_id: NOTE }), [], "a type the reader does not declare");
    // BL375-05: a filter never widens what the reader may read: another user's personal version, and an undeclared type, stay out.
    assert.equal(p.versions.processItems.query.getArtifactVersion(DEMO_PROJECT_ID, { version_uuid: foreign.artifact.version_uuid })?.owner_actor_id, "someone-else",
      "the other user's version is really there; only its personal owner keeps it out");
    assert.equal(reader.listConsumable({ producer_plugin_id: RESEARCH }).some(row => row.artifact_id === "research:other-person"), false);
    assert.deepEqual(started.get(WRITING)!.artifacts!.listConsumable({ producer_plugin_id: RESEARCH }), [], "the writing plugin does not declare that it reads excerpts");
    assert.deepEqual(started.get(WRITING)!.artifacts!.listConsumable({ artifact_type_id: EXCERPT }), [], "nor by type, though excerpts are there");
    // P2: declared optional filter keys set to undefined are omitted before validation, and null stays rejected. A key the filter does not
    // declare is dropped (batch 113 W1-b): it narrows nothing and widens nothing, so the listing is the plain one, still this project's only.
    const optionalFilter: import("@molis-ai/molis-work-plugin-sdk").PluginConsumableFilter = { producer_plugin_id: undefined, artifact_type_id: undefined };
    const listedWithUndefined: import("@molis-ai/molis-work-plugin-sdk").PluginConsumableVersion[] = reader.listConsumable(optionalFilter);
    assert.deepEqual(rows(listedWithUndefined), [["research:1", RESEARCH], ["writing:1", WRITING]]);
    assert.deepEqual(rows(reader.listConsumable({ artifact_type_id: EXCERPT, producer_plugin_id: undefined })), [["research:1", RESEARCH], ["writing:1", WRITING]]);
    for (const undeclared of [{ unknown_key: undefined }, { producer_id: RESEARCH }, { type: EXCERPT }, { actor_id: "forged" }, { project_id: "other" }]) {
      assert.deepEqual(rows(Reflect.apply(reader.listConsumable, null, [undeclared])), rows(reader.listConsumable({})), `an undeclared key is dropped: ${JSON.stringify(undeclared)}`);
    }
    for (const bad of [{ producer_plugin_id: "" }, { producer_plugin_id: null }, null, RESEARCH, [EXCERPT], 123]) {
      assert.throws(() => Reflect.apply(reader.listConsumable, null, [bad]), { code: "actions.input_invalid" }, `invalid filter must not widen to all: ${JSON.stringify(bad)}`);
    }
  });
}

test("BL375-05 a reader without the read grant is refused, with or without a filter", { timeout: 180_000 }, async t => {
  const p = project(t), started = new Map<string, PluginHostServices>();
  const NO_GRANT = "099f2afe-dd5e-4454-ba80-53829623761a";
  await p.supervisor.start([entry(plugin(RESEARCH, { records: [EXCERPT] }, started)), { ...entry(plugin(NO_GRANT, { reads: [EXCERPT] }, started)), grants: ["artifact:write"] }]);
  started.get(RESEARCH)!.processItems!.record(excerpt("research:1", "研究摘录"));
  const denied = started.get(NO_GRANT)!.artifacts!;
  for (const filter of [undefined, { producer_plugin_id: RESEARCH }]) assert.throws(() => denied.listConsumable(filter), { code: "plugin.grant_denied" });
});

test("BL375-06 S-82 two distinct plugins declaring the same 成果 type both install and write under their own producer_plugin_id, while an undeclared plugin is still refused", { timeout: 180_000 }, async t => {
  for (const [first, second] of [[RESEARCH, WRITING], [WRITING, RESEARCH]] as const) {
    const p = project(t), started = new Map<string, PluginHostServices>();
    const both = (id: string) => plugin(id, { records: [EXCERPT], pins: [NOTE] }, started);
    await p.supervisor.start([entry(both(first)), entry(both(second)), entry(plugin(READER, { reads: [EXCERPT] }, started))]);
    assert.deepEqual([first, second, READER].map(id => p.supervisor.state(id)?.status), ["running", "running", "running"]);
    // A 成果 is a reference to the body the 成果库 keeps in the project's Home (batch 111-3b).
    const pin = (id: string, artifact_id: string) => keepLibraryVersion(p.home, p.versions.artifacts, {
      project_id: DEMO_PROJECT_ID, actor_id: ACTOR, artifact_id, version: 1, artifact_type_id: NOTE, schema_version: 1,
      producer: { plugin_id: id, binding_signature: id }, payload: { title: artifact_id },
      origin: { kind: "pinned", subject: { kind: "note", id: artifact_id }, revision: "1" }, title: artifact_id, media_type: "application/json",
    });
    assert.equal((await pin(first, "note-first")).artifact.producer_plugin_id, first);
    assert.equal((await pin(second, "note-second")).artifact.producer_plugin_id, second);
    await assert.rejects(pin(READER, "note-undeclared"), { code: "artifacts.artifact.type_undeclared" }, "a plugin that did not declare the 成果 type is still refused (S-81)");
  }
});
