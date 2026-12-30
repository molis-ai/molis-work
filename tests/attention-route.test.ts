import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import type { PluginEventRecoveryView } from "@molis-ai/molis-work-contracts/platform/plugin-events";
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import type { HomeBackgroundTasksReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { noticeText } from "./fixtures/assistant-saved-text.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import test, { type TestContext } from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { setTimeout as pause } from "node:timers/promises";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEMO_PROJECT_ID, handleAttentionHttp, runningPluginPlatform, serveShellEvents, pluginPagesFor, openPartitionPluginDatabase, partitionPluginScope, type AttentionSources } from "@molis-ai/molis-work-app-local-host/testing";
import { attentionChanged, onAttentionChangeOf } from "@molis-ai/molis-work-service-attention";
import { captureHostLog, type HostLogEntry } from "@molis-ai/molis-work-host-base/testing";
import { CODING_RUN_UPDATED_EVENT } from "@molis-ai/molis-work-plugin-coding";
import { pagesActions, PAGES_PLUGIN_ID, PAGES_SUBJECT_KIND } from "@molis-ai/molis-work-plugin-pages";
import { scheduleManifest } from "@molis-ai/molis-work-plugin-schedule";
import type { PersonNotifications } from "@molis-ai/molis-work-contracts/services/notifications";
import { LOCAL_JOURNAL_SCHEMA_SQL, LocalSqliteJournal } from "@molis-ai/molis-work-storage";
import { SqlitePluginEventsRepository } from "@molis-ai/molis-work-plugin-runtime";
import { openTestHome } from "./fixtures/test-home.js";
import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { installRecordsOf } from "./fixtures/plugin-installations.js";
import { fixture as withPagesHost } from "./fixtures/pages-action-host.js";

/**
 * W4-10: what waits on the person is one read, `GET /api/attention`, on the Home page and on each project page. It answers
 * the person's notifications as they stand on the surface asked about, on the Home page the title
 * bar's background tasks, and on a project page the board's event cursor with the project's work line and the tasks behind it
 * (WLN-17, WLN-34: the bottom line and the task panel paint from this read and have no beat of their own), so a page that is
 * only open does not poll each owner apart.
 */

interface Attention { background_tasks: HomeBackgroundTasksReadResult | null; notifications: PersonNotifications | null; board_cursor: number | null;
  line: { events: unknown[]; issues: unknown[] } | null; tasks: { tasks: unknown[]; issues: unknown[] } | null }

test("W4-10-01 the Home page's attention read answers background tasks and notices, with no project parts", async t => {
  const home = await openTestHome(t);
  await home.createProject("Attention");
  const attention = await home.web.get<Attention>("/api/attention");
  assert.deepEqual(Object.keys(attention).sort(), ["background_tasks", "board_cursor", "line", "notifications", "personal_access", "tasks"]);
  assert.deepEqual((attention as { personal_access?: unknown }).personal_access, [], "no outside tool is waiting for the person's answer (S-mcp-personal-binding)");
  assert.deepEqual([attention.line, attention.tasks], [null, null], "the Home page has no work line");
  assert.deepEqual(attention.background_tasks, { tasks: [], issues: [] }, "no Coding session is under way in any project");
  assert.deepEqual(attention.notifications, { items: [], put_off: [] }, "the person has been told nothing yet");
  assert.equal(attention.board_cursor, null, "the Home page has no board");
});

test("W4-10-01 a project page's attention read carries the board cursor the Goal board reads, and the surface's notices", async t => {
  const home = await openTestHome(t);
  const project = await home.createProject("Attention");
  const base = `/projects/${encodeURIComponent(project.project_id)}`;
  // Wait for the first Goals action's catch-up before comparing two successive reads of a stable cursor.
  await home.web.get(`${base}/api/board`);
  const attention = await home.web.get<Attention>(`${base}/api/attention?surface=${builtinPluginUuid("todo")}`);
  const { observed_event_cursor } = await home.web.get<{ observed_event_cursor: number }>(`${base}/api/board/cursor`);
  assert.equal(attention.board_cursor, observed_event_cursor, "the cursor is the board's own");
  assert.equal(attention.background_tasks, null, "a project page has no cross-project list: its tasks come with its line");
  assert.ok(Array.isArray(attention.line?.events) && Array.isArray(attention.line?.issues), "WLN-17: the project's work line, as the mainline service reads it for the person");
  assert.ok(Array.isArray(attention.tasks?.tasks) && Array.isArray(attention.tasks?.issues), "WLN-34: the tasks behind it, from the task table");
  assert.ok(Array.isArray(attention.notifications?.items));
});

// QA-022: a reminder the person set comes due through the serving Host's own timer; the attention read tells it.
test("W4-10-01 QA-022 a real Todo reminder that came due is in the Home page's attention read, once", { timeout: 60_000 }, async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const home = await openTestHome(t);
  const title = "QA-022 回电话";
  // The first sweep only reaches back a few minutes; the reminder is set after it, a moment ahead.
  t.mock.timers.tick(60_000); await pause(25);
  // Todo is a partition plugin since batch 108: the person's todo lives in the personal space, and its reminder falls due there.
  await addProjectPlugin(home.web, PERSONAL_SPACE_PROJECT_ID, builtinPluginUuid("todo"));
  await home.web.post(`/projects/${PERSONAL_SPACE_PROJECT_ID}/api/plugins/e09bb1cc-e709-492a-a1f8-b27ed89514c8/items`, { title, remind_at: new Date(Date.now() + 10).toISOString() });
  await pause(25); t.mock.timers.tick(60_000);
  const deadline = Date.now() + 10_000;
  let attention: Attention;
  const told = () => attention.notifications!.items.filter(notice => noticeText(notice).includes(title));
  do {
    attention = await home.web.get<Attention>("/api/attention");
    if (told().length) break;
    assert.ok(Date.now() < deadline, "the Host's reminder timer did not tell the Todo reminder");
    // A sweep still running when its minute comes skips that minute, as on a slow runner; the next minute looks again.
    t.mock.timers.tick(60_000); await pause(25);
  } while (true);
  assert.deepEqual(told().map(notice => [notice.channel_id, notice.level, notice.unseen, notice.banner]), [["reminder", "strong", true, true]], "the one reminder, told once");
  assert.deepEqual(attention.background_tasks, { tasks: [], issues: [] });
  assert.equal(attention.board_cursor, null);
});

