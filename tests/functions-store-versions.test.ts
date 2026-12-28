// A rule is live once saved (D-16): there is no draft, publish or version check, and the last save wins. `updated_at` still moves forward
// only when the definition changes, even within one millisecond, so the list order and the trial's "tried as written" stay honest.
// Deleting returns the rule whole and keeps nothing; undo saves that content again under the same key, which is how bindings and
// judgment history find a rule (AIC-09).
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { mock, type TestContext } from "node:test";
import type { JudgmentRuleRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import { createFunctionsService, FUNCTIONS_HOME_TABLES, judgmentConfigReplica } from "@molis-ai/molis-work-module-judgment-rules";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import { judgeWith } from "./fixtures/judgment-provider.js";

const criteria = [{ key: "save", description: "Save the note" }, { key: "skip", description: "No change" }];
const provider = judgeWith(() => ({ choice: "save" }));

async function fixture(t: TestContext, name: string) {
  const home = await mkdtemp(join(tmpdir(), `functions-versions-${name}-`));
  const store = createFunctionsService({ home, provider });
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  return { store, home };
}

const definitionOf = (rec: JudgmentRuleRecord) => ({ name: rec.name, function_key: rec.function_key, primitive: rec.primitive,
  instructions: rec.instructions, criteria: rec.criteria, use_id: rec.use_id, use_owner: rec.use_owner ?? null,
  subject_kinds: rec.subject_kinds, option_map: rec.option_map, action_map: rec.action_map ?? {} });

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
    use_id: null, use_owner: null, subject_kinds: ["note"], option_map: {}, action_map: {} });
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

test("AIC-09: undo saves a deleted rule's content again under its key, with its samples and without its trial", async (t) => {
  const { store } = await fixture(t, "undo");
  const rule = store.update(store.create({ primitive: "choice", name: "Keep" }).id, { instructions: "Decide", criteria });
  await store.preview(rule.id, "Example");
  store.addSample(rule.id, { input: "Example" });
  const deleted = store.delete(rule.id);
  assert.equal(deleted.samples.length, 1, "delete returns the rule whole, so the page can offer it back");
  assert.ok(deleted.last_preview);
  assert.throws(() => store.get(rule.id), { code: "functions.not_found" });

  const back = store.createFrom({ definition: definitionOf(deleted), samples: deleted.samples });
  assert.equal(back.function_key, deleted.function_key);
  assert.equal(back.instructions, "Decide");
  assert.equal(back.config_hash, deleted.config_hash);
  assert.deepEqual(back.samples, deleted.samples);
  assert.equal(back.last_preview, null, "a trial is not carried over; the rule has not been tried since");
  assert.deepEqual(store.getByKey(deleted.function_key), back);
});

test("AIC-09: undo cannot take a key another rule took meanwhile", async (t) => {
  const { store } = await fixture(t, "undo-key");
  const first = store.create({ primitive: "choice", name: "First", function_key: "first_rule" });
  const gone = store.delete(first.id);
  const taker = store.create({ primitive: "choice", name: "Taker", function_key: "first_rule" });
  assert.throws(() => store.createFrom({ definition: definitionOf(gone) }), { code: "functions.key_conflict" });
  assert.deepEqual(store.get(taker.id), taker);
  assert.equal(store.list().length, 1);
});

