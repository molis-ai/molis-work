import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { openTestSqlite, type SqliteDatabase } from "@molis-ai/molis-work-test-kit/sqlite";
import { ActionError, type ActionCallContext, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { artifactSubjectId } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionService } from "@molis-ai/molis-work-kernel";
import {
  ARTIFACT_ACTIONS, ARTIFACT_ACTION_PERMISSIONS, ARTIFACTS_PROVIDER_ID, ARTIFACTS_PROVIDER_TITLE, artifactsActions, ArtifactsModule, createArtifactsSchema,
} from "@molis-ai/molis-work-module-artifacts";
import { createContextLedgerSchema } from "@molis-ai/molis-work-module-context-ledger";
import { HOST_CODE_OWNERS, HOST_PLUGIN_IDS, artifactActionProvider, liveHostJudgmentRuleAuthoringCatalog, localOwnerPermissionsOver, partitionPluginScope } from "@molis-ai/molis-work-app-local-host/testing";
import { MemoryPluginRuntimeRepository, PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { goalsManifest } from "@molis-ai/molis-work-plugin-goals";
import { SearchService, openTextSearchIndex } from "@molis-ai/molis-work-service-search";
import { eventCursorOf, pinnedArtifact } from "./fixtures/artifacts.js";
import { keepLibraryVersion } from "./fixtures/library-versions.js";

// PG-077 step 1 (specs/archive/repository-anti-corruption/slices/pg077-artifacts-provider.md): the 成果库 is the platform's own provider, under the
// id it was called by as a plugin. Grants, workflow references and the search index name a provider by id, so none of them changes.

const projectId = "artifacts-platform-project";
const person: ActionCallContext = { actor_id: "web-user", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["artifacts:read", "search:read"] };
const OTHER_AUTHOR = `ed25519:sha256:${"c".repeat(64)}`;

/**
 * The registration the Host makes (`artifactActionProvider`), read off the real function with a runtime that has no database behind it, over the
 * Home that keeps the 成果库's bodies.
 */
function hostRegistration(artifacts: ArtifactsModule, db: SqliteDatabase, home: string): ActionProviderRegistration {
  const runtime = { project_id: projectId, artifacts, store: { db }, coordinator: { goalQueries: { getGoal: () => null } } };
  return artifactActionProvider(runtime as never, { homeDirectory: home });
}

async function openProject(home: string) {
  const db = openTestSqlite(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec("CREATE TABLE project_root (project_id TEXT PRIMARY KEY); INSERT INTO project_root VALUES ('artifacts-platform-project'); CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL)");
  createArtifactsSchema(db);
  createContextLedgerSchema(db);
  const artifacts = new ArtifactsModule({ db, now: () => "2026-10-26T00:00:00.000Z",
    appendEvent: event => Number(db.prepare("INSERT INTO events (project_id) VALUES (?)").run(event.projectId).lastInsertRowid), eventCursor: eventCursorOf(db) });
  await keepLibraryVersion(home, artifacts, { project_id: projectId, actor_id: person.actor_id, artifact_id: "plan", version: 1, artifact_type_id: "d91a8c21-a846-4afb-8463-25cf375569c2", schema_version: 1,
    producer: { plugin_id: "6585578e-2fe1-4d62-923e-0d5a179a6f5a" }, ...pinnedArtifact("季度计划"),
    payload: { title: "季度计划", content: "平台提供方" } });
  return { db, artifacts };
}

/** The registration it had as a plugin, for the comparison: the same handlers and definitions, the old kind and `plugin_id`. */
function asPlugin(host: ActionProviderRegistration): ActionProviderRegistration {
  return { ...host, provider: { provider_id: ARTIFACTS_PROVIDER_ID, plugin_id: ARTIFACTS_PROVIDER_ID, title: ARTIFACTS_PROVIDER_TITLE, kind: "plugin", project_id: projectId } };
}

async function hitsOf(t: test.TestContext, registration: (host: ActionProviderRegistration) => ActionProviderRegistration) {
  const home = await mkdtemp(join(tmpdir(), "artifacts-platform-provider-"));
  const { db, artifacts } = await openProject(home);
  const actions = new ActionService();
  actions.registerProvider(registration(hostRegistration(artifacts, db, home)));
  const index = openTextSearchIndex({ homeDirectory: home });
  const search = new SearchService({ index, clock: () => 1_000_000, budgetMs: 5_000, refreshDelayMs: 5, indexer: async () => ({ client: actions, caller: person }) });
  t.after(async () => { await search.close(); index.close(); db.close(); await rm(home, { recursive: true, force: true }); });
  return { actions, hits: (await search.query({ client: actions, caller: person }, { query: "季度计划" })).hits };
}

test("RAC-1040 the Host registers the 成果库 as a platform provider under its historical id, with the same 19 actions", async t => {
  const { actions } = await hitsOf(t, host => host);
  const rows = await actions.discover({ ...person, permissions: ARTIFACT_ACTION_PERMISSIONS });
  const own = rows.filter(row => row.provider.provider_id === ARTIFACTS_PROVIDER_ID);
  assert.deepEqual(own.map(row => `${row.capability_id}`).sort(), ARTIFACT_ACTIONS.map(row => `${row.capability_id}`).sort());
  assert.equal(own.length, 19);
  for (const row of own) {
    assert.equal(row.provider.kind, "system"); assert.equal(row.provider.plugin_id, undefined); assert.equal(row.provider.plugin_install_id, undefined);
    assert.equal(row.provider.project_id, projectId); assert.equal("words_of" in row.provider, false, "platform text uses the Workbench dictionary");
  }
  assert.equal(ARTIFACTS_PROVIDER_ID, "system.artifacts", "the id is the one grants and workflow references already name");
});

test("RAC-1043 the person at this computer holds the 成果库's permissions over its provider, and nothing over a provider the Host has no row for", () => {
  for (const definition of ARTIFACT_ACTIONS) {
    const held = localOwnerPermissionsOver(ARTIFACTS_PROVIDER_ID, definition.action.permissions);
    for (const permission of definition.action.permissions) assert.ok(held.includes(permission), `${definition.capability_id} asks ${permission}`);
  }
  // The refusals: a permission held over one provider is not held over another, and an unknown provider gives the person nothing.
  assert.deepEqual(localOwnerPermissionsOver("system.not-registered", ARTIFACT_ACTION_PERMISSIONS), []);
  assert.ok(!localOwnerPermissionsOver("system.characters", ARTIFACT_ACTION_PERMISSIONS).includes("artifacts:write"));
  assert.ok(!localOwnerPermissionsOver("system.artifacts.x", ARTIFACT_ACTION_PERMISSIONS).length, "a nested id is not the provider's");
});

test("RAC-2343 RAC-1045 code the Host does not own cannot take the 成果库's id or nest under it, under any displayed author", async () => {
  assert.ok(HOST_PLUGIN_IDS.has(ARTIFACTS_PROVIDER_ID), "the id stays reserved by the Host's build");
  const manifest = (pluginId: string, author: string): PluginManifest => ({ plugin_uuid: pluginId, name: "Squatter",
    publisher: { publisher_id: author }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] } });
  const definition = (value: PluginManifest): PluginDefinition => ({ manifest: value, async start() { return { views: [] }; }, async stop() {} });
  for (const id of [ARTIFACTS_PROVIDER_ID, `${ARTIFACTS_PROVIDER_ID}.x`]) {
    for (const signature of ["squatter-label", OTHER_AUTHOR]) {
      const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: HOST_CODE_OWNERS });
      await assert.rejects(Promise.resolve().then(() => runtime.install({ definition: definition(manifest(id, signature)), deployment: "local", grants: [] })),
        (error: unknown) => error instanceof ActionError && error.code === "plugin.id_namespace_conflict", `${id} signed ${signature}`);
      assert.equal(runtime.list().length, 0, "the refusal leaves no installation");
    }
  }
});