// QA-022: a delivery the market holds for the person is counted exactly; a cursor that has caught up is not.
test("W4-10-01 QA-022 a project page's attention read tells of the plugin deliveries waiting on the person, once, until none waits", async t => {
  const home = await openTestHome(t);
  const project = await home.createProject("Attention", ["coding", "git"].map(builtinPluginUuid));
  const base = `/projects/${encodeURIComponent(project.project_id)}`;
  assert.deepEqual((await home.web.get<Attention>(`${base}/api/attention`)).notifications?.items, [], "nothing waits in a new project");
  // As a Host crash leaves it, through the owner's repository on the project's database: Coding published a round that ended, Git was being
  // handed it when the Host went, and an earlier installation's cursor caught up. Going on with the deliveries, the Host finds the outcome unknown.
  const db = openTestSqlite(project.database_path);
  try {
    const installs = installRecordsOf(db).list();
    const source = installs.find(record => record.plugin_id === "4195638c-0ef3-4d89-9f95-e97baad5e8c8"), subscriber = installs.find(record => record.plugin_id === "920e5488-c8d1-41dc-a336-5bcfd3581a69");
    assert.ok(source && subscriber, "Coding and Git run in the project");
    const events = new SqlitePluginEventsRepository(db), at = new Date().toISOString(), type = { event_type_id: CODING_RUN_UPDATED_EVENT, type_version: 1 };
    const event = events.append({ event_id: `qa022-${randomUUID()}`, project_id: project.project_id, source_plugin_id: source.plugin_id,
      source_install_id: source.install_id, ...type, payload: { project_id: project.project_id, path: ["example.txt"] }, correlation_id: null, occurred_at: at });
    const cursor = { project_id: project.project_id, subscriber_plugin_id: subscriber.plugin_id, subscriber_install_id: subscriber.install_id,
      subscriber_generation: subscriber.installation_generation!, source_plugin_id: source.plugin_id, ...type, retry_at: null, updated_at: at };
    events.saveCursor({ ...cursor, revision: randomUUID(), delivered_sequence: event.sequence - 1, state: "delivering", last_error_code: null });
    events.saveCursor({ ...cursor, subscriber_generation: "qa022-earlier-generation", revision: randomUUID(), delivered_sequence: event.sequence, state: "idle", last_error_code: null });
  } finally { db.close(); }
  const { events: deliveries } = (await home.host.withProject(project.reference, runtime => runningPluginPlatform(runtime.store, project.project_id, "920e5488-c8d1-41dc-a336-5bcfd3581a69")))!;
  await deliveries.resume(project.project_id);
  await deliveries.drain();
  const attention = await home.web.get<Attention>(`${base}/api/attention?surface=${builtinPluginUuid("todo")}`);
  const { pending } = await home.web.get<{ pending: PluginEventRecoveryView[] }>(`${base}/api/plugins/runtime/events`);
  assert.deepEqual(pending.map(view => [view.cursor.subscriber_plugin_id, view.cursor.state]), [["920e5488-c8d1-41dc-a336-5bcfd3581a69", "quarantined"]]);
  const told = attention.notifications!.items;
  assert.deepEqual(told.map(notice => [notice.channel_id, notice.from, notice.open?.surface, notice.partition_id]), [["upkeep", "Git", "market", project.project_id]], "the held delivery, and only it");
  assert.deepEqual((await home.web.get<Attention>(`${base}/api/attention`)).notifications?.items.map(notice => notice.notification_id), told.map(notice => notice.notification_id), "reading again tells nothing new");
  const { cursor, event: held, subscriber_manifest_digest } = pending[0]!;
  await home.web.post(`${base}/api/plugins/runtime/events/recover`, { subscriber_plugin_id: cursor.subscriber_plugin_id, source_plugin_id: cursor.source_plugin_id, event_type_id: cursor.event_type_id,
    type_version: cursor.type_version, event_id: held!.event_id, expected_install_id: cursor.subscriber_install_id, expected_generation: cursor.subscriber_generation, expected_manifest_digest: subscriber_manifest_digest!, decision: "skip" });
  assert.deepEqual((await home.web.get<Attention>(`${base}/api/attention`)).notifications?.items, [], "over once none waits");
  const { observed_event_cursor } = await home.web.get<{ observed_event_cursor: number }>(`${base}/api/board/cursor`);
  assert.equal(attention.board_cursor, observed_event_cursor);
  assert.equal(attention.background_tasks, null);
});

