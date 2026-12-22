import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ExternalSessionControlState, ExternalSessionControlView } from "@molis-ai/molis-work-contracts/services/sessions";
import { createHostSessionsPorts } from "@molis-ai/molis-work-app-local-host";
import { SessionsService } from "@molis-ai/molis-work-service-sessions";

const PERSON: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };

/**
 * Stand-ins that speak the two tools' protocols as measured on Claude Code 2.1.295 and Codex 0.177.3 (specs/sessions-rebuild/control-design.md).
 * What a message says decides what they do: "ask" wants a command approved, "slow" runs one, "deaf" also ignores a stop, "crash" dies unread.
 */
const COMMON = `
const fs = require("node:fs"), path = require("node:path"), { spawn } = require("node:child_process");
const home = process.env.HOME, note = (name, text) => fs.appendFileSync(path.join(home, name), text + "\\n");
const say = o => process.stdout.write(JSON.stringify(o) + "\\n");
// Like the real tools, a command gets a process group of its own.
const work = () => { const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" }); note("commands", String(c.pid)); return c; };
const lines = on => require("node:readline").createInterface({ input: process.stdin }).on("line", l => on(JSON.parse(l)));
note("starts", JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), nested: process.env.CLAUDECODE ?? null, launch: process.env.NODE_OPTIONS ?? null }));`;
const CLAUDE = `#!${process.execPath}
if (process.argv[2] === "--version") { console.log("2.1.295 (Claude Code)"); process.exit(0); }
if (process.argv[2] === "agents") { try { process.stdout.write(require("node:fs").readFileSync(process.env.HOME + "/open.json")); } catch { console.log("[]"); } process.exit(0); }
${COMMON}
const id = process.argv[process.argv.indexOf("--resume") + 1], file = path.join(home, ".claude/projects/p", id + ".jsonl");
let child = null, deaf = false;
const end = (extra = {}) => say({ type: "result", subtype: "success", is_error: false, session_id: id, ...extra });
lines(m => {
  if (m.type === "user") {
    const text = m.message.content;
    if (text === "crash") process.exit(3);
    fs.appendFileSync(file, JSON.stringify({ type: "user", uuid: m.uuid, sessionId: id, message: m.message }) + "\\n");
    if (text === "crash after") process.exit(3);
    say({ type: "user", uuid: m.uuid, isReplay: true, message: m.message });
    if (text === "signed out") { say({ type: "assistant", error: "authentication_failed", message: { content: [] } }); return end({ is_error: true }); }
    if (text === "ask") return say({ type: "control_request", request_id: "ask-1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "npm test", description: "x" } } });
    if (text === "slow" || text === "deaf") { deaf = text === "deaf"; child = work(); return say({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: {} }] } }); }
    end();
  } else if (m.type === "control_response") { note("answers", JSON.stringify(m.response.response)); end(); }
  else if (m.request?.subtype === "interrupt" && !deaf) { child?.kill("SIGKILL"); say({ type: "control_response", response: { subtype: "success", request_id: m.request_id } }); end({ subtype: "error_during_execution", is_error: true }); }
}).on("close", () => process.exit(0));`;
const CODEX = `#!${process.execPath}
if (process.argv[2] === "--version") { console.log("codex-cli 0.177.3"); process.exit(0); }
${COMMON}
const file = path.join(home, "thread.json"), read = () => JSON.parse(fs.readFileSync(file, "utf8"));
let child = null, turn = null, n = 0;
const reply = (id, result) => say({ jsonrpc: "2.0", id, result }), tell = (method, params) => say({ jsonrpc: "2.0", method, params });
const done = status => { const t = turn; turn = null; tell("turn/completed", { threadId: "t", turn: { id: t, status, error: null } }); };
lines(m => {
  if (m.method === "initialize") return reply(m.id, {});
  if (m.method === "thread/list") return reply(m.id, { data: [{ id: read().id, name: "Signup", cwd: read().cwd, updatedAt: 1797000000, status: { type: "notLoaded" } }], nextCursor: null });
  if (m.method === "thread/read") return reply(m.id, { thread: { id: read().id, status: { type: "notLoaded" }, turns: [{ items: read().items }] } });
  if (m.method === "thread/resume") return fs.existsSync(path.join(home, "taken")) ? say({ jsonrpc: "2.0", id: m.id, error: { code: -32600, message: "thread t already has an active writer" } }) : reply(m.id, { thread: { id: "t" } });
  if (m.method === "turn/start" || m.method === "turn/steer") {
    if (m.method === "turn/start") { turn = "turn-" + ++n; reply(m.id, { turn: { id: turn, status: "inProgress" } }); } else reply(m.id, { turnId: turn });
    const item = { type: "userMessage", id: "i", clientId: m.params.clientUserMessageId, content: m.params.input }, t = read(), text = m.params.input[0].text;
    t.items.push(item); fs.writeFileSync(file, JSON.stringify(t));
    tell("item/started", { item });
    if (text === "ask") return say({ jsonrpc: "2.0", id: 900, method: "item/commandExecution/requestApproval", params: { threadId: "t", turnId: turn, itemId: "c", command: "npm test", cwd: read().cwd } });
    if (text === "slow") { child = work(); return tell("item/started", { item: { type: "commandExecution", id: "c" } }); }
    return done("completed");
  }
  if (m.id === 900) { note("answers", JSON.stringify(m.result)); return done("completed"); }
  if (m.method === "turn/interrupt") { reply(m.id, {}); return done("interrupted"); }
  if (m.method === "thread/backgroundTerminals/clean") { child?.kill("SIGKILL"); return reply(m.id, {}); }
}).on("close", () => process.exit(0));`;

