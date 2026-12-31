import assert from "node:assert/strict";
import test from "node:test";
import { WorkLifetimes } from "@molis-ai/molis-work-service-agent-host";
import type { WorkLifetimeStorage } from "@molis-ai/molis-work-service-agent-host/testing";
import type { AgentWorkSubject } from "@molis-ai/molis-work-contracts/services/agent-host";

const subject: AgentWorkSubject = { actor_id: "person", project_id: "project",
  executor: { plugin_id: "executor", install_id: "install", installation_generation: "generation-1", role_id: "assistant" }, work: { owner_id: "work-owner", id: "work-1" } };
const control = { beforeEffect: () => {}, assertCurrent: () => {} };
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; };
const ended = { code: "agent.work_ended" }, changed = { code: "agent.work_changed" };

/** Faults stand at the owner's own read and commit; the lifecycle under test is the production export. */
function fixture() {
  const records = new Map<string, { version: number; value: unknown }>(), calls = { write: 0 };
  const faults: { beforeCommit?: () => Promise<void>; afterCommit?: () => void; beforeRead?: () => void } = {};
  const storage: WorkLifetimeStorage = {
    async read(id) { faults.beforeRead?.(); return structuredClone(records.get(id)?.value); },
    async list() { return [...records.keys()]; },
    async compareAndSet(id, expected, value, authority) {
      await faults.beforeCommit?.(); await authority.beforeEffect(); authority.assertCurrent();
      if ((records.get(id)?.version ?? 0) !== expected) throw new Error("storage CAS conflict");
      calls.write++; records.set(id, { version: expected + 1, value: structuredClone(value) }); faults.afterCommit?.();
    },
  };
  const open = () => new WorkLifetimes(storage, () => Date.parse("2026-12-30T12:00:00.000Z"));
  return { store: open(), restart: open, records, faults, calls };
}
const end = async (store: WorkLifetimes, reason = "stopped") => { const { epoch } = (await store.read(subject))!; await store.beginEnd(subject, epoch, reason, control); return store.finishEnd(subject, epoch, control); };

test("S-work-lifetimes a hold ends with the work, whether or not it had begun a round, and stays ended after a restart", async () => {
  const f = fixture(), before = await f.store.hold(subject);
  await f.store.ensure(subject, control);
  const held = await f.store.hold(subject), round = await f.store.capture(subject);
  before(); held(); round.assertCurrent();
  await end(f.store);
  for (const check of [before, held, () => round.assertCurrent()]) assert.throws(check, ended);
  assert.equal(round.stoppedByPerson(), true, "the round's own stop may still be recorded");
  await assert.rejects(f.restart().hold(subject), ended);
  await assert.rejects(f.restart().ensure(subject, control), ended);
  // Kept by who the work is for and who does it: another install of the same plugin is the same work, another role is not.
  await assert.rejects(f.restart().hold({ ...subject, executor: { ...subject.executor, install_id: "reinstalled", installation_generation: "generation-2" } }), ended);
  (await f.restart().hold({ ...subject, executor: { ...subject.executor, role_id: "reviewer" } }))();
});

test("S-work-lifetimes stopping refuses at once, before anything is stored, also a beginning that is being saved", async () => {
  const f = fixture(); await f.store.read(subject);
  const entered = deferred(), resume = deferred();
  f.faults.beforeCommit = async () => { f.faults.beforeCommit = undefined; entered.resolve(); await resume.promise; };
  const refused = assert.rejects(f.store.ensure(subject, control), ended);
  await entered.promise;
  const ending = f.store.beginEnd(subject, null, "stopped", control);
  await assert.rejects(Promise.race([f.store.hold(subject), new Promise(done => setTimeout(done, 50))]).then(() => { throw Object.assign(new Error("held"), ended); }), ended);
  resume.resolve(); await refused;
  assert.equal((await ending).lifecycle, "ending");
  assert.equal(f.calls.write, 1, "the beginning was never stored");
  assert.equal((await f.restart().read(subject))?.ended_reason, "stopped");
});

test("S-work-lifetimes a late stop cannot end a work that was opened again, and a caller whose authority is gone ends nothing", async () => {
  const f = fixture(), first = await f.store.ensure(subject, control);
  await assert.rejects((async () => f.store.beginEnd(subject, first.epoch, "stopped", { beforeEffect: () => {}, assertCurrent: () => { throw new Error("signed out"); } }))().then(() => undefined, error => { throw error; }), /signed out/);
  (await f.store.hold(subject))();
  await end(f.store);
  const again = (await f.store.resume(subject, control))!;
  await assert.rejects(f.store.beginEnd(subject, first.epoch, "stopped", control), changed);
  f.store.assertCurrent(subject, again.epoch);
});

test("S-work-lifetimes an unreadable record is never taken for an open work", async () => {
  const f = fixture(); await f.store.ensure(subject, control);
  const [key, record] = [...f.records][0]!;
  for (const broken of [{ ...(record.value as object), schema: 99 }, { ...(record.value as object), lifecycle: "ended" }, { ...(record.value as object), subject: { ...subject, actor_id: "somebody" } }, "text"]) {
    f.records.set(key, { version: record.version, value: broken });
    await assert.rejects(f.restart().hold(subject), { code: "agent.work_unreadable" });
    await assert.rejects(f.restart().ensure(subject, control), { code: "agent.work_unreadable" });
  }
});