test("F-modules-server-05 judgmentConfigReplica round-trips a rule, applies remote edits and deletes, rejects a score written for a page, and reports key_conflict", async (t) => {
  const homeA = await mkdtemp(join(tmpdir(), "functions-sync-a-"));
  const homeB = await mkdtemp(join(tmpdir(), "functions-sync-b-"));
  const storeA = createFunctionsService({ home: homeA, provider });
  const storeB = createFunctionsService({ home: homeB, provider });
  const dbA = new DatabaseSync(homeSqlitePath(homeA, FUNCTIONS_HOME_TABLES.block));
  const dbB = new DatabaseSync(homeSqlitePath(homeB, FUNCTIONS_HOME_TABLES.block));
  t.after(async () => {
    dbA.close(); dbB.close(); storeA.close(); storeB.close();
    await rm(homeA, { recursive: true, force: true });
    await rm(homeB, { recursive: true, force: true });
  });
  const replicaA = judgmentConfigReplica(dbA, "space-1", () => {});
  const replicaB = judgmentConfigReplica(dbB, "space-1", () => {});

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

  // A score written for a page's use is rejected during sync.
  const badScoreValue = structuredClone(collisionValue);
  const badData = badScoreValue.data as Record<string, unknown>;
  badData.function_key = "score_page_bad";
  badData.primitive = "score";
  badData.criteria = ["低", "高"];
  badData.use_id = "feed.capture";
  badData.use_owner = "04e96c4f-993a-405f-8b01-d65d1b47ef51";
  const badScoreEvent = { key: "bad-score-page", operationId: "bad-score", base: 0, revision: 4, value: badScoreValue };
  replicaB.receive(badScoreEvent);
  assert.throws(() => replicaB.resolve(badScoreEvent.key, "remote"), { code: "functions.invalid" });

  replicaB.receive({ ...outgoing, operationId: "delete", base: 2, revision: 5, value: null });
  assert.throws(() => storeB.get(rule.id), { code: "functions.not_found" });

  // P1-09 data-11: unknown future fields on a synced rule survive apply + local edit round-trip via replica_extras and clear on delete.
  replicaA.acknowledge(outgoing.key, outgoing.operationId, 1);
  const rule2 = storeA.update(storeA.create({ primitive: "choice", name: "Postel Rule" }).id, { instructions: "Initial", criteria });
  const out2 = replicaA.next()!;
  assert.equal(out2.key, rule2.id);
  const extended = structuredClone(out2.value as { space_id: string; data: Record<string, unknown>; future_envelope?: string });
  extended.future_envelope = "env-v2";
  extended.data.future_rule_option = { mode: "strict-v2" };
  replicaB.receive({ ...out2, revision: 6, value: extended });
  assert.equal(storeB.get(rule2.id).instructions, "Initial");
  storeB.update(rule2.id, { instructions: "Updated on B" });
  const outboundB = replicaB.next()!;
  const outValue = outboundB.value as { space_id: string; data: Record<string, unknown>; future_envelope?: string };
  assert.equal(outValue.future_envelope, "env-v2");
  assert.equal(outValue.data.instructions, "Updated on B");
  assert.deepEqual(outValue.data.future_rule_option, { mode: "strict-v2" });
  replicaB.acknowledge(outboundB.key, outboundB.operationId, 7);
  replicaB.receive({ ...out2, operationId: "delete-2", base: 7, revision: 8, value: null });
  assert.equal((dbB.prepare("SELECT COUNT(*) AS n FROM judgment_rules_config_replica_extras").get() as { n: number }).n, 0);
});

/** Two devices of one person, and what each uploads arriving at the other. */
async function pair(t: TestContext, name: string) {
  const devices = await Promise.all(["a", "b"].map(async side => {
    const { store, home } = await fixture(t, `${name}-${side}`), db = new DatabaseSync(homeSqlitePath(home, FUNCTIONS_HOME_TABLES.block));
    t.after(() => db.close());
    return { store, replica: judgmentConfigReplica(db, "space-1", () => {}) };
  }));
  const [a, b] = devices as [(typeof devices)[number], (typeof devices)[number]];
  let revision = 0;
  const send = (from: typeof a, to: typeof a) => {
    for (let change = from.replica.next(); change; change = from.replica.next()) {
      to.replica.receive({ ...change, revision: ++revision });
      from.replica.acknowledge(change.key, change.operationId, revision);
    }
  };
  return { a, b, send };
}

test("two devices that each make a rule named in Chinese keep both", async t => {
  const { a, b, send } = await pair(t, "chinese");
  const made = [a.store.create({ name: "判断要不要留" }).id, b.store.create({ name: "整理收件" }).id];
  send(a, b); send(b, a);
  for (const { store } of [a, b]) assert.deepEqual(made.map(id => store.get(id).name), ["判断要不要留", "整理收件"]);
});

