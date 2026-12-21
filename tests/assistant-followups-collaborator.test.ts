import { scheduledMessage } from "../apps/local-host/dist/assistant/assistant-saved-text.js";
import { PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { noticeText, savedText } from "./fixtures/assistant-saved-text.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { AgentScheduleCapability, AgentScheduledTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantRule, AssistantSavedText, AssistantWorkState } from "@molis-ai/molis-work-contracts/services/assistant";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ActionError, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { AssistantFollowUpRecords, AssistantFollowUps, AssistantStore, FOLLOW_UP_KIND, type AssistantFollowUpPorts } from "@molis-ai/molis-work-app-local-host";
import { listenerAttachments } from "./fixtures/web-core-attachments.js";

/**
 * W4-05: the Assistant's reminders and follow-ups are a collaborator of their own, shaped like a package. These run it on
 * its ports alone — no AssistantService, no Agent Host, a queue and a clock of the test's — which is what lets the
 * Assistant later move into its own package as a plain directory move.
 */

interface Work { work_id: string; title: string; session_id: string | null; archived: boolean; scope: { readonly kind: "project"; readonly project_id: string } }

function harness(start = "2026-10-15T08:00:00.000Z", options: { file?: string; timeZone?: string; failSend?: string } = {}) {
  const db = new DatabaseSync(options.file ?? ":memory:");
  let now = new Date(start);
  const store = new AssistantStore(db, () => now);
  const works = new Map<string, Work>([["w1", { work_id: "w1", title: "周报", session_id: "s1", archived: false, scope: { kind: "project", project_id: PERSONAL_SPACE_PROJECT_ID } }]]);
  const changed: string[] = [], notices: Array<{ text: AssistantSavedText; dedupe: string }> = [];
  // Follow the Host boundary: the queue passes the task and label separately, and only the view binds a display key.
  type ScheduledRequest = Parameters<AssistantFollowUpPorts<Work>["send"]>[1];
  const sent: Array<{ request: ScheduledRequest; words: AssistantSavedText; requestId: string }> = [];
  const settings = new Map<string, string>();
  let rules: AssistantRule[] = [], workState: AssistantWorkState = "idle";
  const tasks = new Map<string, AgentScheduledTask>();
  let runner: ((task: AgentScheduledTask) => Promise<void>) | null = null;
  const schedule: AgentScheduleCapability = {
    claim: () => ({ survives_window_close: false, why: "test" }),
    enqueue: async input => { const task = { task_id: input.key, attempts: 0, runs: 0, state: "queued" as const, max_attempts: undefined, ...input }; tasks.set(input.key, task); return task; },
    cancel: async key => { const task = tasks.get(key) ?? null; tasks.delete(key); return task; },
    find: key => tasks.get(key) ?? null,
    list: () => [...tasks.values()],
    handle: (kind, run) => { assert.equal(kind, FOLLOW_UP_KIND); runner = run; return () => { runner = null; }; },
  };
  const ports: AssistantFollowUpPorts<Work> = {
    actorId: "person", records: new AssistantFollowUpRecords(db, workId => changed.push(workId)), now: () => now, timeZone: options.timeZone ?? "Asia/Shanghai",
    work: id => { const work = works.get(id); if (!work) throw new Error("gone"); return work; },
    notify: (notice, dedupe) => { if (!store.raiseNotice("person", notice, dedupe)) return false; notices.push({ text: notice.text, dedupe }); return true; },
    setting: key => settings.get(key) ?? null, setSetting: (key, value) => { settings.set(key, value); },
    rules: () => rules, setRules: next => { rules = [...next]; }, pages: async () => ["home"],
    host: async () => ({}) as never, state: async () => workState, executorGone: async () => false,
    send: async (_work, request, requestId) => { sent.push({ request, words: scheduledMessage(request), requestId }); if (options.failSend !== undefined) throw new ActionError("actions.unavailable", "Attachment unavailable", { text_key: "workbench.assistant.error.file-unreadable", text_args: { title: options.failSend } }); }, // as AssistantService.send refuses: coded
    schedule: async () => schedule,
  };
  return { followUps: new AssistantFollowUps(ports), schedule, tasks, sent, notices, changed, settings, works, db, store,
    run: async (key: string) => { assert.ok(runner, "a runner is attached"); await runner!(tasks.get(key)!); },
    at: (iso: string) => { now = new Date(iso); }, working: (running: boolean) => { workState = running ? "running" : "idle"; }, state: (state: AssistantWorkState) => { workState = state; } };
}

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
    live.at("2026-03-08T09:59:30.000Z");
    await live.run(`fu-${failed.followup_id}-${Date.parse(failureAt)}`);
    live.at("2026-03-08T10:15:00.000Z");
    await live.run(`fu-${missedId}-${Date.parse(missedAt)}`);
    assert.equal(live.sent.length, 1, "a missed follow-up never sends a late round");
  } finally { live.db.close(); }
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
    assert.match(savedText(missed!.last!.detail, "en")!, /Molis Work was not running/u);
    const [notice] = restarted.store.openNotices("person");
    assert.ok(notice && "key" in notice.text);
    assert.deepEqual(notice.text.args, [{ name: "label", kind: "text", text: "DST 原文" },
      { name: "at", kind: "date", at: missedAt, style: "datetime", time_zone: timeZone }]);
    assert.match(noticeText(notice, "en"), /DST 原文.*3:00:37\sAM/u, "the due time after the DST jump is drawn to the second in its stored zone");
    assert.match(noticeText(notice, "zh"), /错过了「DST 原文」.*03:00:37/u);
    const { notice_id: _id, created_at: _created, state: _state, ...body } = notice;
    assert.equal(restarted.store.raiseNotice("person", body, `followup:${missedId}:${missedAt}:missed`), null);
    assert.deepEqual(restarted.store.openNotices("person"), [notice], "a restart and replay of the same request cannot duplicate or rewrite the row");
  } finally { restarted.db.close(); }
});

