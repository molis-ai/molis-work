import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createLocalCollabService } from "@molis-ai/molis-work-module-local-collab";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { ImMessage, ImMessagePage, ImRoom, ImSearchPage, ImThreadState } from "@molis-ai/molis-work-contracts/services/im";
import type { SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import { pluginPagesFor } from "@molis-ai/molis-work-app-local-host/testing";
import { deferred, serveHomeRuntime } from "./fixtures/home-runtime.js";

async function json<T>(response: Response, status = 200): Promise<T> {
  const value = await response.json();
  assert.equal(response.status, status, JSON.stringify(value));
  return value;
}

/** However busy the machine is, a read has time enough: its three seconds pass twenty times as slowly. Its time is up only where a test says so. */
function readClock(t: TestContext) {
  const now = performance.now.bind(performance), start = now(), wait = globalThis.setTimeout, clock = { up: false };
  t.mock.method(performance, "now", () => start + (now() - start) / 20 + (clock.up ? 60_000 : 0));
  t.mock.method(globalThis, "setTimeout", ((run: () => void, ms?: number, ...given: []) => wait(run, ms === 3_000 ? 60_000 : ms, ...given)) as typeof setTimeout);
  return clock;
}

test("IUI-02 IUI-03 IUI-10 IUI-21 ordered discussion objects belong to the original message and require both current authorities", { timeout: 60_000 }, async t => {
  readClock(t);
  const f = await serveHomeRuntime(t), project = await f.project("Discussion references", [builtinPluginUuid("ppt")]), prefix = "/projects/" + project.project_id;
  const http = (...args: Parameters<typeof f.request>) => f.request(...args).catch(cause => {
    throw new Error("Transport refused " + (args[1]?.method ?? "GET") + " " + args[0], { cause });
  });
  const { projects: listedProjects } = await json<{ projects: Array<{ project_id: string; revision: string }> }>(await http("/api/settings/project-plugins"));
  const pluginsRevision = listedProjects.find(item => item.project_id === project.project_id)?.revision;
  assert.ok(pluginsRevision);
  await json(await http(`/api/settings/projects/${project.project_id}/plugins`, { method: "POST", body: { plugin_id: builtinPluginUuid("goals"), expected_revision: pluginsRevision } }));
  assert.equal((await http(prefix + "/")).status, 200);
  // H13 removed the eight-object cap. Every reference still needs current authority and keeps its original position.
  const names = Array.from({ length: 9 }, (_, index) => "Discussion object " + index);
  const subjects: { kind: string; id: string }[] = [];
  for (const title of names) {
    const { goal } = await json<{ goal: { goal_id: string } }>(await http(prefix + "/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals",
      { method: "POST", body: { title, outcome: title, idempotency_key: randomUUID() } }), 201);
    subjects.push({ kind: "goal", id: goal.goal_id });
  }
  const openSession = async (name: string) => {
    const session = await http("/im/api/session", { authorized: false });
    const cookie = session.headers.get("set-cookie")!.split(";")[0]!;
    const response = await http("/im/api/session", { method: "POST", authorized: false, headers: { cookie }, body: { client_id: randomUUID(), display_name: name } });
    const { member } = await json<{ member: { id: string } }>(response);
    return { cookie, id: member.id };
  };
  const owner = await openSession("Owner"), guest = await openSession("Guest");
  const post = (path: string, body: unknown, cookie = owner.cookie, authorized = true) => http(path, { method: "POST", body, headers: { cookie, connection: "close" }, authorized });
  const get = (path: string, cookie = owner.cookie) => http(path, { headers: { cookie, connection: "close" }, authorized: false });
  await json(await post(prefix + "/api/im/connect", {}));
  const { room } = await json<{ room: ImRoom }>(await post("/im/api" + prefix + "/room", {}, owner.cookie, false));
  const base = "/im/api/rooms/" + room.id, messages = base + "/messages", surfaces = base + "/surfaces";
  // An invited participant keeps normal chat access, even when their request also carries the local workbench credential.
  const db = openTestSqlite(join(f.home, "server", "server.sqlite"));
  t.after(() => db.close());
  db.prepare("INSERT INTO mw_access VALUES (?,?,'editor')").run(project.project_id, guest.id);
  const searchQuery = "Find the full project  note\n".repeat(14) + "last line";
  const searchCall = t.mock.method(f.host, "surfaceSearch", async (_reference: LocalHostProjectReference, query: string) => {
    assert.equal(query, searchQuery);
    return { items: [], more: false };
  });
  assert.deepEqual(await json(await post(surfaces, { query: `  ${searchQuery}  ` })), { items: [], more: false });
  assert.equal(searchCall.mock.callCount(), 1);
  searchCall.mock.restore();
  const request = { client_id: randomUUID(), body: "", subjects };
  await json(await post(messages, request, owner.cookie, false), 403);
  await json(await post(messages, request, guest.cookie), 403);
  await json(await post(messages, { ...request, subjects: subjects[0] }), 400);
  await json(await post(messages, { ...request, subjects: [{ ...subjects[0], title: "forged" }] }), 400);
  await json(await post(messages, { ...request, subjects: [subjects[0], { kind: "goal", id: "not-readable" }] }), 404);
  assert.equal((db.prepare("SELECT count(*) AS n FROM im_messages").get() as { n: number } | undefined)?.n, 0, "invalid objects cannot leave a partially written message");
  const send = (body: unknown, path = messages) => post(path, body).then(response => json<{ message: ImMessage }>(response));
  const { message } = await send(request);
  const replay = await send({ ...request, subjects: [...subjects, subjects[0]] });
  assert.equal(replay.message.id, message.id);
  await json(await post(messages, { ...request, subjects: [...subjects].reverse() }), 409);
  await json(await post(messages, { ...request, body: "changed" }), 409);
  assert.equal(message.body, "");
  assert.equal(Object.hasOwn(message, "subjects"), false);

  const longBody = "ordered words\r\n" + "  continued\n\n".repeat(1_000) + "end";
  const duplicate = await send({ client_id: randomUUID(), body: `  ${longBody}  `, subjects: [subjects[4], subjects[1], subjects[4]] });
  assert.equal(duplicate.message.body, longBody);
  const quote = await send({ client_id: randomUUID(), body: "a quote", quote_id: message.id });
  const topicBody = "First topic post\r\n" + "  discussion\n\n".repeat(1_000) + "end";
  const thread = await json<ImThreadState>(await post(base + "/threads", { client_id: randomUUID(), title: "A real topic", body: topicBody, subjects: [subjects[2]] }));
  const replies = await json<ImMessagePage>(await get(base + "/threads/" + thread.thread.id + "/messages"));
  assert.equal(replies.messages.length, 1);
  assert.equal(replies.messages[0]?.body, topicBody);
  const share = await send({ client_id: randomUUID(), message_id: replies.messages[0]!.id }, base + "/threads/" + thread.thread.id + "/share");
  assert.equal(quote.message.quoted_message?.id, message.id);
  assert.equal(share.message.shared_reply?.message_id, replies.messages[0]!.id);
  const facts = db.prepare<[string], { subjects_json: string }>("SELECT subjects_json FROM im_messages WHERE id=?");
  assert.deepEqual(JSON.parse(facts.get(duplicate.message.id)!.subjects_json), [subjects[4], subjects[1]]);
  assert.equal(facts.get(quote.message.id)?.subjects_json, "[]");
  assert.equal(facts.get(share.message.id)?.subjects_json, "[]");
  const history = await json<ImMessagePage>(await get(messages + "?limit=2", guest.cookie));
  assert.equal(history.has_more, true);
  assert.equal(JSON.stringify(history).includes(subjects[0]!.id), false);
  const search = await json<ImSearchPage>(await get(base + "/search?q=ordered", guest.cookie));
  assert.equal(search.items[0]?.id, duplicate.message.id);
  assert.equal(JSON.stringify(search).includes(subjects[4]!.id), false);

  const ask = { views: [{ message_id: message.id, part: "message" }, { message_id: quote.message.id, part: "quote", expanded: true },
    { message_id: share.message.id, part: "share" }, { message_id: duplicate.message.id, part: "message" }] };
  await json(await post(surfaces, ask, owner.cookie, false), 403);
  await json(await post(surfaces, ask, guest.cookie), 403);
  const display = await json<SurfaceHomeDisplay>(await post(surfaces, ask));
  assert.deepEqual(display.groups[0]?.items.map(item => item.subject), subjects.slice(0, 6));
  assert.equal(display.groups[0]?.overflow?.count, subjects.length - 6);
  assert.deepEqual(display.groups[1]?.items.map(item => item.subject), subjects);
  assert.deepEqual(display.groups[2]?.items.map(item => item.subject), [subjects[2]]);
  assert.deepEqual(display.groups[3]?.items.map(item => item.subject), [subjects[4], subjects[1]]);
  assert.equal(display.display.rows.length, subjects.length, "shared display fields are returned once per object in the whole batch");
  assert.deepEqual(display.display.rows.map(row => row.read.state === "ok" && row.read.values?.title), names);
  const record = display.display.rows[0]!;
  const click = { views: [ask.views[0]], click: { owner_plugin_id: record.owner, target: { kind: "object", subject: record.subject, installation: record.installation } } };
  const opened = await json<{ item_id: string }>(await post(surfaces, click));
  assert.equal(opened.item_id, subjects[0]!.id);
  await json(await post(surfaces, { ...click, views: [{ message_id: duplicate.message.id, part: "quote" }] }), 409);
  // A draft asks what it brings along is called now, by the same proof as sending it, and under the same authorities.
  const held = { objects: [subjects[3], subjects[1], { kind: "goal", id: "not-readable" }] };
  const { items: named } = await json<{ items: { kind: string; id: string; label: string }[] }>(await post(surfaces, held));
  assert.deepEqual(named.map(({ kind, id, label }) => ({ kind, id, label })), [3, 1].map(index => ({ ...subjects[index]!, label: names[index] })));
  await json(await post(surfaces, held, owner.cookie, false), 403);
  await json(await post(surfaces, held, guest.cookie), 403);
  await json(await post(surfaces, { ...held, query: "x" }), 400);

  // IUI-02: PPT owns the title and navigation even without a presentation declaration (Pages added presentation in Batch 39).
  const deckTitle = "Live PPT title for this discussion", privateBody = "PPT notes never sent to the discussion surface";
  // PPT names the deck it changed (113-6); the platform proves that subject with a read-only owner read before the notice goes out.
  // Each wait below lets a write's proof finish before the next step, so it never lands inside a discussion request.
  const events = pluginPagesFor(f.home).events, pptNotices: Array<() => void> = [];
  let pptNoticeCount = 0;
  const stopNotices = events.subscribe(events.cursor, frame => {
    if (frame.kind === "invalidate" && frame.plugin_uuid === "a1be8c16-c50b-45ea-9235-3bc9a4df9e89") { pptNoticeCount++; pptNotices.splice(0).forEach(done => done()); }
  });
  t.after(stopNotices);
  const pptNotice = async (count: number) => { while (pptNoticeCount < count) await new Promise<void>(done => pptNotices.push(done)); };
  const createdDeck = await json<{ presentation: { id: string; version: number } }>(await post(
    prefix + "/api/plugins/a1be8c16-c50b-45ea-9235-3bc9a4df9e89/ppt", { title: deckTitle }));
  await pptNotice(1);
  const deckSubject = { kind: "presentation", id: createdDeck.presentation.id };
  const callLog = f.host.callLog!, recordCall = callLog.record;
  let deckReads = 0, withdraw = false, discussing = 0;
  // A discussion read is one a discussion request makes. The platform proves an invalidation's subjects with the same read-only
  // owner caller (113-6: PPT names the deck it changed), so reads are told apart by whether a discussion request is in flight.
  const discussion = async <T>(request: () => Promise<T>): Promise<T> => { discussing++; try { return await request(); } finally { discussing--; } };
  // Owner-context reads of the same deck by search and project knowledge (BL-im-discussion-iui02-linux-flake).
  let backgroundReads = 0;
  // Where each counted read came from, so a failed count names the caller instead of only the number. The default ten frames end
  // inside the dispatcher, before the reader that made the call, so the stack is taken deeper.
  const readSources: string[] = [];
  const readSource = () => {
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 40;
    try { return String(new Error().stack).split("\n").filter(line => /handleImRequest|im-discussion-surfaces|surface|home-|search|knowledge/u.test(line)).map(line => line.trim()).join(" < "); }
    finally { Error.stackTraceLimit = limit; }
  };
  callLog.record = function (caller, action, outcome) {
    // Discussion's owner proof is read-only. Background work reads the same PPT object at any moment of this window with the
    // owner context. An explicit search reference read or project knowledge catch-up can land between these requests.
    if (caller.project_id === project.project_id && action.capability_id === "ppt.subject.read" && outcome.ok) {
      if (caller.query_only && caller.allowed_effects?.every(effect => effect === "read") && discussing > 0) {
        deckReads++;
        readSources.push(readSource());
        if (withdraw) db.prepare("DELETE FROM mw_access WHERE project_id=? AND member_id=?").run(project.project_id, owner.id);
      } else { backgroundReads++; }
    }
    return recordCall.call(this, caller, action, outcome);
  };
  try {
    // IUI-02: exercise the search owner's real read inside the counting window. A PPT edit invalidates the deck it changed; the
    // platform's proof of that subject finishes before the notice goes out, so it is done before any discussion request starts.
    const { presentation: deck } = await json<{ presentation: { id: string; version: number } }>(await post(
      prefix + "/api/plugins/a1be8c16-c50b-45ea-9235-3bc9a4df9e89/ppt/" + encodeURIComponent(createdDeck.presentation.id), { description: privateBody }));
    await pptNotice(2);
    assert.ok(f.host.search);
    const [reference] = await f.host.search.readReferences(project.project_id, [deckSubject]);
    assert.equal(reference?.label, deckTitle);
    assert.ok(backgroundReads >= 1);
    assert.equal(deckReads, 0, "a background owner read of the deck is not a discussion read: " + readSources.join(" || "));
    const posted = await discussion(() => send({ client_id: randomUUID(), body: "", subjects: [deckSubject] }));
    assert.equal(deckReads, 1, "the send transaction proved the original object once: " + readSources.join(" || "));
    const quoted = await discussion(() => send({ client_id: randomUUID(), body: "PPT quote", quote_id: posted.message.id }));
    const views = [{ message_id: posted.message.id, part: "message" }, { message_id: quoted.message.id, part: "quote" }];
    const read = await discussion(async () => json<SurfaceHomeDisplay>(await post(surfaces, { views })));
    assert.equal(deckReads, 2, "original and quote share one owner read: " + readSources.join(" || "));
    assert.deepEqual(read.groups.map(group => group.items.map(item => [item.subject, item.owner_plugin_id, item.fields, item.actions])),
      views.map(() => [[deckSubject, "a1be8c16-c50b-45ea-9235-3bc9a4df9e89", [], [{ ref: "open", primary: false }]]]));
    assert.equal(read.display.rows.length, 1);
    const row = read.display.rows[0]!;
    assert.equal(row.fallback, true);
    assert.deepEqual(row.read, { state: "ok", revision: String(deck.version), values: { title: deckTitle } });
    assert.match(read.display.owners[row.owner]!.name, /PPT|演示稿/u);
    assert.doesNotMatch(JSON.stringify(read), new RegExp(privateBody, "u"));
    const open = { views: [views[0]], click: { owner_plugin_id: row.owner,
      target: { kind: "object", subject: row.subject, installation: row.installation } } };
    const opened = await discussion(async () => json<{ owner_plugin_id: string; shell_key: string; item_id: string; installation: unknown }>(await post(surfaces, open)));
    assert.deepEqual([opened.owner_plugin_id, opened.shell_key, opened.item_id, opened.installation], [row.owner, builtinPluginUuid("ppt"), deck.id, row.installation]);
    assert.equal(deckReads, 3, "the click reuses the current request's fresh proof: " + readSources.join(" || "));
    const count = (db.prepare("SELECT count(*) AS n FROM im_messages").get() as { n: number } | undefined)?.n;
    withdraw = true;
    const denied = await discussion(() => post(messages, { client_id: randomUUID(), body: "", subjects: [deckSubject] }));
    assert.equal(deckReads, 4, "the refused send proved the object once more: " + readSources.join(" || "));
    assert.ok(!denied.ok);
    assert.doesNotMatch(await denied.text(), new RegExp(deckTitle + "|" + privateBody + "|" + deck.id, "u"));
    assert.equal((db.prepare("SELECT count(*) AS n FROM im_messages").get() as { n: number } | undefined)?.n, count);
  } finally {
    callLog.record = recordCall;
    if (withdraw) db.prepare("INSERT OR IGNORE INTO mw_access VALUES (?,?,'owner')").run(project.project_id, owner.id);
  }

  createLocalCollabService({ directory: join(f.home, "server") }).close();
  const reopened = openTestSqlite(join(f.home, "server", "server.sqlite"));
  try {
    assert.deepEqual(JSON.parse((reopened.prepare("SELECT subjects_json FROM im_messages WHERE id=?").get(message.id) as { subjects_json: string }).subjects_json), subjects);
    assert.equal((reopened.prepare("PRAGMA user_version").get() as { user_version: number } | undefined)?.user_version, 1);
  } finally { reopened.close(); }
  const log = f.host.callLog!, original = log.record;
  let withdrawn = false;
  log.record = function (caller, action, outcome) {
    if (!withdrawn && action.capability_id === "goals.presentation.values" && outcome.ok) {
      withdrawn = true;
      db.prepare("DELETE FROM mw_access WHERE project_id=? AND member_id=?").run(project.project_id, owner.id);
    }
    return original.call(this, caller, action, outcome);
  };
  try {
    const count = (db.prepare("SELECT count(*) AS n FROM im_messages").get() as { n: number } | undefined)?.n;
    const refused = await post(messages, { client_id: randomUUID(), body: "", subjects: [subjects[0]] });
    assert.ok(withdrawn);
    assert.ok(!refused.ok, await refused.text());
    assert.equal((db.prepare("SELECT count(*) AS n FROM im_messages").get() as { n: number } | undefined)?.n, count, "withdrawal during owner values stops the original message transaction");
  } finally { log.record = original; }

  db.prepare("INSERT INTO mw_access VALUES (?,?,'owner')").run(project.project_id, owner.id);
  const surface = f.host.surfacePosition;
  const pauseDisplay = () => {
    const entered = deferred(), release = deferred();
    const paused: typeof surface = (reference, request, prefix, signal, source, use, discussion, slot) =>
      surface(reference, request, prefix, signal, source, async position => {
        entered.resolve(); await release.promise;
        return use(position);
      }, discussion, slot);
    Object.defineProperty(f.host, "surfacePosition", { value: paused, configurable: true });
    return { ready: entered.promise, resume() { Object.defineProperty(f.host, "surfacePosition", { value: surface }); release.resolve(); } };
  };
  const webPage = await http(prefix + "/", { authorized: false, headers: { connection: "close" } });
  assert.equal(webPage.status, 200);
  const proof = /<meta name="molis-work-page-session" content="([^"]+)"/.exec(await webPage.text())?.[1];
  const webCookie = webPage.headers.getSetCookie().find(cookie => cookie.startsWith("molis-work-web-"))?.split(";")[0];
  assert.ok(proof && webCookie);
  const browserHeaders = { cookie: owner.cookie + "; " + webCookie, "x-molis-work-page-session": proof, connection: "close" };
  assert.equal((await http(surfaces, { method: "POST", headers: browserHeaders, authorized: false, body: ask })).status, 200);
  const webPause = pauseDisplay();
  const lateWeb = http(surfaces, { method: "POST", headers: browserHeaders, authorized: false, body: ask });
  // The existing browser session owner actively closes a response that has not finished when this session is revoked.
  const nothingSent = assert.rejects(lateWeb, error => {
    const transport = error instanceof Error && error.cause instanceof Error ? error.cause.cause : null;
    return !!transport && typeof transport === "object" && "code" in transport && transport.code === "UND_ERR_SOCKET"
      && "socket" in transport && !!transport.socket && typeof transport.socket === "object" && "bytesRead" in transport.socket && transport.socket.bytesRead === 0;
  });
  try {
    await webPause.ready;
    await json(await http("/api/web-session", { method: "DELETE", headers: browserHeaders, authorized: false }));
  } finally { webPause.resume(); }
  await nothingSent;
  const refusedProof = await http(surfaces, { method: "POST", headers: browserHeaders, authorized: false, body: ask });
  assert.equal(refusedProof.status, 403);
  assert.ok(!(await refusedProof.text()).includes(names[0]!));
  assert.ok(db.prepare("SELECT 1 FROM mw_access WHERE project_id=? AND member_id=?").get(project.project_id, owner.id), "the IM owner is still authorized");

  const originalPause = pauseDisplay();
  const lateOriginal = post(surfaces, { views: [{ message_id: duplicate.message.id, part: "message" }] });
  try {
    await originalPause.ready;
    db.prepare("DELETE FROM im_messages WHERE id=?").run(duplicate.message.id);
  } finally { originalPause.resume(); }
  const disappeared = await lateOriginal;
  assert.equal(disappeared.status, 404);
  assert.ok(!(await disappeared.text()).includes(names[4]!));

  const relationPause = pauseDisplay();
  const lateRelation = post(surfaces, { views: [{ message_id: quote.message.id, part: "quote" }] });
  try {
    await relationPause.ready;
    db.prepare("UPDATE im_messages SET quote_id=? WHERE id=?").run(share.message.id, quote.message.id);
  } finally { relationPause.resume(); }
  const changedQuote = await lateRelation;
  assert.equal(changedQuote.status, 404);
  assert.ok(!(await changedQuote.text()).includes(names[0]!));
});