test("a key both devices already use never costs the other device its rule: keeping this side leaves the other rule out here, and it can come in later", async t => {
  const { a, b, send } = await pair(t, "same-key");
  const theirs = a.store.create({ name: "Theirs", function_key: "keep_note" }), mine = b.store.create({ name: "Mine", function_key: "keep_note" });
  send(a, b);
  assert.deepEqual(b.replica.conflicts(), [{ key: theirs.id, reason: "functions.key_conflict", waiting: false }]);
  const seen = b.replica.inspectConflict!(theirs.id)!;
  assert.equal(seen.local, null);
  b.replica.resolve(theirs.id, "local", seen.revision, seen.state);
  assert.deepEqual(b.replica.counts(), { pending: 1, conflicts: 0 }, "only this device's own rule is waiting to be sent");
  assert.equal(b.replica.next()!.key, mine.id);

  // The other rule stays among the kept versions: putting back "nothing here" sends nothing either, and it comes in once the key is free.
  const kept = b.replica.recoveries!().find(row => row.key === theirs.id)!;
  b.replica.restoreRecovery!(kept.id, "local", kept.revision);
  assert.equal(b.replica.next({ excludeKeys: [mine.id] }), null);
  b.store.update(mine.id, { function_key: "keep_note_here" });
  b.replica.restoreRecovery!(kept.id, "remote", kept.revision);
  assert.equal(b.store.get(theirs.id).name, "Theirs");
});

test("a rule this person deleted here, and another device changed, is still deleted there when the person keeps this device's side", async t => {
  const { a, b, send } = await pair(t, "deleted"), rule = a.store.create({ name: "Shared" });
  send(a, b);
  a.store.update(rule.id, { name: "Changed there" });
  b.store.delete(rule.id);
  send(a, b);
  b.replica.resolve(rule.id, "local");
  const deletion = b.replica.next()!;
  assert.deepEqual([deletion.key, deletion.base, deletion.value], [rule.id, 2, null]);
});

test("untitled scores retain their default endpoints and distinguish person-authored labels", async t => {
  const { store } = await fixture(t, "score-endpoints");
  const score = store.create({ primitive: "score" });
  assert.equal(store.get(score.id).name, "");
  assert.deepEqual(score.criteria, [{ endpoint: "low" }, { endpoint: "high" }]);
  store.update(score.id, { name: "未命名评分", criteria: ["low", { endpoint: "high" }] });
  assert.deepEqual(store.get(score.id).criteria, ["low", { endpoint: "high" }]);
  assert.equal(store.get(score.id).name, "未命名评分");
});

test("a rule edited a millisecond later is first, even when its name sorts last", async t => {
  const { store } = await fixture(t, "order-ms");
  mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-10-16T08:00:00.000Z") });
  t.after(() => mock.timers.reset());
  const last = store.create({ name: "Z" });
  store.create({ name: "A" });
  store.update(last.id, { instructions: "Now the newest" });
  assert.equal(store.list()[0]!.id, last.id);
});

test("a sample without a label has no language until displayed; undo preserves a typed label", async t => {
  const { store } = await fixture(t, "samples");
  const rule = store.create({ name: "Samples" });
  store.addSample(rule.id, { input: "One" });
  store.addSample(rule.id, { input: "Two", label: "Sample 1" });
  const saved = store.delete(rule.id);
  assert.deepEqual(saved.samples.map(row => row.label), ["", "Sample 1"]);
  const restored = store.createFrom({ definition: definitionOf(saved), samples: saved.samples });
  assert.deepEqual(restored.samples, saved.samples);
});

test("duplicate sample ids cannot make a later remove delete two samples", async t => {
  const { store } = await fixture(t, "samples-distinct");
  const saved = store.delete(store.create({ name: "Samples" }).id);
  const sample = { id: "same", label: "", input: "First" };
  assert.throws(() => store.createFrom({ definition: definitionOf(saved), samples: [sample, { ...sample, input: "Second" }] }), { code: "functions.invalid" });
  assert.deepEqual(store.list(), []);
});

