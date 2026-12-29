import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { OBSERVATION_LIMITS } from "@molis-ai/molis-work-contracts/services/observation";
import {
  ObservationLayer, observationKeys, purgeObservationPluginFile, readCoverage, readCoverageGaps, readRecords, snapshotText, withObservationSource,
  type ExitAction, type ExitObservation, type ObservationEnvironment,
} from "@molis-ai/molis-work-service-observation";
import { releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { observationBlock, observed, withHoldTables } from "./fixtures/observation-block.js";

import { UNNAMED_TEST_PLUGIN } from "./fixtures/principals.js";
/** An in-memory secret store: the layer only asks for `get` and `createIfAbsent`. */
function memorySecrets() {
  const values = new Map<string, string>();
  return { values, get: (key: string) => values.get(key) ?? null, createIfAbsent: (key: string, value: string) => { if (values.has(key)) return false; values.set(key, value); return true; } };
}

function fixture(t: test.TestContext, options: { demo?: string[]; now?: () => Date; batchRows?: number; maxDiskBytes?: number } = {}) {
  const home = mkdtempSync(join(tmpdir(), "observation-layer-"));
  const secrets = memorySecrets(), projects = new Set(["p1", "p2", ...(options.demo ?? [])]);
  const env: ObservationEnvironment = { platformVersion: "0.test", now: options.now ?? (() => new Date()),
    projectClass: id => projects.has(id) ? "user" : undefined };
  const open = () => new ObservationLayer({
    home,
    env,
    keys: has => observationKeys(secrets, has),
    flushDelayMs: 5,
    batchRows: options.batchRows,
    ...(options.maxDiskBytes !== undefined ? { maxDiskBytes: options.maxDiskBytes } : {}),
  });
  let layer = open();
  t.after(() => { layer.close(); rmSync(home, { recursive: true, force: true }); });
  const db = observationBlock(t, home, () => layer);
  return { home, secrets, projects, env, get layer() { return layer; }, reopen: () => { layer.close(); layer = open(); return layer; }, db,
    records: (filter?: Parameters<typeof readRecords>[1]) => { layer.flush(); return readRecords(db(), filter); } };
}

const person = (extra: Partial<ActionCallContext> = {}): ActionCallContext => ({ actor_id: "local-person", project_id: "p1", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], call_id: "call-1", ...extra });
const agent = (extra: Partial<ActionCallContext> = {}): ActionCallContext => person({ actor_id: "agent-1", audience: "agent", principal: { kind: "assistant" }, runtime_session_id: "rs-1", ...extra });
/** A plugin's Host-issued caller, as the platform gives it to a system action. */
const pluginCaller = (plugin_id: string, install_id: string): ActionCallContext => person({ audience: "plugin", principal: { kind: "plugin", plugin_uuid: { plugin_id, install_id, actor_id: "x", project_id: "p1", declaration: { manifest: {} as never }, assertActive: () => {} }.plugin_id },
  host_plugin: { plugin_id, install_id, actor_id: "x", project_id: "p1", declaration: { manifest: {} as never }, assertActive: () => {} } });
/** Runs the report handler as the dispatcher would; it answers synchronously, from the queue. */
const reporter = (layer: ObservationLayer, shellEntry: (caller: ActionCallContext) => void = () => {}) => {
  const { handler } = layer.reportAction(shellEntry);
  return (caller: ActionCallContext, facts: readonly unknown[]): unknown => {
    const result = handler.handle({ ...caller, beforeEffect: async () => {} }, { facts });
    assert.ok(!(result instanceof Promise));
    return result;
  };
};
const read: ExitAction = { capability_id: "notes.list", provider_id: "notes-install", operation: "query" };
const write: ExitAction = { capability_id: "notes.create", provider_id: "notes-install", operation: "command" };
const done = (input: unknown, result: unknown, extra: Partial<ExitObservation> = {}): ExitObservation =>
  ({ invocation_id: `inv-${Math.random()}`, started_at: Date.now() - 5, ended_at: Date.now(), handler_started: true, input, result, outcome: { ok: true }, aborted: false, ...extra });

test("QRF-10: reaching the observation batch limit releases the action before writing the batch", async t => {
  const f = fixture(t, { batchRows: 1 });
  const db = f.db();
  f.layer.observed(person(), write, done({}, { saved: true }));
  assert.equal(readRecords(db).length, 0);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(readRecords(db).length, 1);
});