test("W4-05-01 a daily follow-up is queued, runs once at its time and queues the next day, on the collaborator's ports alone", async () => {
  const h = harness();
  const saved = await h.followUps.save({ work_id: "w1", text: "整理今天的进展", at: "2026-10-15T10:00:00.000Z", repeat: "daily", label: "每天十八点整理" });
  const key = `fu-${saved.followup_id}-${Date.parse("2026-10-15T10:00:00.000Z")}`;
  assert.deepEqual([...h.tasks.keys()], [key], "the durable queue holds it, not a timer of the Host's");
  assert.deepEqual(h.changed, ["w1"], "the work's page hears that its stored facts changed");
  h.at("2026-10-15T10:00:30.000Z");
  await h.run(key);
  assert.equal(h.sent.length, 1, "one round, keyed by its due time");
  assert.equal(h.sent[0]!.requestId, key);
  assert.deepEqual(h.sent[0]!.request, { label: "每天十八点整理", text: "整理今天的进展" });
  assert.deepEqual(h.sent[0]!.words, { owner: "workbench", key: "workbench.assistant-followup.scheduled-message",
    args: [{ name: "label", kind: "text", text: "每天十八点整理" }, { name: "text", kind: "text", text: "整理今天的进展" }] },
  "the timed round carries a bound key and the person's own words, not a Chinese shell built at the call site");
  const [after] = h.followUps.list("w1");
  assert.equal(after?.next_at, "2026-10-16T10:00:00.000Z");
  assert.equal(after?.last?.outcome, "started");
  assert.ok(h.tasks.has(`fu-${saved.followup_id}-${Date.parse("2026-10-16T10:00:00.000Z")}`), "the next day is queued");
  // The task of a time since moved on does nothing.
  await h.run(key);
  assert.equal(h.sent.length, 1);
});

