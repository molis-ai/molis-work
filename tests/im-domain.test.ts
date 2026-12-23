import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openTestSqlite, type SqliteDatabase } from "@molis-ai/molis-work-test-kit/sqlite";
import { createImDomain, ImError, type ImSession, type ImEvents, type ImIdentity } from "../modules/local-collab/src/im/index.js";
import type { ImConclusionPage, ImMember, ImMessagePage, ImMessage, ImRoom, ImRoomState, ImSearchPage, ImThreadState } from "@molis-ai/molis-work-contracts/services/im";

test("a discussion message retains all distinct object references in their supplied order", async () => {
  const { messageSubjects } = await import("../modules/local-collab/src/im/subjects.js");
  const subjects = Array.from({ length: 19 }, (_, i) => ({ kind: "note", id: String(i) }));
  assert.deepEqual(messageSubjects([...subjects, subjects[0]]), subjects);
  assert.throws(() => messageSubjects([...subjects, { kind: "note" }]), { code: "im.invalid_subjects" });
});

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "molis-im-domain-"));
  let db: SqliteDatabase, domain: ReturnType<typeof createImDomain>, server: http.Server, origin = "";
  let failAppend = false, failNotify = false, notifications = 0;
  const boot = async () => {
    db = openTestSqlite(join(directory, "server.sqlite"));
    db.pragma("foreign_keys = ON");
    db.exec(`CREATE TABLE IF NOT EXISTS mw_members(id TEXT PRIMARY KEY, display_name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS mw_projects(id TEXT PRIMARY KEY,title TEXT,owner_id TEXT REFERENCES mw_members(id),scope_json TEXT);
      CREATE TABLE IF NOT EXISTS mw_access(project_id TEXT REFERENCES mw_projects(id),member_id TEXT REFERENCES mw_members(id),role TEXT,PRIMARY KEY(project_id,member_id));
      CREATE TABLE IF NOT EXISTS mw_sessions(id TEXT PRIMARY KEY, member_id TEXT REFERENCES mw_members(id), expires_at INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS mw_events(cursor INTEGER PRIMARY KEY AUTOINCREMENT, scope_kind TEXT NOT NULL,
        scope_id TEXT NOT NULL, kind TEXT NOT NULL, entity_id TEXT NOT NULL, thread_id TEXT);`);
    const active = (session: ImSession) => {
      const current = db.prepare("SELECT * FROM mw_sessions WHERE id = ? AND revoked = 0 AND expires_at > ?").get(session.id, Date.now()) as ImSession | undefined;
      if (!current || current.member_id !== session.member_id) throw new ImError("im.identity.unauthenticated", "会话失效", 401);
    };
    const identity: ImIdentity = {
      member: session => session.member_id ? db.prepare("SELECT id, display_name FROM mw_members WHERE id = ?").get(session.member_id) as ImMember : null,
      requireMember(session) { active(session); const member = this.member(session); if (!member) throw new ImError("im.identity.unauthenticated", "请设置名字", 401); return member; },
      name(session, value) {
        active(session);
        // The real shared Identity uses its own transaction on the connection.
        // This exercises nested SAVEPOINT behavior rather than a no-op stub.
        return db.transaction(() => {
          const member = this.member(session) ?? { id: randomUUID(), display_name: String(value) };
          db.prepare("INSERT INTO mw_members(id, display_name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET display_name=excluded.display_name").run(member.id, value);
          db.prepare("UPDATE mw_sessions SET member_id = ? WHERE id = ?").run(member.id, session.id);
          return { member: { ...member, display_name: String(value) } };
        }).immediate();
      },
    };
    const events: ImEvents = {
      append(event) {
        assert.equal(db.inTransaction, true, "event append shares the business transaction");
        const row = db.prepare("INSERT INTO mw_events(scope_kind, scope_id, kind, entity_id, thread_id) VALUES (?, ?, ?, ?, ?)")
          .run(event.scopeKind, event.scopeId, event.kind, event.entityId, event.threadId ?? null);
        if (failAppend) throw new Error("event failure after insertion");
        return Number(row.lastInsertRowid);
      },
      notify() { assert.equal(db.inTransaction, false, "notification follows commit"); notifications++; if (failNotify) throw new Error("disconnected notifier"); },
    };
    domain = createImDomain({ db, identity, events });
    server = http.createServer(async (request, response) => {
      const sessionId = request.headers["x-test-session"];
      const session = typeof sessionId === "string" ? db.prepare("SELECT id, member_id, expires_at FROM mw_sessions WHERE id = ?").get(sessionId) as ImSession : null;
      try {
        if (!await domain.handleImRequest({ request, response, url: new URL(request.url!, origin), session })) { response.writeHead(404); response.end(); }
      } catch { response.writeHead(500); response.end(); }
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  };
  await boot();
  const stop = async () => { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); db.close(); };
  const call = async (session: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(`${origin}/im/api${path}`, { method, headers: {
      ...(session ? { "x-test-session": session } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers,
    }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const result = await response.text();
    return { status: response.status, body: result ? JSON.parse(result) : null, headers: response.headers };
  };
  const post = (session: string, path: string, body: Record<string, unknown> = {}) => call(session, "POST", path, { client_id: randomUUID(), ...body });
  const anonymous = () => {
    const id = randomUUID(); db.prepare("INSERT INTO mw_sessions(id, member_id, expires_at) VALUES (?, NULL, ?)").run(id, Date.now() + 3600_000); return id;
  };
  const person = async (name: string) => {
    const session = anonymous(), response = await post(session, "/session", { display_name: name });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return { session, member: response.body.member as ImMember };
  };
  return { call, post, person, anonymous, get db() { return db; }, get domain() { return domain; }, get origin() { return origin; },
    get notifications() { return notifications; }, set failAppend(value: boolean) { failAppend = value; }, set failNotify(value: boolean) { failNotify = value; },
    restart: async () => { await stop(); await boot(); }, close: async () => { await stop(); await rm(directory, { recursive: true, force: true }); } };
}

test("IM uses shared members, enforces room membership, and only an owner controls invitations", async () => {
  const f = await fixture();
  try {
    const alice = await f.person("一骏"), bob = await f.person("小林"), stranger = await f.person("访客");
    assert.equal((await f.call(null, "GET", "/rooms")).status, 401);
    assert.deepEqual((await f.call(alice.session, "GET", "/session")).body.member, alice.member);
    assert.deepEqual((await f.call(alice.session, "GET", "/rooms")).body.rooms, []);
    const created = await f.post(alice.session, "/rooms", { title: "产品讨论" }); assert.equal(created.status, 200);
    const room = created.body.room as ImRoom;
    assert.equal(room.member_count, 1); assert.equal(room.latest_message, null);
    assert.deepEqual((await f.call(alice.session, "GET", `/rooms/${room.id}/invite`)).body, { room_id: room.id, token_hash: null });
    const invite = { token: randomBytes(32).toString("hex") };
    assert.equal((await f.post(alice.session, `/rooms/${room.id}/invite/rotate`, invite)).status, 200);
    assert.equal((await f.post(bob.session, "/join", { token: invite.token })).status, 200);
    assert.equal((await f.post(bob.session, "/join", { token: invite.token })).body.room.member_count, 2, "rejoining never duplicates a member");
    for (const suffix of ["", "/messages", "/threads/arbitrary", "/invite"]) assert.equal((await f.call(stranger.session, "GET", `/rooms/${room.id}${suffix}`)).status, 403);
    for (const suffix of ["/messages", "/threads", "/threads/arbitrary/messages", "/threads/arbitrary/share", "/invite/rotate"]) {
      assert.equal((await f.post(stranger.session, `/rooms/${room.id}${suffix}`, { body: "forged" })).status, 403);
    }
    assert.throws(() => f.domain.assertRoomMember(room.id, stranger.member.id), { code: "im.forbidden" });
    assert.equal((await f.call(bob.session, "GET", `/rooms/${room.id}/invite`)).status, 403);
    assert.equal((await f.post(bob.session, `/rooms/${room.id}/invite/rotate`)).status, 403);
    const rotated = { token: randomBytes(32).toString("hex") };
    assert.equal((await f.post(alice.session, `/rooms/${room.id}/invite/rotate`, rotated)).status, 200);
    assert.notEqual(rotated.token, invite.token);
    assert.equal((await f.post(stranger.session, "/join", { token: invite.token })).status, 404);
    assert.equal((await f.post(stranger.session, "/join", { token: rotated.token })).status, 200);
    const state = (await f.call(bob.session, "GET", `/rooms/${room.id}`)).body;
    assert.deepEqual(state.members.map((m: ImMember) => m.display_name).sort(), ["一骏", "小林", "访客"].sort());
    assert.equal((await f.call(bob.session, "GET", `/rooms/${room.id}/events`)).status, 404, "SSE is left to the shared host");
    const tables = f.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{name:string}>;
    assert.equal(tables.some(t => ["im_people", "im_sessions", "im_events"].includes(t.name)), false, "no shadow identity or event tables");
  } finally { await f.close(); }
});

test("IM shares original group context, isolates Threads, shares replies with backlinks, and paginates after restart", async () => {
  const f = await fixture();
  try {
    const alice = await f.person("Alice"), bob = await f.person("Bob");
    const room = (await f.post(alice.session, "/rooms", { title: "群一" })).body.room as ImRoom;
    const other = (await f.post(alice.session, "/rooms", { title: "群二" })).body.room as ImRoom;
    assert.deepEqual((await f.call(alice.session, "GET", `/rooms/${room.id}/invite`)).body, { room_id: room.id, token_hash: null });
    const invite = { token: randomBytes(32).toString("hex") };
    assert.equal((await f.post(alice.session, `/rooms/${room.id}/invite/rotate`, invite)).status, 200);
    await f.post(bob.session, "/join", { token: invite.token });
    const originals: ImMessage[] = [];
    for (let i = 0; i < 7; i++) originals.push((await f.post(alice.session, `/rooms/${room.id}/messages`, { body: `原文 ${i}`, author_id: bob.member.id })).body.message);
    assert.equal(originals[0]!.author.id, alice.member.id, "body author cannot impersonate another member");
    const one = (await f.post(bob.session, `/rooms/${room.id}/threads`, { title: "具体怎么做", source_message_id: originals[4]!.id })).body as ImThreadState;
    const two = (await f.post(alice.session, `/rooms/${room.id}/threads`, { title: "另一条讨论", source_message_id: originals[6]!.id })).body as ImThreadState;
    assert.deepEqual(one.context.map(m => m.id), originals.slice(1, 5).map(m => m.id));
    assert.deepEqual(one.context.map(m => m.body), ["原文 1", "原文 2", "原文 3", "原文 4"]);
    const stored = f.db.prepare("SELECT message_id FROM im_thread_context WHERE thread_id=? ORDER BY position").all(one.thread.id) as Array<{ message_id: string }>;
    assert.deepEqual(stored.map(row => row.message_id), originals.slice(1, 5).map(m => m.id));
    const reply = (await f.post(bob.session, `/rooms/${room.id}/threads/${one.thread.id}/messages`, { body: "先试一版" })).body.message as ImMessage;
    await f.post(alice.session, `/rooms/${room.id}/threads/${two.thread.id}/messages`, { body: "另一条的回复" });
    assert.deepEqual((await f.call(alice.session, "GET", `/rooms/${room.id}/threads/${one.thread.id}/messages`)).body.messages.map((m: ImMessage) => m.body), ["先试一版"]);
    assert.equal((await f.post(alice.session, `/rooms/${other.id}/threads`, { title: "非法跨群", source_message_id: originals[0]!.id })).status, 404);
    assert.equal((await f.post(alice.session, `/rooms/${room.id}/threads`, { title: "不能嵌套", source_message_id: reply.id })).status, 400);
    assert.equal((await f.call(alice.session, "GET", `/rooms/${other.id}/threads/${one.thread.id}`)).status, 404);
    assert.equal((await f.post(alice.session, `/rooms/${other.id}/threads/${one.thread.id}/messages`, { body: "跨群" })).status, 404);
    assert.equal((await f.post(alice.session, `/rooms/${room.id}/threads/${two.thread.id}/share`, { message_id: reply.id })).status, 400);
    const shared = (await f.post(alice.session, `/rooms/${room.id}/threads/${one.thread.id}/share`, { message_id: reply.id, body: "我们先按这个试" })).body.message as ImMessage;
    assert.equal(shared.thread_id, null); assert.equal(shared.shared_reply!.message_id, reply.id);
    assert.equal(shared.shared_reply!.thread_id, one.thread.id); assert.equal(shared.shared_reply!.body, "先试一版");
    const latest = (await f.call(bob.session, "GET", `/rooms/${room.id}/messages?limit=3`)).body as ImMessagePage;
    assert.deepEqual(latest.messages.map(m => m.id), [originals[5]!.id, originals[6]!.id, shared.id]);
    assert.equal(latest.has_more, true);
    const earlier = (await f.call(bob.session, "GET", `/rooms/${room.id}/messages?limit=3&before=${latest.next_before}`)).body as ImMessagePage;
    assert.deepEqual(earlier.messages.map(m => m.body), ["原文 2", "原文 3", "原文 4"]);
    await f.restart();
    assert.equal((await f.call(bob.session, "GET", "/session")).body.member.id, bob.member.id);
    assert.deepEqual((await f.call(bob.session, "GET", `/rooms/${room.id}/threads/${one.thread.id}`)).body.context.map((m: ImMessage) => m.id), one.context.map(m => m.id));
    const oldest = (await f.call(bob.session, "GET", `/rooms/${room.id}/messages?limit=3&before=${earlier.next_before}`)).body as ImMessagePage;
    assert.deepEqual(oldest.messages.map(m => m.body), ["原文 0", "原文 1"]); assert.equal(oldest.has_more, false); assert.equal(oldest.next_before, null);
    const state = (await f.call(bob.session, "GET", `/rooms/${room.id}`)).body;
    assert.equal(state.threads.length, 2); assert.ok(state.threads.every((t: { reply_count: number }) => t.reply_count === 1));
  } finally { await f.close(); }
});

test("IM commits messages, receipts and common events atomically; retries survive restart without duplicate side effects", async () => {
  const f = await fixture();
  try {
    const person = await f.person("Author"), room = (await f.post(person.session, "/rooms", { title: "幂等群" })).body.room as ImRoom;
    const body = { client_id: randomUUID(), body: "只发一次" }, route = `/rooms/${room.id}/messages`;
    const eventsBefore = (f.db.prepare("SELECT COUNT(*) AS n FROM mw_events").get() as {n:number}).n;
    const notifyBefore = f.notifications;
    const [first, replay] = await Promise.all([f.post(person.session, route, body), f.post(person.session, route, body)]);
    assert.equal(first.status, 200); assert.deepEqual(replay.body, first.body);
    assert.equal(f.notifications, notifyBefore + 1);
    assert.equal((f.db.prepare("SELECT COUNT(*) AS n FROM mw_events").get() as {n:number}).n, eventsBefore + 1);
    assert.equal((await f.post(person.session, route, { ...body, body: "换了内容" })).status, 409);
    assert.equal((await f.post(person.session, "/rooms", { client_id: body.client_id, title: "不能复用" })).status, 409);
    await f.restart();
    assert.deepEqual((await f.post(person.session, route, body)).body, first.body);
    assert.equal((await f.call(person.session, "GET", route)).body.messages.length, 1);
    const failed = { client_id: randomUUID(), body: "事件失败不能半提交" };
    f.failAppend = true;
    const beforeFailure = f.notifications;
    assert.equal((await f.post(person.session, route, failed)).status, 500);
    assert.equal(f.notifications, beforeFailure);
    assert.equal((f.db.prepare("SELECT COUNT(*) AS n FROM im_receipts WHERE client_id=?").get(failed.client_id) as {n:number}).n, 0);
    assert.equal((f.db.prepare("SELECT COUNT(*) AS n FROM mw_events").get() as {n:number}).n, eventsBefore + 1);
    assert.equal((await f.call(person.session, "GET", route)).body.messages.length, 1);
    f.failAppend = false; f.failNotify = true;
    assert.equal((await f.post(person.session, route, failed)).status, 200, "notification failure cannot turn a durable success into rollback");
    assert.equal((await f.call(person.session, "GET", route)).body.messages.length, 2);
    assert.equal((await f.post(person.session, route, failed)).status, 200);
    assert.equal((await f.call(person.session, "GET", route)).body.messages.length, 2);
  } finally { await f.close(); }
});

test("Room and topic titles and a share note can exceed the client fields within the request body budget", async () => {
  const f = await fixture();
  try {
    const person = await f.person("member");
    const title = "群" + "g".repeat(80), topic = "题" + "t".repeat(120), note = "开头\n" + "s".repeat(12_000) + "末尾";
    const room = (await f.post(person.session, "/rooms", { title })).body.room as ImRoom;
    assert.equal(room.title, title);
    const threads = `/rooms/${room.id}/threads`;
    const thread = (await f.post(person.session, threads, { title: topic, body: "开场" })).body.thread;
    assert.equal((await f.call(person.session, "GET", `${threads}/${thread.id}`)).body.thread.title, topic);
    const message = (await f.post(person.session, `${threads}/${thread.id}/messages`, { body: "A reply" })).body.message;
    const share = `${threads}/${thread.id}/share`;
    assert.equal((await f.post(person.session, share, { message_id: message.id, body: note })).body.message.body, note);
    assert.equal((await f.post(person.session, share, { message_id: message.id, body: note.repeat(6) })).status, 413);
    assert.equal((await f.post(person.session, threads, { title: " ", body: "开场" })).status, 400);
  } finally { await f.close(); }
});

test("IM input validation rejects arrays, malformed pagination, oversize bodies and expired or revoked sessions", async () => {
  const f = await fixture();
  try {
    const person = await f.person("测试"), room = (await f.post(person.session, "/rooms", { title: "验证群" })).body.room as ImRoom;
    const route = `/rooms/${room.id}/messages`;
    for (const body of [[], null, "text", 2]) assert.equal((await f.call(person.session, "POST", route, body)).status, 400);
    for (const body of ["", " ", 2, [], { text: "正文" }]) assert.equal((await f.post(person.session, route, { body })).status, 400);
    assert.equal((await f.call(person.session, "POST", route, { body: "没有client_id" })).status, 400);
    const oversized = await f.post(person.session, route, { body: "中".repeat(25000) });
    assert.equal(oversized.status, 413);
    assert.partialDeepStrictEqual(oversized.body, { code: "im.body_too_large", text_key: "workbench.local-collab.error.message-too-large", text_args: { bytes: 64_000 } });
    assert.equal((await f.call(person.session, "POST", route, {}, { "content-type": "text/plain" })).status, 415);
    for (const query of ["before=0", "before=-1", "before=1.5", "before=9007199254740992", "before=a", "limit=101", "limit=0", "limit=2&limit=3"]) {
      assert.equal((await f.call(person.session, "GET", `${route}?${query}`)).status, 400, query);
    }
    for (const query of ["cursor=0", "cursor=a", "page_size=0", "page_size=1.5", "page_size=2&page_size=3"]) {
      assert.equal((await f.call(person.session, "GET", `/rooms/${room.id}/search?q=x&${query}`)).status, 400, query);
    }
    assert.equal((await f.call(person.session, "PUT", route)).status, 405);
    assert.equal((await f.call(person.session, "GET", "/rooms/%2F/messages")).status, 400);
    const body = "正文\n" + "x".repeat(12_001) + "  \r\n最后一行";
    const posted = await f.post(person.session, route, { body });
    assert.equal(posted.status, 200);
    const message = posted.body.message as ImMessage;
    assert.equal(message.body, body);
    const response = await f.call(person.session, "GET", route);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.equal(response.status, 200);
    const readBack = (response.body as ImMessagePage).messages.find(item => item.id === message.id);
    assert.equal(readBack?.body, body);
    const stored = f.db.prepare("SELECT body FROM im_messages WHERE id = ?").get(message.id) as { body: string } | undefined;
    assert.equal(stored?.body, body);
    f.db.prepare("UPDATE mw_sessions SET revoked=1 WHERE id=?").run(person.session);
    assert.equal((await f.post(person.session, route, { body: "被撤销" })).status, 401);
    assert.equal((await f.call(person.session, "GET", "/session")).status, 401);
    f.db.prepare("UPDATE mw_sessions SET revoked=0,expires_at=0 WHERE id=?").run(person.session);
    assert.equal((await f.call(person.session, "GET", "/session")).status, 401);
  } finally { await f.close(); }
});

test("IM naming and its receipt roll back together even when the shared identity owns a nested transaction", async () => {
  const f = await fixture();
  try {
    const anonymous = f.anonymous(), key = randomUUID();
    f.db.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON im_receipts BEGIN SELECT RAISE(ABORT, 'receipt failure'); END");
    assert.equal((await f.post(anonymous, "/session", { client_id: key, display_name: "未提交姓名" })).status, 500);
    assert.equal((await f.call(anonymous, "GET", "/session")).body.member, null);
    assert.equal((f.db.prepare("SELECT COUNT(*) AS n FROM mw_members").get() as {n:number}).n, 0);
    f.db.exec("DROP TRIGGER fail_receipt");
    const first = await f.post(anonymous, "/session", { client_id: key, display_name: "未提交姓名" });
    assert.equal(first.status, 200);
    assert.deepEqual((await f.post(anonymous, "/session", { client_id: key, display_name: "未提交姓名" })).body, first.body);
    assert.equal((f.db.prepare("SELECT COUNT(*) AS n FROM mw_members").get() as {n:number}).n, 1);
    assert.equal((await f.post(anonymous, "/session", { client_id: key, display_name: "不同名字" })).status, 409);
  } finally { await f.close(); }
});


test("project main group uses live project access; tags, quotes, search and read cursors survive restart", async () => {
  const f = await fixture();
  try {
    const alice=await f.person("Alice"),bob=await f.person("Bob"),stranger=await f.person("Outside");
    f.db.prepare("INSERT INTO mw_projects VALUES ('project-one','Design',?,'{}')").run(alice.member.id);
    for (const member of [alice,bob]) f.db.prepare("INSERT INTO mw_access VALUES ('project-one',?,'editor')").run(member.member.id);
    const legacy=(await f.post(alice.session,'/rooms',{title:'Design'})).body.room;
    const room=(await f.post(alice.session,'/projects/project-one/room')).body.room;
    assert.notEqual(room.id,legacy.id,'matching names never migrate legacy history');
    assert.equal(room.project_id,'project-one');
    assert.equal((await f.post(bob.session,'/projects/project-one/room')).body.room.id,room.id);
    assert.equal((await f.post(stranger.session,'/projects/project-one/room')).status,403);
    assert.equal((await f.call(bob.session,'GET',`/rooms/${legacy.id}`)).status,403);
    assert.equal((await f.call(alice.session,'GET',`/rooms/${room.id}/invite`)).status,403);
    assert.equal((await f.post(alice.session,`/rooms/${room.id}/threads`,{title:'Empty'})).status,400);
    assert.equal((f.db.prepare('SELECT count(*) AS n FROM im_threads').get() as { n: number }).n,0);
    const body={title:'Launch',body:'First **decision**',client_id:randomUUID()};
    const thread=(await f.post(alice.session,`/rooms/${room.id}/threads`,body)).body.thread;
    assert.equal((await f.post(alice.session,`/rooms/${room.id}/threads`,body)).body.thread.id,thread.id);
    const messages=(await f.call(bob.session,'GET',`/rooms/${room.id}/threads/${thread.id}/messages`)).body.messages;
    assert.equal(messages.length,1);assert.equal(messages[0].body,'First **decision**');
    const reply=(await f.post(bob.session,`/rooms/${room.id}/messages`,{body:'Agreed',quote_id:messages[0].id})).body.message;
    assert.equal(reply.quoted_message.id,messages[0].id);
    assert.equal(reply.quoted_message.thread_id,thread.id);
    const secret=(await f.post(alice.session,`/rooms/${legacy.id}/messages`,{body:'Private decision'})).body.message;
    assert.equal((await f.post(bob.session,`/rooms/${room.id}/messages`,{body:'forged',quote_id:secret.id})).status,404);
    assert.deepEqual((await f.call(bob.session,'GET',`/rooms/${room.id}/search?q=decision`)).body.items.map((m: { id: string })=>m.id),[messages[0].id]);
    assert.equal((await f.call(bob.session,'GET',`/rooms/${room.id}/read`)).body.unread[thread.id],true);
    await f.post(bob.session,`/rooms/${room.id}/read`,{message_id:messages[0].id});
    assert.equal((await f.call(bob.session,'GET',`/rooms/${room.id}/read`)).body.unread[''],false,'what Bob wrote himself is not news to him');
    await f.post(alice.session,`/rooms/${room.id}/messages`,{body:'For the group'});
    assert.equal((await f.call(bob.session,'GET',`/rooms/${room.id}/read`)).body.unread[''],true,'reading a thread never clears the group');
    await f.restart();
    assert.equal((await f.call(bob.session,'GET',`/rooms/${room.id}/read`)).body.unread[thread.id],false);
    f.db.prepare("DELETE FROM mw_access WHERE member_id=?").run(bob.member.id);
    assert.throws(()=>f.domain.assertRoomMember(room.id,bob.member.id),{code:'im.forbidden'});
    for(const suffix of ['', '/messages', '/search?q=decision', '/read'])assert.equal((await f.call(bob.session,'GET',`/rooms/${room.id}${suffix}`)).status,403);
    assert.equal((await f.post(bob.session,`/rooms/${room.id}/messages`,{body:'revoked'})).status,403);
    assert.equal((await f.call(bob.session,'GET','/rooms')).body.rooms.length,0);
    assert.deepEqual(f.db.pragma('foreign_key_check'),[]);
  } finally {await f.close();}
});

test("IM search pages through every match at the size the caller asks, newest first, and says when more remain", async () => {
  const f = await fixture();
  try {
    const person = await f.person("测试"), room = (await f.post(person.session, "/rooms", { title: "搜索群" })).body.room as ImRoom;
    const sent: string[] = [];
    for (let n = 0; n < 5; n++) sent.push((await f.post(person.session, `/rooms/${room.id}/messages`, { body: `match ${n}` })).body.message.id);
    const prefix = "x".repeat(201);
    const exact = (await f.post(person.session, `/rooms/${room.id}/messages`, { body: prefix + "<10" })).body.message;
    await f.post(person.session, `/rooms/${room.id}/messages`, { body: prefix + ">10" });
    const specific = await f.call(person.session, "GET", `/rooms/${room.id}/search?q=${encodeURIComponent(prefix + "<10")}`);
    assert.equal(specific.status, 200);
    assert.deepEqual((specific.body as ImSearchPage).items.map(message => message.id), [exact.id]);
    const search = async (query: string) => (await f.call(person.session, "GET", `/rooms/${room.id}/search?q=match&${query}`)).body as ImSearchPage;
    const found: string[] = [];
    let page = await search("page_size=2"), pages = 1;
    for (; page.next_cursor !== null; pages++) {
      assert.equal(page.items.length, 2, "a page that has a next page is full");
      found.push(...page.items.map(m => m.id));
      page = await search(`page_size=2&cursor=${encodeURIComponent(page.next_cursor)}`);
    }
    found.push(...page.items.map(m => m.id));
    assert.equal(pages, 3);
    assert.deepEqual(found, sent.toReversed(), "every match once, newest first");
    const whole = await search("");
    assert.equal(whole.next_cursor, null, "one page holds them all at the default size");
    assert.deepEqual(whole.items.map(m => m.id), found);
  } finally { await f.close(); }
});

const conclusionFixture = async () => {
  const f = await fixture(), alice = await f.person("Alice"), bob = await f.person("Bob");
  f.db.prepare("INSERT INTO mw_projects VALUES ('release','周五发布',?,'{}')").run(alice.member.id);
  for (const { member } of [alice, bob]) f.db.prepare("INSERT INTO mw_access VALUES ('release',?,'editor')").run(member.id);
  const room = (await f.post(alice.session, "/projects/release/room")).body.room as ImRoom, path = `/rooms/${room.id}`;
  const say = async (session: string, body: string, at = path, extra: Record<string, unknown> = {}) => (await f.post(session, `${at}/messages`, { body, ...extra })).body.message as ImMessage;
  const asked = await say(alice.session, "移动端是否一起发？");
  const thread = (await f.post(bob.session, `${path}/threads`, { title: "移动端", source_message_id: asked.id })).body.thread.id as string, topic = `${path}/threads/${thread}`;
  const tested = await say(bob.session, "三次里两次丢草稿。", topic);
  const count = () => (f.db.prepare("SELECT count(*) AS n FROM im_messages").get() as { n: number }).n;
  const state = async () => (await f.call(alice.session, "GET", path)).body as ImRoomState;
  return { ...f, f, alice, bob, room, path, topic, thread, asked, tested, say, count, state };
};

test("IM-11 a conclusion keeps the person's words, the messages it rests on and its place in the discussion", async () => {
  const c = await conclusionFixture(), { f, alice, bob, path, topic, thread, asked, tested } = c;
  try {
    assert.deepEqual((await c.state()).conclusions, [], "a server that records conclusions says so before there is one");
    f.db.prepare("UPDATE im_messages SET subjects_json=? WHERE id=?").run(JSON.stringify([{ kind: "note", id: "private-note" }]), tested.id);
    const words = "桌面周五发。\n\n  移动端等复测。";
    const saved = await f.post(alice.session, `${topic}/conclusions`, { body: `  ${words}\n`, open: false, source_ids: [tested.id, asked.id, tested.id] });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const message = saved.body.message as ImMessage;
    assert.equal(message.body, words); assert.equal(message.thread_id, thread); assert.equal(message.author.id, alice.member.id);
    const { sources, ...version } = message.conclusion!;
    assert.deepEqual(version, { conclusion_id: message.id, version: 1, open: false, revises: null });
    assert.deepEqual(sources, [tested, asked], "the whole messages, once each, in the order chosen");
    assert.doesNotMatch(JSON.stringify(saved.body), /private-note|subjects/, "a source says nothing of the objects it carried");
    // A reply brought to the main discussion without a word of its own is still the words someone said.
    const brought = (await f.post(bob.session, `${topic}/share`, { message_id: tested.id })).body.message as ImMessage;
    const open = (await f.post(bob.session, `${path}/conclusions`, { body: "海报要不要改？", open: true, source_ids: [brought.id] })).body.message as ImMessage;
    assert.equal(open.thread_id, null); assert.equal(open.conclusion!.open, true);
    assert.equal(open.conclusion!.sources[0]!.shared_reply!.body, tested.body);
    await f.restart();
    const heads = [{ conclusion_id: open.id, version: 1, message_id: open.id, thread_id: null }, { conclusion_id: message.id, version: 1, message_id: message.id, thread_id: thread }];
    assert.deepEqual((await c.state()).conclusions, heads);
    assert.deepEqual((await f.call(bob.session, "GET", `${topic}/messages`)).body.messages.at(-1), message, "read back as it was saved");
    assert.deepEqual((await f.call(bob.session, "GET", `${path}/search?q=${encodeURIComponent("等复测")}`)).body.items, [message]);
    const first = (await f.call(bob.session, "GET", `${path}/conclusions?page_size=1`)).body as ImConclusionPage;
    assert.deepEqual(first.items, [open], "open questions are listed too");
    const rest = (await f.call(bob.session, "GET", `${path}/conclusions?page_size=1&cursor=${first.next_cursor}`)).body as ImConclusionPage;
    assert.deepEqual(rest, { items: [message], next_cursor: null });
    assert.ok(!("conclusion" in (await c.say(alice.session, "普通消息"))));
    // Another discussion of the same people keeps its own.
    const other = `/rooms/${((await f.post(alice.session, "/rooms", { title: "别的群" })).body.room as ImRoom).id}`, said = await c.say(alice.session, "另一件事", other);
    const apart = (await f.post(alice.session, `${other}/conclusions`, { body: "另一个结论", open: false, source_ids: [said.id] })).body.message as ImMessage;
    assert.deepEqual((await c.state()).conclusions, heads);
    assert.deepEqual((await f.call(alice.session, "GET", `${path}/conclusions`)).body.items.map((m: ImMessage) => m.id), [open.id, message.id]);
    assert.deepEqual((await f.call(alice.session, "GET", other)).body.conclusions.map((head: { message_id: string }) => head.message_id), [apart.id]);
    // Revised, the oldest one is the last saved.
    const revised = (await f.post(alice.session, `${topic}/conclusions`, { body: "移动端也周五发。", open: false, source_ids: [tested.id], revises_id: message.id })).body.message as ImMessage;
    assert.deepEqual((await c.state()).conclusions!.map(head => head.message_id), [revised.id, open.id]);
    assert.deepEqual((await f.call(bob.session, "GET", `${path}/conclusions`)).body.items.map((m: ImMessage) => m.id), [revised.id, open.id]);
  } finally { await f.close(); }
});

test("IM-05 IM-11 two revisions of one version are both kept, a share keeps the version it shared, and a retry writes nothing", async () => {
  const c = await conclusionFixture(), { f, alice, topic, asked, tested } = c;
  try {
    const record = (body: string, extra: Record<string, unknown> = {}) => f.post(alice.session, `${topic}/conclusions`, { body, open: false, source_ids: [asked.id], ...extra });
    const first = (await record("桌面周五发。", { open: true })).body.message as ImMessage;
    const shared = (await f.post(alice.session, `${topic}/share`, { message_id: first.id })).body.message as ImMessage;
    assert.deepEqual(shared.shared_reply!.conclusion, { conclusion_id: first.id, version: 1, open: true });
    const [left, right] = await Promise.all([record("移动端周三复测。", { revises_id: first.id }), record("移动端下周二发。", { revises_id: first.id, source_ids: [tested.id] })]);
    const later = [left, right].map(({ status, body }) => { assert.equal(status, 200, JSON.stringify(body)); return body.message as ImMessage; }).sort((a, b) => a.sequence - b.sequence);
    assert.deepEqual(later.map(m => [m.conclusion!.conclusion_id, m.conclusion!.version, m.conclusion!.revises]),
      [2, 3].map(version => [first.id, version, { message_id: first.id, version: 1 }]), "neither window is refused");
    const request = { client_id: randomUUID(), body: "定在下周二。", open: false, source_ids: [tested.id], revises_id: later[1]!.id }, before = c.count();
    const sent = await f.post(alice.session, `${topic}/conclusions`, request);
    assert.deepEqual(sent.body.message.conclusion.revises, { message_id: later[1]!.id, version: 3 }, "it names the version it was written from, not the first");
    await f.restart();
    assert.deepEqual((await f.post(alice.session, `${topic}/conclusions`, request)).body, sent.body, "the lost answer comes back");
    assert.equal(c.count(), before + 1);
    assert.equal((await f.post(alice.session, `${topic}/conclusions`, { ...request, body: "改了字" })).status, 409);
    assert.equal((await f.post(alice.session, `${topic}/conclusions`, { ...request, client_id: randomUUID() })).body.message.conclusion.version, 5, "asked for again on purpose, it is one more version");
    const heads = (await c.state()).conclusions!;
    assert.deepEqual(heads.map(({ conclusion_id, version }) => [conclusion_id, version]), [[first.id, 5]]);
    const main = (await f.call(alice.session, "GET", `${c.path}/messages`)).body.messages.find((m: ImMessage) => m.id === shared.id);
    assert.deepEqual(main, shared, "what was shared does not change");
    assert.equal((await f.call(alice.session, "GET", `${c.path}/conclusions`)).body.items.length, 1);
  } finally { await f.close(); }
});

test("IM-11 IM-12 a refused conclusion writes nothing: its sources, who recorded it, its conversation and access are all checked", async () => {
  const c = await conclusionFixture(), { f, alice, bob, path, topic, asked, tested } = c;
  try {
    const elsewhere = (await f.post(alice.session, "/rooms", { title: "别的群" })).body.room as ImRoom, hidden = await c.say(alice.session, "别处的话", `/rooms/${elsewhere.id}`);
    const mine = (await f.post(alice.session, `${topic}/conclusions`, { body: "桌面周五发。", open: false, source_ids: [asked.id] })).body.message as ImMessage;
    const shared = (await f.post(alice.session, `${topic}/share`, { message_id: mine.id })).body.message as ImMessage, before = c.count();
    const good = { body: "另一条", open: false, source_ids: [tested.id] };
    const refused = async (session: string, at: string, change: Record<string, unknown>, status: number, code: string) => {
      const answer = await f.post(session, `${at}/conclusions`, { ...good, ...change });
      assert.deepEqual([answer.status, answer.body.code], [status, code], JSON.stringify([change, answer.body]));
    };
    await refused(alice.session, topic, { body: "  \n" }, 400, "im.invalid_input");
    await refused(alice.session, topic, { open: undefined }, 400, "im.invalid_input");
    await refused(alice.session, topic, { excerpts: [{ text: "外面的话", source: { kind: "none" } }] }, 400, "im.invalid_input");
    await refused(alice.session, topic, { subjects: [{ kind: "note", id: "1" }] }, 400, "im.invalid_subjects");
    await refused(alice.session, topic, { source_ids: [] }, 400, "im.conclusion_source_required");
    await refused(alice.session, topic, { source_ids: [tested.id, hidden.id] }, 404, "im.message_not_found");
    for (const id of [mine.id, shared.id]) await refused(alice.session, topic, { source_ids: [tested.id, id] }, 400, "im.invalid_conclusion_source");
    await refused(bob.session, topic, { revises_id: mine.id }, 403, "im.revision_forbidden");
    await refused(alice.session, path, { revises_id: mine.id }, 400, "im.invalid_revision");
    await refused(alice.session, topic, { revises_id: tested.id }, 400, "im.invalid_revision");
    await refused(alice.session, `/rooms/${elsewhere.id}/threads/${c.thread}`, { source_ids: [hidden.id] }, 404, "im.thread_not_found");
    f.failAppend = true;
    assert.equal((await f.post(alice.session, `${topic}/conclusions`, good)).status, 500);
    f.failAppend = false;
    f.db.prepare("DELETE FROM mw_access WHERE member_id=?").run(bob.member.id);
    await refused(bob.session, topic, {}, 403, "im.forbidden");
    assert.equal((await f.call(bob.session, "GET", `${path}/conclusions`)).status, 403);
    assert.equal(c.count(), before);
    assert.equal((f.db.prepare("SELECT count(*) AS n FROM im_conclusions").get() as { n: number }).n, 1);
    assert.deepEqual(f.db.pragma("foreign_key_check"), []);
  } finally { await f.close(); }
});

test("a discussion kept before conclusions existed opens as it was, and people go on writing and recording in it", async () => {
  const c = await conclusionFixture(), { f, alice, topic, asked, tested } = c;
  try {
    f.db.exec("DROP TABLE im_conclusion_sources; DROP TABLE im_conclusions");
    await f.restart();
    assert.deepEqual((await f.call(alice.session, "GET", `${topic}/messages`)).body.messages, [tested]);
    assert.equal((await c.say(alice.session, "接着说", topic)).body, "接着说");
    assert.equal((await f.post(alice.session, `${topic}/conclusions`, { body: "就这么定。", open: false, source_ids: [asked.id] })).body.message.conclusion.version, 1);
  } finally { await f.close(); }
});

// RAC-2716: a join only takes a current invitation credential — 64 lowercase hex digits. Anything else is refused at the entry with
// im.invite.invalid_token (the im.invite declaration), before the hash lookup, and writes no member; a real invitation still joins.
test("RAC-2716 joining accepts only a 64-hex invitation credential and writes no member for anything else", async () => {
  const f = await fixture();
  try {
    const alice = await f.person("一骏"), bob = await f.person("小林");
    const room = (await f.post(alice.session, "/rooms", { title: "产品讨论" })).body.room as ImRoom;
    const invite = { token: randomBytes(32).toString("hex") };
    assert.equal((await f.post(alice.session, `/rooms/${room.id}/invite/rotate`, invite)).status, 200);
    const members = () => (f.db.prepare("SELECT COUNT(*) AS n FROM im_members WHERE room_id = ? AND member_id = ?").get(room.id, bob.member.id) as { n: number }).n;
    // The boundary is exact — 64 lowercase hex digits — so 63, 65 and 66 are all outside it, and so is 64 non-hex characters.
    const forged = [randomBytes(33).toString("hex"), randomBytes(32).toString("hex") + "a", randomBytes(32).toString("hex").slice(0, 63), "g".repeat(64)];
    assert.deepEqual(forged.map(token => token.length), [66, 65, 63, 64]);
    for (const token of forged) {
      const refused = await f.post(bob.session, "/join", { token });
      assert.deepEqual([refused.status, refused.body.code], [400, "im.invite.invalid_token"], `${token.length} characters is not the credential`);
      assert.equal(members(), 0, "a refused join writes no member");
    }
    assert.equal((await f.post(bob.session, "/join", { token: invite.token })).status, 200);
    assert.equal(members(), 1, "the real invitation still joins");
  } finally { await f.close(); }
});

test("F-modules-server-30 renaming a member emits a member event to project discussion rooms", async () => {
  const f = await fixture();
  try {
    const alice = await f.person("Alice");
    f.db.prepare("INSERT INTO mw_projects VALUES ('project-rename','Rename Project',?,'{}')").run(alice.member.id);
    f.db.prepare("INSERT INTO mw_access VALUES ('project-rename',?,'owner')").run(alice.member.id);
    const room = (await f.post(alice.session, "/projects/project-rename/room")).body.room as ImRoom;
    const before = (f.db.prepare("SELECT COUNT(*) AS n FROM mw_events WHERE scope_kind='room' AND scope_id=? AND kind='member'").get(room.id) as { n: number }).n;
    const renamed = await f.post(alice.session, "/session", { display_name: "Alice Renamed" });
    assert.equal(renamed.status, 200);
    const after = (f.db.prepare("SELECT COUNT(*) AS n FROM mw_events WHERE scope_kind='room' AND scope_id=? AND kind='member' AND entity_id=?").get(room.id, alice.member.id) as { n: number }).n;
    assert.equal(after, before + 1, "project discussion room receives member event on rename");
  } finally { await f.close(); }
});