test("OCL-11: a call refused before its handler keeps only who, what and the code; a failure once the handler began keeps no content (S-12, S-18)", t => {
  const f = fixture(t);
  f.layer.observed(agent(), write, { invocation_id: "a", started_at: 1, ended_at: 2, handler_started: false, outcome: { ok: false, code: "actions.forbidden", refused: true }, aborted: false });
  f.layer.observed(agent(), write, done({ title: "secret plan" }, undefined, { outcome: { ok: false, code: "actions.forbidden" } }));
  f.layer.observed(agent(), write, done({ title: "secret plan" }, undefined, { outcome: { ok: false, code: "notes.busy" }, aborted: true }));
  const [refused, failed, cancelled] = f.records({ fact: "action.call" });
  assert.equal(refused!.outcome, "refused");
  assert.deepEqual(refused!.evidence, [{ role: "input", ref: { kind: "missing", reason: "by_rule" } }]);
  assert.equal(refused!.detail.duration_ms, undefined);
  assert.equal(failed!.outcome, "failed");
  assert.equal(cancelled!.outcome, "cancelled");
  for (const record of [failed!, cancelled!]) {
    assert.ok(record.evidence.every(item => item.ref.kind === "missing" && item.ref.reason === "by_rule"));
    assert.equal(typeof record.detail.duration_ms, "number");
  }
  assert.ok(!JSON.stringify(f.records()).includes("secret plan"));
  assert.equal(f.db().prepare("SELECT COUNT(*) AS n FROM evidence_blobs").get()!.n, 0);
});

test("OCL-05: a successful command keeps its input and result, sealed and compressed; the digest is keyed, not a plain sha256", t => {
  const f = fixture(t);
  f.layer.observed(agent(), write, done({ title: "季度计划正文" }, { id: "n1" }));
  const [record] = f.records({ fact: "action.call" });
  const input = record!.evidence.find(item => item.role === "input")!.ref;
  assert.equal(input.kind, "snapshot");
  if (input.kind !== "snapshot") return;
  assert.equal(snapshotText(f.db(), observed(f.layer, (_db, keys) => keys)!.value, input.digest), JSON.stringify({ title: "季度计划正文" }));
  assert.notEqual(input.digest, createHash("sha256").update(JSON.stringify({ title: "季度计划正文" })).digest("hex"));
  const body = (f.db().prepare("SELECT body FROM evidence_blobs WHERE digest = ?").get(input.digest) as { body: Uint8Array }).body;
  assert.ok(!Buffer.from(body).toString("latin1").includes("title"), "the stored body is not plain text");
  assert.equal(record!.work.call_id, "call-1");
  assert.equal(record!.work.runtime_session_id, "rs-1");
  assert.equal(record!.entry, "agent");
  // The same content in a later call is one more record, not one more body: the digest addresses it once.
  f.layer.observed(agent(), write, done({ title: "季度计划正文" }, { id: "n1" }));
  const [, same] = f.records({ fact: "action.call" });
  assert.equal((same!.evidence.find(item => item.role === "input")!.ref as { digest: string }).digest, input.digest);
  assert.equal(f.db().prepare("SELECT COUNT(*) AS n FROM evidence_blobs").get()!.n, 2, "input and result, each stored once");
});

test("OCL-05 SLIM-05: the first evidence of a new Home is kept after the block's connection was closed and opened again", t => {
  const f = fixture(t);
  // The layer starts on its first borrow, then the pooled connection closes (the idle close, or a restore swap) before any evidence exists.
  assert.ok(observed(f.layer, () => undefined));
  releaseHeldHomeSqlite(f.home);
  f.layer.observed(agent(), write, done({ title: "第一条" }, { id: "n1" }));
  const [record] = f.records({ fact: "action.call" });
  const input = record!.evidence.find(item => item.role === "input")!.ref;
  assert.equal(input.kind, "snapshot", "the keys ask whether sealed bodies exist through the connection borrowed now, not the closed one");
  assert.ok(!readCoverageGaps(f.db()).some(gap => gap.reason === "evidence_key"));
  assert.equal(f.db().prepare("SELECT COUNT(*) AS n FROM evidence_blobs").get()!.n, 2);
});

test("OCL-06: a person's page read keeps the result's digest only, by rule, and the register counts it; an Agent's read keeps both", t => {
  const f = fixture(t);
  f.layer.observed(person(), read, done({ q: 1 }, { items: ["a"] }));
  f.layer.observed(agent(), read, done({ q: 1 }, { items: ["a"] }));
  const [page, model] = f.records({ fact: "action.call" });
  const result = page!.evidence.find(item => item.role === "result")!.ref;
  assert.deepEqual({ kind: result.kind, reason: result.kind === "missing" ? result.reason : undefined }, { kind: "missing", reason: "by_rule" });
  assert.ok(result.kind === "missing" && typeof result.digest === "string" && typeof result.bytes === "number");
  assert.equal(model!.evidence.find(item => item.role === "result")!.ref.kind, "snapshot");
  const workbench = readCoverage(f.db()).find(row => row.fact === "action.call" && row.entry === "workbench")!;
  assert.equal(workbench.by_rule, 1);
});

