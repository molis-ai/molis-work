// 125-3a: who tells the person what. The approval queue says when something waits for them, whoever asked; others' words in a discussion
// say so once each; the person's list asks the queue again before it shows that something waits.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { AgentReviewRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AgentReviewQueue } from "@molis-ai/molis-work-service-agent-host";
import { HostAssistantStore as AssistantStore } from "../apps/local-host/dist/assistant/assistant-host-store.js";
import { ASSISTANT_HOME_TABLES } from "../horizontal/assistant/dist/assistant-tables.js";
import { personNotifications, withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { tellDirectoryRead } from "../apps/local-host/dist/plugin-directory-service.js";
import { tellDiscussions, tellReviews } from "../apps/local-host/dist/notifications/platform-notices.js";
import { readDiscussionPlace } from "@molis-ai/molis-work-contracts/services/im";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { say } from "@molis-ai/molis-work-plugin-sdk/ui";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { openHomeBlockDatabase } from "@molis-ai/molis-work-storage";
import { projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { personalPartition } from "./fixtures/assistant-partition.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { reviewDecisionStorage } from "./fixtures/review-decision-storage.js";
import { openTestHome } from "./fixtures/test-home.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

installHostUiText();

const PLUGIN = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const text = { kind: "text-edit", path: "a.txt", before_text: "a", after_text: "b" } as unknown as AgentReviewRequest["document"];
const asked = (id: string, over: Partial<AgentReviewRequest> = {}): AgentReviewRequest => ({ review_id: id, project_id: "project", plugin_id: PLUGIN, kind: "file-write", document: text,
  reference: { owner: { kind: "agent-review", project_id: "project", plugin_id: PLUGIN, install_id: PLUGIN }, id, version: "1" },
  run: { runtime_id: "prologue", session_id: "session-1", run_id: "run-1" }, requested_at: new Date().toISOString(), ...over } as AgentReviewRequest);

const shown = (home: string, queue: AgentReviewQueue) => personNotifications(home, null, ({ content: { place = "" } }) => { const asks = queue.awaitedAt(place); return asks.length ? { asks } : undefined; }).items;

function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "notification-sources-"));
  const queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store });
  tellReviews(home, queue);
  t.after(() => { queue.close(); rmSync(home, { recursive: true, force: true }); });
  const ask = (request: AgentReviewRequest) => queue.request(request);
  const listed = (from = queue) => shown(home, from);
  return { home, queue, ask, listed };
}

test("one round that asks for several approvals is one notice, there until the last is settled; the next time it asks is another", t => {
  const { queue, ask, listed } = setup(t);
  ask(asked("r1")); ask(asked("r2"));
  const [first, ...more] = listed();
  assert.deepEqual([more.length, first?.channel_id, first?.level, first?.waits, first?.open, first?.asks], [0, "confirm", "strong", true, { surface: PLUGIN, project_id: "project" }, ["r1", "r2"]]);
  queue.cancel("r1", null);
  assert.deepEqual(listed().map(one => [one.notification_id, one.asks]), [[first!.notification_id, ["r2"]]], "one of the two still waits");
  queue.cancel("r2", null);
  assert.deepEqual(listed(), []);
  ask(asked("r3"));
  assert.equal(listed().length, 1);
  assert.notEqual(listed()[0]!.notification_id, first!.notification_id);
});

test("after a restart what still waits in a conversation is one notice, though the approval it was told under was answered before", t => {
  const { home, queue, ask, listed } = setup(t);
  ask(asked("r1")); ask(asked("r2")); ask(asked("else", { run: { runtime_id: "prologue", session_id: "session-2", run_id: "run-2" } as AgentReviewRequest["run"] }));
  queue.cancel("r1", null);
  assert.equal(listed().length, 2);
  // The next start: a queue that knows nothing yet, over the same Home, is handed what still waits, in no certain order.
  const restart = () => { const next = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store }); tellReviews(home, next); t.after(() => next.close()); return next; };
  const again = restart();
  again.request(asked("r2"));
  assert.deepEqual(shown(home, again).map(one => one.asks), [["r2"]]);
  assert.equal(withPersonNotices(home, false, ({ all }) => all.current().filter(row => row.content.place === "session-1"))!.length, 1, "none is left behind that nothing answers any more");
  // The one it was told under first comes back in front: it still waits, so it is told again.
  for (const order of [["r1", "r2"], ["r2", "r1"], ["r1"]]) {
    const next = restart();
    for (const id of order) next.request(asked(id));
    assert.deepEqual(shown(home, next).map(one => one.asks), [order], order.join());
  }
});

