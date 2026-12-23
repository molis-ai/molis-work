import { personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { PlatformDueOwner } from "../apps/local-host/dist/partition-platform-services.js";
import { AssistantService, AssistantStore } from "@molis-ai/molis-work-app-local-host";
import { captureHostLog, type HostLogEntry } from "@molis-ai/molis-work-host-base";

/**
 * BL-810: where the Assistant reads a work it may have lost meanwhile, only `assistant.not_found` means the work is gone. A store that
 * cannot be read is no longer taken for a deletion: the read fails with the store's own error, or, in a listener, the failure is written.
 */

const project = { project_id: "project", storage_key: "memory:project" };
const unreadable = () => Object.assign(new Error("database disk image is malformed"), { code: "storage.unreadable" });
const noRounds = async (): Promise<never> => { throw new Error("no rounds here"); };

function assistant(t: { after: (fn: () => void) => void }) {
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  let attached: PlatformDueOwner | undefined;
  const service = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => { throw new Error("no runtime here"); }, authority: noRounds,
    due: { register: (_partition, entry) => entry.due_at, repeat: () => null, cancel: () => undefined, attach: owner => { attached = owner; return () => undefined; } } }, "web-user");
  t.after(() => service.continuations.close());
  const work = () => store.create({ actor_id: "web-user", title: "整理", scope: "project", origin: null, project_ref: project });
  const read = store.get.bind(store), seen: string[] = [];
  // From the next read on, the store cannot be read (after `after` reads that still work), or only `only`'s row; `seen` lists the works asked for.
  const breakReads = (after = 0, only?: string) => { let reads = 0; store.get = (actorId, workId) => { seen.push(workId);
    if ((only && workId !== only) || ++reads <= after) return read(actorId, workId); throw unreadable(); }; };
  return { store, service, work, breakReads, seen, owner: () => { assert.ok(attached, "the Assistant takes its times"); return attached; } };
}

async function logged<T>(run: () => T | Promise<T>): Promise<HostLogEntry[]> {
  const entries: HostLogEntry[] = [];
  const restore = captureHostLog(entries);
  try { await run(); return entries; } finally { restore(); }
}

test("RAC-1140 BL-810 a work record: a work that is gone is null; a store that cannot be read throws its own error", t => {
  const { service, work, breakReads } = assistant(t);
  const kept = work();
  assert.equal(service.reads.workRecord(kept.work_id)?.work_id, kept.work_id);
  assert.equal(service.reads.workRecord("work-deleted"), null, "gone is null");
  breakReads();
  assert.throws(() => service.reads.workRecord(kept.work_id), { code: "storage.unreadable" }, "unreadable is not taken for gone");
});

test("RAC-1141 BL-810 the works related to an object: a related work that is gone is left out; a store that cannot be read fails the read", async t => {
  const { store, service, work, breakReads } = assistant(t);
  const subject = { kind: "goal", id: "g1" };
  store.relations.link({ work_id: "work-deleted", project_id: "project" }, "material", { ...subject, revision: "1" }, "测试");
  assert.deepEqual(await service.reads.related("project", subject), [], "a relation to a deleted work names nothing");
  store.relations.link({ work_id: work().work_id, project_id: "project" }, "material", { ...subject, revision: "1" }, "测试");
  breakReads();
  await assert.rejects(service.reads.related("project", subject), { code: "storage.unreadable" });
});