test("S-im-discussion-objects a reference there was no time to read is said to be that, not to be gone; the message waits, and goes out once it is read", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t), project = await f.project("Slow references", [builtinPluginUuid("goals")]), prefix = "/projects/" + project.project_id;
  const { goal } = await json<{ goal: { goal_id: string } }>(await f.request(`${prefix}/api/plugins/${builtinPluginUuid("goals")}/goals`,
    { method: "POST", body: { title: "Launch", outcome: "Launched", idempotency_key: randomUUID() } }), 201);
  const subject = { kind: "goal", id: goal.goal_id };
  const cookie = (await f.request("/im/api/session", { authorized: false })).headers.get("set-cookie")!.split(";")[0]!;
  const post = (path: string, body: unknown) => f.request(path, { method: "POST", body, headers: { cookie, connection: "close" } });
  await json(await post("/im/api/session", { client_id: randomUUID(), display_name: "Owner" }));
  await json(await post(prefix + "/api/im/connect", {}));
  const { room } = await json<{ room: ImRoom }>(await post("/im/api" + prefix + "/room", {}));
  const messages = `/im/api/rooms/${room.id}/messages`, surfaces = `/im/api/rooms/${room.id}/surfaces`;

  // The owner answers, but only after the time for the whole read is up.
  const log = f.host.callLog!, { record } = log, clock = readClock(t);
  let slow = 0;
  log.record = function (caller, action, outcome) {
    if (slow && action.capability_id === "goals.presentation.values" && !--slow) clock.up = true;
    return record.call(this, caller, action, outcome);
  };
  t.after(() => { log.record = record; });
  const slowly = async (path: string, body: unknown, read = 1) => {
    slow = read;
    try { const answer = await post(path, body); assert.ok(clock.up, "the owner was asked"); return answer; } finally { slow = 0; clock.up = false; }
  };

  const message = { client_id: randomUUID(), body: "see this", subjects: [subject] };
  const refused = await json<{ code: string; recovery?: string }>(await slowly(messages, message), 504);
  assert.deepEqual([refused.code, refused.recovery], ["actions.timeout", "retry"]);
  const history = async () => (await json<ImMessagePage>(await f.request(messages, { headers: { cookie, connection: "close" } }))).messages;
  assert.deepEqual(await history(), []);
  const { message: sent } = await json<{ message: ImMessage }>(await post(messages, message));
  // What a draft holds is not called gone either.
  assert.equal((await json<{ code: string }>(await slowly(surfaces, { objects: [subject] }), 504)).code, "actions.timeout");

  const { message: plain } = await json<{ message: ImMessage }>(await post(messages, { client_id: randomUUID(), body: "nothing with it" }));
  const views = { views: [sent, plain].map(({ id }) => ({ message_id: id, part: "message" })) };
  const states = ({ groups }: SurfaceHomeDisplay) => groups.map(({ state, items }) => [state, items.length]);
  assert.deepEqual(states(await json<SurfaceHomeDisplay>(await slowly(surfaces, views))), [["unreadable", 0], ["ok", 0]], "only a message that brings something along has something missing");
  assert.deepEqual(states(await json<SurfaceHomeDisplay>(await slowly(surfaces, views, 2))), [["unreadable", 0], ["ok", 0]], "found in time, and not drawn in time");
  assert.deepEqual(states(await json<SurfaceHomeDisplay>(await post(surfaces, views))), [["ok", 1], ["ok", 0]]);

  // Looked for, found, and not read in time: nobody is told that there is nothing by that name.
  type Found = { items: { label: string }[]; more: boolean };
  const look = async () => json<Found>(await post(surfaces, { query: "Launch" }));
  let found = await look();
  for (let turn = 0; !found.items.length && turn < 100; turn++) { await new Promise(resolve => setTimeout(resolve, 50)); found = await look(); }
  assert.deepEqual(found.items.map(({ label }) => label), ["Launch"]);
  assert.equal((await json<{ code: string }>(await slowly(surfaces, { query: "Launch" }), 504)).code, "actions.timeout");
});