test("W6 the timed round's words are read in the language in use and carry the person's label and request unchanged", async () => {
  const h = harness();
  const saved = await h.followUps.save({ work_id: "w1", text: "整理今天的进展", at: "2026-10-15T10:00:00.000Z", label: "每天十八点整理" });
  h.at("2026-10-15T10:00:30.000Z");
  await h.run(`fu-${saved.followup_id}-${Date.parse("2026-10-15T10:00:00.000Z")}`);
  const words = h.sent[0]!.words;
  const zh = savedText(words as AssistantSavedText, "zh")!, en = savedText(words as AssistantSavedText, "en")!;
  assert.match(zh, /按你的定时安排/u); assert.match(zh, /「每天十八点整理」/u);
  assert.match(en, /Scheduled by you/u); assert.match(en, /“每天十八点整理”/u);
  assert.match(zh, /整理今天的进展/u); assert.match(en, /整理今天的进展/u);
  assert.doesNotMatch(en, /[（）「」：；，、]/u, "English words use English punctuation, not the Chinese marks of the zh sentence");
  assert.notEqual(zh, en, "the sentence is taken from the language in use, not frozen in one language");
});

test("W4-05-01 a follow-up removed before its time does not run, and archiving stops the rest with a reason", async () => {
  const h = harness();
  const first = await h.followUps.save({ work_id: "w1", text: "a", at: "2026-10-15T09:00:00.000Z", label: "一次" });
  const second = await h.followUps.save({ work_id: "w1", text: "b", at: "2026-10-15T09:30:00.000Z", repeat: "weekly", label: "每周" });
  assert.equal(await h.followUps.remove(first.followup_id), true);
  assert.equal(h.tasks.size, 1, "its queued task is cancelled with it");
  await h.followUps.stopForArchive("w1");
  const [stopped] = h.followUps.list("w1");
  assert.equal(stopped?.followup_id, second.followup_id);
  assert.equal(stopped?.enabled, false);
  assert.equal(savedText(stopped?.last?.detail), "这项工作已归档，定时已停用");
  assert.equal(h.tasks.size, 0);
  assert.equal(h.followUps.pending(), false);
});

test("W4-05-02 due reminders are told once each occurrence; the same item at a new time, or in another partition, is told again", () => {
  const h = harness("2026-10-15T08:00:00.000Z");
  const reminder = (over: object) => ({ partition_id: "personal", plugin_id: "e09bb1cc-e709-492a-a1f8-b27ed89514c8", install_id: "todo", entry_key: "task:r1", due_at: "2026-10-15T07:58:00.000Z",
    late: false, source_title: "待办", title: "交周报", open: null, ...over });
  assert.equal(h.followUps.tellReminder(reminder({})), true);
  assert.equal(h.followUps.tellReminder(reminder({})), false, "a retried wake does not tell it twice");
  assert.equal(h.followUps.tellReminder(reminder({ due_at: "2026-10-16T07:58:00.000Z" })), true);
  assert.equal(h.followUps.tellReminder(reminder({ partition_id: "project-a" })), true);
  assert.deepEqual(h.notices.map(notice => notice.dedupe).sort(),
    ["reminder:todo:personal:task:r1@2026-10-15T07:58:00.000Z", "reminder:todo:personal:task:r1@2026-10-16T07:58:00.000Z", "reminder:todo:project-a:task:r1@2026-10-15T07:58:00.000Z"]);
});

test("W4-05-02 attention rules are checked strictly and kept through the rules port", () => {
  const h = harness();
  assert.throws(() => h.followUps.saveRule({ kind: "pause", label: "开会" } as never), { code: "assistant.invalid", text_key: "workbench.assistant.error.pause-until" });
  const [rule] = h.followUps.saveRule({ kind: "quiet", surfaces: [PAGES_PLUGIN_ID, "Bad Id"], label: "写作时不打扰" } as never);
  assert.deepEqual(rule?.surfaces, [PAGES_PLUGIN_ID]);
  assert.equal(h.followUps.rules().length, 1);
  assert.deepEqual(h.followUps.removeRule(rule!.rule_id), []);
});