test("OCL-10: the same read by the same work within a minute folds into one record; another operation's read does not", t => {
  const f = fixture(t);
  for (let i = 0; i < 3; i++) f.layer.observed(agent(), read, done({ q: 1 }, { items: ["a"] }));
  f.layer.observed(agent({ call_id: "call-2" }), read, done({ q: 1 }, { items: ["a"] }));
  f.layer.observed(agent(), read, done({ q: 1 }, { items: ["b"] }));
  const records = f.records({ fact: "action.call" });
  assert.equal(records.length, 3);
  assert.equal(records[0]!.coalesced?.count, 3);
  assert.equal(records[1]!.coalesced, undefined);
});

test("OCL-10: a slow read cannot move the last read backwards or fold into a later minute", t => {
  const start = Date.parse("2026-10-10T12:00:00.000Z"), now = start + 120_000;
  const f = fixture(t, { now: () => new Date(now) });
  const readAt = (offset: number) => f.layer.observed(agent(), read, done({}, { tasks: [] }, { started_at: start + offset, ended_at: now }));
  readAt(0); readAt(30_000); readAt(10_000);
  assert.deepEqual(f.records()[0]?.coalesced, { count: 3, last_at: new Date(start + 30_000).toISOString() });
  readAt(-61_000); readAt(60_000); readAt(60_001);
  const [first, slow, next, ...others] = f.records();
  assert.ok(first && slow && next);
  assert.equal(others.length, 0);
  assert.deepEqual(first.coalesced, { count: 4, last_at: new Date(start + 60_000).toISOString() });
  assert.equal(slow.occurred_at, new Date(start - 61_000).toISOString());
  assert.equal(next.occurred_at, new Date(start + 60_001).toISOString());
  assert.equal(slow.coalesced, undefined);
});

test("OCL-11: credential shapes are redacted before a snapshot is kept, and the snapshot says so", t => {
  const f = fixture(t);
  f.layer.observed(agent(), write, done({ header: "authorization: Bearer abc.def" }, { ok: true }));
  const input = f.records()[0]!.evidence.find(item => item.role === "input")!.ref;
  assert.ok(input.kind === "snapshot" && input.redacted === true);
  assert.ok(!snapshotText(f.db(), observed(f.layer, (_db, keys) => keys)!.value, input.digest)!.includes("abc.def"));
  assert.equal(readCoverage(f.db())[0]!.redacted, 1);
  // Detail is not sealed, so a writer's free text loses credential shapes there too.
  const sink = f.layer.sink("agent").bind({ kind: "background", entry: "agent", actor_id: "agent:a", project_id: null });
  sink.record({ fact: "agent.guard", outcome: "refused", detail: { why: "upstream said: api_key=abc.def is not valid" } });
  assert.ok(!JSON.stringify(f.records()).includes("abc.def"), "no credential shape is kept in detail");
});

test("SLIM-20-L1n OCL-09 keeps the complete snapshot over 4 MiB", t => {
  const f = fixture(t), body = "x".repeat(4 * 1024 * 1024) + "tail";
  f.layer.observed(agent(), write, done({ body }, { ok: true }));
  const input = f.records()[0]!.evidence.find(item => item.role === "input")!.ref;
  assert.ok(input.kind === "snapshot");
  assert.deepEqual(JSON.parse(snapshotText(f.db(), observed(f.layer, (_db, keys) => keys)!.value, input.digest)!), { body });
  assert.equal(readCoverage(f.db())[0]!.truncated, 0);
});

test("OCL-13: a source scope classes its work, and the scope closes when its run ends", async t => {
  const f = fixture(t, { demo: ["demo-1"] });
  await withObservationSource("demo" as never, async () => {
    f.layer.observed(agent({ project_id: "demo-1" }), write, done({}, {}));
  });
  let later: (() => void) | undefined;
  await withObservationSource("first_read", async () => {
    f.layer.observed(agent({ call_id: "sync" }), write, done({ n: 1 }, {}));
    later = () => f.layer.observed(agent({ call_id: "timer" }), write, done({ n: 2 }, {}));
  });
  await new Promise<void>(resolve => setTimeout(() => { later!(); resolve(); }, 0));
  const classes = f.records().map(record => [record.work.call_id, record.source_class]);
  assert.deepEqual(classes, [["call-1", "demo"], ["sync", "first_read"], ["timer", "real"]]);
});