test("an operation no round asked for is told in its plugin's own words, and is over once the person has decided", async t => {
  const { queue, listed } = setup(t), own = (key: string) => ({ owner: PLUGIN, key: `example.${key}` });
  queue.request(asked("op", { run: null, kind: "operation", operation: { kind: "example-write", operation_id: "op", workspace_id: "workspace", writes_workspace: true, directory: "/workspace", plugin_text: own("name") },
    document: { kind: "operation", title_text: own("write"), action_text: own("write.action"), fields: [] } as unknown as AgentReviewRequest["document"] }), { plugin_id: PLUGIN, install_id: PLUGIN, kind: "example-write", holds: () => true });
  queue.registerDecisionHandler("op", async (_input, commit) => await commit());
  assert.deepEqual(listed().map(one => [one.text, one.asks]), [[own("write"), ["op"]]]);
  await queue.respond({ review_id: "op", version: "1", decision: "reject", actor_id: LOCAL_PERSON_ACTOR_ID });
  assert.deepEqual(listed(), []);
});

test("an approval that is answered by a standing permission, or withdrawn, leaves nothing for the person", async t => {
  const { queue, listed } = setup(t);
  queue.request(asked("auto"), undefined, undefined, true);
  assert.deepEqual(listed(), [], "nobody has said yet that it needs the person");
  queue.cancel("auto", null);
  queue.awaitPerson("auto");
  assert.deepEqual(listed(), [], "it was over before it reached them");
  queue.request(asked("left"), undefined, undefined, true);
  queue.awaitPerson("left");
  assert.equal(listed().length, 1, "no automatic answer came");
  queue.cancel("left", null);
  assert.deepEqual(listed(), []);
});

test("an approval of the Assistant's opens its conversation, under the conversation's name", t => {
  const { home, ask, listed } = setup(t), db = openHomeBlockDatabase(home, ASSISTANT_HOME_TABLES);
  t.after(() => db.close());
  const store = new AssistantStore(db), work = store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: "整理周报", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  store.update(LOCAL_PERSON_ACTOR_ID, work.work_id, null, { session_id: "session-1" });
  ask(asked("r1"));
  const [notice] = listed();
  assert.deepEqual([notice?.work_id, notice?.text], [work.work_id, { owner: "workbench", key: "workbench.assistant-notice.waiting-review", args: [{ name: "title", kind: "text", text: "整理周报" }] }]);
});

test("what a sub-task waits for opens the conversation the person started, however deep it is", t => {
  const { home, listed } = setup(t), db = openHomeBlockDatabase(home, ASSISTANT_HOME_TABLES);
  t.after(() => db.close());
  const store = new AssistantStore(db), work = store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: "整理周报", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  store.update(LOCAL_PERSON_ACTOR_ID, work.work_id, null, { session_id: "session-1" });
  const parents: Record<string, string> = { grandchild: "child", child: "session-1" }, queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store });
  t.after(() => queue.close());
  tellReviews(home, queue, { above: session => parents[session], conversation: () => undefined });
  queue.request(asked("r1", { run: { session_id: "grandchild", run_id: "run-1" } }));
  assert.deepEqual(listed(queue).map(one => [one.work_id, one.open, one.asks]), [[work.work_id, undefined, ["r1"]]]);
});