test("RES-04 User 12-06 §5.3: missed follow-ups are never backfilled; upcoming times advance to the next slot and decideMissed returns gone", async () => {
  const h = harness("2026-11-11T08:00:00.000Z");
  const daily = await h.followUps.save({ work_id: "w1", text: "汇总今天的工作", at: "2026-11-11T10:00:00.000Z", label: "每日汇总", repeat: "daily" });
  const once = await h.followUps.save({ work_id: "w1", text: "看一眼合同", at: "2026-11-11T11:00:00.000Z", label: "看合同" });
  const window = (now: string, hours = 48) => ({ now, upcoming_until: new Date(Date.parse(now) + hours * 3_600_000).toISOString(), expired_after: null });
  let view = h.followUps.runsOverview(window("2026-11-11T08:00:00.000Z"));
  assert.deepEqual(view.upcoming.map(run => [run.title, run.due_at, run.needs, run.project_id]), [
    ["每日汇总", "2026-11-11T10:00:00.000Z", ["model"], PERSONAL_SPACE_PROJECT_ID], ["看合同", "2026-11-11T11:00:00.000Z", ["model"], PERSONAL_SPACE_PROJECT_ID]]);
  assert.deepEqual(view.missed, []);
  assert.equal(view.expired, 0);
  assert.deepEqual(h.followUps.runsOverview(window("2026-11-11T08:00:00.000Z", 1)).upcoming, [], "nothing outside the window");

  // Molis Work was off past both times: each is recorded as missed on `last`, nothing is sent, and neither enters a 7-day backfill queue.
  h.at("2026-11-11T12:00:00.000Z");
  await h.run(`fu-${daily.followup_id}-${Date.parse("2026-11-11T10:00:00.000Z")}`);
  await h.run(`fu-${once.followup_id}-${Date.parse("2026-11-11T11:00:00.000Z")}`);
  assert.equal(h.sent.length, 0);
  view = h.followUps.runsOverview(window("2026-11-11T12:00:00.000Z"));
  assert.deepEqual(view.missed, [], "missed follow-ups are never queued for backfill");
  assert.equal(view.expired, 0);
  assert.deepEqual(view.upcoming.map(run => [run.title, run.due_at]), [["每日汇总", "2026-11-12T10:00:00.000Z"]], "the daily one goes on to tomorrow");
  const list = h.followUps.list("w1");
  assert.equal(list.find(item => item.followup_id === daily.followup_id)?.last?.outcome, "missed");
  assert.equal(list.find(item => item.followup_id === once.followup_id)?.last?.outcome, "missed");
  assert.equal(list.find(item => item.followup_id === once.followup_id)?.enabled, false, "one-off follow-up disables once missed");
  assert.deepEqual(await h.followUps.decideMissed({ run_id: `followup:${daily.followup_id}:${Date.parse("2026-11-11T10:00:00.000Z")}`, decision: "run_now" }), { state: "gone" });
  assert.deepEqual(await h.followUps.decideMissed({ run_id: "followup:nothing:1", decision: "skip" }), { state: "gone" });
  assert.equal(h.sent.length, 0);
});