const NONE: PersonNotifications = { items: [], put_off: [] };

/** The route alone over loopback, with readers the test controls. */
async function serveAttention(t: TestContext, sources: AttentionSources) {
  const server = createServer((request, response) => {
    void handleAttentionHttp(request, response, new URL(request.url ?? "/", "http://127.0.0.1"), sources).then(handled => {
      if (!handled) { response.statusCode = 404; response.end(); }
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return async (path = "/api/attention"): Promise<Attention> => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`);
    assert.equal(response.status, 200);
    return await response.json() as Attention;
  };
}

// QA-022: each part keeps to its own reader. One that throws, or whose answer is refused, is null; the other three stay exact.
test("W4-10-01 QA-022 a reader that fails nulls only its own part of the attention read", async t => {
  const tasks: HomeBackgroundTasksReadResult = { tasks: [], issues: [{ project_id: "project-a", source: null, code: "actions.execution_failed" }] };
  const told = (surface: string | null) => ({ items: [], put_off: [], paused: { rule_id: String(surface), until: "2026-12-24T00:00:00.000Z" } });
  const table = { tasks: [{ id: "task-1" }], issues: [] }, line = { events: [{ id: "event-1" }], table, issues: [] };
  let lineReads = 0;
  const exact: Attention = { background_tasks: tasks, notifications: told(builtinPluginUuid("todo")), board_cursor: 41, line, tasks: table };
  const failing = { current: null as keyof Attention | null, rejects: false };
  const fail = (part: keyof Attention) => failing.current === part && (failing.rejects ? "rejects" : "throws");
  const answer = <T>(part: keyof Attention, value: T): T | Promise<T> => {
    const how = fail(part);
    if (how === "throws") throw new Error(`${part} 读不到`);
    return how === "rejects" ? Promise.reject(new Error(`${part} 读不到`)) : value;
  };
  // A reader that throws does so before it hands back a promise; one that rejects hands back a promise that fails.
  const read = await serveAttention(t, {
    backgroundTasks: () => answer("background_tasks", tasks),
    notifications: surface => Promise.resolve(answer("notifications", told(surface))),
    boardCursor: () => answer("board_cursor", 41) as number,
    mainline: { line: () => { lineReads++; return Promise.resolve(answer("line", line)); } },
  });
  assert.deepEqual(await read(`/api/attention?surface=${builtinPluginUuid("todo")}`), exact);
  // N42: the task panel's table is the one the line was placed with; one read of the line answers both.
  assert.equal(lineReads, 1, "the line is read once for the line and the task panel");
  assert.deepEqual((await read()).notifications, told(null), "no surface asked about is none in front");
  const logs: HostLogEntry[] = [];
  t.after(captureHostLog(logs));
  for (const part of (Object.keys(exact) as Array<keyof Attention>).filter(name => name !== "tasks")) {
    for (const rejects of part === "board_cursor" ? [false] : [false, true]) {
      failing.current = part; failing.rejects = rejects;
      // The task table comes with the line: an unreadable line leaves the panel with what it last showed, too.
      assert.deepEqual(await read(`/api/attention?surface=${builtinPluginUuid("todo")}`), { ...exact, [part]: null, ...(part === "line" ? { tasks: null } : {}) }, `${part} ${rejects ? "rejected" : "threw"}: only it is null`);
    }
  }
  const partLogs = logs.filter(entry => entry.area === "attention" && entry.event === "part_failed");
  assert.deepEqual(partLogs.map(entry => entry.fields?.part).sort(), ["background_tasks", "board_cursor", "line", "notifications"], "each failing attention reader logs once until it recovers");
  failing.current = null;
  assert.deepEqual(await read(`/api/attention?surface=${builtinPluginUuid("todo")}`), exact, "a reader that answers again is read again");
});

test("W4-10-01 QA-022 where a page has no plugins, no board or no line, those parts answer none, not a failure", async t => {
  const read = await serveAttention(t, { backgroundTasks: () => ({ tasks: [], issues: [] }), notifications: async () => NONE });
  assert.deepEqual(await read(), { background_tasks: { tasks: [], issues: [] }, notifications: NONE, board_cursor: null, line: null, tasks: null });
  // A plugin's page is given no mainline reader (mainline-http.ts): the line and the tasks are null for it, the rest answers.
  const plugin = await serveAttention(t, { notifications: async () => NONE, mainline: null });
  assert.deepEqual(await plugin(), { background_tasks: null, notifications: NONE, board_cursor: null, line: null, tasks: null });
});

// WLN-27 (user decision 2026-11-15): the page reads again on the Host's word that something it shows may have changed, not on a
// beat. The word carries nothing; a project's page hears its own project's changes and those of no one project, the Home page all.
test("WLN-27 the attention stream says changed once on opening and on each change of its own, and lets go when the page goes", async t => {
  const projectA = `wln27-a-${randomUUID()}`, projectB = `wln27-b-${randomUUID()}`;
  let listening = 0;
  const counted = (project: string | null): Parameters<typeof serveShellEvents>[2] => ({ subscribe(_cursor, listener) {
    listening++;
    let seq = 0;
    const send = () => listener({ seq: ++seq, kind: "attention", partition_id: project }, () => true, "fixture:" + seq);
    const off = onAttentionChangeOf(changed => { if (project === null || changed === null || changed === project) send(); }); send();
    return () => { off(); listening--; };
  } });
  const page = await serveAttentionStream(t, counted(projectA));
  const homePage = await serveAttentionStream(t, counted(null));
  const a = await page.open(), home = await homePage.open();
  await a.next("the stream opens with a word, so a page that comes back reads at once");
  await home.next("the Home page's too");
  attentionChanged(projectB);
  await home.next("the Home page hears every project's change");
  attentionChanged(projectA);
  await a.next("a change in its own project");
  await home.next("and the Home page hears it too");
  assert.equal(a.heard(), 2, "another project's change said nothing to this project's page");
  // A journal event of the project is a change of it (the Host's modules and plugins write through the journal).
  const db = openTestSqlite(":memory:");
  const journal = new LocalSqliteJournal(db as unknown as ConstructorParameters<typeof LocalSqliteJournal>[0]);
  db.exec(`CREATE TABLE project_root (project_id TEXT PRIMARY KEY); INSERT INTO project_root VALUES ('${projectA}');`);
  db.exec(LOCAL_JOURNAL_SCHEMA_SQL);
  journal.appendEvent({ eventId: randomUUID(), projectId: projectA, actorId: "web-user", type: "test.changed", objectType: "test", objectId: "o1", reason: "", payload: null, at: new Date().toISOString() });
  await a.next("a journal event of its project");
  attentionChanged(null);
  await a.next("a change of no one project (the Assistant's store) reaches every page");
  // Two changes in one turn are one word.
  attentionChanged(projectA); attentionChanged(projectA);
  await a.next("the changes of one turn");
  await pause(30);
  const before = a.heard();
  await pause(30);
  assert.equal(a.heard(), before, "said once for the turn");
  a.close(); home.close();
  for (let i = 0; i < 100 && listening; i++) await pause(10);
  assert.equal(listening, 0, "a page that goes stops hearing");
});

// WLN-27: a plugin's transaction that changes no row is no change (each word is one more read of every open page). A transaction that writes a row is one.
test("WLN-27 a plugin library transaction says changed only when it changed a row", async t => {
  const root = await mkdtemp(join(tmpdir(), "wln27-library-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scope = partitionPluginScope(root, DEMO_PROJECT_ID, scheduleManifest.plugin_uuid, "wln27");
  await mkdir(scope.root, { recursive: true });
  const library = openPartitionPluginDatabase(scope, root, scheduleManifest, () => {}, { install_id: "wln27", installation_generation: "1" });
  t.after(() => { library.close(); });
  let heard = 0;
  const stop = onAttentionChangeOf(changed => { if (changed === null || changed === DEMO_PROJECT_ID) heard++; });
  t.after(stop);
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  await library.client.transaction(tx => tx.run("UPDATE schedule_tasks SET title=title WHERE task_id=?", ["no-such-task"]));
  await settle();
  assert.equal(heard, 0, "a transaction that touched no row");
  await library.client.transaction(tx => tx.run("INSERT INTO schedule_tasks(task_id, title, instructions, run_at, enabled, created_at, updated_at) VALUES (?, 't', 'i', '2027-01-01T00:00:00.000Z', 0, '', '')", ["wln27"]));
  await settle();
  assert.equal(heard, 1, "a transaction that wrote a row");
});

/** The stream route alone over loopback: `open` reads its `changed` words as they come. */
test("91-2: hints for a page that is not reading are not queued; once it reads it gets one reset in their place", () => {
  const request = new IncomingMessage(new Socket()), response = new ServerResponse(request);
  const written: string[] = [];
  let full = false;
  Object.defineProperty(response, "writableNeedDrain", { get: () => full });
  response.write = ((data: string) => { written.push(data); return true; }) as typeof response.write;
  response.flushHeaders = () => {};
  let send!: (seq: number) => void;
  serveShellEvents(request, response, { subscribe(_cursor, listener) {
    send = seq => listener({ seq, kind: "attention", partition_id: null }, () => true, "fixture:" + seq);
    return () => {};
  } }, () => true);
  send(1);
  full = true;
  send(2); send(3);
  assert.equal(written.length, 1, "nothing is written while the page's buffer is full");
  full = false;
  response.emit("drain");
  assert.deepEqual(written.map(data => /^event: (.+)$/m.exec(data)?.[1]), ["attention", "reset"]);
  assert.match(written[1]!, /^id: fixture:3$/m, "the reset takes the place of the last hint dropped");
  send(4);
  assert.equal(written.length, 3, "after the reset, hints flow again");
});

test("STF-10 C-11 a transfer hint reaches only readable partitions, is never replayed, and one dropped for a slow page asks for no reading again", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t, { host: { overviewProjectAccess: (caller, id) => caller.actor_id === LOCAL_PERSON_ACTOR_ID && id === first } });
  const first: string = (await home.createProject("First")).project_id, second = (await home.createProject("Second")).project_id;
  const bus = pluginPagesFor(home.home).events, hint = { from: { kind: "plugin", plugin_id: PAGES_PLUGIN_ID }, to: { kind: "plugin", plugin_id: builtinPluginUuid("todo") } } as const;
  const cursor = bus.cursor;
  bus.transferHint(first, hint); bus.directory(first);
  const control = new AbortController(); t.after(() => control.abort());
  const response = await fetch(home.origin + "/api/events", { signal: control.signal,
    headers: { origin: home.origin, "x-molis-work-control-token": home.controlToken, "last-event-id": cursor } });
  bus.transferHint(second, hint); bus.transferHint(first, hint); bus.directory(first);
  const frames = await shellFramesThrough(response, Number(bus.cursor.split(":")[1]));
  assert.deepEqual(frames.filter(frame => frame.kind !== "attention").map(frame => [frame.kind, "partition_id" in frame ? frame.partition_id : null]),
    [["directory", first], ["transfer_hint", first], ["directory", first]], "the one before the page came is not shown late, the other project's is not sent");
  const sent = frames.find(frame => frame.kind === "transfer_hint")!;
  assert.deepEqual(Object.keys(sent).sort(), ["hint", "kind", "partition_id", "seq"], "ids only: nothing of what moved");

  const request = new IncomingMessage(new Socket()), slow = new ServerResponse(request), written: string[] = [];
  let full = false, push!: (frame: ShellEventFrame) => void;
  Object.defineProperty(slow, "writableNeedDrain", { get: () => full });
  slow.write = ((data: string) => { written.push(data); return true; }) as typeof slow.write;
  slow.flushHeaders = () => {};
  serveShellEvents(request, slow, { subscribe(_cursor, listener) { push = frame => listener(frame, () => true, "fixture:" + frame.seq); return () => {}; } }, () => true);
  full = true;
  push({ seq: 1, kind: "transfer_hint", partition_id: first, hint });
  full = false; slow.emit("drain");
  assert.deepEqual(written, [], "no reset for a picture");
});

async function serveAttentionStream(t: TestContext, events: Parameters<typeof serveShellEvents>[2]) {
  const server = createServer((request, response) => serveShellEvents(request, response, events, () => true));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    async open(after?: string) {
      const control = new AbortController();
      const response = await fetch(`http://127.0.0.1:${address.port}/api/events`, { signal: control.signal, headers: after === undefined ? {} : { "last-event-id": String(after) } });
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/);
      let count = 0, consumed = 0, buffer = "";
      const frames: { id: string; event: import("@molis-ai/molis-work-contracts/platform/shell-events").ShellEventFrame }[] = [];
      void (async () => {
        const reader = response.body!.getReader(), decoder = new TextDecoder();
        try { for (;;) { const part = await reader.read(); if (part.done) break; buffer += decoder.decode(part.value, { stream: true });
          for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) { const block = buffer.slice(0, end); buffer = buffer.slice(end + 2);
            const data = block.split("\n").find(line => line.startsWith("data: "));
            if (data) { const event = JSON.parse(data.slice(6)); frames.push({ id: /^id: (.+)$/m.exec(block)?.[1] ?? "", event }); if (event.kind === "attention") count++; } } } }
        catch { /* closed */ }
      })();
      return {
        heard: () => count,
        async frame() {
          for (let i = 0; i < 200 && !frames.length; i++) await pause(5);
          const next = frames.shift(); assert.ok(next, "an SSE frame arrived"); assert.match(next.id, new RegExp("^.+:" + next.event.seq + "$"));
          return next.event;
        },
        async next(what: string) { for (let i = 0; i < 200 && count <= consumed; i++) await pause(5); assert.ok(count > consumed, what); consumed = count; },
        close: () => control.abort(),
      };
    },
  };
}