test("OCL-11: only the shell through its door and plugins under their own prefix may report", t => {
  const f = fixture(t);
  // The door knows the request by the frozen entry credential it issued (`webEntryDoor`), not by the caller object.
  const door = new WeakSet<object>();
  const call = reporter(f.layer, caller => { if (!caller.user_action || !door.has(caller.user_action)) throw new ActionError("actions.forbidden", "不是界面阶段路由", { text_key: "" }); });
  const handwritten = person({ user_action: Object.freeze({ source: "web", conversation_ref: "c", message_ref: "m" }) });
  assert.throws(() => call(handwritten, [{ fact: "ui.stage", outcome: "succeeded" }]), /不是界面/u);
  const issued = Object.freeze({ source: "web", conversation_ref: "c", message_ref: "m" });
  door.add(issued);
  const shell = person({ user_action: issued });
  assert.deepEqual(call(shell, [{ fact: "ui.stage", outcome: "succeeded" }, { fact: "notes.made_up", outcome: "succeeded" }]),
    { accepted: 1, rejected: [{ index: 1, code: "observation.fact_not_owned" }] });
  const plugin = pluginCaller("notes", "notes-install");
  assert.deepEqual(call(plugin, [{ fact: "notes.saved", outcome: "succeeded" }, { fact: "ui.stage", outcome: "succeeded" }]),
    { accepted: 1, rejected: [{ index: 1, code: "observation.fact_not_owned" }] });
  assert.throws(() => call(agent(), [{ fact: "agent.x", outcome: "succeeded" }]), { code: "observation.reporter_unknown", text_key: "common.error.forbidden" });
  const owners = f.records().map(record => record.owner);
  assert.deepEqual(owners, [{ kind: "shell" }, { kind: "plugin", id: "notes" }]);
});

test("OCL-15: a busy reporter can keep recording in the same day across restarts", t => {
  const f = fixture(t);
  const plugin = pluginCaller("spam", "spam-install");
  const facts = (n: number, offset = 0) => Array.from({ length: n }, (_, i) => ({ fact: `spam.f${i + offset}`, outcome: "succeeded" }));
  let call = reporter(f.layer);
  // Over 20,000 compact facts well under 64 MiB succeed without hitting any per-day count bucket (A4-1).
  for (let sent = 0; sent < 20_500; sent += 500) {
    assert.deepEqual(call(plugin, facts(500, sent)), { accepted: 500, rejected: [] });
  }
  f.layer.flush();
  call = reporter(f.reopen());
  for (let i = 0; i < 3; i++) assert.deepEqual(call(plugin, facts(2, 30_000 + i * 2)), { accepted: 2, rejected: [] });
  f.layer.flush();
  assert.ok(readCoverage(f.db()).some(row => row.fact === "spam.f30005"));
});

test("SLIM-20-L1n OCL-15 keeps every fact, subject, detail and evidence supplied by the reporting plugin", t => {
  const f = fixture(t), plugin = pluginCaller("notes", "i"), body = "y".repeat(1024 * 1024) + "tail";
  const subjects = Array.from({ length: 17 }, (_, i) => ({ kind: "note", id: `n${i}` }));
  const detail = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`field${i}`, "word".repeat(130)]));
  const evidence = subjects.map(({ id }) => ({ role: id, ref: { kind: "content", media_type: "text/plain", text: id === "n16" ? body : id } }));
  const facts = Array.from({ length: 101 }, (_, i) => ({ fact: `notes.f${i}`, outcome: "succeeded", ...(i === 100 ? { subjects, detail, evidence } : {}) }));
  assert.deepEqual(reporter(f.layer)(plugin, facts), { accepted: 101, rejected: [] });
  const records = f.records();
  assert.deepEqual(records.map(one => one.fact).sort(), facts.map(one => one.fact).sort());
  const last = records.find(one => one.fact === "notes.f100")!;
  assert.deepEqual(last.subjects, subjects);
  assert.deepEqual(last.detail, detail);
  assert.deepEqual(last.evidence.map(one => one.role), subjects.map(one => one.id));
  const ref = last.evidence.at(-1)!.ref;
  assert.ok(ref.kind === "snapshot");
  assert.equal(snapshotText(f.db(), observed(f.layer, (_db, keys) => keys)!.value, ref.digest), body);
});

// The clean-up half of OCL-12. Retention, expiry, quotas and the manual clean-up are batch 29's (contract-design §1).
test("OCL-09 OCL-12 (clean-up only): deleting a project drops its waiting and kept records, collects their bodies, and turns its later writes away", t => {
  const f = fixture(t);
  f.layer.observed(agent({ project_id: "p2" }), write, done({ only: "p2" }, {}));
  f.layer.flush();
  f.layer.observed(agent({ project_id: "p2" }), write, done({ waiting: "p2" }, {}));
  f.layer.observed(agent(), write, done({ keep: "p1" }, {}));
  f.projects.delete("p2");
  f.layer.clearProject("p2");
  f.layer.observed(agent({ project_id: "p2" }), write, done({ late: "p2" }, {}));
  assert.deepEqual(f.records().map(record => record.project_id), ["p1"]);
  assert.equal(f.db().prepare("SELECT COUNT(*) AS n FROM evidence_blobs").get()!.n, 2);
  f.layer.clearProject("p2");
  f.projects.add("p2");
  f.layer.observed(agent({ project_id: "p2" }), write, done({ rebuilt: "p2" }, {}));
  assert.deepEqual(f.records().map(record => record.project_id), ["p1", "p2"]);
});

