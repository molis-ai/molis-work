import { toldNow } from "./fixtures/told-now.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { noticeText } from "./fixtures/assistant-saved-text.js";
import assert from "node:assert/strict";
import test from "node:test";
import type { PersonNotifications } from "@molis-ai/molis-work-contracts/services/notifications";
import { DatabaseSync } from "node:sqlite";
import { AssistantStore, onPartitionReminder, tellPartitionReminder, type PartitionReminder } from "@molis-ai/molis-work-app-local-host/testing";
import { overviewRemindersRead, ownReminderMoved, tellReminder, withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { createDesktopWebCore } from "@molis-ai/molis-work-app-desktop";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureStorageSpace, resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { addProjectPlugin, LocalHostHttpClient } from "@molis-ai/molis-work-test-kit/local-host-http";
import { imagesManifest } from "@molis-ai/molis-work-plugin-images";
import { installIdentity } from "@molis-ai/molis-work-plugin-runtime";

const reminder = (over: Partial<PartitionReminder>): PartitionReminder => ({ partition_id: "project-a", plugin_id: "e09bb1cc-e709-492a-a1f8-b27ed89514c8", install_id: "todo-install",
  entry_key: "task:t1", source: "overview", due_at: "2026-09-29T09:03:00Z", late: false, title: "给王总回电话", open: { surface: builtinPluginUuid("todo"), id: "t1" }, ...over });

const tell = (store: AssistantStore, item: PartitionReminder) => tellReminder(store.notices, item, "Asia/Shanghai");

// Batch 108: the Host no longer asks the plugins for reminders each minute. A reminder time in a partition's overview table (or an entry
// the plugin registered) falls due in the due registry, only that plugin in that partition is woken, and its reminder reaches the Assistant.
test("a reminder that fell due in a partition is told once, where to open it; one reached late says so", async () => {
  const clock = new Date("2026-09-29T09:04:00Z");
  const db = new DatabaseSync(":memory:");
  const store = new AssistantStore(db, () => clock);
  assert.equal(tell(store, reminder({})), true);
  let notices = toldNow(store.notices);
  assert.deepEqual(notices.map(notice => [notice.channel_id, notice.work_id, noticeText(notice), notice.open]), [["reminder", undefined, "给王总回电话\n17:03 到期", { surface: builtinPluginUuid("todo"), id: "t1", title: "给王总回电话", project_id: "project-a" }]]);
  // Told once, however often the same occurrence is handed over (a wake retried after a failure, say).
  assert.equal(tell(store, reminder({})), false);
  assert.equal(toldNow(store.notices).length, 1);

  // W4-05-02: the same item at a new time, or in another partition, is told again with distinct dedupe keys.
  assert.equal(tell(store, reminder({ due_at: "2026-09-30T09:03:00Z" })), true);
  assert.equal(tell(store, reminder({ partition_id: "project-b" })), true);
  assert.deepEqual(db.prepare("SELECT partition_id, key FROM notifications ORDER BY partition_id, key").all().map(row => [row.partition_id, row.key]),
    [["project-a", 'reminder:overview:"task:t1"@2026-09-29T09:03:00Z'], ["project-a", 'reminder:overview:"task:t1"@2026-09-30T09:03:00Z'], ["project-b", 'reminder:overview:"task:t1"@2026-09-29T09:03:00Z']]);
  for (const extra of toldNow(store.notices).filter(n => n.notification_id !== notices[0]!.notification_id)) {
    assert.equal(store.notices.settle({ notice_id: extra.notification_id }, "seen"), 1);
  }

  // Settling a reminder settles only it: it belongs to no work.
  assert.equal("work_id" in notices[0]!, false, "a reminder is about no conversation");
  assert.equal(store.notices.settle({ notice_id: notices[0]!.notification_id }, "seen"), 1);

  // The same item at a new time is a new reminder; one reached while the Host was off says it was missed and opens in the personal space.
  assert.equal(tell(store, reminder({ partition_id: "personal", entry_key: "task:t2", due_at: "2026-09-29T09:30:00Z", late: true, title: "交报销单", open: { surface: builtinPluginUuid("todo"), id: "t2" } })), true);
  notices = toldNow(store.notices);
  assert.deepEqual(notices.map(notice => [noticeText(notice), notice.open?.project_id]), [["交报销单\n已错过，原定 17:30", "personal"]]);

  // B2R-05 / UPP-32. The same saved interruption still has the original subject when the reader changes language.
  for (const late of [false, true]) {
    const entry = reminder({ plugin_id: imagesManifest.plugin_uuid, install_id: installIdentity(imagesManifest), entry_key: `job:${late}`, source: "plugin", late,
      interrupted: true, title: "🌃 海报", open: { surface: builtinPluginUuid("images"), id: "poster" } });
    assert.equal(tell(store, entry), true);
    assert.equal(tell(store, entry), false);
    const saved = toldNow(store.notices).find(n => n.open?.id === "poster");
    assert.ok(saved);
    assert.equal(saved.open?.title, "🌃 海报");
    assert.match(noticeText(saved, "zh"), late ? /🌃 海报\n已中断，原定/u : /🌃 海报\n原定 .* 的提醒中断了/u);
    assert.match(noticeText(saved, "en"), late ? /🌃 海报\nInterrupted\. It was due/u : /🌃 海报\nReminder interrupted \(due at .*\)/u);
    assert.match(noticeText(saved, "ja"), late ? /🌃 海报\n中断しました（予定/u : /🌃 海报\n.* に予定していたリマインダーが中断されました/u);
    assert.equal(store.notices.settle({ notice_id: saved.notification_id }, "seen"), 1);
  }
});

// 125-3a: a reminder is over with its time, whoever took the time away, and nothing else of that plugin goes with it.
test("a reminder told is taken down when its row loses or moves the time, and when the plugin cancels or moves its own entry", async t => {
  const home = await mkdtemp(join(tmpdir(), "reminder-over-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  ensureStorageSpace(home);
  const told = () => (withPersonNotices(home, false, ({ all }) => all.current()) ?? []).map(row => row.key).sort();
  const say = (over: Partial<PartitionReminder>) => withPersonNotices(home, true, notices => tellReminder(notices, reminder(over), "Asia/Shanghai"))!;
  const at = "2026-09-29T09:03:00Z", owner = reminder({}), row = (id: string) => `reminder:overview:"task:${id}"@${at}`, own = (key: string) => `reminder:plugin:"${key}"@${at}`;
  for (const entry_key of ["task:t1", "task:t2", "task:t3"]) say({ entry_key });
  for (const entry_key of ["job", "job:2"]) say({ entry_key, source: "plugin" });
  say({ entry_key: "task:t1", partition_id: "elsewhere" });
  assert.equal(told().length, 6);

  const times = new Map([["task:t1", "2026-09-29T09:03:00.000Z"], ["task:t2", "2026-10-01T09:00:00.000Z"]]);
  overviewRemindersRead(home, owner, key => times.get(key) ?? null);
  assert.deepEqual(told(), [row("t1"), row("t1"), own("job"), own("job:2")].sort(), "the one that moved and the one that has no time are over; another space's stands");
  ownReminderMoved(home, owner, "job", at);
  assert.equal(told().length, 4, "the same time again changes nothing");
  ownReminderMoved(home, owner, "job", "2026-09-30T09:03:00Z");
  assert.deepEqual(told(), [row("t1"), row("t1"), own("job:2")].sort(), "an entry whose key begins the same stands");
  ownReminderMoved(home, owner, "job:2");
  assert.deepEqual(told(), [row("t1"), row("t1")]);
});

test("a reminder under a kind of the plugin's own carries that kind's level and the plugin's sentence", () => {
  const store = new AssistantStore(new DatabaseSync(":memory:"), () => new Date("2026-09-29T09:04:00Z"));
  const body = { owner: builtinPluginUuid("todo"), key: "todo.notification.nudge-reply" };
  assert.equal(tell(store, reminder({ channel: { channel_id: "nudge", recommended: "gentle" }, body })), true);
  assert.deepEqual(store.notices.all.current().map(row => [row.channel_id, row.level, row.content.detail]), [["nudge", "gentle", body]]);
  // A plugin that only keeps reminder times says nothing of where to open one: its page is.
  tell(store, reminder({ entry_key: "task:plain", open: null }));
  assert.deepEqual(toldNow(store.notices)[0]!.open, { surface: builtinPluginUuid("todo"), project_id: "project-a" });
});

// Decision 91: the entry's name as the person wrote it is kept whole in the saved notice text and the open target (a page shortens it on screen only).
test("a reminder title is kept whole in the notice text and the open target, however long", () => {
  const clock = new Date("2026-09-29T09:04:00Z");
  const store = new AssistantStore(new DatabaseSync(":memory:"), () => clock);
  const title = `${"给王总回电话😀".repeat(200)}结束`;
  assert.equal(tell(store, reminder({ entry_key: "task:long", title, open: { surface: builtinPluginUuid("todo"), id: "long" } })), true);
  const saved = toldNow(store.notices).find(notice => notice.open?.id === "long");
  assert.ok(saved);
  assert.deepEqual(saved.text, { literal: title });
  assert.deepEqual(saved.open, { surface: builtinPluginUuid("todo"), id: "long", title, project_id: "project-a" });
});

test("a reminder reaches the Assistant of its own Home only, and is refused while nobody takes reminders so its due entry is tried again", async () => {
  const told: string[] = [];
  await assert.rejects(() => tellPartitionReminder("/nowhere/home-a", reminder({})), { code: "actions.plugin_unavailable" });
  const stop = onPartitionReminder("/nowhere/home-a", item => { told.push(item.entry_key); });
  try {
    await tellPartitionReminder("/nowhere/home-a", reminder({}));
    await assert.rejects(() => tellPartitionReminder("/nowhere/home-b", reminder({ entry_key: "task:other" })), { code: "actions.plugin_unavailable" });
    assert.deepEqual(told, ["task:t1"]);
  } finally { stop(); }
  await assert.rejects(() => tellPartitionReminder("/nowhere/home-a", reminder({})), { code: "actions.plugin_unavailable" }, "after stopping, nobody takes it");
  let attempts = 0;
  const retry = onPartitionReminder("/nowhere/home-a", async () => {
    await Promise.resolve();
    if (++attempts === 1) throw new Error("notice write interrupted");
  });
  try {
    await assert.rejects(tellPartitionReminder("/nowhere/home-a", reminder({})), /notice write interrupted/);
    await tellPartitionReminder("/nowhere/home-a", reminder({}));
    assert.equal(attempts, 2);
  } finally { retry(); }
});

// W2-18-S8-TODO-01: real Todo in the personal space → its overview row's reminder time → the due registry wakes that Todo → one Assistant notice.
test("W2-18-S8-TODO-01: a real Todo reminder automatically produces one Assistant notice", { timeout: 60_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "todo-assistant-timer-")), previous = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  const token = "todo-reminder-test-token-012345678901234", server = createDesktopWebCore({ ptyClientFilePath: () => "unused" })({ homeDirectory: home, controlToken: token });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object"); const origin = `http://127.0.0.1:${address.port}`;
  let requests = 0;
  const request = async (path: string, body?: object) => {
    const response = await fetch(origin + path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", origin,
      "x-molis-work-control-token": token, "x-molis-work-idempotency-key": "todo-reminder-" + (++requests) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    assert.equal(response.status, 200, await response.clone().text()); return response.json();
  };
  const noticesOf = async () => (await request("/api/attention") as { notifications: PersonNotifications }).notifications.items.filter(notice => noticeText(notice).includes("Read the actual overdue draft"));
  try {
    await addProjectPlugin(new LocalHostHttpClient({ origin, controlToken: token }), PERSONAL_SPACE_PROJECT_ID, builtinPluginUuid("todo"));
    const created = await request(`/projects/${PERSONAL_SPACE_PROJECT_ID}/api/plugins/e09bb1cc-e709-492a-a1f8-b27ed89514c8/items`, { title: "Read the actual overdue draft",
      remind_at: new Date(Date.now() + 200).toISOString() }) as { item: { id: string } };
    const deadline = Date.now() + 15_000;
    let notices: PersonNotifications["items"] = [];
    // Nothing here asks for reminders: the due registry's own timer falls due and wakes Todo in this partition.
    while (!(notices = await noticesOf()).length) {
      assert.ok(Date.now() < deadline, "the due registry did not wake Todo for its reminder");
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(notices.length, 1); assert.deepEqual([notices[0]!.channel_id, notices[0]!.level, notices[0]!.from, notices[0]!.kind], ["reminder", "strong", "待办", "定时提醒"]);
    assert.match(JSON.stringify(notices[0]), new RegExp(created.item.id));
    assert.equal(notices[0]!.open?.project_id, PERSONAL_SPACE_PROJECT_ID, "the notice opens the todo where it is");
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.deepEqual((await noticesOf()).map(notice => notice.notification_id), [notices[0]!.notification_id], "a settled entry is not told again");
    // Done before it was seen: there is nothing left to be reminded of.
    await request(`/projects/${PERSONAL_SPACE_PROJECT_ID}/api/plugins/e09bb1cc-e709-492a-a1f8-b27ed89514c8/items/${created.item.id}/status`, { status: "done" });
    for (const end = Date.now() + 15_000; (await noticesOf()).length;) {
      assert.ok(Date.now() < end, "the reminder outlived its todo");
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  } finally {
    server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (previous === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = previous;
    resetSecretStoreCache(); await rm(home, { recursive: true, force: true });
  }
});