// 56-1 BL-attention-404-by-code: the Host says a project is gone with the catalog's own code, on the read and on the project's stream,
// so an open page can tell it from a 404 that is not about the project (a Host starting again) and stop only on it.
test("56-1 BL-attention-404-by-code a deleted or unknown project answers its attention read and stream with catalog.project_not_found", async t => {
  const home = await openTestHome(t);
  const project = await home.createProject("Attention Gone");
  const base = `/projects/${encodeURIComponent(project.project_id)}`;
  await home.web.get(`${base}/api/attention`);
  const live = home.origin + base + "/api/events";
  assert.equal((await fetch(live, { redirect: "manual" })).status, 403);
  const refused = await fetch(live, { redirect: "manual", headers: { origin: home.origin, "x-molis-work-control-token": "wrong-token" } });
  assert.equal(refused.status, 403);
  const canonical = await fetch(live, { redirect: "manual", headers: { origin: home.origin, "x-molis-work-control-token": home.controlToken } });
  assert.deepEqual([canonical.status, canonical.headers.get("location")], [307, "/api/events"]);
  await home.web.post(`/api/settings/projects/${encodeURIComponent(project.project_id)}/delete`, { delete_confirmed: true, idempotency_key: "bl-attention-404-by-code" });
  for (const path of [`${base}/api/attention`, `${base}/api/events`, "/projects/never-was/api/attention", "/projects/never-was/api/events"]) {
    await assert.rejects(home.web.get(path), (error: { status?: number; code?: string }) => {
      assert.deepEqual([error.status, error.code], [404, "catalog.project_not_found"], path);
      return true;
    });
  }
  // The Home's own read is not a project's, and still answers.
  assert.ok((await home.web.get<Attention>("/api/attention")).notifications);
});