test("a follow-up waits on a round the person has not checked and on a state that could not be read: skipped with its own reason", async () => {
  for (const [state, key] of [["needs-check", "workbench.assistant-followup.needs-check"], ["unreadable", "workbench.assistant-followup.unreadable"]] as const) {
    const h = harness("2026-11-21T08:00:00.000Z");
    const due = "2026-11-21T09:00:00.000Z", saved = await h.followUps.save({ work_id: "w1", text: "看一眼", at: due, label: "一会儿看一眼" });
    h.state(state);
    h.at("2026-11-21T09:00:20.000Z");
    await h.run(`fu-${saved.followup_id}-${Date.parse(due)}`);
    assert.equal(h.sent.length, 0, `${state}: no new round over what the person still owes`);
    const last = h.followUps.list("w1")[0]!.last!;
    assert.deepEqual([last.outcome, last.detail], ["skipped", { owner: "workbench", key }]);
    assert.notEqual(savedText(last.detail, "zh"), savedText({ owner: "workbench", key: "workbench.assistant-followup.busy" }, "zh"), "not told as a round still running");
  }
});

for (const stage of ["while the queue takes it", "once the queue took it"] as const) {
  for (const change of ["cancelled", "withdrawn", "withdrawn and granted again", "left without its work"] as const) {
    test(`C-09 a timed round ${change} ${stage} leaves no record, and nothing to run after a restart`, async () => {
      const h = harness(), permissions = testPermissionService(), cancel = new AbortController(), enqueue = h.schedule.enqueue;
      const key = { scopeKey: "home" as const, subjectKey: "assistant", capability: capability.action("assistant.followups.add") };
      const turn = (enabled: boolean) => permissions.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: null },
        { scope: { kind: "home" }, subjectKey: key.subjectKey, capability: key.capability, enabled });
      let waiting = true;
      const reach = async (point: typeof stage) => {
        if (!waiting || point !== stage) return;
        waiting = false;
        if (change === "cancelled") cancel.abort();
        else if (change === "left without its work") h.works.get("w1")!.archived = true;
        else { await turn(false); if (change === "withdrawn and granted again") await turn(true); }
      };
      // As the durable queue admits a task: the original call's own checks, a wait, the final synchronous check, then the commit.
      h.schedule.enqueue = async (task, control) => {
        const current = await control?.beforeCommit?.();
        await reach("while the queue takes it");
        current?.();
        const kept = await enqueue(task);
        await reach("once the queue took it");
        return kept;
      };
      // One request: it lives on the person's permission as it was when the request came in.
      const save = (signal = new AbortController().signal) => {
        const withdrawn = permissions.revocationSignal(key);
        const assertCurrent = () => { signal.throwIfAborted(); if (withdrawn.aborted) throw new ActionError("actions.forbidden", "withdrawn", { text_key: "" }); };
        return h.followUps.save({ work_id: "w1", text: "检查进展", at: "2026-10-15T09:00:00.000Z", label: "一小时后检查" },
          { beforeEffect: async () => assertCurrent(), assertCurrent });
      };
      const written = () => Number(h.db.prepare("SELECT total_changes() AS n").get()!.n), before = written();
      await assert.rejects(save(cancel.signal), change === "cancelled" ? { name: "AbortError" }
        : { code: change === "left without its work" ? "assistant.state" : "actions.forbidden" });
      assert.equal(waiting, false, "the change happened while the save waited");
      assert.equal(written(), before, "not written, so nothing is taken back either");
      assert.deepEqual(h.followUps.list("w1"), []);
      assert.deepEqual(h.changed, []);
      const queued = [...h.tasks.keys()];
      assert.equal(queued.length, stage === "while the queue takes it" ? 0 : 1);
      // A restart queues nothing for it, and a time the queue had already taken passes without a round.
      await h.followUps.attach(h.schedule);
      assert.deepEqual([...h.tasks.keys()], queued);
      h.at("2026-10-15T09:00:10.000Z");
      for (const task of queued) await h.run(task);
      assert.deepEqual([h.sent, h.notices, written()], [[], [], before]);
      // The next request is served.
      h.works.get("w1")!.archived = false; h.at("2026-10-15T08:30:00.000Z");
      await save();
      assert.equal(h.followUps.list("w1").length, 1);
      assert.equal(written(), before + 1);
    });
  }
}

