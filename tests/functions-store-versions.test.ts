// A rule is live once saved (D-16): there is no draft, publish or version check, and the last save wins. `updated_at` still moves forward
// only when the definition changes, even within one millisecond, so the list order and the trial's "tried as written" stay honest.
// Deleting returns the rule whole and leaves a content-free record of who deleted which id where; only that caller, in that project, can
// save it back under its id (undo), and never over a rule that is there now (AIC-09).
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { mock, type TestContext } from "node:test";
import { createFunctionsService, FUNCTIONS_HOME_STORE, judgmentConfigReplica, type JudgmentRuleRecord, type TypeSafeProvider } from "@molis-ai/molis-work-module-judgment-rules";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";

const criteria = [{ key: "save", description: "Save the note" }, { key: "skip", description: "No change" }];
const provider: TypeSafeProvider = { async evaluate() { return { primitive: "choice", choice: "save", noul: null, score: null, legend: null,
  probabilities: { save: 1 }, confidence: 1, model: "fixture" }; } };
const me = { actor_id: "person-1", project_id: "project-1" };

async function fixture(t: TestContext, name: string) {
  const home = await mkdtemp(join(tmpdir(), `functions-versions-${name}-`));
  const store = createFunctionsService({ home, credential: () => null, env: { TYPESAFE_API_KEY: "fixture-only" }, provider });
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  return { store, home };
}

const definitionOf = (rec: JudgmentRuleRecord) => ({ name: rec.name, function_key: rec.function_key, primitive: rec.primitive, model: rec.model,
  instructions: rec.instructions, criteria: rec.criteria, scene_id: rec.scene_id, scene_version: rec.scene_version ?? null,
  scene_provider_id: rec.scene_provider_id ?? null, subject_kinds: rec.subject_kinds, scene_map: rec.scene_map, action_map: rec.action_map ?? {},
  created_at: rec.created_at });

test("AIC-09: two saves in the same millisecond both land, the last one wins, and the version still moves", async (t) => {
  const { store } = await fixture(t, "same-millisecond");
  mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-10-16T08:00:00.000Z") });
  t.after(() => mock.timers.reset());

  const rule = store.create({ primitive: "choice" });
  const first = store.update(rule.id, { instructions: "First writer", criteria });
  assert.ok(first.updated_at > rule.updated_at, "the version moves although the clock did not");
  const second = store.update(rule.id, { instructions: "Second writer" });
  assert.ok(second.updated_at > first.updated_at);
  assert.equal(store.get(rule.id).instructions, "Second writer", "a person editing alone is never refused over a version");

  // Samples and a kept trial do not move it.
  const withSample = store.addSample(rule.id, { input: "Example" });
  assert.equal(withSample.updated_at, second.updated_at);
  const previewed = await store.preview(rule.id, "Example");
  assert.equal(previewed.updated_at, second.updated_at);
  assert.ok(previewed.last_preview);
  const renamed = store.update(rule.id, { name: "Renamed" });
  assert.ok(renamed.updated_at > second.updated_at);
  assert.ok(renamed.last_preview, "a name is not what the trial was for; it stays");
  const rewritten = store.update(rule.id, { instructions: "Decide better" });
  assert.equal(rewritten.last_preview, null, "the trial was for the old instructions; the page says this rule has not been tried as written");
  assert.equal(rewritten.samples.length, 1, "a save leaves the samples alone");
});

test("AIC-09: a save that changes nothing once normalized writes nothing; one that changes a definition field moves the version", async (t) => {
  const { store } = await fixture(t, "no-change");
  const rule = store.create({ primitive: "choice", name: "Rule" });
  store.update(rule.id, { instructions: "Decide", criteria, subject_kinds: ["note"] });
  const previewed = await store.preview(rule.id, "Example");
  // The whole form again, the way the editor sends it: whitespace and nulls the normalization folds away.
  const same = store.update(rule.id, { name: "  Rule  ", function_key: previewed.function_key, instructions: " Decide ", criteria: criteria.map(row => ({ ...row, description: ` ${row.description} ` })),
    scene_id: null, scene_version: null, scene_provider_id: null, subject_kinds: ["note"], scene_map: {}, action_map: {} });
  assert.deepEqual(same, previewed, "no field of the record changes, the trial result and samples included");
  assert.ok(store.update(rule.id, { name: "Renamed" }).updated_at > same.updated_at);
});