async function shellFramesThrough(response: Response, last: number): Promise<ShellEventFrame[]> {
  const reader = response.body!.getReader(), decoder = new TextDecoder(), frames: ShellEventFrame[] = [];
  let buffer = "";
  try {
    while (!frames.some(frame => frame.seq === last)) {
      const chunk = await reader.read();
      assert.equal(chunk.done, false);
      buffer += decoder.decode(chunk.value, { stream: true });
      for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
        const block = buffer.slice(0, end); buffer = buffer.slice(end + 2);
        const data = block.split("\n").find(line => line.startsWith("data: "));
        if (data) frames.push(JSON.parse(data.slice(6)));
      }
    }
    return frames;
  } finally { reader.releaseLock(); }
}

test("X1-02 C-11 the shell sends only readable partitions on replay and after a live access change", { timeout: 60_000 }, async t => {
  const allowed = new Set<string>();
  const home = await openTestHome(t, { host: { overviewProjectAccess: (caller, id) => caller.actor_id === LOCAL_PERSON_ACTOR_ID && allowed.has(id) } });
  const first = (await home.createProject("First")).project_id, second = (await home.createProject("Second")).project_id;
  const bus = pluginPagesFor(home.home).events;
  let seq = 0;
  const stop = bus.subscribe(undefined, frame => { seq = frame.seq; });
  t.after(stop);
  allowed.add(first);
  const cursor = seq;
  bus.directory(second); bus.directory(first);
  const replay = seq;
  const control = new AbortController(); t.after(() => control.abort());
  const response = await fetch(home.origin + "/api/events", { signal: control.signal,
    headers: { origin: home.origin, "x-molis-work-control-token": home.controlToken, "last-event-id": bus.epoch + ":" + cursor } });
  assert.equal(response.status, 200);
  allowed.clear(); allowed.add(second);
  bus.directory(first); bus.directory(second);
  const live = seq, seen: { seq: number; partition: string }[] = [];
  for (const frame of await shellFramesThrough(response, live)) {
    if (frame.kind === "directory") seen.push({ seq: frame.seq, partition: frame.partition_id! });
  }
  assert.deepEqual(seen, [{ seq: replay, partition: first }, { seq: live, partition: second }]);
});