test("RAC-1046 the search index names the 成果库 by the same plugin id, and a hit keeps the same reference, as the plugin registration gave", async t => {
  const platform = await hitsOf(t, host => host), plugin = await hitsOf(t, asPlugin);
  assert.equal(platform.hits.length, 1);
  assert.deepEqual(platform.hits.map(hit => ({ hit_id: hit.hit_id, plugin_id: hit.plugin_id, plugin_title: hit.plugin_title, source: hit.source })),
    plugin.hits.map(hit => ({ hit_id: hit.hit_id, plugin_id: hit.plugin_id, plugin_title: hit.plugin_title, source: hit.source })));
  assert.equal(platform.hits[0]!.plugin_id, "system.artifacts");
});

test("RAC-1048 the person's permissions over the 成果库 come from the module's actions, not from the built-in Manifest", () => {
  assert.deepEqual([...localOwnerPermissionsOver(ARTIFACTS_PROVIDER_ID)].sort(), [...ARTIFACT_ACTION_PERMISSIONS].sort(),
    "an explicit row, so deleting the Manifest takes nothing with it");
  assert.deepEqual([...new Set(ARTIFACT_ACTIONS.flatMap(row => row.action.permissions))].sort(), [...ARTIFACT_ACTION_PERMISSIONS].sort());
});