test("AIC-09: the list keeps its order through trials and samples; a definition edit brings a rule to the front", async (t) => {
  const { store } = await fixture(t, "order");
  mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-10-16T08:00:00.000Z") });
  t.after(() => mock.timers.reset());
  const names = () => store.list().map(row => row.name);
  const older = store.create({ primitive: "choice", name: "Older" });
  mock.timers.tick(2000);
  const newer = store.create({ primitive: "choice", name: "Newer" });
  mock.timers.tick(2000);
  store.update(older.id, { instructions: "Decide", criteria });
  assert.deepEqual(names(), ["Older", "Newer"]);
  mock.timers.tick(2000);
  store.update(newer.id, { name: "Newer again" });
  assert.deepEqual(names(), ["Newer again", "Older"]);
  mock.timers.tick(2000);
  await store.preview(older.id, "Example");
  store.addSample(older.id, { input: "Example" });
  assert.deepEqual(names(), ["Newer again", "Older"], "a trial or a sample does not bring a rule to the front");
});

test("AIC-09: undo saves a deleted rule back under its id, with its samples, only for the caller and project that deleted it", async (t) => {
  const { store } = await fixture(t, "undo");
  const rule = store.update(store.create({ primitive: "choice", name: "Keep" }).id, { instructions: "Decide", criteria });
  store.addSample(rule.id, { input: "Example" });
  const deleted = store.delete(rule.id, me);
  assert.equal(deleted.samples.length, 1, "delete returns the rule whole, so the page can offer it back");
  assert.throws(() => store.get(rule.id), { code: "functions.not_found" });

  const body = { definition: definitionOf(deleted), samples: deleted.samples };
  assert.throws(() => store.restore(rule.id, body, { actor_id: "person-2", project_id: "project-1" }), { code: "functions.not_found" }, "another person");
  assert.throws(() => store.restore(rule.id, body, { actor_id: "person-1", project_id: "project-2" }), { code: "functions.not_found" }, "another project");
  assert.throws(() => store.restore("never-deleted", body, me), { code: "functions.not_found" }, "an id nobody deleted");

  const back = store.restore(rule.id, body, me);
  assert.equal(back.id, rule.id);
  assert.equal(back.instructions, "Decide");
  assert.equal(back.samples.length, 1);
  assert.equal(back.last_preview, null);
  assert.throws(() => store.restore(rule.id, body, me), { code: "functions.invalid" }, "an id that is there now cannot be overwritten through undo");
});

test("AIC-09: undo cannot take a key another rule took meanwhile, and only the caller's last deletion in a project can be undone", async (t) => {
  const { store } = await fixture(t, "undo-key");
  const first = store.create({ primitive: "choice", name: "First", function_key: "first_rule" });
  const second = store.create({ primitive: "choice", name: "Second" });
  const gone = store.delete(first.id, me);
  const taker = store.create({ primitive: "choice", name: "Taker", function_key: "first_rule" });
  assert.throws(() => store.restore(first.id, { definition: definitionOf(gone) }, me), { code: "functions.key_conflict" });
  assert.equal(store.get(taker.id).name, "Taker");

  store.delete(taker.id, me);
  const later = store.delete(second.id, me);
  assert.throws(() => store.restore(taker.id, { definition: definitionOf(taker) }, me), { code: "functions.not_found" }, "replaced by the later deletion");
  assert.equal(store.restore(second.id, { definition: definitionOf(later) }, me).name, "Second");
});