test("what a plugin's conversation waits for is opened by what that plugin's page knows it by, from however deep it is asked, and in the plugin that does it", t => {
  const { home, listed } = setup(t), OTHER = "6e4b2f90-1a3d-4c58-a7b1-0c9d8e7f6a12", queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store });
  t.after(() => queue.close());
  const parents: Record<string, string> = { helper: "part", part: "mine", taken: "mine" }, owned = (plugin_id: string, title: string, item_id?: string) => ({ owner: { plugin_id }, title, rounds: [], ...(item_id ? { item_id } : {}) });
  const known: Record<string, object> = { mine: owned(PLUGIN, "March"), part: owned(PLUGIN, "The figures"), taken: owned(OTHER, "The form", "its-own-7") };
  tellReviews(home, queue, { above: session => parents[session], conversation: session => known[session] as never });
  const from = (session_id: string, plugin_id = PLUGIN) => queue.request(asked(session_id, { plugin_id, reference: { ...asked(session_id).reference, owner: { ...asked(session_id).reference.owner, plugin_id } } as AgentReviewRequest["reference"], run: { session_id, run_id: "run" } }));
  from("mine"); from("helper"); from("taken", OTHER); from("unknown");
  const at = (plugin_id: string, more: object = {}) => ({ surface: plugin_id, project_id: "project", ...more });
  assert.deepEqual(new Map(listed(queue).map(one => [one.asks![0], one.open])), new Map([["mine", at(PLUGIN, { id: "mine", title: "March" })], ["helper", at(PLUGIN, { id: "mine", title: "March" })], ["taken", at(OTHER, { id: "its-own-7", title: "The form" })], ["unknown", at(PLUGIN)]]));
});

test("the reads of a day through one grant are one notification, news again with each; another folder of the same name is another", t => {
  const { home, listed } = setup(t), read = { grant_id: "a", plugin_name: "Notes", folder: "docs", at: "2026-12-23T10:00:00.000Z", origin: "background", outcome: "text" } as const;
  tellDirectoryRead(home, read);
  const [first] = listed();
  withPersonNotices(home, false, notices => notices.settle({ notice_id: first!.notification_id }, "seen"));
  assert.deepEqual(listed(), []);
  tellDirectoryRead(home, { ...read, at: "2026-12-23T10:05:00.000Z" });
  assert.deepEqual(listed().map(one => [one.notification_id, one.unseen]), [[first!.notification_id, true]], "each read is told");
  tellDirectoryRead(home, { ...read, grant_id: "b" });
  tellDirectoryRead(home, { ...read, outcome: "denied" });
  assert.equal(listed().length, 3);
});

test("after a restart what waited is shown again only once the queue says it still waits, with what the person did about it kept", t => {
  const { home, queue, ask, listed } = setup(t);
  ask(asked("r1"));
  const [{ notification_id } = assert.fail("nothing was told")] = listed();
  withPersonNotices(home, false, notices => notices.settle({ notice_id: notification_id }, "seen"));
  queue.close();
  const again = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store });
  t.after(() => again.close());
  tellReviews(home, again);
  const now = () => shown(home, again);
  assert.deepEqual(now(), [], "the new queue holds nothing yet");
  again.restoreDecision(asked("r1"), null);
  assert.deepEqual(now().map(one => [one.notification_id, one.unseen]), [[notification_id, false]]);
});

test("IM-10 naming a second topic does not wake an old notification", t => {
  const { home, listed } = setup(t);
  const old = { project_id: "project", thread_id: "one", title: "移动端", author: "Kim", message_id: "old", body: "已复测" };
  tellDiscussions(home, [old]);
  const id = listed()[0]!.notification_id;
  withPersonNotices(home, false, notices => {
    notices.settle({ notice_id: id }, "seen");
    assert.ok(notices.all.later(id, new Date(Date.now() + 60_000).toISOString()));
  });
  const other = { ...old, thread_id: "two", message_id: "new", topic_number: 2 };
  tellDiscussions(home, [{ ...old, topic_number: null }, other]);
  assert.deepEqual(listed().map(row => readDiscussionPlace(row.open!.id!).message_id), ["new"]);
  withPersonNotices(home, false, ({ all }) => {
    assert.equal(all.earlier(null, 10).items.length, 0);
    assert.ok(all.later(id, null));
    assert.deepEqual(all.earlier(null, 10).items.map(row => [row.notification_id, row.state]), [[id, "seen"]]);
  });
});