test("RAC-1049 the judgment rule authoring catalog lists the 成果库's actions as the platform's, not as a plugin's", async t => {
  const { actions } = await hitsOf(t, host => host);
  const directory = await actions.discover({ ...person, audience: "agent" });
  // A person reads the platform's word for it in their language; a model reads the name its owner declared.
  for (const [forPerson, locale, title] of [[true, "zh", "成果"], [true, "en", "Artifacts"], [false, "zh", ARTIFACTS_PROVIDER_TITLE]] as const) {
    const options = liveHostJudgmentRuleAuthoringCatalog(directory, [], undefined, forPerson, locale).options.filter(option => "action_ref" in option && option.action_ref?.provider_id === ARTIFACTS_PROVIDER_ID);
    assert.ok(options.length > 0, "the Agent can be offered 成果库 actions");
    for (const option of options) { assert.equal(option.source, "system"); assert.equal(option.plugin_id, ARTIFACTS_PROVIDER_ID); assert.equal(option.plugin_title, title); }
  }
});

test("a plugin library that cannot be read is never an answer of no links, and the version itself stays readable", async t => {
  const home = await mkdtemp(join(tmpdir(), "artifacts-links-unread-"));
  const { db, artifacts } = await openProject(home);
  t.after(async () => { db.close(); await rm(home, { recursive: true, force: true }); });
  const actions = new ActionService();
  actions.registerProvider(hostRegistration(artifacts, db, home));
  const [version] = artifacts.query.listArtifacts(projectId);
  const links = () => actions.invoke(person, artifactsActions.links, { reference: { version_uuid: version!.version_uuid } });
  const read = () => actions.invoke(person, artifactsActions.subject, { subject_id: artifactSubjectId(version!) });
  // Goals has kept nothing in this partition: no library is no links.
  assert.deepEqual(await links(), { plugins: [], other: 0 });
  const whole = await read();
  assert.equal(whole.attached_unread, undefined);

  const library = partitionPluginScope(home, projectId, goalsManifest.plugin_uuid, goalsManifest.plugin_uuid).libraryPath();
  await mkdir(dirname(library), { recursive: true });
  await writeFile(library, "not a database ".repeat(100));
  await assert.rejects(links(), { code: "artifacts.links_unread", kind: "unavailable", text_key: "workbench.browser-ui.reference-links-failed" });
  assert.deepEqual(await read(), { ...whole, attached_unread: true });
});
