import { toldNow } from "./fixtures/told-now.js";
import { scheduledMessage } from "../horizontal/assistant/dist/assistant-errors.js";
import { tellReminder } from "../apps/local-host/dist/notifications/person-notices.js";
import { noticeText, savedText } from "./fixtures/assistant-saved-text.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { AssistantSavedText, AssistantWorkState } from "@molis-ai/molis-work-contracts/services/assistant";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ActionError, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { RECURRENCE_MAX_COUNT } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { AssistantFollowUps, AssistantStore, createFollowUpRecords, type AssistantFollowUpPorts } from "@molis-ai/molis-work-app-local-host/testing";
import { dueClock } from "./fixtures/due-clock.js";
import { listenerAttachments } from "./fixtures/web-core-attachments.js";

/**
 * W4-05: the Assistant's reminders and follow-ups are a collaborator of their own, shaped like a package. These run it on
 * its ports alone — no AssistantService, no Agent Host, the platform's due registry on a clock of the test's — which is what lets the
 * Assistant later move into its own package as a plain directory move.
 */

interface Work { work_id: string; title: string; session_id: string | null; archived: boolean; scope: { readonly kind: "project"; readonly project_id: string } }

function harness(start = "2026-10-15T08:00:00.000Z", options: { file?: string; timeZone?: string; failSend?: string } = {}) {
  const db = new DatabaseSync(options.file ?? ":memory:");
  let now = new Date(start);
  const store = new AssistantStore(db, () => now);
  const works = new Map<string, Work>([["w1", { work_id: "w1", title: "周报", session_id: "s1", archived: false, scope: { kind: "project", project_id: PERSONAL_SPACE_PROJECT_ID } }]]);
  const changed: string[] = [], notices: Array<{ text: OwnedTextRef; dedupe: string }> = [];
  // Follow the Host boundary: a due time passes the task and label separately, and only the view binds a display key.
  type ScheduledRequest = Parameters<AssistantFollowUpPorts<Work>["send"]>[1];
  const sent: Array<{ request: ScheduledRequest; words: AssistantSavedText; requestId: string }> = [];
  const settings = new Map<string, string>();
  let workState: AssistantWorkState = "idle";
  const clock = dueClock({ now: () => now });
  const ports: AssistantFollowUpPorts<Work> = {
    actorId: "person", records: createFollowUpRecords(db, workId => changed.push(workId)), now: () => now, timeZone: options.timeZone ?? "Asia/Shanghai",
    work: id => { const work = works.get(id); if (!work) throw new Error("gone"); return work; },
    tell: (work, text, dedupe) => { if (store.notices.raise("stuck", PERSONAL_SPACE_PROJECT_ID, { work_id: work.work_id, text }, dedupe)) notices.push({ text, dedupe }); },
    setting: key => settings.get(key) ?? null, setSetting: (key, value) => { settings.set(key, value); },
    host: async () => ({}) as never, state: async () => workState,
    send: async (_work, request, requestId) => { sent.push({ request, words: scheduledMessage(request), requestId }); if (options.failSend !== undefined) throw new ActionError("actions.unavailable", "Attachment unavailable", { text_key: "workbench.assistant.error.file-unreadable", text_args: { title: options.failSend } }); }, // as AssistantService.send refuses: coded
    due: clock.port,
  };
  const followUps = new AssistantFollowUps(ports);
  followUps.attach();
  return { followUps, clock, waiting: () => clock.entries().map(entry => [entry.entry_key, entry.due_at]), sent, notices, changed, settings, works, db, store,
    at: async (iso: string) => { now = new Date(iso); await clock.fire(); }, set: (iso: string) => { now = new Date(iso); },
    close: async () => { await clock.close(); db.close(); }, working: (running: boolean) => { workState = running ? "running" : "idle"; }, state: (state: AssistantWorkState) => { workState = state; } };
}