test("IM-10 two namesake notifications say which topic before opening, and keep the original words", t => {
  const { home, listed } = setup(t);
  const replies = [1, 2].map(number => ({
    project_id: "project", thread_id: "topic-" + number, topic_number: number === 1 ? null : number, title: "移动端",
    author: "Kim", message_id: "reply-" + number, body: "已复测",
  }));
  tellDiscussions(home, replies);
  for (const language of ["zh", "en", "ja"] as const) runWithLocale(language, () => {
    const rows = listed(), names = rows.map(row => say.text(row.text));
    assert.equal(new Set(names).size, 2);
    for (const row of rows) {
      const message = replies.find(r => r.message_id === readDiscussionPlace(row.open!.id!).message_id)!;
      const name = say.text(row.text);
      assert.ok(name.includes(message.title) && name.includes(message.author));
      assert.equal(name.includes("2"), message.topic_number === 2);
      assert.deepEqual(row.detail, { literal: message.body });
    }
  });
});

test("others' words in a discussion are told once each, one notice for a discussion, and are over once read; they only mark the icon", t => {
  const { home, listed } = setup(t);
  const said = (message_id: string, body: string, thread_id: string | null = null) => ({ project_id: "project", title: "周会", thread_id, message_id, author: "林夏", body });
  tellDiscussions(home, [said("m1", "好"), said("t1", "看这里", "topic")]);
  const places = () => listed().map(({ channel_id, level, open, detail }) => ({
    channel_id, level, project: open?.project_id, surface: open?.surface, ...readDiscussionPlace(open?.id ?? ""), detail,
  })).sort((a, b) => a.thread_id.localeCompare(b.thread_id));
  const expected = { channel_id: "message", level: "silent", project: "project", surface: "discussion" };
  assert.deepEqual(places(), [
    { ...expected, thread_id: "", message_id: "m1", detail: { literal: "好" } },
    { ...expected, thread_id: "topic", message_id: "t1", detail: { literal: "看这里" } },
  ]);
  const before = listed().map(one => one.notification_id).sort();
  tellDiscussions(home, [said("m1", "好"), said("t1", "看这里", "topic")]);
  assert.deepEqual(listed().map(one => one.notification_id).sort(), before, "looking again tells nothing new");
  tellDiscussions(home, [said("m2", "好"), said("t2", "看这里", "topic")]);
  assert.deepEqual(places().map(place => [place.thread_id, place.message_id]), [["", "m2"], ["topic", "t2"]]);
  tellDiscussions(home, [said("m2", "好")]);
  const [only, ...rest] = listed();
  assert.deepEqual([rest.length, only?.detail, before.includes(only!.notification_id)], [0, { literal: "好" }, false], "the same words in another message are news; the topic was read");
  // The newer one is taken back by whoever said it: the older one is still unread, and is told again.
  tellDiscussions(home, [said("m1", "好")]);
  assert.deepEqual(listed().map(one => [one.notification_id === before[0] || one.notification_id === before[1], one.detail]), [[true, { literal: "好" }]]);
  tellDiscussions(home, [said("m2", "好")]);
  assert.deepEqual(listed().map(one => one.notification_id), [only!.notification_id]);
  withPersonNotices(home, false, ({ all }) => all.later(only!.notification_id, new Date(Date.now() - 1).toISOString()));
  tellDiscussions(home, []);
  withPersonNotices(home, false, ({ all }) => all.comeBackDue());
  assert.deepEqual(listed(), [], "read meanwhile, it does not come back from where it was put off");
});