test("AIC-09: a deletion keeps no content of the rule", async (t) => {
  const { store, home } = await fixture(t, "tombstone");
  const rule = store.update(store.create({ primitive: "choice", name: "Secret name" }).id, { instructions: "Private instructions", criteria });
  store.delete(rule.id, me);
  const db = new DatabaseSync(homeSqlitePath(home, FUNCTIONS_HOME_STORE.path));
  t.after(() => db.close());
  const rows = db.prepare("SELECT * FROM function_deletions").all() as Record<string, unknown>[];
  assert.deepEqual(Object.keys(rows[0]!).sort(), ["actor_id", "deleted_at", "function_key", "id", "project_id"]);
  assert.equal(JSON.stringify(rows).includes("Private instructions"), false);
});

test("F-modules-server-05 judgmentConfigReplica round-trips a rule, applies remote edits and deletes, rejects score+UI scene, and reports key_conflict", async (t) => {
  const homeA = await mkdtemp(join(tmpdir(), "functions-sync-a-"));
  const homeB = await mkdtemp(join(tmpdir(), "functions-sync-b-"));
  const storeA = createFunctionsService({ home: homeA, credential: () => null, env: { TYPESAFE_API_KEY: "fixture-only" }, provider });
  const storeB = createFunctionsService({ home: homeB, credential: () => null, env: { TYPESAFE_API_KEY: "fixture-only" }, provider });
  const dbA = new DatabaseSync(homeSqlitePath(homeA, FUNCTIONS_HOME_STORE.path));
  const dbB = new DatabaseSync(homeSqlitePath(homeB, FUNCTIONS_HOME_STORE.path));
  t.after(async () => {
    dbA.close(); dbB.close(); storeA.close(); storeB.close();
    await rm(homeA, { recursive: true, force: true });
    await rm(homeB, { recursive: true, force: true });
  });
  const replicaA = judgmentConfigReplica(dbA, "space-1", () => {});
  const replicaB = judgmentConfigReplica(dbB, "space-1", () => {});

  // A rule with FUNCTIONS_DEFAULT_MODEL ("jev-latest") round-trips cleanly.
  const rule = storeA.update(storeA.create({ primitive: "choice", name: "Sync Rule" }).id, { instructions: "Decide carefully", criteria });
  const outgoing = replicaA.next()!;
  assert.ok(outgoing);
  replicaB.receive({ ...outgoing, revision: 1 });
  assert.equal(storeB.get(rule.id).instructions, "Decide carefully");

  // A remote edit applies like a local save; a remote delete removes it.
  const editedValue = structuredClone(outgoing.value as Record<string, unknown>);
  (editedValue.data as Record<string, unknown>).instructions = "Edited elsewhere";
  replicaB.receive({ ...outgoing, operationId: "edit", base: 1, revision: 2, value: editedValue });
  assert.equal(storeB.get(rule.id).instructions, "Edited elsewhere");

  // Cross-device function_key collision across different IDs raises functions.key_conflict.
  const collisionValue = structuredClone(outgoing.value as Record<string, unknown>);
  const collideEvent = { key: "other-rule-id", operationId: "collide-key", base: 0, revision: 3, value: collisionValue };
  replicaB.receive(collideEvent);
  assert.throws(() => replicaB.resolve(collideEvent.key, "remote"), { code: "functions.key_conflict" });

  // Score primitive bound to a UI scene is rejected during sync.
  const badScoreValue = structuredClone(collisionValue);
  const badData = badScoreValue.data as Record<string, unknown>;
  badData.function_key = "score_scene_bad";
  badData.primitive = "score";
  badData.criteria = ["低", "高"];
  badData.scene_id = "feed.inbox.triage";
  badData.scene_version = 1;
  badData.scene_provider_id = "04e96c4f-993a-405f-8b01-d65d1b47ef51";
  const badScoreEvent = { key: "bad-score-scene", operationId: "bad-score", base: 0, revision: 4, value: badScoreValue };
  replicaB.receive(badScoreEvent);
  assert.throws(() => replicaB.resolve(badScoreEvent.key, "remote"), { code: "functions.invalid" });

  replicaB.receive({ ...outgoing, operationId: "delete", base: 2, revision: 5, value: null });
  assert.throws(() => storeB.get(rule.id), { code: "functions.not_found" });
});
