import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest, PluginProcessItemInput } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { ArtifactsModule, ProcessItemsModule, createPluginArtifactOperations } from "@molis-ai/molis-work-module-artifacts";
import { DEMO_PROJECT_ID, LocalProjectDatabase, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { pinnedArtifact } from "./fixtures/artifacts.js";
import { artifactPreview } from "./fixtures/artifact-preview.js";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { keepLibraryVersion } from "./fixtures/library-versions.js";

const PLUGIN = "83d13fd7-8764-4c78-8bb1-802aa4a69ef4";
const TYPE = "example.note";
const ITEM = "example.item";
const ACTOR = "installed-person";

function manifest(): PluginManifest {
  const preview = artifactPreview(PLUGIN, TYPE);
  return { plugin_uuid: PLUGIN, name: "Operations test",
    publisher: { publisher_id: "molis" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: ["artifact:read", "artifact:write"].map(permission => ({ permission, reason: "Fixed versions" })),
    capabilities: { provides: [] }, ui: { contributions: [] }, actions: [preview.definition],
    artifacts: { produces: [preview.type], consumes: [{ artifact_type_id: TYPE, schema_version: 1 }] },
    process_items: { produces: [{ artifact_type_id: ITEM, schema_version: 1 }], consumes: [{ artifact_type_id: ITEM, schema_version: 1 }] } };
}

function harness() {
  const directory = mkdtempSync(join(tmpdir(), "molis-artifact-operations-"));
  const file = join(directory, "project.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file);
  const ports = { db: store.db, appendEvent: (event: Parameters<LocalProjectDatabase["appendEvent"]>[0]) => store.appendEvent(event),
    eventCursor: (projectId: string) => store.eventCursor(projectId) };
  const api = new ArtifactsModule({ ...ports, homeOwner: "home-person" });
  const process = new ProcessItemsModule(ports);
  const grants = new Set(["artifact:read", "artifact:write"]);
  const authorized: string[] = [];
  let author: string | undefined;
  let callerCurrent = true;
  const operations = (declaration = manifest(), actor_id = ACTOR, project_id = DEMO_PROJECT_ID, keptContent?: (version: ArtifactVersionRecord) => Promise<unknown>) => createPluginArtifactOperations({
    api, process, manifest: declaration, actor_id, project_id, author: () => author, assertInput: assertActionInput, ...(keptContent ? { keptContent } : {}),
    assertCallerCurrent() { if (!callerCurrent) throw new ActionError("actions.forbidden", "Caller revoked", { text_key: "" }); },
    authorize(permission) {
      authorized.push(permission);
      if (!grants.has(permission)) throw new ActionError("actions.forbidden", "Grant revoked", { text_key: "" });
    },
  });
  const snapshot = () => ({ artifacts: api.query.listArtifacts(DEMO_PROJECT_ID), process: process.query.listArtifacts(DEMO_PROJECT_ID),
    cursor: store.eventCursor(DEMO_PROJECT_ID) });
  /**
   * A 成果 this plugin produced, as the 成果库 holds one (batch 111-3b): a reference to the body it keeps in this Home, under the plugin's identity.
   * A plugin fixes its 成果 with `services.fixedVersions`; these operations only read them.
   */
  const produce = async (input: ReturnType<typeof artifact>, producer = PLUGIN) => (await keepLibraryVersion(directory, api,
    { ...input, project_id: DEMO_PROJECT_ID, actor_id: ACTOR, producer: { plugin_id: producer } })).artifact;
  return { store, api, process, grants, authorized, operations, snapshot, produce, setAuthor(value: string) { author = value; },
    revokeCaller() { callerCurrent = false; },
    close() { store.close(); rmSync(directory, { recursive: true, force: true }); } };
}

const item = (artifact_id: string, version = 1): PluginProcessItemInput => ({ artifact_id, version, artifact_type_id: ITEM, schema_version: 1,
  content: { kind: "inline", payload: { note: `${artifact_id} v${version}` } } });
const artifact = (artifact_id: string, version = 1) => ({ artifact_id, version, artifact_type_id: TYPE, schema_version: 1, payload: { note: `${artifact_id} v${version}` },
  ...pinnedArtifact(`${artifact_id} v${version}`) });
const denied = (error: unknown) => error instanceof ActionError && error.code === "artifacts.plugin_denied";
const incompatible = (error: unknown) => error instanceof ActionError && error.code === "artifacts.plugin_incompatible";
const inputInvalid = (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid";

test("W5-01-D1-01 W5-01-D1-04 W5-01-D1-06: direct owner operations preserve writes and identity without registering a provider", async () => {
  const rig = harness();
  try {
    const actions = pluginActions(rig.store, DEMO_PROJECT_ID);
    const caller = { actor_id: ACTOR, project_id: DEMO_PROJECT_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: ["*"] };
    const directory = actions.registry.discover(caller);
    const declaration = manifest(), ops = rig.operations(declaration);
    declaration.plugin_uuid = "784bd0cd-31a4-48db-a25e-f4047b5e209b";
    declaration.artifacts.produces.length = 0;
    declaration.process_items!.produces.length = 0;
    assert.deepEqual(actions.registry.discover(caller), directory, "an owner operation does not create an SDK provider");
    const forged = { project_id: "other-project", actor_id: "other-actor", owner_actor_id: "other-owner", scope: "team_project",
      producer: { plugin_id: "other", plugin_version: "99" } };
    const cursor = rig.store.eventCursor(DEMO_PROJECT_ID);
    const recorded = ops.process.record({ ...item("step"), ...forged });
    assert.equal(recorded.artifact.project_id, DEMO_PROJECT_ID);
    assert.equal(recorded.artifact.created_by, ACTOR);
    assert.equal(recorded.artifact.producer_plugin_id, PLUGIN);
    assert.equal(recorded.artifact.scope, "personal");
    assert.equal(recorded.artifact.owner_actor_id, ACTOR);
    assert.equal(recorded.replayed, false);
    assert.ok(recorded.observed_event_cursor > cursor);
    const before = rig.snapshot();
    assert.equal(ops.process.record(item("step")).replayed, true);
    assert.deepEqual(rig.snapshot(), before);
    // The operations write no 成果 (batch 111-3b: a plugin fixes them with `services.fixedVersions`); one it produced is read as any other, and as its own.
    for (const removed of ["publish", "head"]) assert.equal(removed in ops.client, false, removed);
    const published = await rig.produce(artifact("note"));
    assert.equal(published.owner_actor_id, "home-person");
    assert.deepEqual(ops.client.read(published), published);
    assert.deepEqual(ops.client.readOwn(published), published);
    assert.deepEqual(ops.process.readOwn(recorded.artifact), recorded.artifact);
    assert.equal(rig.operations(manifest(), ACTOR, "another-project").process.head("step"), null);
  } finally { rig.close(); }
});

test("W5-01-D1-02: process recovery uses only its store, producer UUID and personal owner across replacements", async () => {
  const rig = harness();
  try {
    const declaration = manifest();
    declaration.artifacts.consumes = [];
    declaration.process_items!.consumes = [];
    const ops = rig.operations(declaration);
    assert.equal(ops.process.head("missing"), null);
    assert.equal(ops.process.readOwn({ artifact_id: "missing", version: 1 }), null);
    const report = await rig.produce(artifact("artifact-only"));
    assert.equal(ops.process.head(report.artifact_id), null);
    assert.equal(ops.process.readOwn(report), null);
    const first = ops.process.record(item("process-only")).artifact;
    const second = ops.process.record(item("process-only", 2)).artifact;
    assert.equal(ops.client.readOwn(first), null);
    assert.equal(ops.process.readOwn({ artifact_id: first.artifact_id, version: 3 }), null);
    assert.deepEqual(ops.process.head(first.artifact_id), { version_uuid: second.version_uuid, version: 2 });
    rig.process.commands.archiveVersion({ ...first, actor_id: ACTOR });
    rig.process.commands.markUnavailable({ ...second, actor_id: ACTOR, reason: "Removed source" });
    assert.equal(ops.process.readOwn(first)?.lifecycle_state, "archived");
    assert.equal(ops.process.readOwn(second)?.availability, "unavailable");
    assert.deepEqual(ops.process.head(first.artifact_id), { version_uuid: second.version_uuid, version: 2 });
    assert.throws(() => ops.client.read(first), incompatible);
    const upgrade = { ...declaration, version: "2.0.0" };
    assert.deepEqual(rig.operations(upgrade).process.readOwn(first), ops.process.readOwn(first));
    assert.deepEqual(rig.operations(upgrade).process.head(first.artifact_id), { version_uuid: second.version_uuid, version: 2 });
    for (const foreign of [rig.operations({ ...declaration, plugin_uuid: "c8e96d83-6943-4a7d-b9b2-4c28fd7c8bbc" }),
      rig.operations(declaration, "other-person")]) {
      assert.throws(() => foreign.process.head(first.artifact_id), denied);
      assert.throws(() => foreign.process.readOwn(first), denied);
    }
    const renamed = rig.operations({ ...declaration, publisher: { publisher_id: "Another author" } });
    assert.deepEqual(renamed.client.readOwn(report), report);
    assert.deepEqual(rig.operations(upgrade).client.readOwn(report), report, "RAC-411: the same ID and signature still reads its own line across upgrades");
    assert.deepEqual(rig.operations(declaration, "other-person").client.readOwn(report), report, "RAC-411: an artifact has no per-actor owner");
    assert.throws(() => rig.operations({ ...declaration, plugin_uuid: "c8e96d83-6943-4a7d-b9b2-4c28fd7c8bbc" }).client.readOwn(report), denied);
  } finally { rig.close(); }
});

// A 成果's author is recorded where the plugin fixes it (`services.fixedVersions`, `fixed_by`); a process item's here.
test("W5-01-D1-04: author attribution keeps Module ownership and the process recovery owner boundary", () => {
  const rig = harness();
  try {
    const ops = rig.operations();
    rig.setAuthor("actual-action-caller");
    const step = ops.process.record(item("by-caller-process")).artifact;
    assert.equal(step.created_by, "actual-action-caller");
    assert.equal(step.owner_actor_id, "actual-action-caller");
    assert.throws(() => ops.process.head(step.artifact_id), denied);
    assert.throws(() => ops.process.readOwn(step), denied);
    assert.throws(() => ops.client.read(step), denied);
    assert.deepEqual(rig.operations(manifest(), "actual-action-caller").process.readOwn(step), step);
  } finally { rig.close(); }
});

test("W5-01-D1-03: catalogue lists every consumable fixed version in owner order with minimal titles", async () => {
  const rig = harness();
  try {
    const ops = rig.operations();
    assert.deepEqual(ops.client.listConsumable(), []);
    const reports = [await rig.produce(artifact("report", 1)), await rig.produce(artifact("report", 2))];
    const steps = [ops.process.record({ ...item("unbound-step", 1), metadata: { title: "  Original title  ", secret: "hidden" } }).artifact,
      ops.process.record({ ...item("unbound-step", 2), metadata: { title: "" } }).artifact,
      ops.process.record({ ...item("without-title"), metadata: { title: 9 } }).artifact];
    const archived = await rig.produce(artifact("archived"));
    rig.api.commands.archiveVersion({ ...archived, actor_id: ACTOR });
    const unavailable = ops.process.record(item("unavailable")).artifact;
    rig.process.commands.markUnavailable({ ...unavailable, actor_id: ACTOR, reason: "Missing source" });
    const archivedStep = ops.process.record(item("archived-step")).artifact;
    rig.process.commands.archiveVersion({ ...archivedStep, actor_id: ACTOR });
    const unavailableReport = await rig.produce(artifact("unavailable-report"));
    rig.api.commands.markUnavailable({ ...unavailableReport, actor_id: ACTOR, reason: "Missing source" });
    const producer = { plugin_id: PLUGIN, plugin_version: "1.0.0" };
    await rig.produce({ ...artifact("unsupported"), schema_version: 2 });
    rig.process.commands.registerVersion({ ...item("unsupported-step"), artifact_type_id: "other.item", project_id: DEMO_PROJECT_ID, actor_id: ACTOR, producer });
    rig.setAuthor("another-person");
    ops.process.record(item("other-person-step"));
    const result = ops.client.listConsumable();
    assert.equal(result.length, 5, "all versions, including those with no ports, are listed; rejected records are omitted");
    const orderedReports = rig.api.query.listArtifacts(DEMO_PROJECT_ID).filter(value => reports.some(row => row.artifact_id === value.artifact_id && row.version === value.version));
    const orderedSteps = rig.process.query.listArtifacts(DEMO_PROJECT_ID).filter(value => steps.some(row => row.artifact_id === value.artifact_id && row.version === value.version));
    assert.deepEqual(result.map(value => [value.artifact_id, value.version]), [...orderedReports, ...orderedSteps].map(value => [value.artifact_id, value.version]));
    assert.deepEqual(result.map(value => value.kind), ["artifact", "artifact", "process_item", "process_item", "process_item"]);
    assert.equal(result.find(value => value.artifact_id === "unbound-step" && value.version === 1)?.title, "  Original title  ");
    assert.equal(result.find(value => value.artifact_id === "unbound-step" && value.version === 2)?.title, null);
    assert.equal(result.find(value => value.artifact_id === "without-title")?.title, null);
    for (const summary of result) {
      assert.deepEqual(Object.keys(summary).sort(), ["artifact_id", "artifact_type_id", "kind", "producer_plugin_id", "schema_version", "title", "version", "version_uuid"]);
      const read = ops.client.read(summary);
      assert.ok(read);
      assert.equal(summary.producer_plugin_id, read.producer_plugin_id, "BL375-02 the summary names the producer the platform recorded");
      assert.equal("origin" in read ? "artifact" : "process_item", summary.kind);
      assert.equal(read.artifact_type_id, summary.artifact_type_id);
      assert.equal(read.schema_version, summary.schema_version);
      assert.equal(read.version, summary.version);
      if ("title" in read) assert.equal(summary.title, read.title);
    }
    assert.throws(() => ops.client.read(archived), incompatible);
    assert.throws(() => ops.client.read(unavailable), incompatible);
  } finally { rig.close(); }
});

test("W5-01-D1-03: same-line process items have independent UUIDs even when the artifact is archived", async () => {
  const rig = harness();
  try {
    const ops = rig.operations();
    const active = await rig.produce(artifact("collision-active"));
    const archived = await rig.produce(artifact("collision-archived"));
    rig.api.commands.archiveVersion({ ...archived, actor_id: ACTOR });
    const steps = [active, archived].map(report => rig.process.commands.registerVersion({ ...item(report.artifact_id), project_id: DEMO_PROJECT_ID, actor_id: ACTOR,
      producer: { plugin_id: PLUGIN } }).artifact);
    const listed = ops.client.listConsumable();
    assert.equal(listed.length, 3);
    assert.deepEqual(listed, [{ version_uuid: active.version_uuid, artifact_id: active.artifact_id, version: 1, artifact_type_id: TYPE, schema_version: 1,
      title: active.title, kind: "artifact", producer_plugin_id: PLUGIN },
      ...rig.process.query.listArtifacts(DEMO_PROJECT_ID).map(({ version_uuid, artifact_id }) => ({ version_uuid, artifact_id, version: 1,
        artifact_type_id: ITEM, schema_version: 1, title: null, kind: "process_item", producer_plugin_id: PLUGIN }))]);
    assert.deepEqual(ops.client.read(active), active);
    assert.throws(() => ops.client.read(archived), incompatible);
    assert.equal(ops.process.readOwn(archived), null);
    for (const step of steps) {
      assert.ok(listed.some(entry => entry.version_uuid === step.version_uuid && entry.kind === "process_item"));
      assert.deepEqual(ops.process.readOwn(step), step);
      assert.deepEqual(ops.client.read(step), step);
    }
  } finally { rig.close(); }
});

test("W5-01-D1-03 D0264: catalogue propagates both bounded listing failures and needs no collision query", async () => {
  const rig = harness();
  try {
    const ops = rig.operations();
    await rig.produce(artifact("report"));
    ops.process.record(item("step"));
    const failure = new Error("Read failed");
    for (const query of [rig.api.query, rig.process.query]) {
      const list = query.listArtifacts;
      query.listArtifacts = () => { throw failure; };
      assert.throws(() => ops.client.listConsumable(), error => error === failure);
      query.listArtifacts = list;
    }
    // Unique version UUIDs eliminate the cross-store lookup, even when it would fail.
    const existing = rig.api.query.existingReferences;
    let lookups = 0;
    rig.api.query.existingReferences = () => { lookups++; throw failure; };
    assert.deepEqual(ops.client.listConsumable().map(row => row.artifact_id), ["report", "step"]);
    assert.equal(lookups, 0);
    rig.api.query.existingReferences = existing;
  } finally { rig.close(); }
});

test("W5-01-D1-04: projected direct inputs use the Kernel validator and refusals leave both stores and events unchanged", async () => {
  const rig = harness();
  try {
    const ops = rig.operations();
    const report = await rig.produce(artifact("taken-artifact"));
    const step = ops.process.record(item("taken-process")).artifact;
    const before = rig.snapshot();
    for (const operation of [
      () => ops.process.record({ ...item("bad"), schema_version: 0 }),
      () => Reflect.apply(ops.process.record, null, [{ ...item("bad"), content: { kind: "inline" } }]),
      () => ops.process.head(" "),
      () => ops.process.readOwn({ artifact_id: "step", version: -1 }),
      () => ops.client.read({ version_uuid: "" }),
      ...[null, PLUGIN, [TYPE], 123].map(bad => () => Reflect.apply(ops.client.listConsumable, null, [bad])),
    ]) assert.throws(operation, inputInvalid);
    // W1-b: a field the filter does not declare is not refused; the projection reads only the declared filter, so the list is the plain one.
    // (Beside an inline content, a field is dropped by the Kernel before the handler: action-service.test.ts.)
    for (const extra of [{ producer_id: PLUGIN }, { actor_id: "forged" }, { project_id: "other" }]) {
      assert.deepEqual(Reflect.apply(ops.client.listConsumable, null, [extra]), ops.client.listConsumable({}), JSON.stringify(extra));
    }
    assert.equal(ops.client.listConsumable(Object.assign(Object.create(null), { producer_plugin_id: PLUGIN })).length, 2, "own fields on a null-prototype filter work");
    assert.equal(ops.client.listConsumable({ producer_plugin_id: undefined }).length, 2, "an omitted/undefined optional field still lists all");
    for (const operation of [
      () => ops.process.record({ ...item("bad"), artifact_type_id: "undeclared" }),
      () => ops.process.record(item(report.artifact_id)),
    ]) assert.throws(operation, incompatible);
    assert.throws(() => ops.process.record({ ...item(step.artifact_id), content: { kind: "inline", payload: "conflict" } }), { code: "artifacts.artifact.version_conflict" });
    assert.deepEqual(rig.snapshot(), before);
    rig.grants.delete("artifact:write");
    assert.throws(() => ops.process.record(item("revoked")), { code: "actions.forbidden" });
    rig.grants.delete("artifact:read");
    assert.throws(() => ops.client.listConsumable(), { code: "actions.forbidden" });
    assert.throws(() => ops.process.head(step.artifact_id), { code: "actions.forbidden" });
    assert.throws(() => ops.process.readOwn(step), { code: "actions.forbidden" });
    const undeclared = manifest();
    undeclared.permissions = [];
    const calls = rig.authorized.length;
    const missing = rig.operations(undeclared);
    assert.throws(() => missing.client.listConsumable(), denied);
    assert.throws(() => missing.process.record(item("undeclared")), denied);
    assert.equal(rig.authorized.length, calls, "the declaration is checked before trusted authorization");
    assert.deepEqual(rig.snapshot(), before);
  } finally { rig.close(); }
});

test("W5-01-D1-04: a record whose original caller is no longer current writes nothing; reads still answer", async () => {
  const rig = harness();
  try {
    const ops = rig.operations();
    const report = await rig.produce(artifact("before-revoke"));
    const before = rig.snapshot();
    rig.revokeCaller();
    assert.throws(() => ops.process.record(item("after-revoke")), { code: "actions.forbidden" });
    assert.deepEqual(rig.snapshot(), before, "neither store nor the journal changed");
    assert.deepEqual(ops.client.read(report), report, "the caller check guards writes only");
  } finally { rig.close(); }
});

test("W5-01-D1-04: factory options mutation cannot change the bound actor, project or owner stores", async () => {
  const rig = harness(), other = harness();
  try {
    const foreign = rig.operations(manifest(), "other-person").process.record(item("another-person-process")).artifact;
    const options = { api: rig.api, process: rig.process, manifest: manifest(), actor_id: ACTOR, project_id: DEMO_PROJECT_ID,
      assertInput: assertActionInput, assertCallerCurrent() {}, authorize(permission: "artifact:read" | "artifact:write") {
        if (!rig.grants.has(permission)) throw new ActionError("actions.forbidden", "Grant revoked", { text_key: "" });
      } };
    const ops = createPluginArtifactOperations(options);
    const report = await rig.produce(artifact("bound-report"));
    const own = ops.process.record(item("bound-process")).artifact;
    const expected = ops.client.listConsumable();
    const assertBound = () => {
      assert.throws(() => ops.client.read(foreign), denied, "changing factory options cannot borrow another person's process item");
      assert.deepEqual(ops.client.read(report), report);
      assert.deepEqual(ops.client.read(own), own);
      assert.deepEqual(ops.client.listConsumable(), expected);
      assert.deepEqual(ops.process.readOwn(own), own);
      assert.deepEqual(ops.process.head(own.artifact_id), { version_uuid: own.version_uuid, version: 1 });
      assert.throws(() => ops.process.readOwn(foreign), denied);
    };
    assertBound();
    options.actor_id = "other-person";
    assertBound();
    options.project_id = "other-project";
    assertBound();
    options.api = other.api;
    options.process = other.process;
    assertBound();
    const next = ops.process.record(item("bound-process", 2)).artifact;
    assert.equal(next.project_id, DEMO_PROJECT_ID);
    assert.equal(next.created_by, ACTOR);
    assert.deepEqual(rig.process.query.getArtifactVersion(DEMO_PROJECT_ID, next), next);
    assert.deepEqual(other.api.query.listArtifacts(DEMO_PROJECT_ID), []);
    assert.deepEqual(other.process.query.listArtifacts(DEMO_PROJECT_ID), []);
    rig.grants.delete("artifact:read");
    assert.throws(() => ops.client.listConsumable(), { code: "actions.forbidden" }, "the captured authority still observes live grants");
  } finally { rig.close(); other.close(); }
});

// Batch 111-3b: a version another plugin keeps itself is an input like any other. Its record has no content, so the content is read from its
// owner, as this plugin, under the same rules as a version the library stores: the type is consumed, the version is usable, the grant holds.
test("a version another plugin keeps itself is offered to a plugin that consumes its type, and its content comes from its owner", async () => {
  const rig = harness();
  try {
    const keeper = "4f8f3e0e-1f7a-4c8e-9a43-0c6b9b1b2a10", version_uuid: string = randomUUID();
    rig.api.commands.reconcileOwnerVersions(DEMO_PROJECT_ID, keeper, { versions: [{ version_uuid, object_kind: "doc", object_id: "doc-1", ordinal: 1,
      source_revision: "1", artifact_type_id: TYPE, schema_version: 1, title: "Kept", media_type: "application/json", sha256: "a".repeat(64), size: 10,
      fixed_at: "2026-12-11T00:00:00.000Z", fixed_by: ACTOR, withdrawn_at: null, local_refs_json: null }] });
    const asked: string[] = [];
    const ops = rig.operations(undefined, undefined, undefined, async version => { asked.push(version.version_uuid); return { text: "from the owner" }; });
    assert.deepEqual(ops.client.listConsumable().map(row => row.version_uuid), [version_uuid], "it is offered");
    assert.equal(ops.client.read({ version_uuid })?.version_uuid, version_uuid, "its record is read as any other");
    assert.deepEqual(await ops.client.content({ version_uuid }), { text: "from the owner" });
    assert.deepEqual(asked, [version_uuid], "the content was asked of its owner, once");
    // Without the owner's reader the record says nothing of its content: it is refused, never handed over empty.
    await assert.rejects(rig.operations().client.content({ version_uuid }), (error: unknown) => incompatible(error));
    // A type the plugin does not consume is refused before its owner is asked.
    const declared = manifest(), other = rig.operations({ ...declared, artifacts: { ...declared.artifacts, consumes: [] } }, undefined, undefined, async version => { asked.push(version.version_uuid); return null; });
    await assert.rejects(other.client.content({ version_uuid }), (error: unknown) => incompatible(error));
    assert.deepEqual(asked, [version_uuid]);
    // A version the 成果库 keeps itself is read the same way: its record holds no body either (batch 111-3b).
    const stored = await rig.produce(artifact("stored-1"), keeper);
    assert.equal(stored.payload, null);
    assert.deepEqual(await ops.client.content({ version_uuid: stored.version_uuid }), { text: "from the owner" });
    assert.deepEqual(asked, [version_uuid, stored.version_uuid]);
  } finally { rig.close(); }
});

for (const change of ["grant withdrawn", "consumer archived", "producer archived", "unavailable", "unchanged"] as const) {
  test("content checks the selected version and permission at delivery: " + change, async t => {
    const rig = harness();
    t.after(() => rig.close());
    const own = change === "producer archived";
    const version = await rig.produce(artifact("draft"), own ? PLUGIN : "4f8f3e0e-1f7a-4c8e-9a43-0c6b9b1b2a10");
    const answer = Promise.withResolvers<unknown>();
    let reads = 0;
    const ops = rig.operations(undefined, undefined, undefined, async selected => {
      assert.equal(selected.version_uuid, version.version_uuid);
      reads++;
      return answer.promise;
    });
    const reference = { version_uuid: version.version_uuid };
    const pending = ops.client.content(reference);
    assert.equal(reads, 1);
    const input = { project_id: DEMO_PROJECT_ID, actor_id: ACTOR, version_uuid: version.version_uuid };
    if (change === "grant withdrawn") rig.grants.delete("artifact:read");
    if (change === "consumer archived" || own) rig.api.commands.archiveVersion(input);
    if (change === "unavailable") rig.api.commands.markUnavailable({ ...input, reason: "Removed" });
    reference.version_uuid = randomUUID();
    answer.resolve({ note: "draft v1" });
    if (change === "grant withdrawn") await assert.rejects(pending, { code: "actions.forbidden" });
    else if (change === "consumer archived" || change === "unavailable") {
      await assert.rejects(pending, { code: "artifacts.plugin_incompatible",
        text_key: change === "consumer archived" ? "workbench.artifacts.error.archived" : "workbench.artifacts.error.version-unavailable" });
    } else assert.deepEqual(await pending, { note: "draft v1" });
    assert.equal(reads, 1, "a final permission check does not read the body twice");
  });
}