async function setup(t: TestContext, entry: "claude-code" | "codex") {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "molis-session-control-")));
  const user = path.join(root, "user"), bin = path.join(root, "bin"), folder = path.join(root, "web"), id = randomUUID();
  for (const dir of [path.join(root, "home"), path.join(user, ".claude/projects/p"), bin, folder]) await mkdir(dir, { recursive: true });
  await writeFile(path.join(bin, "claude"), CLAUDE, { mode: 0o755 });
  await writeFile(path.join(bin, "codex"), CODEX, { mode: 0o755 });
  await writeFile(path.join(user, ".claude/projects/p", `${id}.jsonl`), `${JSON.stringify({ type: "user", uuid: randomUUID(), sessionId: id, cwd: folder, timestamp: "2026-12-21T06:00:00Z", message: { role: "user", content: "Signup" } })}\n`);
  await writeFile(path.join(user, "thread.json"), JSON.stringify({ id, cwd: folder, items: [] }));
  const open = () => new SessionsService(path.join(root, "home"), createHostSessionsPorts(path.join(root, "home"), () => undefined, () => {}, {
    homeRoot: user, env: { PATH: bin, HOME: user, CLAUDECODE: "1", NODE_OPTIONS: "--no-warnings" }, ports: { projects: { read: async op => op({ projects: [], directories: [], bindings: [] }) } },
  }));
  const s = { service: open(), user, folder, id, key: "" };
  t.after(async () => {
    s.service.close();
    for (const pid of await lines("commands")) try { process.kill(Number(pid), "SIGKILL"); } catch { /* already gone, as it should be */ }
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const lines = async (name: string) => (await readFile(path.join(user, name), "utf8").catch(() => "")).split("\n").filter(Boolean);
  await s.service.scopeSet({ sources: [{ entry_id: entry, allowed: true, directories: { mode: "all" } }] }, PERSON);
  await s.service.waitForDiscoveryIdle();
  const rows = (await s.service.list({ view: "all" }, PERSON)).sessions;
  assert.equal(rows.length, 1);
  s.key = rows[0]!.session_key;
  const control = () => s.service.control;
  const send = (text: string, message_id: string = randomUUID(), extra: object = {}) => control().send({ session_key: s.key, message_id, text, ...extra }, PERSON);
  /** Follows the run the way the page does: each read waits for the next change. */
  const until = async (done: (view: ExternalSessionControlView) => boolean): Promise<ExternalSessionControlView> => {
    let view = await control().read({ session_key: s.key }, PERSON);
    while (!done(view)) view = await control().read({ session_key: s.key, after_revision: view.revision }, { ...PERSON, signal: AbortSignal.timeout(20_000) });
    return view;
  };
  const at = (state: ExternalSessionControlState) => until(view => view.state === state);
  const alive = async () => (await lines("commands")).filter(pid => { try { process.kill(Number(pid), 0); return true; } catch { return false; } }).length;
  return { s, row: rows[0]!, control, send, until, at, lines, alive, reopen: () => { s.service.close(); s.service = open(); } };
}

for (const [entry, resting] of [["claude-code", "idle"], ["codex", "unknown"]] as const) {
  test(`SRB-03 ${entry}: a message runs the tool in the session's own folder, is confirmed by its id, and the tool leaves when the turn is over`, async t => {
    const { s, control, send, at, lines } = await setup(t, entry);
    const opened = await control().open({ session_key: s.key }, PERSON);
    assert.deepEqual([opened.controllable, opened.state, opened.failure], [true, resting, null]);
    assert.deepEqual((await lines("starts")).filter(line => line.includes("--resume")), [], "resuming starts nothing yet");
    const id = randomUUID();
    assert.equal((await send("  Fit it at 320 px too.\n", id)).state, "running");
    const after = await at(resting);
    assert.deepEqual([after.delivered, after.messages, after.failure], [id, [], null]);
    const run = (await lines("starts")).map(line => JSON.parse(line)).find(item => item.cwd === s.folder);
    assert.ok(run, "it ran where the session lives");
    assert.equal(run.nested, null, "the tool is not told it runs inside another session");
    assert.equal(run.launch, null, "code that would load before the tool is not passed on");
    const record = await readFile(entry === "codex" ? path.join(s.user, "thread.json") : path.join(s.user, ".claude/projects/p", `${s.id}.jsonl`), "utf8");
    assert.ok(record.includes(JSON.stringify("  Fit it at 320 px too.\n")), "sent exactly as typed");
    assert.equal((await send("  Fit it at 320 px too.\n", id)).delivered, id);
    assert.equal(record.split(id).length, (await readFile(entry === "codex" ? path.join(s.user, "thread.json") : path.join(s.user, ".claude/projects/p", `${s.id}.jsonl`), "utf8")).split(id).length, "the same request twice is one message");
  });

  test(`SRB-11 ${entry}: what the tool asks waits for the person, and the answer goes back once`, async t => {
    const { s, control, send, at, lines } = await setup(t, entry);
    for (const decision of ["deny", "allow"] as const) {
      await send("ask");
      const { ask } = await at("asking");
      assert.deepEqual([ask?.kind, ask?.detail], ["command", "npm test"]);
      await control().answer({ session_key: s.key, ask_id: ask!.ask_id, decision }, PERSON);
      await assert.rejects(control().answer({ session_key: s.key, ask_id: ask!.ask_id, decision: "allow" }, PERSON), { code: "sessions.control_changed" });
      await at(resting);
    }
    const answers = (await lines("answers")).map(line => JSON.parse(line));
    assert.deepEqual(answers.map(answer => answer.behavior ?? answer.decision), entry === "codex" ? ["decline", "accept"] : ["deny", "allow"]);
    if (entry === "claude-code") assert.deepEqual(answers[1].updatedInput, { command: "npm test", description: "x" }, "the tool's own arguments, unchanged");
  });

  test(`SRB-18 ${entry}: a stop is over only when the command it was running is gone too`, async t => {
    const { s, control, send, until, at, alive } = await setup(t, entry);
    await send("slow");
    await until(view => view.working_on !== null);
    assert.equal(await alive(), 1);
    assert.equal((await control().stop({ session_key: s.key }, PERSON)).state, "stopping");
    const stopped = await at(resting);
    assert.deepEqual([stopped.failure, await alive()], [null, 0]);
    await assert.rejects(control().stop({ session_key: s.key }, PERSON), { code: "sessions.control_changed" });
  });
}

test("SRB-18: ending a tool that will not stop ends the commands it started, which live in groups of their own", async t => {
  const { s, control, send, until, at, alive } = await setup(t, "claude-code");
  await send("deaf");
  await until(view => view.working_on !== null);
  await control().stop({ session_key: s.key }, PERSON);
  assert.equal(await alive(), 1);
  await control().stop({ session_key: s.key, force: true }, PERSON);
  await at("idle");
  assert.equal(await alive(), 0);
});

test("SRB-04: a lost receipt is checked against the original record, and only a message that is not there can be sent again", async t => {
  const { s, control, send, at } = await setup(t, "claude-code");
  const arrived = randomUUID(), lost = randomUUID();
  await send("crash after", arrived);
  const first = await at("idle");
  assert.deepEqual([first.failure, first.messages.map(m => [m.message_id, m.state])], ["tool_failed", [[arrived, "unconfirmed"]]]);
  await assert.rejects(send("crash after", randomUUID(), { replaces: arrived }), { code: "sessions.control_changed" }, "unchecked is not missing");
  const found = await control().checkMessage({ session_key: s.key, message_id: arrived }, PERSON);
  assert.deepEqual([found.delivered, found.messages], [arrived, []]);
  await send("crash", lost);
  await at("idle");
  const missing = await control().checkMessage({ session_key: s.key, message_id: lost }, PERSON);
  assert.deepEqual(missing.messages.map(m => [m.text, m.state]), [["crash", "missing"]]);
  const again = randomUUID();
  await send("fine now", again, { replaces: lost });
  assert.deepEqual([(await at("idle")).delivered, (await control().read({ session_key: s.key }, PERSON)).messages], [again, []]);
});

test("SRB-04: a message on its way when the Host stopped is unconfirmed afterwards, and is not sent again", async t => {
  const { s, control, send, until, reopen, lines } = await setup(t, "claude-code");
  await send("slow");
  await until(view => view.delivered !== null);
  const id = randomUUID();
  await send("deaf", id);
  const starts = (await lines("starts")).length;
  reopen();
  const view = await control().read({ session_key: s.key }, PERSON);
  assert.ok(view.messages.every(message => message.state === "unconfirmed"));
  assert.equal((await lines("starts")).length, starts);
});

test("SRB-18: a session open somewhere else is never given a second writer", async t => {
  const claude = await setup(t, "claude-code");
  await writeFile(path.join(claude.s.user, "open.json"), JSON.stringify([{ sessionId: claude.s.id, status: "idle" }, { sessionId: randomUUID(), status: "busy" }]));
  assert.equal((await claude.control().open({ session_key: claude.s.key }, PERSON)).state, "away");
  await assert.rejects(claude.send("hello"), { code: "sessions.open_elsewhere" });
  assert.deepEqual([await claude.lines("starts"), (await claude.control().read({ session_key: claude.s.key }, PERSON)).messages], [[], []]);
  const codex = await setup(t, "codex");
  await writeFile(path.join(codex.s.user, "taken"), "");
  const id = randomUUID();
  await codex.send("hello", id);
  const refused = await codex.at("away");
  assert.deepEqual([refused.failure, refused.messages.map(m => [m.message_id, m.state])], [null, [[id, "missing"]]], "Codex refuses before taking it");
});

test("a missing tool, a missing folder and a signed-out tool are three different answers", async t => {
  const { s, control, send, at } = await setup(t, "claude-code");
  await send("signed out");
  assert.equal((await at("idle")).failure, "needs_login");
  await rm(s.folder, { recursive: true });
  assert.equal((await control().open({ session_key: s.key }, PERSON)).failure, "folder_missing");
  await assert.rejects(send("hello"), { code: "sessions.control_unavailable", details: { failure: "folder_missing" } });
  await rm(path.join(s.user, "../bin/claude"));
  assert.equal((await control().open({ session_key: s.key }, PERSON)).failure, "tool_missing");
});

test("S-sessions-control-person: only the person, directly, can run a session, and withdrawing the read scope ends what runs", async t => {
  const { s, control, send, until, alive, lines } = await setup(t, "claude-code");
  const others: ActionCallContext[] = [
    ...(["agent", "workflow", "mcp", "plugin"] as const).map(audience => ({ ...PERSON, audience, principal: { kind: "agent", entry: audience } }) as unknown as ActionCallContext),
    { ...PERSON, delegated_by: { actor_id: "agent" } } as unknown as ActionCallContext,
  ];
  for (const caller of others) {
    const id = randomUUID();
    await assert.rejects(async () => control().send({ session_key: s.key, message_id: id, text: "run" }, caller), { code: "actions.forbidden" });
    for (const call of [control().open({ session_key: s.key }, caller), control().read({ session_key: s.key }, caller), control().stop({ session_key: s.key }, caller),
      control().answer({ session_key: s.key, ask_id: "ask-1", decision: "allow" }, caller), control().checkMessage({ session_key: s.key, message_id: id }, caller)]) {
      await assert.rejects(call, { code: "actions.forbidden" });
    }
  }
  assert.deepEqual(await lines("starts"), []);
  await send("deaf");
  await until(view => view.working_on !== null);
  await s.service.scopeSet({ sources: [{ entry_id: "claude-code", allowed: false, directories: { mode: "all" } }] }, PERSON);
  for (let i = 0; i < 100 && await alive(); i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(await alive(), 0);
  await assert.rejects(send("hello"), { code: "sessions.not_allowed" });
  await assert.doesNotReject(access(s.folder));
});