test("RAC-1142 BL-810 settling handled notices: a notice of a work that is gone stays as it is; a work that cannot be read is written once and passed over", async t => {
  const gone = assistant(t);
  gone.store.notices.raise("done", "project", { kind: "result", work_id: "work-deleted", work_title: "已删", text: { original: "完成了" } }, "deleted:1");
  assert.deepEqual(await logged(async () => assert.equal(await gone.service.notices.settleHandledNotices(), 0)), [], "gone is no failure");
  const { store, service, work, breakReads, seen } = assistant(t);
  const kept = work(), other = work();
  store.notices.raise("done", "project", { kind: "result", work_id: other.work_id, work_title: other.title, text: { original: "完成了" } }, "other:1");
  await new Promise(resolve => setTimeout(resolve, 5));
  // The newer notice is looked at first: the work that cannot be read comes before the one that can.
  store.notices.raise("done", "project", { kind: "result", work_id: kept.work_id, work_title: kept.title, text: { original: "完成了" } }, "kept:1");
  breakReads(0, kept.work_id);
  // Before BL-810 it passed for a deletion; now the pass carries on past it, so the other works are still looked at.
  const entries = await logged(async () => { assert.equal(await service.notices.settleHandledNotices(), 0); assert.equal(await service.notices.settleHandledNotices(), 0); });
  assert.deepEqual(entries.map(entry => [entry.area, entry.event, entry.fields?.work_id, entry.error?.code]), [["assistant", "notice_work_unreadable", kept.work_id, "storage.unreadable"]], "once, not on every pass");
  assert.deepEqual(seen, [kept.work_id, other.work_id, kept.work_id, other.work_id], "each pass goes on to the work that can be read");
  assert.equal(store.notices.open().length, 2, "neither result changed, so both notices stay open");
});

/** A follow-up due in an hour on a new work, and its time in a registry of the test's; `due()` hands the Assistant that time. */
function timedRound(t: { after: (fn: () => void) => void }) {
  const one = assistant(t), kept = one.work(), due_at = new Date(Date.now() + 3_600_000).toISOString();
  one.store.followUps.save("web-user", { followup_id: "fu-1", work_id: kept.work_id, label: "汇总", text: "汇总", repeat: null, next_at: due_at, time_zone: "Asia/Shanghai", enabled: true, created_at: new Date().toISOString() });
  const due = () => one.owner().due({ install_id: "system.assistant", plugin_id: "system.assistant", partition_id: kept.scope.project_id, entry_key: "fu-1", due_at, source: "plugin" });
  return { ...one, kept, due, before: one.service.followUps.list(kept.work_id) };
}
const unreadableLines = (entries: HostLogEntry[]) => entries.map(entry => [entry.area, entry.event, entry.fields?.followup_id, entry.error?.code]);

test("RAC-1144 BL-810 a timed round: a work that cannot be read is written once, when the Host starts or at its due time, and its time fails without writing the follow-up", async t => {
  // Unreadable from the start: written once however often the Host attaches, and its time adds no second line (the same follow-up).
  const early = timedRound(t);
  early.breakReads();
  const started = await logged(async () => { early.service.followUps.attach(); early.service.followUps.attach(); });
  assert.deepEqual(unreadableLines(started), [["assistant", "followup_work_unreadable", "fu-1", "storage.unreadable"]], "written once, not taken for a deletion");
  assert.deepEqual(await logged(() => assert.rejects(early.due(), { code: "storage.unreadable" })), []);
  assert.deepEqual(early.service.followUps.list(early.kept.work_id), early.before, "the follow-up is not stopped nor told the work no longer exists");
  // Read when the Host started, unreadable when its time comes: written then, and thrown for the registry to keep this time.
  const late = timedRound(t);
  assert.deepEqual(await logged(async () => { late.service.followUps.attach(); }), []);
  late.breakReads();
  const ran = await logged(() => assert.rejects(late.due(), { code: "storage.unreadable" }));
  assert.deepEqual(unreadableLines(ran), [["assistant", "followup_work_unreadable", "fu-1", "storage.unreadable"]]);
  assert.deepEqual(late.service.followUps.list(late.kept.work_id), late.before);
});

test("RAC-1143 BL-810 a change heard by a listener that reads the work: a store that cannot be read is written as the listener's failure, and the write still went through", async t => {
  const { store, work, breakReads } = assistant(t);
  const kept = work();
  // A listener that reads the work it hears of (the continuations held one until they were asked by the runtime instead, batch 32).
  t.after(store.onChange(id => { store.get("web-user", id); }));
  const entries: HostLogEntry[] = [];
  const restore = captureHostLog(entries);
  try {
    breakReads(1); // The write reads the work once; the listener then reads it again.
    assert.equal(store.update("web-user", kept.work_id, null, { title: "整理周报" }).title, "整理周报");
  } finally { restore(); }
  assert.deepEqual(entries.filter(entry => entry.event === "listener_failed").map(entry => [entry.area, entry.fields?.of, entry.error?.code]),
    [["assistant", "work_changes", "storage.unreadable"]]);
});