test("F-host-subsystems-03 a save the queue refuses writes no row, and forwards control without holdWork", async () => {
  const db = new DatabaseSync(":memory:");
  const now = new Date("2026-11-20T08:00:00.000Z");
  new AssistantStore(db, () => now);
  const work: Work = { work_id: "w1", title: "跟进", session_id: "s1", archived: false, scope: { kind: "project", project_id: PERSONAL_SPACE_PROJECT_ID } };
  let beforeCommitSeen = false;
  let failQueue = false;
  const schedule: AgentScheduleCapability = {
    claim: () => ({ survives_window_close: false, why: "test" }),
    enqueue: async (_input, control) => {
      beforeCommitSeen = Boolean(control?.beforeCommit);
      const syncCheck = await control?.beforeCommit?.();
      syncCheck?.();
      if (failQueue) throw new Error("queue unavailable");
      throw new Error("unexpected");
    },
    cancel: async () => null,
    find: () => null,
    list: () => [],
    handle: () => () => {},
  };
  const followUps = new AssistantFollowUps<Work>({
    actorId: "person",
    records: new AssistantFollowUpRecords(db, () => {}),
    now: () => now,
    timeZone: "Asia/Shanghai",
    work: () => work,
    notify: () => true,
    setting: () => null,
    setSetting: () => {},
    rules: () => [],
    setRules: () => {},
    pages: async () => ["home"],
    host: async () => ({}) as never,
    state: async () => "idle",
    executorGone: async () => false,
    send: async () => undefined,
    schedule: async () => schedule,
  });

  const written = () => Number(db.prepare("SELECT total_changes() AS n").get()!.n), before = written();
  // Case 1: control is forwarded to enqueue even when holdWork is absent; cancellation in beforeCommit writes no row.
  let beforeEffectCalls = 0;
  let revoked = false;
  await assert.rejects(
    followUps.save(
      { work_id: "w1", text: "检查进展", at: "2026-11-20T09:00:00.000Z", label: "一小时后检查" },
      {
        beforeEffect: async () => {
          beforeEffectCalls += 1;
          if (beforeEffectCalls === 2) revoked = true;
        },
        assertCurrent: () => {
          if (revoked) throw new Error("control revoked in beforeCommit");
        },
      },
    ),
    /control revoked in beforeCommit/,
  );
  assert.equal(beforeCommitSeen, true);
  assert.equal(beforeEffectCalls, 2, "control.beforeEffect must run inside enqueue beforeCommit even without holdWork");
  assert.deepEqual(followUps.list("w1"), [], "a refused enqueue saves no follow-up row");

  // Case 2: queue failure after beforeCommit also leaves no DB row.
  failQueue = true;
  await assert.rejects(
    followUps.save({ work_id: "w1", text: "再次尝试", at: "2026-11-20T09:00:00.000Z", label: "队列失败" }),
    /queue unavailable/,
  );
  assert.deepEqual(followUps.list("w1"), [], "queue failure must leave no ghost follow-up in SQLite");
  assert.equal(written(), before, "neither was written and then taken back");
  db.close();
});

test("a scheduler that becomes ready long after startup attaches, then stops retrying", async t => {
  const { attachWebAssistant } = await import("../apps/local-host/dist/web-assistant.js");
  const { createServer } = await import("node:http");
  const directory = await mkdtemp(join(tmpdir(), "molis-late-scheduler-"));
  const server = createServer(), started = Promise.withResolvers<void>();
  t.after(() => { server.emit("close"); return rm(directory, { recursive: true, force: true }); });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let available = false, attempts = 0, attached = false;
  const notices = { hasTimedWork: () => true, attachSchedule: async () => { attempts++; attached = available; return attached; }, scanNewMaterial: async () => 0 };
  attachWebAssistant(listenerAttachments(server).closed, directory, () => ({ notices }) as never, { ready: Promise.resolve(), started: started.promise }, () => "ja");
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
