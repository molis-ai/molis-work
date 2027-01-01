import { resolveActionSubject } from "@molis-ai/molis-work-plugin-sdk";
import assert from "node:assert/strict";
import test from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { artifactSubjectId, parseArtifactSubjectId, type ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { typedActionClient } from "./fixtures/typed-actions.js";
import { ArtifactsModule, createArtifactsSchema, ARTIFACTS_PROVIDER_ID, ARTIFACTS_PROVIDER_TITLE, ARTIFACT_ACTIONS } from "@molis-ai/molis-work-module-artifacts";
import { eventCursorOf, pinnedArtifact, withBody } from "./fixtures/artifacts.js";
import { keepLibraryVersion, libraryHome, type LibraryVersionInput } from "./fixtures/library-versions.js";
import { createContextLedger, createContextLedgerSchema } from "@molis-ai/molis-work-module-context-ledger";
import { artifactsActions, artifactsErrors, createArtifactActionHandlers } from "@molis-ai/molis-work-module-artifacts";
import { artifactLinkKinds, versionBodyContent } from "@molis-ai/molis-work-app-local-host/testing";
import { createPermissionService, memoryPermissionDatabase } from "@molis-ai/molis-work-service-permissions";
import { libraryBodyUuid, requireArtifactAnalysisRecord } from "@molis-ai/molis-work-module-artifacts";
import { GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { callerPlugin, projectPluginCaller } from "./fixtures/plugin-callers.js";
import { openTestHome } from "./fixtures/test-home.js";

const projectId = "canonical-project";
const reference = { version_uuid: "5536ca3c-46f9-4543-af15-00060c2bdf11" };
const line = { artifact_id: 'report/季度@2:["draft"]', version: 1 };
const caller: ActionCallContext = { actor_id: "owner", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["artifacts:read"] };
/** A plugin enabled in the same partition, reading with the permissions its Manifest holds. */
const pluginCaller: ActionCallContext = { ...caller, audience: "plugin", principal: { kind: "plugin", plugin_uuid: "7d1f6a2e-3c4b-4e5f-8a9b-0c1d2e3f4a5b" }, permissions: ["artifact:read", "artifacts:read"] };
const subject = (value = reference) => ({ kind: "artifact", id: artifactSubjectId(value) });

function fixture(t: test.TestContext) {
  const db = openTestSqlite(":memory:");
  t.after(() => db.close());
  db.pragma("foreign_keys = ON");
  db.exec("CREATE TABLE project_root (project_id TEXT PRIMARY KEY); INSERT INTO project_root VALUES ('canonical-project'), ('foreign-board'); CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL);");
  createArtifactsSchema(db);
  createContextLedgerSchema(db);
  const artifacts = new ArtifactsModule({ db, now: () => "2026-09-26T00:00:00.000Z",
    appendEvent: event => Number(db.prepare("INSERT INTO events (project_id) VALUES (?)").run(event.projectId).lastInsertRowid), eventCursor: eventCursorOf(db) });
  // As the Host authorizes it: by the project's personal scope, not by who is asking.
  const ledger = createContextLedger(db, { authorize: access => access.scope.kind === "personal" && access.scope.id === projectId });
  // The Home that keeps the 成果库's bodies (batch 111-3b), read for the caller through the Host's one asset reader, as the Host wires it.
  const home = libraryHome(t);
  const { database, close } = memoryPermissionDatabase();
  t.after(close);
  const permissions = createPermissionService({ database, invalidations: () => () => {}, callEnded: () => () => {},
    host: { enabled: () => true, pathFloor: () => undefined, holdsPermission: () => false } });
  const reader = { homeDirectory: home, permissions: () => permissions };
  const registration = (override: Partial<LibraryVersionInput>): LibraryVersionInput => ({
    project_id: projectId, actor_id: caller.actor_id, ...line, artifact_type_id: "5b6d4ada-8f56-47ab-956e-67c31a7a37c4", schema_version: 7,
    producer: { plugin_id: "2928756a-7e80-4a35-92a1-824bc72b30c8" },
    payload: { title: "第一版原文", content: "仍需核验的旧判断", goal_id: "not-a-relation", session_id: "not-a-session" },
    metadata: { producer: { plugin_id: "forged-metadata" } }, ...pinnedArtifact("第一版原文"), ...override,
  });
  const publish = async (override: Partial<LibraryVersionInput> = reference) => (await keepLibraryVersion(home, artifacts, registration(override))).artifact;
  const actions = new ActionService();
  let enabled = true, reads = 0;
  const get = artifacts.query.getArtifactVersion.bind(artifacts.query);
  artifacts.query.getArtifactVersion = (project, ref) => { reads++; return get(project, ref); };
  const unregister = actions.registerProvider({
    provider: { provider_id: ARTIFACTS_PROVIDER_ID, plugin_id: ARTIFACTS_PROVIDER_ID, title: ARTIFACTS_PROVIDER_TITLE, kind: "plugin", project_id: projectId },
    definitions: ARTIFACT_ACTIONS,
    availability: () => enabled ? { available: true } : { available: false, code: "actions.plugin_disabled", reason: "已停用" },
    handlers: createArtifactActionHandlers({ projectId, artifacts, ledger: ledger.query, linkKinds: artifactLinkKinds(), importSources: () => ({}),
      keptContent: (artifact, reading, read) => versionBodyContent(reader, reading, artifact, read),
      importDocument: async () => { throw new Error("read-only fixture"); }, openProjectReference: async () => { throw new Error("must not fetch a file"); } }),
  });
  return { db, home, artifacts, ledger, actions, registration, publish, unregister, reads: () => reads, disable: () => { enabled = false; } };
}

test("Artifact subject IDs name only the version UUID, rejecting line IDs, latest and aliases", () => {
  assert.deepEqual(parseArtifactSubjectId(artifactSubjectId(reference)), reference);
  for (const value of [line.artifact_id, JSON.stringify([line.artifact_id, line.version]), '["id"]', '["id","latest"]', '["id",0]', '["id",-1]', '["id",1.5]',
    '["id",9007199254740992]', '["",1]', '[" ",1]', '["id","1"]', '["id",1,null]', '[ "id", 1 ]', '{"artifact_id":"id","version":1}']) {
    assert.equal(parseArtifactSubjectId(value), null, value);
  }
  assert.throws(() => artifactSubjectId({ version_uuid: "not-a-uuid" }), TypeError);
});

test("resolveActionSubject discovers the original provider and reads an exact inline version with original provenance", async t => {
  const f = fixture(t), first = await f.publish();
  const second = await f.publish({ version: 2, producer: { plugin_id: first.producer_plugin_id },
    payload: { title: "第二版", content: "不能替换第一版" } });
  const before = f.artifacts.query.listArtifacts(projectId);
  assert.equal(f.reads(), 0);
  const directory = f.actions.discover(caller);
  assert.ok(directory.some(view => view.capability_id === "artifacts.subject.read"));
  assert.equal(f.reads(), 0, "discovery must not load private content");
  const { context, reader } = await resolveActionSubject(f.actions, caller, subject());
  assert.deepEqual(reader, { capability_id: "artifacts.subject.read", provider_id: ARTIFACTS_PROVIDER_ID });
  assert.deepEqual(context.subject, subject());
  assert.equal(context.title, "第一版原文");
  assert.equal(context.truncated, false);
  assert.equal(context.attached_to, undefined, "an artifact no plugin links to is attached to nothing");
  assert.equal("session_id" in context, false, "the subject context has no Session field; payload locators are not trusted relations");
  const body = JSON.parse(context.content);
  assert.equal(body.version, 1);
  // The row is a reference to the body the 成果库 keeps; the subject reads that body for the caller.
  assert.deepEqual(body.payload, withBody(f.home, first).payload);
  assert.deepEqual(body.payload, { title: "第一版原文", content: "仍需核验的旧判断", goal_id: "not-a-relation", session_id: "not-a-session" });
  assert.deepEqual(body.producer, { plugin_id: "2928756a-7e80-4a35-92a1-824bc72b30c8" });
  assert.deepEqual(body.metadata, first.metadata);
  assert.equal(body.created_at, first.created_at);
  const current = await resolveActionSubject(f.actions, caller, subject(second));
  assert.notEqual(context.revision, current.context.revision);
  await assert.rejects(resolveActionSubject(f.actions, caller, subject({ version_uuid: crypto.randomUUID() })), { code: "actions.subject_unavailable" });
  assert.deepEqual(f.artifacts.query.listArtifacts(projectId), before, "context reads must not register or rewrite artifacts");
});

test("Artifact analysis rejects a project mismatch, withdrawn versions and a body it cannot read, and reads a personal version for any actor of the Home", async t => {
  const f = fixture(t), first = await f.publish();
  // A personal 成果 belongs to the Home's person whoever produced it: another actor of the Home (a workflow, an MCP client)
  // is held to the Action gate's permissions, not to being the actor that registered the version.
  assert.equal((await resolveActionSubject(f.actions, { ...caller, actor_id: "other-user" }, subject())).context.title, "第一版原文");
  assert.throws(() => requireArtifactAnalysisRecord(first, { project_id: "foreign-board", reference }), { code: "actions.subject_unavailable" });
  assert.throws(() => requireArtifactAnalysisRecord({ ...first, version_uuid: crypto.randomUUID() }, { project_id: projectId, reference }), { code: "actions.subject_unavailable" });
  const foreign = await f.publish({ project_id: "foreign-board", artifact_id: "foreign-result" });
  await assert.rejects(resolveActionSubject(f.actions, caller, subject(foreign)), { code: "actions.subject_unavailable" });
  const archived = await f.publish({ artifact_id: "archived" });
  f.artifacts.commands.archiveVersion({ ...archived, actor_id: caller.actor_id });
  const withdrawn = await f.publish({ artifact_id: "withdrawn" });
  f.artifacts.commands.markUnavailable({ ...withdrawn, actor_id: caller.actor_id, reason: "原来源已撤回" });
  // A reference registered without its body: the body the 成果库 names is not in the store, so it is refused, never read as empty (batch 111-3b).
  const kept = crypto.randomUUID();
  const { payload: _body, ...withoutBody } = f.registration({ artifact_id: "file", version_uuid: kept });
  const file = f.artifacts.commands.registerVersion({ ...withoutBody,
    content: { kind: "reference", content_ref: libraryBodyUuid(projectId, kept), digest: "sha256:" + "a".repeat(64), size_bytes: 5 } }).artifact;
  // The placeholder a restored bundle registers for content it did not bring names no body at all.
  const { payload: _none, ...placeholder } = f.registration({ artifact_id: "empty" });
  const empty = f.artifacts.commands.registerVersion({ ...placeholder,
    content: { kind: "reference", content_ref: "unavailable://empty", digest: "sha256:" + "b".repeat(64), size_bytes: 5, available: false } }).artifact;
  for (const unavailable of [archived, withdrawn, file, empty]) {
    await assert.rejects(resolveActionSubject(f.actions, caller, subject(unavailable)), { code: "actions.subject_unavailable" });
  }
  // A version that names no body has nothing to analyse, even one read as available.
  assert.throws(() => requireArtifactAnalysisRecord({ ...empty, availability: "available" }, { project_id: projectId, reference: empty }),
    { code: "actions.subject_unavailable", text_key: "workbench.artifacts.error.text-required" });
  assert.equal((await resolveActionSubject(f.actions, caller, subject())).context.title, "第一版原文");
});

test("Artifact subject reads retain the Action gate for current permissions, project, exact grants, audience and lifecycle", async t => {
  const f = fixture(t);
  await f.publish();
  const invoke = (context: ActionCallContext) => f.actions.invoke(context, { ...artifactsActions.subject, provider_id: ARTIFACTS_PROVIDER_ID }, { subject_id: subject().id });
  await assert.rejects(invoke({ ...caller, permissions: [] }), { code: "actions.forbidden" });
  // Another project cannot tell that this project registered the action: missing, as for one registered nowhere (#2563).
  await assert.rejects(invoke({ ...caller, project_id: "other-project" }), { code: "actions.missing" });
  await assert.rejects(invoke({ ...caller, allowed_actions: [{ ...artifactsActions.read, provider_id: ARTIFACTS_PROVIDER_ID }] }), { code: "actions.forbidden" });
  // A plugin of another partition does not reach it either (matrix: same partition only).
  await assert.rejects(invoke({ ...pluginCaller, project_id: "other-project" }), { code: "actions.missing" });
  assert.equal(f.reads(), 0, "the common gate must reject before loading an Artifact");
  const discovered = f.actions.discover(caller).find(view => view.capability_id === "artifacts.subject.read")!;
  await assert.rejects(f.actions.invoke({ ...caller, validate_authority: actual => {
    assert.deepEqual(actual, { capability_id: discovered.capability_id, provider_id: ARTIFACTS_PROVIDER_ID });
    throw new ActionError("authority.revoked", "撤权", { text_key: "" });
  } }, { capability_id: discovered.capability_id, provider_id: ARTIFACTS_PROVIDER_ID }, { subject_id: subject().id }), { code: "authority.revoked" });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(invoke({ ...caller, signal: controller.signal }), { name: "AbortError" });
  f.disable();
  await assert.rejects(invoke(caller), { code: "actions.plugin_disabled" });
  assert.equal(f.reads(), 0);
  f.unregister();
  await assert.rejects(resolveActionSubject(f.actions, caller, subject()), { code: "actions.subject_unavailable" });
});

test("Artifact subject reads reach an enabled plugin of the same partition on the scope's default, and refuse a plugin calling into another partition", async t => {
  // Batch 113 P3 matrix (same partition: reads pass by default): the plugin holds only what its Manifest declares, nothing names this action.
  const plugin = callerPlugin("subject-reader", { "artifacts:read": true });
  const { host, createProject } = await openTestHome(t, { host: { pluginFixtures: { project: [plugin.definition] } }, catalogPolicy: false });
  const { reference: ref } = await createProject("Subject reader", []), { reference: other } = await createProject("Elsewhere", []);
  const call = await projectPluginCaller(host, ref, plugin, ["artifacts:read"]);
  const read = (as: ActionCallContext, where = ref) => host.actionClient(where).invoke(as, { ...artifactsActions.subject, provider_id: ARTIFACTS_PROVIDER_ID }, { subject_id: subject().id });
  // It reaches the handler, which says the version is not there: not a refusal of the caller.
  await assert.rejects(read(call), { code: "actions.subject_unavailable" }, "a plugin enabled in this partition reaches artifacts.subject.read");
  await assert.rejects(read({ ...call, project_id: other.project_id }, other), { code: "host.plugin_caller_mismatch" },
    "the same plugin calling into another partition is refused before the handler");
});

test("a version whose links cannot be read is still read, and says that they are missing", async t => {
  const f = fixture(t);
  await f.publish();
  const { context: whole } = await resolveActionSubject(f.actions, caller, subject());
  assert.equal(whole.attached_unread, undefined);
  t.mock.method(f.ledger.query, "list", () => { throw artifactsErrors.links_unread("Plugin links could not be read", { key: "workbench.browser-ui.reference-links-failed" }); });
  assert.deepEqual((await resolveActionSubject(f.actions, caller, subject())).context, { ...whole, attached_unread: true });
});

test("Artifact subject uses only exact explicit Goal relations and returns the complete stored projection", async t => {
  const f = fixture(t), first = await f.publish();
  const second = await f.publish({ version: 2 });
  const scope = { kind: "personal" as const, id: projectId };
  const access = { actor_id: caller.actor_id, scope };
  // Goals' edges come from its own objects (batch 44 C6): the plugin, and the kind of object a Goal is.
  const goal = { module: "plugins", plugin_id: GOALS_PLUGIN_ID, object_type: "goal" } as const;
  const edge = (key: string, version: ArtifactVersionRecord, type = "goal.input") => f.ledger.commands.put(access, { key, type, cause: "explicit test relation",
    source: { ...goal, id: key, version: null, scope }, target: { module: "artifacts", id: version.version_uuid, version: null, scope } });
  edge("related-goal", first); edge("later-version-goal", second); edge("unrelated-edge-type", first, "context.reference");
  edge("removed-goal", first); f.ledger.commands.remove(access, "removed-goal", "removed");
  for (const namespace of [projectId, "foreign-project"]) f.ledger.commands.put(access, { key: namespace, type: "goal.output", cause: "explicit namespaced relation",
    source: { ...goal, id: namespace, version: null, scope, project_id: namespace },
    target: { module: "artifacts", id: first.version_uuid, version: null, scope, project_id: namespace } });
  const result = await resolveActionSubject(f.actions, caller, subject());
  assert.deepEqual(result.context.attached_to, [projectId, "related-goal"].map(id => ({ kind: "goal", id })));
  f.ledger.commands.remove(access, "related-goal", "removed");
  assert.notEqual((await resolveActionSubject(f.actions, caller, subject())).context.revision, result.context.revision);
  const long = await f.publish({ artifact_id: "long", payload: "x".repeat(40000) });
  const context = (await resolveActionSubject(f.actions, caller, subject(long))).context;
  const projection = JSON.parse(context.content!);
  assert.equal(projection.version_uuid, long.version_uuid);
  assert.deepEqual([projection.artifact_id, projection.version, projection.payload], ["long", 1, "x".repeat(40000)]);
  assert.equal(context.truncated, false);
  // The row holds a reference; the body the 成果库 keeps is the whole payload.
  const stored: ArtifactVersionRecord = f.artifacts.query.getArtifactVersion(projectId, long)!;
  assert.deepEqual([stored.content_kind, stored.payload], ["reference", null]);
  assert.equal((withBody(f.home, stored).payload as string).length, 40000);
});

test("artifact links use the same project for both ends of a reference", async t => {
  const f = fixture(t);
  await f.publish();
  const scope = { kind: "personal", id: projectId } as const;
  for (const [key, sourceProject, targetProject] of [
    ["here", projectId, projectId], ["other-object", "foreign-board", projectId], ["other-artifact", projectId, "foreign-board"],
  ] as const) {
    f.ledger.commands.put({ actor_id: caller.actor_id, scope }, { key, type: "goal.output", cause: "namespaced project relation",
      source: { module: "plugins", plugin_id: GOALS_PLUGIN_ID, object_type: "goal", id: key, version: null, scope, project_id: sourceProject },
      target: { module: "artifacts", id: reference.version_uuid, version: null, scope, project_id: targetProject } });
  }
  const client = typedActionClient(f.actions);
  const links = await client.invoke(caller, artifactsActions.links, { reference });
  await t.test("do not name or count links to a different project", () => {
    assert.deepEqual(links.plugins.flatMap(plugin => plugin.objects.map(row => row.id)), ["here"]);
    assert.equal(links.other, 0);
  });
  for (const id of ["here", "other-object", "other-artifact"]) {
    await t.test("embeds for " + id, async () => {
      const { embeds } = await client.invoke(caller, artifactsActions.subjectEmbeds, { subject_id: id });
      assert.deepEqual(embeds.map(row => row.view.selected?.version_uuid), id === "here" ? [reference.version_uuid] : []);
    });
  }
  assert.deepEqual((await resolveActionSubject(f.actions, caller, subject())).context.attached_to, [{ kind: "goal", id: "here" }]);
});
