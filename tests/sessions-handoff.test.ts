import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createHostSessionsPorts } from "@molis-ai/molis-work-app-local-host";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ExternalSessionHandoffBeginInput, ExternalSessionHandoffStage } from "@molis-ai/molis-work-contracts/services/sessions";
import { SessionsService, type SessionHandoffPort } from "@molis-ai/molis-work-service-sessions";
import { writeSessionTools } from "./fixtures/session-tools.js";

const PERSON: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
const HEADINGS = { carried: "What to know:", whole: "The whole conversation:" };

/** A Claude Code session to hand over, with Codex allowed beside it; both tools are stand-ins. */
async function setup(t: TestContext, options: { codex?: boolean; prepare?: SessionHandoffPort["prepare"] } = {}) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "molis-session-handoff-")));
  const user = path.join(root, "user"), bin = path.join(root, "bin"), folder = path.join(root, "web"), id = randomUUID();
  for (const dir of [path.join(root, "home"), path.join(user, ".claude/projects/p"), bin, folder]) await mkdir(dir, { recursive: true });
  await writeSessionTools(bin);
  const record = (type: string, content: string, minute: number) => JSON.stringify({ type, uuid: randomUUID(), sessionId: id, cwd: folder, timestamp: `2026-12-21T06:0${minute}:00Z`, message: { role: type, content } });
  await writeFile(path.join(user, ".claude/projects/p", `${id}.jsonl`), `${[record("user", "The signup button wraps", 0), record("assistant", "Padding is 12 now", 1), record("user", "Keep the icon", 2)].join("\n")}\n`);
  const open = () => {
    const ports = createHostSessionsPorts(path.join(root, "home"), () => undefined, () => {}, {
      homeRoot: user, env: { PATH: bin, HOME: user }, ports: { projects: { read: async op => op({ projects: [], directories: [], bindings: [] }) } },
    });
    const handoff = ports.handoff!();
    return new SessionsService(path.join(root, "home"), { ...ports, handoff: () => ({ ...handoff, prepare: options.prepare ?? null }) });
  };
  const s = { service: open(), folder, key: "" };
  const lines = async (name: string) => (await readFile(path.join(user, name), "utf8").catch(() => "")).split("\n").filter(Boolean);
  t.after(async () => {
    s.service.close();
    for (const pid of await lines("commands")) try { process.kill(Number(pid), "SIGKILL"); } catch { /* already gone */ }
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  /** The scope is set whole: what is left out is not allowed. */
  const allow = (claude: boolean) => s.service.scopeSet({ sources: [{ entry_id: "claude-code", allowed: claude, directories: { mode: "all" } },
    ...(options.codex === false ? [] : [{ entry_id: "codex" as const, allowed: true, directories: { mode: "all" as const } }])] }, PERSON);
  await allow(true);
  await s.service.waitForDiscoveryIdle();
  s.key = (await s.service.list({ view: "all" }, PERSON)).sessions.find(row => row.identity?.native_id === id)!.session_key;
  const begin = (input: Partial<ExternalSessionHandoffBeginInput> = {}) => s.service.handoffs.begin({ handoff_id: randomUUID(), session_key: s.key, to: { kind: "tool", entry_id: "codex" }, original: "stopped",
    task: "  Fit it at 320 px too. ", carried: ["Keep the icon"], whole: false, headings: HEADINGS, ...input }, PERSON);
  const latest = async () => (await s.service.handoffs.read({ session_key: s.key }, PERSON)).handoff;
  const until = async (stage: ExternalSessionHandoffStage) => {
    for (;;) { const now = await latest(); if (now?.stage === stage) return now; await new Promise(resolve => setTimeout(resolve, 25)); }
  };
  const say = (text: string) => s.service.control.send({ session_key: s.key, message_id: randomUUID(), text }, PERSON);
  const starts = async () => (await lines("starts")).map(line => JSON.parse(line) as { argv: string[]; cwd: string }).filter(run => run.argv.includes("app-server") && run.cwd === folder).length;
  return { s, allow, begin, latest, until, say, starts, user, reopen: () => { s.service.close(); s.service = open(); } };
}

test("another tool goes on in a session of its own, told the person's words, what they kept and where the conversation is", async t => {
  const { s, begin, user, starts } = await setup(t);
  assert.deepEqual((await s.service.handoffs.read({ session_key: s.key }, PERSON)).tools, [{ entry_id: "codex", display_name: "Codex", starts: true }]);
  const done = await begin({ whole: true });
  assert.deepEqual([done.stage, done.target?.kind, done.failure], ["taken", "session", null]);
  const [words, carried, whole] = done.message!.split("\n\n");
  assert.deepEqual([words, carried], ["  Fit it at 320 px too. ", "What to know:\n- Keep the icon"]);
  const file = whole!.slice(HEADINGS.whole.length + 1), text = await readFile(file, "utf8");
  t.after(() => rm(path.dirname(file), { recursive: true, force: true }));
  assert.ok(text.indexOf("The signup button wraps") < text.indexOf("Padding is 12 now") && text.includes("Keep the icon"));
  assert.deepEqual([(await stat(file)).mode & 0o777, (await stat(path.dirname(file))).mode & 0o777], [0o400, 0o700], "only the person can open it");
  assert.equal(await starts(), 1);
  assert.equal(JSON.parse(await readFile(path.join(user, "thread.json"), "utf8")).items[0].content[0].text, done.message, "sent as shown");
  assert.equal((await s.service.control.read({ session_key: done.target!.id }, PERSON)).controllable, true, "the new session can be followed from here");
});

test("nothing is handed over before the original has stopped, and a repeat starts nothing twice", async t => {
  const { s, begin, until, say, starts } = await setup(t);
  await say("deaf");
  await assert.rejects(begin(), { code: "sessions.control_changed" }, "it is not stopped");
  const handoff_id = randomUUID();
  assert.equal((await begin({ handoff_id, original: "stop" })).stage, "stopping");
  assert.equal(await starts(), 0);
  assert.equal((await begin({ handoff_id, original: "stop" })).stage, "stopping");
  await s.service.control.stop({ session_key: s.key, force: true }, PERSON);
  const taken = await until("taken");
  assert.equal(await starts(), 1);
  assert.deepEqual(await begin({ handoff_id, original: "stop" }), taken);
  assert.equal(await starts(), 1);
});

test("in parallel the original keeps running", async t => {
  const { s, begin, say } = await setup(t);
  await say("slow");
  assert.equal((await begin({ original: "parallel" })).stage, "taken");
  assert.ok(["running", "asking"].includes((await s.service.control.read({ session_key: s.key }, PERSON)).state));
});

test("the Assistant or a plugin is started by the page under one request id, and a refusal gets a new one", async t => {
  const { s, begin } = await setup(t);
  const ready = await begin({ to: { kind: "assistant" } });
  assert.deepEqual([ready.stage, ready.request_id, ready.message], ["ready", ready.handoff_id, null]);
  const ref = { handoff_id: ready.handoff_id }, start = { ...ref, request_id: ready.request_id, to: { kind: "assistant" as const } };
  const brief = await s.service.handoffs.brief(start, PERSON);
  assert.deepEqual([brief.carried, brief.conversation], [["Keep the icon"], null]);
  for (const other of [{ ...start, request_id: randomUUID() }, { ...start, to: { kind: "plugin" as const, plugin_id: "p" } }]) {
    await assert.rejects(s.service.handoffs.brief(other, PERSON), { code: "sessions.control_changed" }, "only the start it waits for gets it");
  }
  await assert.rejects(s.service.handoffs.brief(start, { ...PERSON, audience: "agent" }), { code: "actions.forbidden" });
  const refused = await s.service.handoffs.settle({ ...ref, request_id: ready.request_id, work_id: null }, PERSON);
  assert.equal(refused.stage, "failed");
  assert.notEqual(refused.request_id, ready.request_id);
  await assert.rejects(s.service.handoffs.settle({ ...ref, request_id: ready.request_id, work_id: "w" }, PERSON), { code: "sessions.control_changed" });
  const again = await s.service.handoffs.retry(ref, PERSON);
  assert.deepEqual([again.stage, again.task], ["ready", "  Fit it at 320 px too. "]);
  const taken = await s.service.handoffs.settle({ ...ref, request_id: again.request_id, work_id: "w" }, PERSON);
  assert.deepEqual([taken.stage, taken.target], ["taken", { kind: "work", id: "w" }]);
  await assert.rejects(s.service.handoffs.brief({ ...start, request_id: again.request_id }, PERSON), { code: "sessions.control_changed" }, "nor once it was taken");
});

test("a choice outlives the Host: what was waiting for the stop goes on, and withdrawing the read scope hands nothing on", async t => {
  const { s, allow, begin, say, latest, until, reopen, starts } = await setup(t);
  await say("deaf");
  await begin({ original: "stop" });
  await allow(false);
  await new Promise(resolve => setTimeout(resolve, 1_500));
  assert.equal(await starts(), 0);
  await allow(true);
  assert.equal((await latest())!.stage, "failed");
  await s.service.waitForDiscoveryIdle();
  await say("deaf");
  await begin({ original: "stop" });
  reopen();
  await until("taken");
  assert.equal(await starts(), 1);
});

test("what a model picks keeps only what points at the conversation, and without a model the person still writes the line", async t => {
  const given: unknown[] = [];
  const { s } = await setup(t, { prepare: async (entries, _signal, before) => {
    await before();
    given.push(...entries);
    return { task: "Fit 320 px", items: [{ text: "Keep the icon", entry: 2 }, { text: "invented", entry: 9 }, { text: " ", entry: 0 }] };
  } });
  const draft = await s.service.handoffs.prepare({ session_key: s.key }, PERSON), { entries } = await s.service.historyRead({ session_key: s.key }, PERSON);
  assert.deepEqual(draft, { task: "Fit 320 px", items: [{ text: "Keep the icon", position: entries[2]!.position }] });
  assert.deepEqual(given, [{ who: "person", text: "The signup button wraps" }, { who: "tool", text: "Padding is 12 now" }, { who: "person", text: "Keep the icon" }]);
  const { s: bare } = await setup(t);
  await assert.rejects(bare.service.handoffs.prepare({ session_key: bare.key }, PERSON), { code: "sessions.handoff_unprepared" });
});

test("S-sessions-control-person: only the person, directly, can hand a session over", async t => {
  const { s } = await setup(t, { codex: false });
  const input = { handoff_id: randomUUID(), session_key: s.key, to: { kind: "assistant" as const }, original: "stopped" as const, task: "x", carried: [], whole: false };
  for (const caller of [{ ...PERSON, audience: "agent" as const }, { ...PERSON, delegated_by: "plugin:x" }]) {
    await assert.rejects(s.service.handoffs.begin(input, caller as ActionCallContext), { code: "actions.forbidden" });
    await assert.rejects(s.service.handoffs.prepare({ session_key: s.key }, caller as ActionCallContext), { code: "actions.forbidden" });
  }
  assert.deepEqual((await s.service.handoffs.read({ session_key: s.key }, PERSON)), { handoff: null, tools: [] }, "a tool the person does not let Molis read is not offered");
});
