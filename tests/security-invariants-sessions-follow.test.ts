import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, mkdtemp, realpath, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createHostSessionsPorts } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ExternalSessionRow } from "@molis-ai/molis-work-contracts/services/sessions";
import { SESSIONS_TOLD_AFTER_MS, SessionsService, identifySessionDirectory, type CodexThreadReadResponse, type SessionNewsRead, type SessionsPorts } from "@molis-ai/molis-work-service-sessions";
import { newsOfWhole, readLineNews } from "../horizontal/sessions/dist/adapters/shared.js";
import { writeSessionTools } from "./fixtures/session-tools.js";

const PERSON: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "web", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
const START = Date.parse("2026-12-30T06:00:00Z");
/** The pages have been told of what changed by now. */
const told = () => new Promise(done => setTimeout(done, SESSIONS_TOLD_AFTER_MS + 50));

/** A Home with one project whose folder is `web`, Claude Code open to reading, and a clock the test moves. */
async function setup(t: TestContext, ports: (base: SessionsPorts) => Partial<SessionsPorts> = () => ({}), sources = ["claude-code"]) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "molis-sessions-follow-")));
  const home = path.join(root, "home"), user = path.join(root, "user"), bin = path.join(root, "bin"), folder = path.join(root, "web"), records = path.join(user, ".claude/projects/p");
  for (const dir of [home, records, bin, folder]) await mkdir(dir, { recursive: true });
  await writeSessionTools(bin);
  let now = START, searches = 0;
  const opened: string[] = [], heard: SessionNewsRead[] = [];
  const make = () => {
    const base = createHostSessionsPorts(home, () => undefined, () => { searches++; }, { homeRoot: user, env: { PATH: bin, HOME: user } });
    const shared: SessionsPorts = {
      ...base, clock: () => new Date(now),
      projects: { read: async op => op({ projects: [{ project_id: "web", display_name: "Riverside" }, { project_id: "other", display_name: "Other" }], bindings: [],
        directories: [{ workspace_id: "ws", canonical_path: folder, realpath_verified: true, display_name: "web", project_ids: ["web"], person_project_ids: ["web"], created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" }] }) },
      directories: { identify: dir => identifySessionDirectory(dir, { homeDir: user }) },
      files: { ...base.files, open: (from, relative, signal, start) => { opened.push(`${relative}@${start ?? 0}`); return base.files.open(from, relative, signal, start); } },
    };
    const made = new SessionsService(home, { ...shared, ...ports(shared) });
    made.follows.onNews(read => { heard.push(read); });
    return made;
  };
  let service = make();
  t.after(async () => { await service.close(); await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  await service.scopeSet({ sources: sources.map(entry_id => ({ entry_id, allowed: true, directories: { mode: "all" } })) }, PERSON);
  await service.waitForDiscoveryIdle();
  const file = (id: string) => path.join(records, `${id}.jsonl`);
  const line = (id: string, type: "user" | "assistant", content: unknown, uuid: string = randomUUID()) =>
    JSON.stringify({ type, uuid, sessionId: id, cwd: folder, timestamp: new Date(now).toISOString(), message: { role: type, content } });
  /** The file's own time is the test's, as the tool would have written it then. */
  const write = async (id: string, text: string) => { await appendFile(file(id), text); await utimes(file(id), now / 1000, now / 1000); };
  const row = async (id: string) => (await service.list({ view: "all" }, PERSON)).sessions.find(one => (one as ExternalSessionRow).identity.native_id === id) as ExternalSessionRow;
  return {
    folder, user, file, line, write, row, opened, heard, service: () => service, searches: () => searches,
    later: (ms: number) => { now += ms; },
    said: (id: string, ...words: string[]) => write(id, words.map(word => `${line(id, "assistant", [{ type: "text", text: word }])}\n`).join("")),
    news: async (id: string) => { const news = (await row(id)).news; return news && [news.new_count, news.new_from !== null]; },
    find: async () => { await service.discoveryRun({}, PERSON); await service.waitForDiscoveryIdle(); },
    round: async () => { now += 60_000; await service.follows.check(); },
    restart: async () => { await service.close(); service = make(); await service.waitForDiscoveryIdle(); },
    follow: async (following = true) => { const view = await service.follows.set({ following }, PERSON); await service.follows.check(); return view; },
  };
}

test("followed sessions are read for what is new, once: what was there before, steps, half-written lines and a restart add nothing", async t => {
  const s = await setup(t);
  await s.said("old", "Said before");
  await s.round();
  assert.equal(await s.row("old"), undefined, "with nothing followed, a round looks at nothing");
  await s.find();
  assert.equal((await s.row("old")).news, undefined, "nothing is followed until the person says so");
  s.later(60_000);
  assert.equal((await s.follow()).following, true);
  assert.deepEqual(await s.news("old"), [0, false], "what was there is not new");

  s.later(60_000);
  await s.said("old", "First", "Second");
  await s.write("old", `${s.line("old", "assistant", [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }])}\n${s.line("old", "user", [{ type: "tool_result", tool_use_id: "t1", content: "a" }])}\n`);
  const half = s.line("old", "assistant", [{ type: "text", text: "Third" }]);
  await s.write("old", half.slice(0, 40));
  await s.round();
  assert.deepEqual(await s.news("old"), [2, true]);
  const read = await s.service().historyRead({ session_key: (await s.row("old")).session_key }, PERSON);
  assert.equal(read.entries.find(entry => entry.position === read.session.news?.new_from)?.text, "First", "the page can say where they left off");
  await s.write("old", `${half.slice(40)}\n`);
  await s.round();
  assert.deepEqual(await s.news("old"), [3, true]);

  await s.restart();
  await s.round();
  assert.deepEqual(await s.news("old"), [3, true], "read again after a restart, nothing is counted twice");
  assert.deepEqual(s.heard.map(({ project_id, added, news }) => [project_id, added, news.total]), [["web", 2, 2], ["web", 1, 3]]);
  assert.doesNotMatch(JSON.stringify(s.heard), /First|Second|Third/u, "news is counts and places, not words");
});

test("a round in which nothing changed opens no record and asks for no new index", async t => {
  const s = await setup(t, undefined, ["claude-code", "gemini-cli"]);
  for (let index = 0; index < 60; index++) await s.said(`s${index}`, "Said", "Said too");
  s.later(60_000);
  await s.follow();
  s.opened.length = 0;
  const searches = s.searches();
  await s.round();
  await s.round();
  assert.deepEqual([s.opened, s.searches() - searches], [[], 0]);
  // One that holds no session anybody can read is known by its stamp too.
  await mkdir(path.join(s.user, ".gemini/tmp/a/chats"), { recursive: true });
  await writeFile(path.join(s.user, ".gemini/tmp/a/chats/session-x.json"), JSON.stringify({ sessionId: "x" }));
  await s.round();
  assert.deepEqual(s.opened.splice(0), ["a/chats/session-x.json@0"]);
  await s.round();
  assert.equal(s.opened.length, 0);
  await s.said("s7", "More");
  const { size } = await stat(s.file("s7"));
  await s.round();
  assert.deepEqual(await s.news("s7"), [1, true]);
  assert.ok(s.opened.length > 0 && s.opened.every(open => open.startsWith("p/s7.jsonl@") && Number(open.split("@")[1]) > 0 && Number(open.split("@")[1]) < size), `only the new end of the one that changed: ${s.opened}`);
});

test("a session begun later is followed from its beginning; one left out is not read, and goes on from where it was", async t => {
  const s = await setup(t);
  await s.follow();
  s.later(60_000);
  await s.said("later", "One", "Two");
  await s.round();
  assert.deepEqual(await s.news("later"), [2, true]);
  const { session_key } = await s.row("later");
  await s.service().follows.skip({ session_key, skipped: true }, PERSON);
  s.opened.length = 0;
  await s.said("later", "Three");
  await s.round();
  assert.equal((await s.row("later")).news?.skipped, true);
  assert.equal((await s.row("later")).news?.new_count, 2);
  assert.deepEqual([(await s.service().follows.read({}, PERSON)).sessions, (await s.service().follows.read({}, PERSON)).skipped], [0, 1]);
  await s.service().follows.skip({ session_key, skipped: false }, PERSON);
  await s.round();
  assert.deepEqual(await s.news("later"), [3, true]);
});

test("while the person holds back what runs by itself in the project, nothing is read; what came meanwhile is there afterwards", async t => {
  const s = await setup(t);
  await s.said("s1", "Said before");
  await s.find();
  await s.follow();
  const looked = (await s.service().follows.read({}, PERSON)).checked_at, opened = s.opened.length;
  s.later(60_000);
  await s.said("s1", "While held");
  s.later(60_000);
  await s.service().follows.check(undefined, project => project === "web");
  assert.deepEqual([(await s.service().follows.read({}, PERSON)).checked_at, s.opened.length], [looked, opened]);
  await s.round();
  assert.deepEqual(await s.news("s1"), [1, true]);
});

test("what the person was shown is no longer new, also when it was not read here yet; what they were not shown stays new", async t => {
  const s = await setup(t);
  await s.follow();
  s.later(60_000);
  await s.said("one", "First", "Second");
  await s.round();
  const { session_key } = await s.row("one"), page = () => s.service().historyRead({ session_key }, PERSON);
  s.later(60_000);
  await s.said("one", "Third");
  const shown = (await page()).entries.at(-1)!;
  s.later(1_000);
  await s.said("one", "Fourth");
  await s.find();
  await s.service().follows.seen({ session_key, position: shown.position }, PERSON);
  const news = (await s.row("one")).news!;
  assert.equal(news.new_count, 1);
  assert.equal((await page()).entries.find(entry => entry.position === news.new_from)?.text, "Fourth");
  await s.service().follows.seen({ session_key, position: (await page()).entries.at(-1)!.position }, PERSON);
  assert.deepEqual(await s.news("one"), [0, false]);
  // It ends in a tool's result, read apart from its step and followed by words in the same record: the page has the step, and the words, where the news has them.
  await s.write("one", `${s.line("one", "assistant", [{ type: "text", text: "Looking" }, { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }])}\n`);
  await s.round();
  await s.write("one", `${s.line("one", "user", [{ type: "tool_result", tool_use_id: "t1", content: "a" }])}\n`);
  await s.round();
  assert.deepEqual(await s.news("one"), [1, true]);
  await s.service().follows.seen({ session_key, position: (await page()).entries.at(-1)!.position }, PERSON);
  assert.deepEqual(await s.news("one"), [0, false]);
  await s.write("one", `${s.line("one", "user", [{ type: "tool_result", tool_use_id: "t1", content: "b" }, { type: "text", text: "Go on" }])}\n`);
  await s.round();
  assert.equal((await page()).entries.find(entry => entry.position === s.heard.at(-1)!.news.new_from)?.text, "Go on");
});

test("a record that lost what was read of it says so and counts nothing twice; one only rewritten goes on", async t => {
  const s = await setup(t);
  await s.follow();
  s.later(60_000);
  const kept = [s.line("one", "user", "Question"), s.line("one", "assistant", [{ type: "text", text: "Answer" }])];
  await s.write("one", `${s.line("one", "assistant", [{ type: "text", text: "Preamble" }])}\n${kept.join("\n")}\n`);
  await s.round();
  assert.deepEqual(await s.news("one"), [3, true]);
  // Compacted by its tool: the beginning is gone, what was read last is still there.
  await rm(s.file("one"));
  await s.write("one", `${kept.join("\n")}\n${s.line("one", "assistant", [{ type: "text", text: "New" }])}\n`);
  await s.round();
  assert.deepEqual([await s.news("one"), (await s.row("one")).news?.lost_at], [[4, true], null]);
  await rm(s.file("one"));
  await s.write("one", `${s.line("one", "assistant", [{ type: "text", text: "Another story" }])}\n`);
  await s.round();
  assert.equal((await s.row("one")).news?.new_count, 4, "how much came since cannot be told");
  assert.ok((await s.row("one")).news?.lost_at);
  s.later(60_000);
  await s.said("one", "Goes on");
  await s.round();
  assert.equal((await s.row("one")).news?.new_count, 5);
});

test("a message sent from here is no news; the tool's answer to it is", async t => {
  const s = await setup(t);
  await s.said("one", "Hello");
  await s.find();
  await s.follow();
  s.later(60_000);
  const { session_key } = await s.row("one"), message_id = randomUUID();
  await s.service().control.send({ session_key, message_id, text: "Go on" }, PERSON);
  for (const end = Date.now() + 10_000; (await s.service().control.read({ session_key }, PERSON)).state !== "idle";) { if (Date.now() > end) throw new Error("timed out"); await new Promise(resolve => setTimeout(resolve, 25)); }
  await s.round();
  assert.deepEqual(s.heard.map(read => read.added), [1]);
});

test("stopping, closing the source or moving the session lets go of what is being read, and only the person decides any of it", async t => {
  let gate: Promise<void> | undefined, reading = () => {};
  const s = await setup(t, base => ({ files: { ...base.files, open: async (...args) => { if (gate) { reading(); await gate; } return base.files.open(...args); } } }));
  await s.follow();
  const during = async (change: () => Promise<unknown>) => {
    s.later(60_000);
    await s.said("one", "News");
    await s.find();
    let open = () => {};
    const began = new Promise<void>(resolve => { reading = resolve; });
    gate = new Promise(resolve => { open = resolve; });
    const round = s.service().follows.check();
    await began;
    await change();
    gate = undefined;
    open();
    await round;
  };
  const other = { ...PERSON, project_id: "other" };
  await during(() => s.service().follows.set({ following: false }, PERSON));
  assert.equal((await s.service().follows.read({}, PERSON)).following, false);
  assert.equal((await s.row("one")).news, undefined);
  assert.equal(s.heard.length, 0);
  assert.equal((await s.service().follows.read({}, other)).following, false, "each project is followed by itself");
  for (const caller of [{ ...PERSON, audience: "agent" as const }, { ...PERSON, principal: { kind: "assistant" } as never }]) {
    await assert.rejects(async () => s.service().follows.set({ following: true }, caller), { code: "actions.forbidden" });
    await assert.rejects(async () => s.service().follows.read({}, caller), { code: "actions.forbidden" });
  }
  await s.follow();
  s.heard.length = 0;
  await during(() => s.service().scopeSet({ sources: [{ entry_id: "claude-code", allowed: false, directories: { mode: "all" } }] }, PERSON));
  assert.equal(s.heard.length, 0);
});

test("the same count stands in the list, the session, the brief's source and what runs by itself; the project's AI needs its own switch", async t => {
  const s = await setup(t), AI: ActionCallContext = { ...PERSON, actor_id: "agent:prologue", audience: "agent", principal: { kind: "assistant" } };
  const words = { title: "Check", label: "Sessions" }, { follows } = s.service();
  assert.deepEqual(follows.running("web", words), [], "nothing runs by itself before the person turns it on");
  await s.follow();
  s.later(60_000);
  await s.said("one", "First", "Second");
  await s.round();
  const row = await s.row("one"), { session_key } = row;
  assert.equal((await s.service().historyRead({ session_key }, PERSON)).session.news?.new_count, 2);
  const told = await follows.overview(PERSON);
  assert.deepEqual([told.sessions.map(one => one.session_key), told.fresh, told.messages], [[session_key], 1, 2]);
  await assert.rejects(async () => follows.overview(AI), { code: "sessions.project_ai_read_off" }, "following gives the project's AI nothing");
  await assert.rejects(follows.assertAwaitable(session_key, "web"), { code: "sessions.not_found" });
  await assert.rejects(s.service().texts.projectSubject({ subject_id: session_key }, AI), { code: "sessions.project_ai_read_off" });
  await s.service().projectAiReadSet({ allowed: true }, PERSON);
  assert.equal((await follows.overview(AI)).messages, 2);
  await follows.assertAwaitable(session_key, "web");
  await assert.rejects(follows.assertAwaitable(session_key, "other"), { code: "sessions.not_found" });
  const subject = await s.service().texts.projectSubject({ subject_id: session_key }, AI);
  assert.doesNotMatch(JSON.stringify(subject), /First|Second/u, "named as a source, it says nothing of what was said");

  const [run, ...more] = follows.running("web", words);
  assert.deepEqual([more, run!.state, run!.when, run!.last?.state], [[], "on", { every_minutes: 1 }, "done"]);
  await follows.stop({ ...PERSON, audience: "workflow" });
  const [stopped] = follows.running("web", words);
  assert.deepEqual([stopped!.state, stopped!.stop], ["off", undefined], "stopped there, it is still listed, and says so");
  await assert.rejects(follows.assertAwaitable(session_key, "web"), { code: "sessions.not_found" }, "nobody waits for a session that is not looked at");
});

test("a round waits for what comes after it read, until the session stops; what it read just now does not end the wait", async t => {
  const s = await setup(t), AI: ActionCallContext = { ...PERSON, actor_id: "agent:prologue", audience: "agent", principal: { kind: "assistant" } };
  const { follows } = s.service();
  await s.follow();
  await s.service().projectAiReadSet({ allowed: true }, PERSON);
  s.later(60_000);
  await s.said("one", "First");
  await s.said("two", "First");
  await s.round();
  const { session_key } = await s.row("one");
  // Said after the last round came by, and read by the AI before the next one does.
  await s.said("one", "Second");
  const seen = (await s.service().historyRead({ session_key }, AI)).session.news!.total;
  assert.equal(seen, 2);
  await s.round();
  assert.equal(follows.awaited(session_key, seen).status, "pending");
  await writeFile(path.join(s.user, "open.json"), JSON.stringify([{ sessionId: "one", status: "busy" }]));
  await s.said("one", "Third");
  await s.round();
  assert.equal(follows.awaited(session_key, seen).status, "pending", "it is still at work");
  await writeFile(path.join(s.user, "open.json"), JSON.stringify([{ sessionId: "one", status: "idle" }]));
  await s.round();
  const over = follows.awaited(session_key, seen);
  assert.deepEqual(over, { status: "satisfied", looked_at: (await s.service().follows.read({}, PERSON)).checked_at }, "with when it was looked at");
  // Read between two rounds: what it said is known, whether it has stopped again is not.
  await s.said("one", "Fourth");
  await s.service().historyRead({ session_key }, AI);
  assert.equal(follows.awaited(session_key, seen + 1).status, "pending", "idle was said of it before this");
  await s.round();
  assert.equal(follows.awaited(session_key, seen + 1).status, "satisfied");
  // Another record of the source that cannot be told of (a session gone, a file skipped) is no reason to give this one up.
  await rm(s.file("two"));
  await writeFile(s.file("junk"), "{}\n");
  await s.said("one", "Fifth");
  await s.round();
  assert.equal((await s.service().scopeRead({}, PERSON)).sources.length > 0, true);
  assert.equal(follows.awaited(session_key, seen + 2).status, "satisfied");
});

test("120-4 how a session stands is said after each look and only when it is otherwise: how much was said in it, and whether it has stopped, never what was said; to the project's AI only what it may read", async t => {
  const s = await setup(t), said: unknown[] = [];
  const hear = () => s.service().follows.onStands(({ session_key: _key, ...stands }, first) => { said.push([stands.project_id, stands.total, stands.stopped, first]); });
  const busy = (status: string) => writeFile(path.join(s.user, "open.json"), JSON.stringify([{ sessionId: "one", status }]));
  hear();
  await s.follow();
  s.later(60_000);
  await busy("busy");
  await s.said("one", "First");
  await s.round(); await s.round();
  await busy("idle");
  await s.round(); await s.round();
  assert.deepEqual(said, [["web", 1, false, true], ["web", 1, true, false]]);
  const { session_key } = await s.row("one");
  await assert.rejects(s.service().follows.stands(session_key, "web"), { code: "sessions.not_found" });
  await s.service().projectAiReadSet({ allowed: true }, PERSON);
  const { title: _title, ...stands } = await s.service().follows.stands(session_key, "web");
  assert.deepEqual(stands, { session_key, project_id: "web", total: 1, stopped: true });
  await assert.rejects(s.service().follows.stands(session_key, "other"), { code: "sessions.not_found" });
  said.length = 0;
  await s.restart(); hear();
  await s.said("one", "Second");
  await s.round();
  assert.deepEqual(said, [["web", 2, true, true]], "what was said meanwhile is there at the first look");
});

test("a tool that does not answer holds up neither the others nor the Host's stop", async t => {
  let stuck = false;
  const s = await setup(t, () => ({ protocols: {
    codexThreadList: async (_root, _cursor, signal) => stuck ? new Promise((_resolve, reject) => { signal.addEventListener("abort", () => { reject(signal.reason); }); }) : { threads: [], next_cursor: null },
    codexThreadRead: async () => ({ entries: [], activity: "idle", reached: "start" }),
  } }), ["claude-code", "codex"]);
  await s.said("one", "Before");
  await s.find();
  await s.follow();
  stuck = true;
  s.later(6 * 60_000);
  await s.said("one", "After");
  const stop = new AbortController(), { follows } = s.service(), first = follows.check(stop.signal);
  while ((await s.news("one"))?.[0] !== 1) await new Promise(resolve => setImmediate(resolve));
  stop.abort();
  await first;
  s.later(60_000);
  await s.said("one", "Later");
  await follows.check();
  assert.deepEqual(await s.news("one"), [2, true], "the next round goes on without the one that hangs");
});

test("a Codex thread is news turn by turn, and stops when its last turn has an end or it has been quiet", async t => {
  type Entry = CodexThreadReadResponse["entries"][number];
  const entry = (position: string, at: string, text = "x"): Entry => ({ position, role: "tool", at, text, truncated: false });
  let entries: Entry[] = [entry("t1:a", "2026-12-30T05:00:00.000Z")], activity: CodexThreadReadResponse["activity"] = "idle", updated = "2026-12-30T05:00:00Z";
  const asked: unknown[] = [];
  const s = await setup(t, () => ({ protocols: {
    codexThreadList: async () => ({ threads: [{ id: "thread", title: "Check", cwd: "/tmp", updated_at: updated, activity: "unknown", parent_thread_id: null }], next_cursor: null }),
    codexThreadRead: async (_root, _id, _signal, from) => { asked.push(from); return { entries, activity, reached: from ? "from" : "start" }; },
  } }), ["codex"]);
  const { session_key } = await s.row("thread");
  await s.service().attributionSet({ session_key, decision: { kind: "project", project_id: "web" } }, PERSON);
  await s.follow();
  assert.deepEqual(await s.news("thread"), [0, false]);
  entries = [...entries, entry("t2:a", "2026-12-30T06:04:00.000Z")];
  [activity, updated] = ["unknown", "2026-12-30T06:04:00Z"];
  s.later(4 * 60_000);
  await s.round();
  assert.deepEqual(await s.news("thread"), [1, true]);
  assert.deepEqual(asked.at(-1), { position: "t1:a" });
  const stopped = () => s.service().follows.awaited(session_key, 0).status === "satisfied";
  assert.equal(stopped(), false, "a turn with no end may still be running");
  s.later(5 * 60_000);
  assert.equal(stopped(), false, "nobody looked meanwhile, so nobody knows it was quiet");
  await s.round();
  assert.equal(stopped(), true, "quiet for long enough when it was looked at, it is taken to have stopped");
  entries = [...entries, entry("t3:a", "2026-12-30T06:12:00.000Z")];
  [activity, updated] = ["running", "2026-12-30T06:12:00Z"];
  s.later(9 * 60_000);
  await s.round();
  assert.equal(stopped(), false, "a turn its record says goes on has not stopped, however quiet");
});

test("P2-7②: unauthorized non-personal historyRead refuses before follows.catchUp (zero file open, zero news written)", async t => {
  const s = await setup(t);
  const AI: ActionCallContext = { ...PERSON, actor_id: "agent:prologue", audience: "agent", principal: { kind: "assistant" } };
  await s.said("one", "Before");
  await s.find();
  await s.follow();
  s.later(60_000);
  await s.said("one", "Unread");
  const { session_key } = await s.row("one");
  s.opened.length = 0;

  // project_ai_read is OFF: refuse before any catchUp disk read or session_news write.
  await assert.rejects(s.service().historyRead({ session_key }, AI), { code: "sessions.project_ai_read_off" });
  assert.deepEqual([s.opened, await s.news("one"), s.heard.length], [[], [0, false], 0]);

  // Turn project_ai_read ON for web, then ask from another project: still zero catchUp disk read or news write.
  await s.service().projectAiReadSet({ allowed: true }, PERSON);
  await assert.rejects(s.service().historyRead({ session_key }, { ...AI, project_id: "other" }), { code: "sessions.project_ai_read_off" });
  assert.deepEqual([s.opened, await s.news("one"), s.heard.length], [[], [0, false], 0]);
});

test("C-09 (P1-14): in-flight follow read aborts on skip, attribution change, scope narrowing, folder unlink, and project purge", async t => {
  let gate: Promise<void> | undefined, reading = () => {}, linked = true;
  const s = await setup(t, base => ({
    projects: { read: async op => op({
      projects: [{ project_id: "web", display_name: "Riverside" }, { project_id: "other", display_name: "Other" }],
      bindings: [],
      directories: linked ? [{ workspace_id: "ws", canonical_path: base.files ? "" : "", realpath_verified: true, display_name: "web", project_ids: ["web"], person_project_ids: ["web"], created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" }] : [],
    }) },
    files: { ...base.files, open: async (from, relative, signal, start) => {
      if (gate) {
        reading();
        await new Promise<void>(resolve => {
          const done = () => resolve();
          signal.addEventListener("abort", done, { once: true });
          void gate!.then(done);
        });
        if (signal.aborted) throw signal.reason;
      }
      return base.files.open(from, relative, signal, start);
    } },
  }));
  // Patch the real canonical_path into the project snapshot by filing the session explicitly and using scope mode checks too.
  await s.said("one", "Initial");
  await s.find();
  const { session_key } = await s.row("one");
  await s.service().attributionSet({ session_key, decision: { kind: "project", project_id: "web" } }, PERSON);
  await s.follow();

  const during = async (change: () => Promise<unknown>) => {
    s.later(60_000);
    await s.said("one", `News-${randomUUID()}`);
    await s.find();
    let open = () => {};
    const began = new Promise<void>(resolve => { reading = resolve; });
    gate = new Promise(resolve => { open = resolve; });
    const round = s.service().follows.check();
    await began;
    await change();
    gate = undefined;
    open();
    await round;
  };

  // 1. skip(true) -> skip(false) while readOne is in flight: aborted read must not write news.
  await during(async () => {
    await s.service().follows.skip({ session_key, skipped: true }, PERSON);
    await s.service().follows.skip({ session_key, skipped: false }, PERSON);
  });
  assert.deepEqual([await s.news("one"), s.heard.filter(h => h.added > 0).length], [[0, false], 0], "skip(true)->skip(false) aborts in-flight readOne");

  // 2. attributionSet(other) -> attributionSet(web) while readOne is in flight: aborted read must not write news.
  await during(async () => {
    await s.service().attributionSet({ session_key, decision: { kind: "project", project_id: "other" } }, PERSON);
    await s.service().attributionSet({ session_key, decision: { kind: "project", project_id: "web" } }, PERSON);
  });
  assert.deepEqual([await s.news("one"), s.heard.filter(h => h.added > 0).length], [[0, false], 0], "attribution change aborts in-flight readOne");

  // 3. scopeSet narrowing (linked_projects while folder unlinked) then re-widening while readOne is in flight.
  linked = false;
  await during(async () => {
    await s.service().scopeSet({ sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "linked_projects" } }] }, PERSON);
    await s.service().scopeSet({ sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] }, PERSON);
  });
  assert.equal(s.heard.filter(h => h.added > 0).length, 0, "scope narrowing aborts in-flight readOne");

  // 4. purgeProject while readOne is in flight: aborts read, writes nothing, cleans up stopping state so re-following works.
  await s.find();
  const afterKey = (await s.row("one")).session_key;
  await s.service().attributionSet({ session_key: afterKey, decision: { kind: "project", project_id: "web" } }, PERSON);
  await during(async () => { s.service().purgeProject("web"); });
  assert.equal(s.heard.filter(h => h.added > 0).length, 0, "purgeProject aborts in-flight readOne");
  assert.equal((await s.service().follows.read({}, PERSON)).following, false);
  // Re-following after purge succeeds cleanly (no leaked stopping entry).
  assert.equal((await s.follow()).following, true);
});

test("P1-19: seen() clears unread within the 60s discovery window, and empty Codex readNews preserves since cursor", async t => {
  // Part 1: seen() within 60s window clears new_count without waiting for a discovery tick.
  const s = await setup(t);
  await s.follow();
  s.later(60_000);
  await s.said("one", "First");
  await s.round();
  assert.deepEqual(await s.news("one"), [1, true]);
  const { session_key } = await s.row("one");
  // Append a second message 1s later (within the 60s window) without calling s.find() or advancing 60s.
  s.later(1_000);
  await s.said("one", "Second");
  const last = (await s.service().historyRead({ session_key }, PERSON)).entries.at(-1)!;
  await s.service().follows.seen({ session_key, position: last.position }, PERSON);
  assert.deepEqual(await s.news("one"), [0, false], "seen() immediately catches up and clears unread within 60s");
  await s.round();
  assert.deepEqual(await s.news("one"), [0, false], "next round does not recount already-seen entries");

  // Part 2: Codex readNews with empty entries does NOT persist cursor: "" (preserves { since } filtering).
  type Entry = CodexThreadReadResponse["entries"][number];
  const entry = (position: string, at: string, text = "x"): Entry => ({ position, role: "tool", at, text, truncated: false });
  const oldHistory: Entry[] = [entry("old:1", "2026-12-29T00:00:00.000Z", "ancient")];
  let liveEntries: Entry[] = [];
  let updated = "2026-12-30T05:00:00Z";
  const asked: unknown[] = [];
  const c = await setup(t, () => ({ protocols: {
    codexThreadList: async () => ({ threads: [{ id: "empty-thread", title: "Empty", cwd: "/tmp", updated_at: updated, activity: "idle", parent_thread_id: null }], next_cursor: null }),
    codexThreadRead: async (_root, _id, _signal, from) => {
      asked.push(from);
      // Without `{ since }` or `{ position }`, a full read returns pre-since history.
      if (!from) return { entries: [...oldHistory, ...liveEntries], activity: "idle", reached: "start" };
      if ("since" in from) return { entries: liveEntries.filter(e => e.at !== null && e.at > from.since), activity: "idle", reached: "from" };
      const idx = liveEntries.findIndex(e => e.position === from.position);
      return { entries: idx >= 0 ? liveEntries.slice(idx) : [...oldHistory, ...liveEntries], activity: "idle", reached: idx >= 0 ? "from" : "start" };
    },
  } }), ["codex"]);
  const { session_key: codexKey } = await c.row("empty-thread");
  await c.service().attributionSet({ session_key: codexKey, decision: { kind: "project", project_id: "web" } }, PERSON);
  await c.follow();
  assert.deepEqual(await c.news("empty-thread"), [0, false]);
  // Next round with still-empty new entries must keep passing `{ since }`, never `undefined` or `{ position: "" }`.
  updated = "2026-12-30T06:06:00Z";
  c.later(5 * 60_000);
  await c.round();
  assert.deepEqual(await c.news("empty-thread"), [0, false], "old pre-since history must not be pulled as new");
  assert.ok(asked.length >= 2 && asked.every(from => typeof from === "object" && from !== null && "since" in from), `expected every empty read to preserve { since }, got ${JSON.stringify(asked)}`);
  // Once a real new entry arrives after `since`, it is counted and advances the position cursor.
  liveEntries = [entry("t2:a", "2026-12-30T06:12:00.000Z", "fresh")];
  updated = "2026-12-30T06:12:00Z";
  c.later(5 * 60_000);
  await c.round();
  assert.deepEqual(await c.news("empty-thread"), [1, true]);
  updated = "2026-12-30T06:18:00Z";
  c.later(5 * 60_000);
  await c.round();
  assert.deepEqual(asked.at(-1), { position: "t2:a" });
});

test("P2-7④: turning on follow with 0 new messages populates board told tool name without firing onNews", async t => {
  const told: Array<{ ref: { session_key: string }; news: { tool: string; new_count: number } }> = [];
  const s = await setup(t, () => ({
    board: {
      ready: async () => ({
        put: async () => true,
        remove: async () => {},
        state: async () => {},
        tell: async (ref: { session_key: string }, news: { tool: string; new_count: number }) => { told.push({ ref, news }); },
      }) as never,
      plugins: async () => [],
    },
  }));
  await s.service().pins.connect();
  await s.said("idle", "Already said");
  await s.find();
  const { session_key } = await s.row("idle");
  await s.follow();
  assert.equal(s.heard.length, 0, "initial 0-message follow must not emit onNews");
  assert.ok(told.some(one => one.ref.session_key === session_key && one.news.tool === "Claude Code" && one.news.new_count === 0), `expected board.tell to populate tool name on 0-message follow, got ${JSON.stringify(told)}`);

  told.length = 0;
  await s.service().projectAiReadSet({ allowed: true }, PERSON);
  await s.service().follows.assertAwaitable(session_key, "web");
  assert.ok(told.some(one => one.ref.session_key === session_key && one.news.tool === "Claude Code" && one.news.new_count === 0), "assertAwaitable also ensures board told tool name is populated");
});

test("P2-3: readLineNews and newsOfWhole return cursor: null (never 'null') when empty, preserving { since } filtering", async t => {
  const since = "2026-12-30T06:00:00.000Z";

  // 1. newsOfWhole on empty entries returns cursor: null, so a later { since } call skips pre-since entries and advances cursor on new entries.
  const emptyWhole = newsOfWhole([], { since });
  assert.deepEqual([emptyWhole.cursor, emptyWhole.lost, emptyWhole.added], [null, false, []]);
  const populatedWhole = newsOfWhole([
    { position: "m0", role: "tool", at: "2026-12-29T00:00:00.000Z", text: "old", truncated: false },
    { position: "m1", role: "tool", at: "2026-12-30T06:05:00.000Z", text: "fresh", truncated: false },
  ], emptyWhole.cursor !== null ? { cursor: emptyWhole.cursor } : { since });
  assert.ok(populatedWhole.cursor !== null && populatedWhole.cursor !== "null");
  assert.deepEqual(populatedWhole.added.map(e => e.position), ["m1"]);

  // 2. readLineNews on an empty / incomplete-line file returns cursor: null, preserving { since } until a complete line lands.
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "molis-sessions-empty-line-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const filePath = path.join(root, "empty.jsonl");
  await writeFile(filePath, '{"partial":true');
  const basePorts = createHostSessionsPorts(path.join(root, "home"), () => undefined, () => {}, { homeRoot: root, env: { HOME: root } });
  const parse = (line: { line: string }) => {
    const row = JSON.parse(line.line) as { id: string; at: string };
    return [{ position: row.id, role: "tool" as const, at: row.at, message_id: null }];
  };
  const emptyLines = await readLineNews(basePorts.files, root, "empty.jsonl", { since }, AbortSignal.any([]), parse);
  assert.deepEqual([emptyLines.cursor, emptyLines.lost, emptyLines.added], [null, false, []]);
  await writeFile(filePath, `${JSON.stringify({ id: "l0", at: "2026-12-29T00:00:00.000Z" })}\n${JSON.stringify({ id: "l1", at: "2026-12-30T06:05:00.000Z" })}\n`);
  const populatedLines = await readLineNews(basePorts.files, root, "empty.jsonl", emptyLines.cursor !== null ? { cursor: emptyLines.cursor } : { since }, AbortSignal.any([]), parse);
  assert.ok(populatedLines.cursor !== null && populatedLines.cursor !== "null");
  assert.deepEqual(populatedLines.added.map(e => e.position), ["l1"]);
});

test("the pages hear of each look at a followed project, also when nothing is new, and of none that was held back", async t => {
  const s = await setup(t), looked: string[] = [];
  const stop = s.service().follows.onChecked(project => { looked.push(project); });
  await s.said("one", "Said before");
  await s.round();
  assert.deepEqual(looked, [], "nothing is followed");
  await s.find(); await s.follow();
  looked.length = 0;
  await s.round();
  assert.deepEqual([looked, s.heard.length], [["web"], 0]);
  s.later(60_000);
  await s.service().follows.check(undefined, () => true);
  assert.deepEqual(looked, ["web"], "held back");
  await s.follow(false); await s.round();
  assert.deepEqual(looked, ["web"], "no longer followed");
  stop(); await s.follow(); await s.round();
  assert.deepEqual(looked, ["web"]);
});

test("the pages hear of anything they show of a project's sessions, once however many it was: also one that comes to a stop, gets a name or leaves without a word that is new", async t => {
  let thread = { id: "thread", title: "Check", cwd: "/tmp", updated_at: "2026-12-30T05:00:00Z", activity: "running" as "running" | "idle", parent_thread_id: null };
  const s = await setup(t, () => ({ protocols: { codexThreadList: async () => ({ threads: [thread], next_cursor: null }), codexThreadRead: async () => ({ entries: [], activity: thread.activity, reached: "start" as const }) } }), ["codex"]);
  const { session_key } = await s.row("thread"), changed: string[] = [];
  const filed = (project_id: string) => s.service().attributionSet({ session_key, decision: { kind: "project", project_id } }, PERSON), since = async () => { await told(); return changed.splice(0); };
  await filed("web");
  s.service().follows.onChanged(project => { changed.push(project); });
  await s.follow(); await s.round(); await since();
  await s.round();
  assert.deepEqual(await since(), [], "nothing changed");
  for (const next of [{ activity: "idle" as const }, { title: "Renamed" }]) {
    thread = { ...thread, ...next }; s.later(5 * 60_000); await s.round();
    assert.deepEqual([await since(), s.heard.filter(({ added }) => added).length], [["web"], 0], JSON.stringify(next));
  }
  await filed("other"); await s.round();
  assert.deepEqual(await since(), ["web"], "it is filed elsewhere now");
  await filed("web"); await s.round(); await since();
  await s.service().follows.set({ following: false }, PERSON);
  assert.deepEqual(await since(), ["web"]);
  await s.service().follows.set({ following: true }, PERSON);
  assert.deepEqual([...new Set(await since())], ["web"]);
});

test("what one round finds in many sessions is told to the pages together, not for each", async t => {
  const s = await setup(t), names = ["one", "two", "three", "four", "five"], changed: string[] = [];
  for (const name of names) await s.said(name, "Before");
  await s.find(); await s.follow(); await s.round(); await told();
  s.service().follows.onChanged(project => { changed.push(project); });
  s.later(60_000);
  for (const name of names) await s.said(name, "New");
  await s.round(); await told();
  assert.equal(s.heard.filter(({ added }) => added).length, names.length);
  assert.ok(changed.length >= 1 && changed.length < names.length, String(changed.length));
});

test("P2-7①: piAgentAdapter forwards alone=true in readNews so a trailing toolResult never leaves unread stuck", async t => {
  const s = await setup(t, undefined, ["pi-agent"]);
  const piDir = path.join(s.user, ".pi", "agent", "sessions", "proj");
  await mkdir(piDir, { recursive: true });
  const piFile = path.join(piDir, "20261230_pi-sess-1.jsonl");
  let tickMs = START;
  const appendPi = async (records: readonly Record<string, unknown>[]) => {
    const body = records.map(record => `${JSON.stringify({ timestamp: new Date(tickMs).toISOString(), ...record })}\n`).join("");
    await appendFile(piFile, body);
    await utimes(piFile, tickMs / 1000, tickMs / 1000);
  };

  await appendPi([
    { type: "session", id: "pi-sess-1", cwd: s.folder },
    { message: { role: "user", content: "Run check" } },
  ]);
  await s.find();
  tickMs += 60_000;
  s.later(60_000);
  await s.follow();
  assert.deepEqual(await s.news("pi-sess-1"), [0, false]);

  // Assistant replies with text and a toolCall -> 1 unread message.
  tickMs += 60_000;
  await appendPi([
    { message: { role: "assistant", content: [{ type: "text", text: "Checking repository" }, { type: "toolCall", id: "tc-1", name: "bash", arguments: { cmd: "ls" } }] } },
  ]);
  await s.round();
  assert.deepEqual(await s.news("pi-sess-1"), [1, true]);

  // Later tick appends a standalone trailing toolResult line: with alone=true it emits no synthetic entry and does not move last_position past the paired history entry.
  tickMs += 60_000;
  await appendPi([
    { message: { role: "toolResult", toolCallId: "tc-1", toolName: "bash", isError: false, content: "README.md" } },
  ]);
  await s.round();
  assert.deepEqual(await s.news("pi-sess-1"), [1, true], "standalone toolResult must not add a new message");

  const { session_key } = await s.row("pi-sess-1");
  const history = await s.service().historyRead({ session_key }, PERSON);
  const last = history.entries.at(-1)!;
  await s.service().follows.seen({ session_key, position: last.position }, PERSON);
  assert.deepEqual(await s.news("pi-sess-1"), [0, false], "seen() with history's last position clears unread after trailing toolResult");

  await s.round();
  assert.deepEqual(await s.news("pi-sess-1"), [0, false], "unread stays cleared on subsequent check");
});