test("a delay can reach the last four-digit UTC year without exceeding the registry's format", async t => {
  const h = harness("9999-12-31T23:59:58.000Z", { timeZone: "UTC" });
  t.after(() => h.close());
  const request = { work_id: "w1", text: "核对场地费", label: "稍后" };
  await assert.rejects(h.followUps.save({ ...request, after_seconds: 2 }), { code: "assistant.invalid", text_key: "workbench.assistant.error.schedule-time" });
  assert.deepEqual(h.changed, []);
  assert.deepEqual(h.followUps.list(), []);
  const saved = await h.followUps.save({ ...request, after_seconds: 1 });
  assert.deepEqual(h.waiting(), [[saved.followup_id, "9999-12-31T23:59:59.000Z"]]);
  await h.at("9999-12-31T23:59:59.000Z");
  assert.equal(h.sent.length, 1);
});

test("a delay starts when the follow-up takes effect and keeps the same instant across a clock change and restart", async t => {
  const directory = await mkdtemp(join(tmpdir(), "assistant-delay-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const options = { file: join(directory, "assistant.db"), timeZone: "America/Los_Angeles" };
  const live = harness("2026-03-08T09:58:12.000Z", options);
  const due = "2026-03-08T10:01:59.375Z";
  const request = { text: "核对场地费", label: "两分钟后" };
  try {
    const saved = await live.followUps.save({ work_id: "w1", ...request, after_seconds: 120 }, {
      beforeEffect: () => live.set("2026-03-08T09:59:59.375Z"), assertCurrent() {},
    });
    assert.equal(saved.next_at, due);
    assert.deepEqual(live.waiting(), [[saved.followup_id, due]]);
  } finally { await live.close(); }
  const reopened = harness("2026-03-08T10:00:30.000Z", options);
  try {
    await reopened.at("2026-03-08T10:01:59.374Z");
    assert.equal(reopened.sent.length, 0);
    await reopened.at(due);
    await reopened.at("2026-03-08T10:04:00.000Z");
    assert.deepEqual(reopened.sent.map(item => item.request), [request]);
    assert.deepEqual(reopened.waiting(), []);
    assert.equal(reopened.followUps.list("w1")[0]?.last?.outcome, "started");
  } finally { await reopened.close(); }
});

test("FSS-38 FSS-39 nonempty follow-ups and notices retain stable keys, zoned instants and whole failure arguments after a restart", async t => {
  const directory = await mkdtemp(join(tmpdir(), "molis-assistant-saved-text-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "assistant.db"), timeZone = "America/Los_Angeles";
  const original = "Original upstream failure <file>\n" + "原始错误内容，保留末尾。\n".repeat(230) + "EOF & 尾句";
  const failureAt = "2026-03-08T09:59:00.000Z", missedAt = "2026-03-08T10:00:37.000Z";
  const live = harness("2026-03-08T09:00:00.000Z", { file, timeZone, failSend: original });
  let missedId = "";
  try {
    const failed = await live.followUps.save({ work_id: "w1", text: "查原始记录", at: failureAt, label: "失败的跟进" });
    const missed = await live.followUps.save({ work_id: "w1", text: "未改写的安排", at: missedAt, label: "DST 原文" });
    missedId = missed.followup_id;
    await live.at("2026-03-08T09:59:30.000Z");
    assert.equal(live.followUps.list("w1").find(item => item.followup_id === failed.followup_id)?.last?.outcome, "failed");
    await live.at("2026-03-08T10:15:00.000Z");
    assert.equal(live.sent.length, 1, "a missed follow-up never sends a late round");
  } finally { await live.close(); }
  const restarted = harness("2026-03-08T10:15:00.000Z", { file, timeZone });
  try {
    assert.equal(restarted.db.prepare("PRAGMA user_version").get()?.user_version, 1);
    const [failed, missed] = restarted.followUps.list("w1");
    const detail = failed!.last!.detail;
    assert.deepEqual(detail, { owner: "workbench", key: "workbench.assistant.error.file-unreadable",
      args: [{ name: "title", kind: "text", text: original }] });
    const en = savedText(detail, "en")!, zh = savedText(detail, "zh")!;
    assert.ok(en.includes(original) && zh.includes(original), "both readers get the whole argument after restart");
    assert.notEqual(en, zh);
    assert.equal(missed!.text, "未改写的安排");
    assert.deepEqual(missed!.last!.detail, { owner: "workbench", key: "workbench.assistant-followup.missed" });
    assert.match(savedText(missed!.last!.detail, "en")!, /Molis Work wasn’t running/u);
    const told = toldNow(restarted.store.notices), keyed = (key: string) => told.find(one => "key" in one.text && one.text.key === key);
    assert.ok(keyed("workbench.assistant-notice.followup-failed") && told.length === 2, "one that could not start is told too");
    const notice = keyed("workbench.assistant-notice.followup-missed");
    assert.ok(notice && "key" in notice.text);
    assert.deepEqual(notice.text.args, [{ name: "label", kind: "text", text: "DST 原文" },
      { name: "at", kind: "date", at: missedAt, style: "datetime-with-seconds", time_zone: timeZone }]);
    assert.match(noticeText(notice, "en"), /DST 原文.*3:00:37\sAM/u, "the due time after the DST jump is drawn to the second in its stored zone");
    assert.match(noticeText(notice, "zh"), /03:00:37 的「DST 原文」已错过/u);
    const { notification_id: _id, channel_id: _kind, arrived_at: _arrived, ...body } = notice;
    assert.equal(restarted.store.notices.raise("stuck", PERSONAL_SPACE_PROJECT_ID, body, `followup:${missedId}:${missedAt}:missed`), false);
    assert.deepEqual(toldNow(restarted.store.notices), told, "a restart and replay of the same request cannot duplicate or rewrite the row");
  } finally { await restarted.close(); }
});

const EVERY_DAY = { unit: "day", every: 1 } as const, EVERY_THURSDAY = { unit: "week" as const, every: 1, weekdays: [4] };

test("W4-05-01 a daily follow-up waits in the platform's registry, runs once at its time and goes on to the next day, on the collaborator's ports alone", async t => {
  const h = harness();
  t.after(() => h.close());
  const saved = await h.followUps.save({ work_id: "w1", text: "整理今天的进展", at: "2026-10-15T10:00:00.000Z", repeat: EVERY_DAY, label: "每天十八点整理" });
  assert.deepEqual(h.waiting(), [[saved.followup_id, "2026-10-15T10:00:00.000Z"]], "the registry holds it, not a timer of the Assistant's");
  assert.deepEqual(h.changed, ["w1"], "the work's page hears that its stored facts changed");
  await h.at("2026-10-15T10:00:30.000Z");
  assert.equal(h.sent.length, 1, "one round, keyed by its due time");
  assert.equal(h.sent[0]!.requestId, `fu-${saved.followup_id}-${Date.parse("2026-10-15T10:00:00.000Z")}`);
  assert.deepEqual(h.sent[0]!.request, { label: "每天十八点整理", text: "整理今天的进展" });
  assert.deepEqual(h.sent[0]!.words, { owner: "workbench", key: "workbench.assistant-followup.scheduled-message",
    args: [{ name: "label", kind: "text", text: "每天十八点整理" }, { name: "text", kind: "text", text: "整理今天的进展" }] },
  "the timed round carries a bound key and the person's own words, not a Chinese shell built at the call site");
  const [after] = h.followUps.list("w1");
  assert.deepEqual([after?.next_at, after?.last?.outcome, h.waiting()], ["2026-10-16T10:00:00.000Z", "started", [[saved.followup_id, "2026-10-16T10:00:00.000Z"]]]);
  await h.at("2026-10-15T10:01:30.000Z");
  assert.equal(h.sent.length, 1, "a later round of the timer has nothing due");
});

test("125-4c a follow-up repeats by the platform's rule: the last day of the month stays the last day, and a rule with no time ahead is refused", async t => {
  const h = harness("2027-01-30T00:00:00.000Z", { timeZone: "America/Los_Angeles" });
  t.after(() => h.close());
  await h.followUps.save({ work_id: "w1", text: "对账", at: "2027-02-01T02:00:00.000Z", repeat: { unit: "month", every: 1, day: { on: "last" } }, label: "月底对账" });
  const times: string[] = [];
  for (let i = 0; i < 3; i++) { const next = h.followUps.list("w1")[0]!.next_at!; times.push(next); await h.at(next); }
  assert.deepEqual(times, ["2027-02-01T02:00:00.000Z", "2027-03-01T02:00:00.000Z", "2027-04-01T01:00:00.000Z"], "18:00 there each time, an hour earlier by UTC once the clocks went forward");
  await assert.rejects(h.followUps.save({ work_id: "w1", text: "x", at: "2027-05-01T02:00:00.000Z", repeat: { ...EVERY_DAY, until: "2027-04-01" }, label: "过了" }), { code: "assistant.invalid", text_key: "workbench.assistant.error.schedule-repeat" });
});

test("W6 the timed round's words are read in the language in use and carry the person's label and request unchanged", async () => {
  const h = harness();
  await h.followUps.save({ work_id: "w1", text: "整理今天的进展", at: "2026-10-15T10:00:00.000Z", label: "每天十八点整理" });
  await h.at("2026-10-15T10:00:30.000Z");
  await h.close();
  const words = h.sent[0]!.words;
  const zh = savedText(words as AssistantSavedText, "zh")!, en = savedText(words as AssistantSavedText, "en")!;
  assert.match(zh, /按你的定时安排/u); assert.match(zh, /「每天十八点整理」/u);
  assert.match(en, /Scheduled by you/u); assert.match(en, /“每天十八点整理”/u);
  assert.match(zh, /整理今天的进展/u); assert.match(en, /整理今天的进展/u);
  assert.doesNotMatch(en, /[（）「」：；，、]/u, "English words use English punctuation, not the Chinese marks of the zh sentence");
  assert.notEqual(zh, en, "the sentence is taken from the language in use, not frozen in one language");
});

test("a follow-up just set is taken back only before it ran, and a removed one comes back at its time, or not at all once that has passed", async () => {
  const h = harness();
  const set = await h.followUps.save({ work_id: "w1", text: "a", at: "2026-10-15T09:00:00.000Z", label: "一次" });
  await assert.rejects(h.followUps.remove(set.followup_id, "2026-10-15T08:30:00.000Z"), { code: "assistant.conflict" });
  assert.equal(await h.followUps.remove(set.followup_id, set.next_at), true);
  assert.deepEqual([h.followUps.list("w1"), h.waiting()], [[], []]);
  h.followUps.restore(set.followup_id);
  assert.deepEqual(h.followUps.list("w1"), [set]);
  assert.deepEqual(h.waiting().map(([key]) => key), [set.followup_id]);
  assert.throws(() => h.followUps.restore(set.followup_id), { code: "assistant.not_found" }, "it is not removed any more");
  await h.followUps.remove(set.followup_id);
  h.set("2026-10-15T09:30:00.000Z");
  assert.throws(() => h.followUps.restore(set.followup_id), { code: "assistant.conflict" });
  assert.deepEqual(h.followUps.list("w1"), []);
  await h.close();
});

test("W4-05-01 a follow-up removed before its time does not run, and archiving stops the rest with a reason", async () => {
  const h = harness();
  const first = await h.followUps.save({ work_id: "w1", text: "a", at: "2026-10-15T09:00:00.000Z", label: "一次" });
  const second = await h.followUps.save({ work_id: "w1", text: "b", at: "2026-10-15T09:30:00.000Z", repeat: EVERY_THURSDAY, label: "每周" });
  assert.equal(await h.followUps.remove(first.followup_id), true);
  assert.deepEqual(h.waiting().map(([key]) => key), [second.followup_id], "its entry goes with it");
  await h.followUps.stopForArchive("w1");
  const [stopped] = h.followUps.list("w1");
  assert.equal(stopped?.followup_id, second.followup_id);
  assert.equal(stopped?.enabled, false);
  assert.equal(savedText(stopped?.last?.detail), "这项工作已归档，定时跟进已停用。");
  assert.deepEqual(h.waiting(), []);
  assert.equal(h.followUps.pending(), false);
  await h.close();
});

test("W4-05-02 due reminders are told once each occurrence; the same item at a new time, or in another partition, is told again", () => {
  const h = harness("2026-10-15T08:00:00.000Z");
  const reminder = (over: object) => ({ partition_id: "personal", plugin_id: "e09bb1cc-e709-492a-a1f8-b27ed89514c8", install_id: "todo", entry_key: "task:r1", due_at: "2026-10-15T07:58:00.000Z",
    late: false, source: "overview" as const, title: "交周报", open: null, ...over });
  assert.equal(tellReminder(h.store.notices, reminder({})), true);
  assert.equal(tellReminder(h.store.notices, reminder({})), false, "a retried wake does not tell it twice");
  assert.equal(tellReminder(h.store.notices, reminder({ due_at: "2026-10-16T07:58:00.000Z" })), true);
  assert.equal(tellReminder(h.store.notices, reminder({ partition_id: "project-a" })), true);
  assert.deepEqual(h.db.prepare("SELECT partition_id, key FROM notifications ORDER BY partition_id, key").all().map(row => [row.partition_id, row.key]),
    [["personal", 'reminder:overview:"task:r1"@2026-10-15T07:58:00.000Z'], ["personal", 'reminder:overview:"task:r1"@2026-10-16T07:58:00.000Z'], ["project-a", 'reminder:overview:"task:r1"@2026-10-15T07:58:00.000Z']]);
});

test("RES-04 User 12-06 §5.3: a follow-up whose time went by is not made up; a daily one goes on to its next time", async () => {
  const h = harness("2026-11-11T08:00:00.000Z");
  const daily = await h.followUps.save({ work_id: "w1", text: "汇总今天的工作", at: "2026-11-11T10:00:00.000Z", label: "每日汇总", repeat: EVERY_DAY });
  const once = await h.followUps.save({ work_id: "w1", text: "看一眼合同", at: "2026-11-11T11:00:00.000Z", label: "看合同" });
  // Molis Work was off past both times: each is recorded as missed on `last`, and nothing is sent.
  await h.at("2026-11-11T12:00:00.000Z");
  assert.equal(h.sent.length, 0);
  const find = (id: string) => h.followUps.list("w1").find(item => item.followup_id === id)!;
  assert.deepEqual([find(daily.followup_id).last?.outcome, find(daily.followup_id).next_at], ["missed", "2026-11-12T10:00:00.000Z"], "the daily one goes on to tomorrow");
  assert.deepEqual([find(once.followup_id).last?.outcome, find(once.followup_id).enabled], ["missed", false], "a single one is over");
});

test("a follow-up comes at its time while the conversation only waits for something", async () => {
  const h = harness("2026-11-21T08:00:00.000Z");
  await h.followUps.save({ work_id: "w1", text: "看一眼", at: "2026-11-21T09:00:00.000Z", label: "一会儿看一眼" });
  h.state("waiting");
  await h.at("2026-11-21T09:00:20.000Z");
  assert.deepEqual([h.sent.map(({ request }) => request.text), h.notices.length], [["看一眼"], 0]);
  await h.close();
});

test("a follow-up waits while the conversation is busy, unchecked or unreadable: it begins once that is over, and is told with its reason when it has to be passed over", async () => {
  for (const [state, key] of [["running", "workbench.assistant-followup.busy"], ["needs-check", "workbench.assistant-followup.needs-check"], ["unreadable", "workbench.assistant-followup.unreadable"]] as const) {
    const h = harness("2026-11-21T08:00:00.000Z");
    const due = "2026-11-21T09:00:00.000Z";
    await h.followUps.save({ work_id: "w1", text: "看一眼", at: due, label: "一会儿看一眼" });
    h.state(state);
    await h.at("2026-11-21T09:00:20.000Z");
    assert.deepEqual([h.sent.length, h.notices.length, h.followUps.list("w1")[0]!.enabled, h.waiting().length], [0, 0, true, 1], `${state}: no new round over what is there, and its time is kept`);
    await h.at("2026-11-21T09:15:00.000Z");
    const { last, enabled } = h.followUps.list("w1")[0]!;
    assert.deepEqual([last!.outcome, last!.detail, enabled, h.sent.length], ["skipped", { owner: "workbench", key }, false, 0]);
    assert.deepEqual(h.notices.map(({ text }) => "key" in text && text.key), ["workbench.assistant-notice.followup-held-up"]);

    const later = "2026-11-21T10:00:00.000Z";
    await h.followUps.save({ work_id: "w1", text: "再看一眼", at: later, label: "晚点" });
    await h.at("2026-11-21T10:00:20.000Z");
    h.state("completed");
    await h.at("2026-11-21T10:02:00.000Z");
    assert.deepEqual([h.sent.map(({ request }) => request.text), h.notices.length], [["再看一眼"], 1], "it began as soon as it could, and nothing is told");
    await h.close();
  }
});

for (const change of ["cancelled", "withdrawn", "withdrawn and granted again", "left without its work"] as const) {
  test(`C-09 a timed round ${change} while it is being saved leaves no record and no time to wait for`, async t => {
    const h = harness(), permissions = testPermissionService(), cancel = new AbortController();
    t.after(() => h.close());
    const key = { scopeKey: "home" as const, subjectKey: "assistant", capability: capability.action("assistant.followups.add") };
    const turn = (enabled: boolean) => permissions.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: null },
      { scope: { kind: "home" }, subjectKey: key.subjectKey, capability: key.capability, enabled });
    let waiting = true;
    // One request: it lives on the person's permission as it was when the request came in. The change lands in its last wait.
    const save = (signal = new AbortController().signal) => {
      const withdrawn = permissions.revocationSignal(key);
      const assertCurrent = () => { signal.throwIfAborted(); if (withdrawn.aborted) throw new ActionError("actions.forbidden", "withdrawn", { text_key: "" }); };
      return h.followUps.save({ work_id: "w1", text: "检查进展", at: "2026-10-15T09:00:00.000Z", label: "一小时后检查" }, { assertCurrent, beforeEffect: async () => {
        assertCurrent();
        if (!waiting) return;
        waiting = false;
        if (change === "cancelled") cancel.abort();
        else if (change === "left without its work") h.works.get("w1")!.archived = true;
        else { await turn(false); if (change === "withdrawn and granted again") await turn(true); }
      } });
    };
    const written = () => Number(h.db.prepare("SELECT total_changes() AS n").get()!.n), before = written();
    await assert.rejects(save(cancel.signal), change === "cancelled" ? { name: "AbortError" }
      : { code: change === "left without its work" ? "assistant.state" : "actions.forbidden" });
    assert.deepEqual([waiting, written(), h.followUps.list("w1"), h.changed, h.waiting()], [false, before, [], [], []]);
    h.followUps.attach();
    await h.at("2026-10-15T09:00:10.000Z");
    assert.deepEqual([h.waiting(), h.sent, h.notices, written()], [[], [], [], before], "nor after a restart");
    h.works.get("w1")!.archived = false; h.set("2026-10-15T08:30:00.000Z");
    await save();
    assert.deepEqual([h.followUps.list("w1").length, h.waiting().length], [1, 1], "the next request is served");
  });
}

test("125-4c a start gives each standing follow-up its time again: one lost from the registry comes back, one long gone is told as missed", async t => {
  const h = harness("2026-10-15T08:00:00.000Z");
  t.after(() => h.close());
  const daily = await h.followUps.save({ work_id: "w1", text: "a", at: "2026-10-15T10:00:00.000Z", repeat: EVERY_DAY, label: "每天" });
  const once = await h.followUps.save({ work_id: "w1", text: "b", at: "2026-10-15T09:00:00.000Z", label: "一次" });
  for (const id of [daily.followup_id, once.followup_id]) h.clock.port.cancel(PERSONAL_SPACE_PROJECT_ID, id);
  h.set("2026-10-15T09:30:00.000Z");
  h.followUps.attach();
  assert.deepEqual(h.waiting(), [[daily.followup_id, "2026-10-15T10:00:00.000Z"]]);
  assert.deepEqual([h.followUps.list("w1").find(item => item.followup_id === once.followup_id)?.last?.outcome, h.notices.length, h.sent.length], ["missed", 1, 0]);
});

test("125-4c a work that cannot be held, or whose store cannot be read, leaves its time to be tried again", async t => {
  const h = harness();
  t.after(() => h.close());
  const saved = await h.followUps.save({ work_id: "w1", text: "a", at: "2026-10-15T09:00:00.000Z", label: "一次" });
  const work = h.works.get("w1")!;
  Object.defineProperty(work, "archived", { configurable: true, get() { throw new Error("store unreadable"); } });
  await h.at("2026-10-15T09:00:00.000Z");
  assert.deepEqual([h.sent.length, h.clock.failures.length, h.waiting()], [0, 1, [[saved.followup_id, "2026-10-15T09:00:00.000Z"]]]);
  Object.defineProperty(work, "archived", { value: false, writable: true });
  await h.at("2026-10-15T09:02:00.000Z");
  assert.deepEqual([h.sent.length, h.waiting()], [1, []]);
});

test("an Agent runtime that becomes ready long after startup attaches the timed work, then stops retrying", async t => {
  const { attachWebAssistant } = await import("../apps/local-host/dist/web-composition.js");
  const { createServer } = await import("node:http");
  const directory = await mkdtemp(join(tmpdir(), "molis-late-scheduler-"));
  const server = createServer(), started = Promise.withResolvers<void>();
  t.after(() => { server.emit("close"); return rm(directory, { recursive: true, force: true }); });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let available = false, attempts = 0, attached = false;
  const periodic: string[] = [], notices = { hasTimedWork: () => true, attachSchedule: async () => { attempts++; attached = available; return attached; }, scanNewMaterial: async () => 0 };
  attachWebAssistant(listenerAttachments(server).closed, directory, () => ({ notices }) as never, { ready: Promise.resolve(), started: started.promise }, () => "ja", { every: (task: { id: string; intervalMs: number }) => { periodic.push(`${task.id} ${task.intervalMs}`); return () => undefined; } } as never);
  assert.deepEqual(periodic, ["assistant.waited-things 60000", "assistant.waited-messages 120000"]);
  const turn = () => new Promise<void>(resolve => setImmediate(resolve));
  await turn();
  for (let i = 0; i < 51; i++) { t.mock.timers.tick(60_000); await turn(); }
  assert.equal(attached, false);
  available = true;
  t.mock.timers.tick(60_000); await turn();
  assert.equal(attached, true);
  const whenAttached = attempts;
  t.mock.timers.tick(60_000); await turn();
  assert.equal(attempts, whenAttached);
  started.resolve();
  await turn();
});

test("assistant follow-ups reject invalid time_zone with coded ActionError instead of raw RangeError", async t => {
  const h = harness("2026-10-15T08:00:00.000Z");
  t.after(() => h.close());
  const badZone = (error: unknown) =>
    error instanceof ActionError && error.code === "assistant.invalid" && error.text_key === "workbench.assistant.error.report-zone";
  const badRepeat = (error: unknown) =>
    error instanceof ActionError && error.code === "assistant.invalid" && error.text_key === "workbench.assistant.error.schedule-repeat";

  await assert.rejects(
    h.followUps.save({ work_id: "w1", text: "检查进度", at: "2026-10-15T10:00:00.000Z", repeat: EVERY_DAY, label: "坏时区重复", time_zone: "Mars/Olympus" }),
    badZone,
  );
  await assert.rejects(
    h.followUps.save({ work_id: "w1", text: "检查进度", at: "2026-10-15T10:00:00.000Z", label: "坏时区单次", time_zone: "Not/A_Zone" }),
    badZone,
  );
  await assert.rejects(
    h.followUps.save({ work_id: "w1", text: "检查进度", at: "2026-10-15T10:00:00.000Z", repeat: { unit: "day", every: 1, count: RECURRENCE_MAX_COUNT + 1 }, label: "超限重复" }),
    badRepeat,
  );
  assert.deepEqual([h.followUps.list("w1"), h.waiting()], [[], []]);

  const badDefault = harness("2026-10-15T08:00:00.000Z", { timeZone: "Bad/Zone" });
  t.after(() => badDefault.close());
  await assert.rejects(
    badDefault.followUps.save({ work_id: "w1", text: "检查进度", at: "2026-10-15T10:00:00.000Z", repeat: EVERY_DAY, label: "坏默认时区" }),
    badZone,
  );
  assert.deepEqual([badDefault.followUps.list("w1"), badDefault.waiting()], [[], []]);
});