function subjectPublisher(bus: ReturnType<typeof pluginPagesFor>["events"], owner: Parameters<typeof bus.invalidate>[0]) {
  return (subjects: readonly ActionSubject[], revision: string) => {
    const sent = Promise.withResolvers<number>();
    const stop = bus.subscribe(bus.cursor, frame => {
      if (frame.kind === "invalidate" && frame.origin_page === "object-read" && frame.revision === revision) { stop(); sent.resolve(frame.seq); }
    });
    bus.invalidate(owner, { topics: ["self"], subjects, revision }, "object-read");
    return sent.promise;
  };
}

test("X1-02 X1-11 C-11 object grants filter the live stream and history through the publishing installation", async t => {
  const home = await openTestHome(t);
  const first = await home.createProject("Reader's space", [builtinPluginUuid("ppt")]), other = await home.createProject("Other space", [builtinPluginUuid("ppt")]);
  const uuid = "a1be8c16-c50b-45ea-9235-3bc9a4df9e89";
  const deck = async (partition: string) => {
    const { presentation } = await home.web.post<{ presentation: { id: string } }>(`/projects/${partition}/api/plugins/${uuid}/ppt`, { title: "An object" });
    return { kind: "presentation", id: presentation.id };
  };
  const visible = await deck(first.project_id), foreign = await deck(other.project_id);
  const pages = pluginPagesFor(home.home), bus = pages.events, { owner } = pages.refreshOwner(uuid, first.project_id)!;
  const publish = subjectPublisher(bus, owner);
  const replay = await publish([foreign, visible], "mixed-replay");
  await publish([foreign], "denied-replay");
  const control = new AbortController(); t.after(() => control.abort());
  const response = await fetch(home.origin + "/api/events", { signal: control.signal,
    headers: { origin: home.origin, "x-molis-work-control-token": home.controlToken, "last-event-id": bus.epoch + ":" + (replay - 1) } });
  assert.equal(response.status, 200);
  await publish([foreign, visible], "mixed-live");
  await publish([{ kind: "presentation", id: randomUUID() }], "missing-live");
  // Oversize and explicitly empty lists notify this topic without exposing any object identities.
  await publish([{ kind: "presentation", id: "界".repeat(6000) }], "unprovable-live");
  await publish([], "empty-live");
  let marker = 0;
  const stop = bus.subscribe(bus.cursor, frame => { if (frame.kind === "directory") marker = frame.seq; });
  bus.directory(first.project_id); stop();
  const seen = (await shellFramesThrough(response, marker)).flatMap(frame => frame.kind === "invalidate" && frame.origin_page === "object-read"
    ? [[frame.revision, frame.subjects, frame.topics, frame.partition_id]] : []);
  assert.deepEqual(seen, [
    ["mixed-replay", [visible], ["self"], first.project_id], ["mixed-replay", undefined, ["self"], first.project_id],
    ["denied-replay", undefined, ["self"], first.project_id],
    ["mixed-live", [visible], ["self"], first.project_id], ["mixed-live", undefined, ["self"], first.project_id],
    ["missing-live", undefined, ["self"], first.project_id],
    ["unprovable-live", undefined, ["self"], first.project_id], ["empty-live", undefined, ["self"], first.project_id],
  ]);
});