const declared = { declarer: "system.demo", use_id: "demo.note", rule: { function_key: "declared.note", name: "是否保留", instructions: "Decide", options: criteria, subject_kinds: ["note"] } };

test("a rule selected in place of a plugin follows its own key change on another device", async t => {
  const { a, b, send } = await pair(t, "namesake-sync");
  b.store.seedDeclaredRules([declared]);
  const mine = a.store.update(a.store.create({ name: declared.rule.name, function_key: "original" }).id, { instructions: "Mine", criteria });
  send(a, b);
  b.store.chooseNamesake(declared.rule.function_key, mine.id, true);
  a.store.update(mine.id, { function_key: "renamed" });
  send(a, b);
  const other = b.store.create({ name: "另一个", function_key: "original" });
  b.store.update(other.id, { instructions: "Something else", criteria });
  assert.equal(b.store.namesakes()[0]?.choice, "own");
  assert.equal(b.store.asAsked(b.store.getByKey(declared.rule.function_key)!).instructions, "Mine");
});

test("a stale namesake switch cannot change a different pair; clearing the chosen name still allows switching back", async t => {
  const { store } = await fixture(t, "namesake-switch");
  store.seedDeclaredRules([declared]);
  const first = store.update(store.create({ name: declared.rule.name }).id, { instructions: "First", criteria });
  const second = store.update(store.create({ name: declared.rule.name }).id, { instructions: "Second", criteria });
  const choice = store.namesakes()[0]!, stale = choice.own_id === first.id ? second : first;
  store.chooseNamesake(choice.function_key, choice.own_id, true);
  assert.throws(() => store.chooseNamesake(choice.function_key, stale.id, false), { code: "functions.conflict" });
  store.update(choice.own_id, { name: "" });
  assert.deepEqual(store.namesakes(), [{ ...choice, choice: "own" }]);
  store.chooseNamesake(choice.function_key, choice.own_id, false);
  assert.equal(store.namesakes()[0]?.own_id, stale.id);
});

test("a batch of declarations with conflicting owners or a failed target lookup writes nothing", async t => {
  const { store } = await fixture(t, "seed");
  assert.throws(() => store.seedDeclaredRules([declared, { ...declared, declarer: "system.other" }]), { code: "functions.rule_key_taken" });
  assert.deepEqual(store.list(), []);
  const other = { ...declared, rule: { ...declared.rule, function_key: "declared.other" } };
  const failure = new Error("owner unavailable");
  assert.throws(() => store.seedDeclaredRules([declared, other], rule => {
    if (rule.function_key === other.rule.function_key) throw failure;
    return {};
  }), failure);
  assert.deepEqual(store.list(), []);
});

test("equally named declarations keep their plugin labels separate from namesake matching", async t => {
  const home = await mkdtemp(join(tmpdir(), "rules-display-"));
  const store = createFunctionsService({
    home, provider: judgeWith(() => ({ choice: "save" })),
    declaredTitle: () => "Same title",
    distinguishTitle: (rule, title) => title + (rule.declared_by === "system.demo" ? " • A" : " • B"),
  });
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const second = { ...declared, declarer: "system.other", rule: { ...declared.rule, function_key: "declared.other" } };
  store.seedDeclaredRules([declared, second]);
  const own = store.update(store.createChoice({ name: "Same title" }).id, { instructions: "Mine", criteria });
  const pairs = () => Object.fromEntries(store.namesakes().map(pair => [pair.function_key, pair]));
  assert.equal(pairs()[declared.rule.function_key]?.name, "Same title • A");
  assert.equal(pairs()[second.rule.function_key]?.name, "Same title • B");
  store.chooseNamesake(second.rule.function_key, own.id, true);
  assert.equal(pairs()[declared.rule.function_key]?.choice, "undecided");
  assert.equal(pairs()[second.rule.function_key]?.choice, "own");
  assert.equal(store.get(own.id).name, "Same title");
});