test("S-work-lifetimes a lost answer is proved only by reading back that very submission, and closing drops every hold", async () => {
  const f = fixture(), { epoch } = await f.store.ensure(subject, control);
  f.faults.afterCommit = () => { f.faults.afterCommit = undefined; throw new Error("answer lost"); };
  assert.equal((await f.store.beginEnd(subject, epoch, "stopped", control)).lifecycle, "ending", "it was stored");
  await f.store.finishEnd(subject, epoch, control);
  const other = fixture(), open = await other.store.ensure(subject, control);
  other.faults.beforeCommit = async () => { throw new Error("disk full"); };
  await assert.rejects(other.store.beginEnd(subject, open.epoch, "stopped", control), /disk full/);
  await assert.rejects(other.store.hold(subject), ended, "refused from the press on, stored or not");
  assert.equal((await other.restart().read(subject))?.lifecycle, "open");
  const closing = fixture(); await closing.store.ensure(subject, control);
  const held = await closing.store.hold(subject);
  await closing.store.close();
  assert.throws(held, ended); await assert.rejects(closing.store.read(subject), ended);
});

test("S-stopped-work-reopen a stopped or archived work opens again for new rounds alone, also after a restart", async () => {
  for (const reason of ["stopped", "archived"]) {
    const f = fixture(), before = await f.store.ensure(subject, control), old = await f.store.capture(subject);
    await end(f.store, reason);
    const store = f.restart();
    assert.equal(await store.mayResume(subject), true, reason);
    const again = (await store.resume(subject, control))!;
    assert.deepEqual([again.lifecycle, again.ended_at, again.ended_reason], ["open", null, null]);
    assert.notEqual(again.epoch, before.epoch);
    assert.throws(() => store.assertCurrent(subject, before.epoch), changed);
    assert.throws(() => old.assertCurrent(), ended);
    // One already open is left as it is.
    const writes = f.calls.write;
    assert.equal((await store.resume(subject, control))!.version, again.version);
    assert.equal(f.calls.write, writes);
  }
});

test("S-work-lifetimes a session put away ends its own work alone, and brought back goes on with what ended by that, under a new lifetime", async () => {
  const f = fixture(), owner = { project_id: "project", plugin_id: "executor", install_id: "install", actor_id: "person" };
  const mine = { ...subject, work: { owner_id: "executor", id: "session-1" } }, stopped = { ...mine, executor: { ...mine.executor, role_id: "reviewer" } };
  const others = [{ ...mine, work: { owner_id: "executor", id: "session-2" } }, { ...mine, actor_id: "somebody" }, { ...mine, executor: { ...mine.executor, install_id: "another", plugin_id: "another" } }];
  for (const one of [mine, stopped, ...others]) await f.store.ensure(one, control);
  const { epoch } = (await f.store.read(stopped))!;
  await f.store.beginEnd(stopped, epoch, "stopped", control); await f.store.finishEnd(stopped, epoch, control);
  const held = await f.store.capture(mine), state = async (one: AgentWorkSubject) => { const { lifecycle, ended_reason } = (await f.restart().read(one))!; return [lifecycle, ended_reason]; };
  await f.store.endSessionWork(owner, "session-1", control);
  assert.deepEqual([await state(mine), await state(stopped)], [["ended", "archived"], ["ended", "stopped"]]);
  for (const one of others) assert.deepEqual(await state(one), ["open", null]);
  await f.store.resumeSessionWork(owner, "session-1", control);
  assert.deepEqual([await state(mine), await state(stopped)], [["open", null], ["ended", "stopped"]], "what the person stopped is theirs to go on with");
  assert.throws(() => held.assertCurrent(), changed);
  (await f.store.capture(mine)).assertCurrent();
});

test("S-stopped-work-reopen a work that is still stopping, or that ended any other way, stays closed", async () => {
  const f = fixture(), { epoch } = await f.store.ensure(subject, control);
  await f.store.beginEnd(subject, epoch, "stopped", control);
  await assert.rejects(f.store.resume(subject, control), ended, "it has not stopped yet");
  await f.store.finishEnd(subject, epoch, control);
  // What ends it for good is said of a stopped work too, and a late stop opens no way back.
  assert.equal((await f.store.beginEnd(subject, epoch, "deleted", control)).ended_reason, "deleted");
  await f.store.finishEnd(subject, epoch, control);
  assert.equal((await f.store.beginEnd(subject, epoch, "stopped", control)).ended_reason, "deleted");
  await assert.rejects(f.restart().resume(subject, control), ended);
  for (const reason of ["deleted", "taken-back", "executor-changed"]) {
    const other = fixture(); await other.store.ensure(subject, control); await end(other.store, reason);
    assert.equal(await other.store.mayResume(subject), false, reason);
    await assert.rejects(other.store.resume(subject, control), ended, reason);
  }
  const late = fixture(); await late.store.ensure(subject, control); await end(late.store);
  await assert.rejects(late.store.resume(subject, { beforeEffect: () => {}, assertCurrent: () => { throw new Error("signed out"); } }), /signed out/);
  assert.equal((await late.restart().read(subject))?.lifecycle, "ended");
});

test("C-09 a withdrawn subtask caller records no stop and never wakes its parent", async t => {
  const { handbackFixture } = await import("./fixtures/assistant-handback.js");
  const { installHostUiText } = await import("@molis-ai/molis-work-app-local-host");
  installHostUiText();
  let withdrawn = false, refusals = 0;
  const f = await handbackFixture(t, "withdrawn-stop", ["开头"], { assertChildCurrent() {
    if (withdrawn) { refusals++; throw new Error("caller withdrawn"); }
  } });
  const before = await f.nodes(), childId = f.children[0]!.work_id;
  assert.equal(before.find(node => node.parent === "work")?.state, "running");
  withdrawn = true;
  assert.equal((await f.service.control(childId, { kind: "stop" })).work.state, "stopped");
  await f.service.subtaskReports.idle();
  assert.ok(refusals > 0);
  assert.deepEqual(await f.nodes(), before);
  assert.equal(f.rounds().length, 1);
  assert.deepEqual(f.later, []);
});