test("what a plugin said is not shown while it is turned off in that project, or the project is put away, and is there again after", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), todo = builtinPluginUuid("todo"), project = await home.createProject("甲", ["todo"].map(builtinPluginUuid)), other = await home.createProject("乙", ["todo"].map(builtinPluginUuid));
  withPersonNotices(home.home, true, notices => {
    for (const { project_id } of [project, other]) notices.say({ plugin_id: todo, install_id: todo, partition_id: project_id }, { channel_id: "nudge", recommended: "gentle" }, { text: { literal: project_id }, open: { surface: todo, id: "1", project_id } }, "one");
    notices.raise("done", project.project_id, { text: { literal: "platform" } }, "one");
  });
  const texts = () => personNotifications(home.home, null, () => ({})).items.map(one => (one.text as { literal: string }).literal).sort();
  const path = `/api/settings/projects/${project.project_id}/plugins`, change = async () => ({ plugin_id: todo, expected_revision: await projectPluginRevision(home.web, project.project_id) });
  const all = [project.project_id, other.project_id, "platform"].sort();
  assert.deepEqual(texts(), all);
  // A page has no dictionary of the plugin's: its sentence is read before it gets there, in the reader's language.
  withPersonNotices(home.home, true, notices => { notices.say({ plugin_id: todo, install_id: todo, partition_id: project.project_id }, { channel_id: "nudge", recommended: "gentle" },
    { text: { literal: project.project_id }, detail: { owner: todo, key: "todo.notification.nudge-who", args: [{ name: "who", kind: "text", text: "场地方" }] }, open: { surface: todo, id: "1", project_id: project.project_id } }, "one"); });
  const details = (locale: "zh" | "en" | "ja") => runWithLocale(locale, () => personNotifications(home.home, null, () => ({})).items.flatMap(one => one.detail ?? []));
  assert.deepEqual([details("zh"), details("en"), details("ja")], [[{ literal: "等待 场地方 回复的事项已到跟进日期" }], [{ literal: "Still waiting on 场地方 — it’s time to follow up" }], [{ literal: "场地方 からの返信待ちがフォローアップ日になりました" }]]);
  await home.web.delete(path, await change());
  assert.deepEqual(texts(), [other.project_id, "platform"].sort(), "only there, and what the platform said stands");
  await home.web.post(path, await change());
  assert.deepEqual(texts(), all);
  const turnOff = (disabled: boolean) => home.withCatalog({ homeDirectory: home.home }, catalog => { catalog.setPartitionPluginDisabled(project.project_id, todo, LOCAL_PERSON_ACTOR_ID, disabled); });
  await turnOff(true);
  assert.deepEqual(texts(), [other.project_id, "platform"].sort(), "turned off, and still added");
  await turnOff(false);
  const putAway = (recycled: boolean) => home.withCatalog({ homeDirectory: home.home }, catalog => { catalog.recycle.change({ project_id: project.project_id, actor_id: LOCAL_PERSON_ACTOR_ID, operation_id: `put-away-${recycled}`, recycled }, () => {}); });
  await putAway(true);
  assert.deepEqual(texts(), [other.project_id]);
  await putAway(false);
  assert.deepEqual(texts(), all);
});

test("the system notification lookup uses the person's earlier list even past its first page", async t => {
  const home = await openTestHome(t);
  withPersonNotices(home.home, true, notices => {
    for (let i = 0; i < 32; i++) notices.raise("done", null, { text: { literal: "Review " + i } }, "report:" + i);
    for (const row of notices.all.current()) notices.settle({ notice_id: row.notification_id }, "seen");
  });
  type Page = { items: { notification_id: string; text: { literal: string } }[]; next_cursor: string | null };
  const read = (query = "") => home.web.get<Page>("/api/notifications" + query);
  const first = await read();
  assert.ok(first.next_cursor);
  const second = await read("?cursor=" + encodeURIComponent(first.next_cursor));
  const older = second.items[0]!;
  const lookup = () => read("?notification_id=" + encodeURIComponent(older.notification_id));
  assert.deepEqual(await lookup(), { items: [older], next_cursor: null });
  await home.web.post("/api/notifications", { state: "removed", notification_id: older.notification_id });
  assert.deepEqual((await lookup()).items, []);
  assert.deepEqual((await read()).items, first.items);
});