test("OCL-09: clearing a plugin's data removes its records and the content of calls it answered or made, as purged", t => {
  const f = fixture(t);
  const plugin = pluginCaller("notes", "notes-install");
  reporter(f.layer)(plugin, [{ fact: "notes.saved", outcome: "succeeded" }]);
  f.layer.observed(agent(), write, done({ to: "notes" }, { id: 1 }, { noted_objects: [{ kind: "note", id: "n1" }] }));
  f.layer.observed(person({ audience: "plugin", principal: { kind: "plugin", plugin_uuid: UNNAMED_TEST_PLUGIN }, plugin_install_id: "notes-install" }), { ...write, capability_id: "todo.create", provider_id: "todo-install" }, done({ from: "notes" }, {}));
  f.layer.observed(agent(), { ...write, capability_id: "todo.create", provider_id: "todo-install" }, done({ other: true }, {}, { noted_objects: [{ kind: "todo_item", id: "t1" }] }));
  f.layer.flush();
  f.layer.purgePlugin({ plugin_id: "notes", install_ids: ["notes-install"], provider_ids: ["notes-install"] });
  const records = f.records();
  assert.equal(records.filter(record => record.owner.kind === "plugin").length, 0);
  const calls = records.filter(record => record.fact === "action.call");
  assert.deepEqual(calls.map(record => record.evidence.every(item => item.ref.kind === "missing" && item.ref.reason === "purged")), [true, true, false]);
  assert.deepEqual(calls.map(record => record.subjects.map(subject => subject.kind)), [["action"], ["action"], ["action", "todo_item"]], "nor is it left on record which of its objects there were");
  assert.equal(f.db().prepare("SELECT COUNT(*) AS n FROM evidence_blobs").get()!.n, 2);
  assert.ok(readCoverageGaps(f.db()).some(gap => gap.state === "purged" && gap.owner === "plugin:notes"));
});

for (const pending of [true, false]) {
  test(`OCL-12: a plugin purge invalidates a ${pending ? "queued" : "stored"} fold target`, t => {
    const f = fixture(t);
    const query = () => f.layer.observed(agent(), read, done({ q: "retained?" }, { items: ["a"] }));
    query();
    const purge = { plugin_id: "notes", install_ids: ["notes-install"], provider_ids: ["notes-install"], project_id: "p1" };
    if (pending) f.layer.purgePlugin(purge);
    else {
      f.layer.flush();
      purgeObservationPluginFile(f.home, purge, f.env.now().toISOString());
    }
    const [old] = f.records();
    assert.ok(old && old.evidence.length && old.evidence.every(item => item.ref.kind === "missing" && item.ref.reason === "purged"));
    assert.equal(f.db().prepare("SELECT count(*) AS n FROM evidence_blobs").get()!.n, 0);
    query(); query();
    const records = f.records();
    assert.equal(records.length, 2);
    assert.deepEqual(records[0], old);
    assert.equal(records[1]!.coalesced?.count, 2);
    assert.ok(records[1]!.evidence.every(item => item.ref.kind === "snapshot"));
    assert.equal(f.db().prepare("SELECT count(*) AS n FROM evidence_blobs WHERE digest NOT IN (SELECT digest FROM record_evidence)").get()!.n, 0);
  });
}

