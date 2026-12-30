import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, mkdtemp, realpath, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createHostSessionsPorts } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ExternalSessionRow } from "@molis-ai/molis-work-contracts/services/sessions";
import { SessionsService, identifySessionDirectory, type CodexThreadReadResponse, type SessionNewsRead, type SessionsPorts } from "@molis-ai/molis-work-service-sessions";
import { writeSessionTools } from "./fixtures/session-tools.js";

const PERSON: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "web", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
const START = Date.parse("2026-12-30T06:00:00Z");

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