test("X1-11 deleting an open document or naming a kind with no reader still refreshes its topic", () =>
  withPagesHost(async ({ home, bound, ref }) => {
    const { document } = await bound.invoke(pagesActions.create, { title: "Open document" });
    const { document: other } = await bound.invoke(pagesActions.create, { title: "Remaining document" });
    const open = { kind: PAGES_SUBJECT_KIND, id: document.id }, kept = { kind: PAGES_SUBJECT_KIND, id: other.id };
    const pages = pluginPagesFor(home), bus = pages.events;
    const publish = subjectPublisher(bus, pages.refreshOwner(PAGES_PLUGIN_ID, ref.project_id)!.owner);
    const frames: Extract<ShellEventFrame, { kind: "invalidate" }>[] = [];
    const stop = bus.subscribe(bus.cursor, frame => {
      if (frame.kind === "invalidate" && frame.origin_page === "object-read") frames.push(frame);
    });
    try {
      await publish([open], "before-delete");
      await bound.invoke(pagesActions.delete, { id: open.id });
      await publish([open], "deleted");
      const mixed = await publish([open, kept], "mixed");
      await publish([{ kind: "no-reader", id: other.id }], "undeclared");
      assert.deepEqual(frames.map(frame => [frame.revision, frame.subjects]), [
        ["before-delete", [open]], ["deleted", undefined], ["mixed", [kept]], ["mixed", undefined], ["undeclared", undefined],
      ]);
      for (const frame of frames) assert.deepEqual([frame.topics, frame.partition_id, frame.plugin_uuid], [["self"], ref.project_id, PAGES_PLUGIN_ID]);
      const replay: ShellEventFrame[] = [];
      bus.subscribe(bus.epoch + ":" + mixed, frame => replay.push(frame))();
      assert.deepEqual(replay, frames.slice(3), "resuming after the scoped frame still delivers the whole-topic frame");
    } finally { stop(); }
  }));