test("OCL-15: a batch that cannot be written is kept as a lost stretch, and the work it recorded is not failed", t => {
  const f = fixture(t);
  f.layer.observed(agent(), write, done({}, {}));
  f.layer.flush();
  f.db().exec("CREATE TRIGGER fail_records BEFORE INSERT ON records BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  assert.doesNotThrow(() => f.layer.observed(agent(), write, done({ n: 2 }, {})));
  f.layer.flush();
  f.db().exec("DROP TRIGGER fail_records");
  f.layer.observed(agent(), write, done({ n: 3 }, {}));
  f.layer.flush();
  const lost = readCoverageGaps(f.db()).filter(gap => gap.reason === "write_failed");
  assert.equal(lost.length, 1);
  assert.equal(lost[0]!.count, 1);
  assert.equal(f.records().length, 2);
});

test("OCL-15: a gap raised in a failed batch is retried, not dropped", t => {
  const home = mkdtempSync(join(tmpdir(), "observation-gap-retry-"));
  const env: ObservationEnvironment = { platformVersion: "0.test", now: () => new Date(), projectClass: () => "user" };
  // A digest key that cannot be had: the record still goes in, its content as not_obtained, and the register keeps an
  // `unavailable` stretch for it — raised while the batch is written, not before it.
  const brokenKeys = { digest: () => { throw new Error("digest key unavailable"); }, seal: () => new Uint8Array(), open: () => new Uint8Array() };
  const layer = new ObservationLayer({ home, env, keys: () => brokenKeys, flushDelayMs: 5 });
  t.after(() => { layer.close(); rmSync(home, { recursive: true, force: true }); });
  layer.observed(agent(), write, done({ secret: "first" }, {}));
  layer.flush();
  const db = observationBlock(t, home, () => layer)();
  assert.ok(readCoverageGaps(db).some(gap => gap.state === "unavailable" && gap.reason === "evidence_key"));
  db.exec("CREATE TRIGGER fail_gaps BEFORE INSERT ON coverage_gaps BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  layer.observed(agent(), write, done({ secret: "second" }, {}));
  layer.flush();
  db.exec("DROP TRIGGER fail_gaps");
  // No new record: only the gaps the failed transaction carried are left to write. The first one was already kept;
  // the second must come back with it, or this flush would write the lost stretch alone.
  layer.flush();
  const gaps = readCoverageGaps(db);
  assert.equal(gaps.filter(gap => gap.state === "unavailable" && gap.reason === "evidence_key").length, 2,
    "both unavailable stretches are written, the one from before the failure and the one it carried");
  assert.ok(gaps.some(gap => gap.state === "lost" && gap.reason === "write_failed"));
});

test("OCL-15: a run that ended without writing its queue shows the stretch since its last write as lost for an unknown reason", t => {
  const f = fixture(t);
  f.layer.observed(agent(), write, done({}, {}));
  f.layer.flush();
  // A run that crashed never marked its end: the library still says it is open, and the next run to open it finds that.
  const next = new ObservationLayer({ home: f.home, env: f.env, keys: has => observationKeys(f.secrets, has), flushDelayMs: 5 });
  t.after(() => next.close());
  next.flush();
  assert.ok(observed(next, db => readCoverageGaps(db))!.value.some(gap => gap.reason === "unknown_exit" && gap.state === "lost"));
});

test("OCL-11: the exit never records the observation layer's own calls, known by the provider that answered, not by the name", t => {
  const f = fixture(t);
  f.layer.observed(person(), { capability_id: "observation.report", provider_id: "system.observation", operation: "command" }, done({}, {}));
  assert.equal(f.records().length, 0);
  f.layer.observed(person(), { capability_id: "observation.lookalike", provider_id: "847a42b1-7b1e-446f-b4cb-032d145f1208", operation: "command" }, done({}, {}));
  assert.deepEqual(f.records().map(record => record.subjects[0]), [{ kind: "action", id: "observation.lookalike" }], "another provider's look-alike is recorded");
});

test("OCL-01: an exit record names the runtime client that acted, from the Host's audit name and never from input", t => {
  const f = fixture(t);
  f.layer.observed(agent({ audience: "mcp", principal: { kind: "mcp_client", client_id: "test-client" }, audit_actor_id: "client-7:session-2" }), read, done({ client: "forged" }, { ok: true }));
  f.layer.observed(person(), read, done({}, { ok: true }));
  const [mcp, page] = f.records({ fact: "action.call" });
  assert.equal(mcp!.detail.client, "client-7:session-2");
  assert.equal(page!.detail.client, undefined);
});

test("QEA-89 unavailable digests never fold different reads; newly available keys resume sealed evidence and known-equal folding", t => {
  const home = mkdtempSync(join(tmpdir(), "observation-unknown-digest-")), secrets = memorySecrets();
  let available = false;
  const layer = new ObservationLayer({ home, env: { platformVersion: "0.test", now: () => new Date(), projectClass: () => "user" }, keys: hasEvidence => {
    const original = observationKeys(secrets, hasEvidence);
    return { ...original, digest(text: string) { if (!available) throw new Error("automatic key unavailable"); return original.digest(text); } };
  } });
  t.after(() => { layer.close(); rmSync(home, { recursive: true, force: true }); });
  layer.observed(agent(), read, done({ q: "first" }, { items: ["a"] }));
  layer.observed(agent(), read, done({ q: "second" }, { items: ["b"] }));
  layer.flush();
  const db = observationBlock(t, home, () => layer)(), keys = observed(layer, (_db, keys) => keys)!.value;
  const unknown = readRecords(db);
  assert.equal(unknown.length, 2, "missing digests do not prove these two reads were identical");
  assert.ok(unknown.every(row => row.coalesced === undefined && row.evidence.every(item => item.ref.kind === "missing" && item.ref.reason === "not_obtained")));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM evidence_blobs").get()!.n, 0);
  assert.ok(readCoverageGaps(db).some(gap => gap.state === "unavailable" && gap.reason === "evidence_key"));
  available = true;
  for (let i = 0; i < 2; i++) layer.observed(agent(), read, done({ q: "now available" }, { items: ["new"] }));
  layer.flush();
  const records = readRecords(db), known = records.find(row => row.coalesced?.count === 2);
  assert.equal(records.length, 3); assert.ok(known);
  const result = known.evidence.find(item => item.role === "result")!.ref;
  assert.ok(result.kind === "snapshot");
  assert.equal(snapshotText(db, keys, result.digest), JSON.stringify({ items: ["new"] }));
  assert.notEqual(result.digest, createHash("sha256").update(JSON.stringify({ items: ["new"] })).digest("hex"));
  assert.deepEqual(records.filter(row => unknown.some(old => old.record_id === row.record_id)), unknown, "old missing evidence is not rewritten when keys become available");
});

test("F-horiz-runtime-21: enqueue avoids sync DB I/O, open failure backs off, and empty flush preserves last_write_at", t => {
  let current = new Date("2026-11-26T10:00:00.000Z");
  const f = fixture(t, { now: () => current });
  f.layer.observed(agent(), write, done({ step: 1 }, { ok: true }));
  assert.equal(existsSync(join(f.home, "observation", "observation.db")), false, "enqueue must not synchronously open or create observation.db");
  f.layer.flush();
  assert.equal(existsSync(join(f.home, "observation", "observation.db")), true);
  const firstWrite = (f.db().prepare("SELECT value FROM writer_state WHERE key = 'last_write_at'").get() as { value: string }).value;
  current = new Date("2026-11-26T10:05:00.000Z");
  f.layer.flush();
  const afterEmptyFlush = (f.db().prepare("SELECT value FROM writer_state WHERE key = 'last_write_at'").get() as { value: string }).value;
  assert.equal(afterEmptyFlush, firstWrite, "empty flush must not advance last_write_at");

  const tempDir = mkdtempSync(join(tmpdir(), "observation-bad-home-"));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const badHome = join(tempDir, "not-a-directory");
  writeFileSync(badHome, "blocked");
  const secrets = memorySecrets();
  let keyAttempts = 0;
  const badLayer = new ObservationLayer({
    home: badHome,
    env: { platformVersion: "0.test", now: () => current, projectClass: () => "user" },
    keys: has => { keyAttempts += 1; return observationKeys(secrets, has); },
    flushDelayMs: 60_000,
  });
  t.after(() => badLayer.close());
  for (let i = 0; i < 5; i++) badLayer.observed(agent(), write, done({ i }, { ok: true }));
  assert.equal(keyAttempts, 0, "enqueue on unhealthy home must not attempt synchronous DB open");
  badLayer.flush();
  const afterFirstFlush = keyAttempts;
  badLayer.flush();
  assert.equal(keyAttempts, afterFirstFlush, "repeated flush during open failure backoff skips immediate reopen");
});

test("F-horiz-runtime-21: stale read fold target falls back to INSERT when its previous record was deleted", t => {
  const f = fixture(t);
  f.layer.observed(agent(), read, done({ q: "fold-fallback" }, { items: ["v1"] }));
  f.layer.flush();
  assert.equal(readRecords(f.db()).length, 1);
  f.db().prepare("DELETE FROM records").run();
  assert.equal(readRecords(f.db()).length, 0);
  f.layer.observed(agent(), read, done({ q: "fold-fallback" }, { items: ["v1"] }));
  f.layer.flush();
  assert.equal(readRecords(f.db()).length, 1, "stale fold UPDATE with 0 changes must fall back to INSERT");
});

test("SLIM-20-L1-resource SLIM-20-L1s a reporter can pass the store size in a day and keep writing after cleanup", t => {
  const f = fixture(t), caller = pluginCaller("notes", "notes-test");
  const fact = { fact: "notes.saved", outcome: "succeeded", detail: { note: '引號"🙂\n'.repeat(35) }, subjects: [{ kind: "note", id: "一".repeat(80) }] };
  const report = reporter(f.layer);
  const note = "x".repeat(1024 * 1024);
  // Feed more than the entire rolling capacity through one installation, with space for subsequent records.
  for (let i = 0; i <= OBSERVATION_LIMITS.max_disk_bytes / note.length; i++) {
    assert.deepEqual(report(caller, [{ ...fact, detail: { note } }]), { accepted: 1, rejected: [] });
    f.layer.flush();
  }
  assert.deepEqual(reporter(f.reopen())(caller, [fact]), { accepted: 1, rejected: [] });
  const latest = f.records().find(row => row.detail.note === fact.detail.note);
  assert.deepEqual(latest?.subjects, fact.subjects);
});

test("L5-15 (P1-23 / A4-1): total disk rolling cap defaults to 64 MiB and rolls off oldest non-held records & unreferenced blobs when exceeded", t => {
  assert.equal(OBSERVATION_LIMITS.max_disk_bytes, 64 * 1024 * 1024);
  assert.equal(OBSERVATION_LIMITS.default_retention_days, 90);

  const cap = 3_000;
  let nowMs = Date.parse("2026-11-14T12:00:00.000Z");
  const f = fixture(t, { now: () => new Date(nowMs), maxDiskBytes: cap });
  const caller = pluginCaller("notes", "notes-disk-cap");
  const report = reporter(f.layer);
  const pseudoRandomBlob = (seed: number, len = 600) => {
    let out = "";
    let state = (seed + 1) * 2654435761 >>> 0;
    for (let i = 0; i < len; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      out += String.fromCharCode(33 + (state % 90));
    }
    return out;
  };
  const storedBytes = () => {
    const rec = f.db().prepare(`SELECT COALESCE(SUM(64 + LENGTH(CAST(record_id AS BLOB)) + LENGTH(CAST(fact AS BLOB)) + LENGTH(CAST(subjects AS BLOB)) + LENGTH(CAST(conditions AS BLOB)) + LENGTH(CAST(detail AS BLOB)) + LENGTH(CAST(evidence AS BLOB))), 0) AS bytes FROM records`).get() as { bytes: number };
    const blob = f.db().prepare(`SELECT COALESCE(SUM(32 + LENGTH(CAST(digest AS BLOB)) + LENGTH(body)), 0) AS bytes FROM evidence_blobs`).get() as { bytes: number };
    return Number(rec.bytes) + Number(blob.bytes);
  };

  // Write the first two records and place an active evaluation hold on the 2nd record so disk rolling skips it.
  for (let i = 1; i <= 2; i++) {
    nowMs += 1_000;
    assert.deepEqual(report(caller, [{
      fact: `notes.rec_${i}`,
      outcome: "succeeded",
      evidence: [{ role: "body", ref: { kind: "content", media_type: "text/plain", text: pseudoRandomBlob(i) } }],
    }]), { accepted: 1, rejected: [] });
  }
  f.layer.flush();
  const heldRec = readRecords(f.db()).find(r => r.fact === "notes.rec_2")!;
  assert.ok(heldRec);
  const heldRowSeq = (f.db().prepare("SELECT seq FROM records WHERE record_id = ?").get(heldRec.record_id) as { seq: number }).seq;
  withHoldTables(f.db()).prepare("INSERT INTO evaluation_holds (hold_id, owner, sample_id, project_id, created_at, updated_at, expires_at, note) VALUES ('hold-cap', 'system.evaluation', 'sample-cap', 'p1', ?, ?, NULL, NULL)").run(new Date(nowMs).toISOString(), new Date(nowMs).toISOString());
  f.db().prepare("INSERT INTO evaluation_hold_records (hold_id, record_id, seq) VALUES ('hold-cap', ?, ?)").run(heldRec.record_id, heldRowSeq);

  // Push well past the 3,000-byte cap with newer records carrying distinct incompressible evidence.
  for (let i = 3; i <= 8; i++) {
    nowMs += 1_000;
    assert.deepEqual(report(caller, [{
      fact: `notes.rec_${i}`,
      outcome: "succeeded",
      evidence: [{ role: "body", ref: { kind: "content", media_type: "text/plain", text: pseudoRandomBlob(i) } }],
    }]), { accepted: 1, rejected: [] });
    f.layer.flush();
  }

  const totalAfter = storedBytes();
  assert.ok(totalAfter <= cap, `stored bytes (${totalAfter}) must be rolled down to <= cap (${cap})`);
  const remainingFacts = readRecords(f.db()).map(r => r.fact);
  assert.equal(remainingFacts.includes("notes.rec_1"), false, "oldest unheld record was rolled off");
  assert.equal(remainingFacts.includes("notes.rec_2"), true, "held record was preserved across disk cap eviction");
  assert.equal(remainingFacts.includes("notes.rec_8"), true, "newest record remains after disk cap eviction");
  const blobCount = (f.db().prepare("SELECT COUNT(*) AS n FROM evidence_blobs").get() as { n: number }).n;
  assert.equal(blobCount, remainingFacts.length, "unreferenced evidence blobs from evicted records were reclaimed");
  assert.ok(readCoverageGaps(f.db()).some(gap => gap.state === "expired" && gap.reason === "disk_cap"), "expired disk_cap coverage gap was recorded");
});

test("a failed final batch leaves a visible gap on reopening", t => {
  const f = fixture(t);
  f.db().exec("CREATE TRIGGER no_space BEFORE INSERT ON records BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  f.layer.observed(agent(), write, done({ n: 1 }, {}));
  f.reopen();
  f.db().exec("DROP TRIGGER no_space");
  assert.deepEqual(f.records(), []);
  assert.ok(readCoverageGaps(f.db()).some(gap => gap.reason === "write_failed" && gap.count === 1));
});

test("when sealing recovers, later identical reads keep their evidence and fold together", t => {
  const f = fixture(t), keys = observed(f.layer, (_db, keys) => keys)!.value;
  const blocked = t.mock.method(keys, "seal", () => { throw new Error("unavailable"); });
  const query = () => f.layer.observed(agent(), read, done({ q: "x" }, { items: ["a"] }));
  query();
  const [missing] = f.records();
  blocked.mock.restore();
  query(); query();
  const rows = f.records();
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], missing);
  assert.equal(rows[1]!.coalesced?.count, 2);
  const result = rows[1]!.evidence.find(item => item.role === "result")!.ref;
  assert.ok(result.kind === "snapshot");
  assert.equal(snapshotText(f.db(), keys, result.digest), JSON.stringify({ items: ["a"] }));
  assert.equal(f.db().prepare("SELECT count(*) AS n FROM evidence_blobs WHERE digest NOT IN (SELECT digest FROM record_evidence)").get()!.n, 0);
});