test("X1-02 X1-09 C-09 one held object proof leaves other frames live and rechecks each receiver before writing", async t => {
  const home = await mkdtemp(join(tmpdir(), "shell-object-read-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const events = pluginPagesFor(home).events;
  function connect(allowed: () => boolean) {
    const request = new IncomingMessage(new Socket()), response = new ServerResponse(request);
    const frames: ShellEventFrame[] = [];
    t.mock.method(response, "write", (chunk: string) => { frames.push(JSON.parse(chunk.split("data: ")[1]!)); return true; });
    serveShellEvents(request, response, events, id => id === "other" || allowed());
    const close = () => { response.emit("close"); request.destroy(); };
    t.after(close);
    return { frames, close };
  }
  let allowed = true, reads = 0;
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  t.after(events.bindSubjectReader(async frame => {
    reads++;
    if (frame.partition_id === "first") { entered.resolve(); await finish.promise; return frame.subjects!.slice(0, 1); }
    return frame.subjects!;
  }));
  const kept = connect(() => true), revoked = connect(() => allowed), closed = connect(() => true);
  const owner = { plugin_uuid: randomUUID(), provider_id: "test", partition_id: "first", current: () => true };
  const peer = { ...owner, plugin_uuid: randomUUID(), partition_id: "other" };
  const slow = Promise.withResolvers<void>(), fast = Promise.withResolvers<void>();
  t.after(events.subscribe(events.cursor, frame => { if (frame.kind === "invalidate") (frame.plugin_uuid === peer.plugin_uuid ? fast : slow).resolve(); }));
  const readable = { kind: "note", id: "readable" };
  events.invalidate(owner, { subjects: [readable, { kind: "note", id: "private" }] });
  await entered.promise;
  events.directory("other");
  events.invalidate(peer, { subjects: [{ kind: "note", id: "peer" }] });
  await fast.promise;
  const ready = ["attention", "directory", "invalidate"];
  for (const connection of [kept, revoked, closed]) assert.deepEqual(connection.frames.map(f => f.kind), ready);
  allowed = false; closed.close(); finish.resolve();
  await slow.promise;
  assert.deepEqual(kept.frames.map(f => f.kind), [...ready, "invalidate", "invalidate"]);
  assert.deepEqual(kept.frames.slice(ready.length).map(f => f.kind === "invalidate" && [f.partition_id, f.subjects]),
    [["first", [readable]], ["first", undefined]]);
  assert.deepEqual(revoked.frames.map(f => f.kind), ready);
  assert.deepEqual(closed.frames.map(f => f.kind), ready);
  const replay: ShellEventFrame[] = [];
  events.subscribe(events.epoch + ":" + kept.frames[1]!.seq, frame => replay.push(frame))();
  assert.deepEqual(replay, kept.frames.slice(2));
  assert.equal(reads, 2, "one proof per publication, including live fan-out and replay");
});

test("X1-11 topics, revision and subjects share the replay budget and preserve every matching topic", async t => {
  const home = await mkdtemp(join(tmpdir(), "shell-topic-budget-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const events = pluginPagesFor(home).events, frames: ShellEventFrame[] = [];
  const owner = { plugin_uuid: randomUUID(), provider_id: "test", partition_id: "p", current: () => true };
  const topics = Array.from({ length: 120 }, (_, i) => "view:" + i + "界".repeat(60));
  t.after(events.subscribe(undefined, frame => frames.push(frame)));
  for (const target of [
    { topics, revision: "x".repeat(16000), subjects: [{ kind: "private", id: "never published" }] },
    { topics: ["mainline"], revision: "界".repeat(6000) },
    { topics: ["badges"], subjects: [] },
    { topics: ["view:notes"], subjects: [{ kind: "note", id: "no-bound-reader" }] },
  ]) {
    events.invalidate(owner, target);
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  const notices = frames.filter(f => f.kind === "invalidate");
  assert.deepEqual(notices.flatMap(frame => frame.topics), [...topics, "mainline", "badges", "view:notes"]);
  for (const { topics, subjects, revision, partition_id } of notices) {
    assert.equal(partition_id, "p"); assert.equal(subjects, undefined);
    assert.ok(Buffer.byteLength(JSON.stringify({ topics, subjects, revision })) <= 16 * 1024);
  }
  const replay: ShellEventFrame[] = [];
  events.subscribe(events.epoch + ":0", frame => replay.push(frame))();
  assert.deepEqual(replay, notices);
});

test("X1-02 a cursor from a previous Host start resets even when its sequence is in the new history", async t => {
  const home = await mkdtemp(join(tmpdir(), "shell-host-epoch-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const events = pluginPagesFor(home).events;
  const stopFirst = events.bindSubjectReader(async () => []);
  events.attention("p");
  let cursor = "";
  events.subscribe(undefined, (_, __, id) => { cursor = id; })();
  stopFirst();
  t.after(events.bindSubjectReader(async () => []));
  events.directory("p");
  const seen: ShellEventFrame[] = [];
  t.after(events.subscribe(cursor, frame => seen.push(frame)));
  events.attention("p");
  assert.deepEqual(seen, [{ kind: "reset", seq: 1 }, { kind: "attention", partition_id: "p", seq: 2 }]);
});

test("X1-02 Last-Event-ID replays retained frames and a missed window produces one reset followed by live frames", async t => {
  const home = await mkdtemp(join(tmpdir(), "events-ring-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bus = pluginPagesFor(home).events, route = await serveAttentionStream(t, bus);
  const initial = await route.open(); t.after(initial.close);
  assert.deepEqual(await initial.frame(), { kind: "attention", partition_id: null, seq: 0 });
  bus.attention("one"); const cursor = (await initial.frame()).seq; initial.close();
  bus.attention("two"); bus.directory("three");
  const resumed = await route.open(bus.epoch + ":" + cursor); t.after(resumed.close);
  assert.deepEqual(await resumed.frame(), { kind: "attention", partition_id: "two", seq: cursor + 1 });
  assert.deepEqual(await resumed.frame(), { kind: "directory", partition_id: "three", seq: cursor + 2 });
  resumed.close();
  for (let i = 0; i < 300; i++) bus.attention("project");
  const gap = await route.open(bus.epoch + ":" + cursor); t.after(gap.close);
  const recovery = await gap.frame(); assert.equal(recovery.kind, "reset");
  bus.attention("back");
  assert.deepEqual(await gap.frame(), { kind: "attention", partition_id: "back", seq: recovery.seq + 1 });
});
