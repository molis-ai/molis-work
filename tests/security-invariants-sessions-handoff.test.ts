import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createHostSessionsPorts } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ExternalSessionHandoffBeginInput, ExternalSessionHandoffStage } from "@molis-ai/molis-work-contracts/services/sessions";
import { redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import { SessionsService, type SessionHandoffPort } from "@molis-ai/molis-work-service-sessions";
import { CODING, codingPart, handsToCoding } from "./fixtures/coding-part.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { bench, HAND, PROJECT, until, type Reply } from "./fixtures/assistant-bench.js";
import { TAKER } from "./fixtures/work-taker.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { untilSetup } from "./fixtures/connector-assistant-model.js";
import { writeSessionTools } from "./fixtures/session-tools.js";

const PERSON: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
const SECRET = ["ghp", "a1B2".repeat(9)].join("_");
const HEADINGS = { carried: "What to know:", whole: "The whole conversation:" };

/** A Claude Code session to hand over, with Codex allowed beside it; both tools are stand-ins. */
async function setup(t: TestContext, options: { codex?: boolean; prepare?: SessionHandoffPort["prepare"] } = {}) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "molis-session-handoff-")));
  const user = path.join(root, "user"), bin = path.join(root, "bin"), folder = path.join(root, "web"), id = randomUUID();
  for (const dir of [path.join(root, "home"), path.join(user, ".claude/projects/p"), bin, folder]) await mkdir(dir, { recursive: true });
  await writeSessionTools(bin);
  const record = (type: string, content: string, minute: number) => JSON.stringify({ type, uuid: randomUUID(), sessionId: id, cwd: folder, timestamp: `2026-12-21T06:0${minute}:00Z`, message: { role: type, content } });
  await writeFile(path.join(user, ".claude/projects/p", `${id}.jsonl`), `${[record("user", "The signup button wraps", 0), record("assistant", "Padding is 12 now", 1), record("user", "Keep the icon", 2)].join("\n")}\n`);
  const controlCalls = { ready: 0, create: 0, failNextCreate: false };
  const open = () => {
    const ports = createHostSessionsPorts(path.join(root, "home"), () => undefined, () => {}, {
      homeRoot: user, env: { PATH: bin, HOME: user }, ports: { projects: { read: async op => op({ projects: [], directories: [], bindings: [] }) } },
    });
    const handoff = ports.handoff!(), control = ports.control!;
    return new SessionsService(path.join(root, "home"), {
      ...ports,
      control: {
        ...control,
        ready: (...args) => { controlCalls.ready++; return control.ready(...args); },
        create: (...args) => {
          controlCalls.create++;
          if (controlCalls.failNextCreate) { controlCalls.failNextCreate = false; return Promise.resolve("tool_failed"); }
          return control.create(...args);
        },
      },
      handoff: () => ({ ...handoff, prepare: options.prepare ?? null }),
    });
  };
  const s = { service: open(), folder, key: "" };
  const lines = async (name: string) => (await readFile(path.join(user, name), "utf8").catch(() => "")).split("\n").filter(Boolean);
  t.after(async () => {
    await s.service.close();
    for (const pid of await lines("commands")) try { process.kill(Number(pid), "SIGKILL"); } catch { /* already gone */ }
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  /** The scope is set whole: what is left out is not allowed. */
  const allow = (claude: boolean, claudeMode: "all" | "linked_projects" = "all") => s.service.scopeSet({ sources: [{ entry_id: "claude-code", allowed: claude, directories: { mode: claudeMode } },
    ...(options.codex === false ? [] : [{ entry_id: "codex" as const, allowed: true, directories: { mode: "all" as const } }])] }, PERSON);
  await allow(true);
  await s.service.waitForDiscoveryIdle();
  s.key = (await s.service.list({ view: "all" }, PERSON)).sessions.find(row => "identity" in row && row.identity.native_id === id)!.session_key;
  const begin = (input: Partial<ExternalSessionHandoffBeginInput> = {}) => s.service.handoffs.begin({ handoff_id: randomUUID(), session_key: s.key, to: { kind: "tool", entry_id: "codex" }, original: "stopped",
    task: "  Fit it at 320 px too. ", carried: ["Keep the icon"], whole: false, headings: HEADINGS, ...input }, PERSON);
  const latest = async () => (await s.service.handoffs.read({ session_key: s.key }, PERSON)).handoff;
  const until = async (stage: ExternalSessionHandoffStage) => {
    for (;;) { const now = await latest(); if (now?.stage === stage) return now; await new Promise(resolve => setTimeout(resolve, 25)); }
  };
  const say = (text: string) => s.service.control.send({ session_key: s.key, message_id: randomUUID(), text }, PERSON);
  /** The original at work on what it will not stop by itself. Stopped before its tool has started, it would simply never start, and there would be nothing to wait for. */
  const busy = async () => {
    await say("deaf");
    while ((await s.service.control.read({ session_key: s.key }, PERSON)).working_on === null) await new Promise(resolve => setTimeout(resolve, 25));
  };
  const starts = async () => (await lines("starts")).map(line => JSON.parse(line) as { argv: string[]; cwd: string }).filter(run => run.argv.includes("app-server") && run.cwd === folder).length;
  return { s, id, allow, begin, latest, until, say, busy, starts, user, controlCalls, reopen: async () => { await s.service.close(); s.service = open(); } };
}

test("another tool goes on in a session of its own, told the person's words, what they kept and where the conversation is", async t => {
  const { s, allow, begin, user, starts } = await setup(t);
  assert.deepEqual((await s.service.handoffs.read({ session_key: s.key }, PERSON)).tools, [{ entry_id: "codex", display_name: "Codex", starts: true }]);
  const done = await begin({ whole: true });
  assert.deepEqual([done.stage, done.target?.kind, done.failure], ["taken", "session", null]);
  const [words, carried, whole] = done.message!.split("\n\n");
  assert.deepEqual([words, carried], ["  Fit it at 320 px too. ", "What to know:\n- Keep the icon"]);
  const file = whole!.slice(HEADINGS.whole.length + 1), text = await readFile(file, "utf8");
  assert.ok(text.indexOf("The signup button wraps") < text.indexOf("Padding is 12 now") && text.includes("Keep the icon"));
  assert.deepEqual([(await stat(file)).mode & 0o777, (await stat(path.dirname(file))).mode & 0o777], [0o400, 0o700], "only the person can open it");
  assert.equal(await starts(), 1);
  assert.equal(JSON.parse(await readFile(path.join(user, "thread.json"), "utf8")).items[0].content[0].text, done.message, "sent as shown");
  assert.equal((await s.service.control.read({ session_key: done.target!.id }, PERSON)).controllable, true, "the new session can be followed from here");
  await s.service.discoveryRun({}, PERSON); await s.service.waitForDiscoveryIdle();
  assert.equal((await s.service.list({ view: "all" }, PERSON)).sessions.find(row => row.session_key === done.target!.id)!.title?.trim(), "Fit it at 320 px too.", "read again, it keeps the title of its task");
  await allow(false);
  for (let i = 0; i < 100 && await stat(file).then(() => true, () => false); i++) await new Promise(resolve => setTimeout(resolve, 20));
  await assert.rejects(stat(path.dirname(file)), { code: "ENOENT" }, "and the copy goes with the read scope it came from");
});

test("nothing is handed over before the original has stopped, and a repeat starts nothing twice", async t => {
  const { s, begin, until, busy, starts } = await setup(t);
  await busy();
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
  // Two windows at once, and one of them twice: one receiver.
  const twice = randomUUID(), pressed = await Promise.allSettled([begin({ handoff_id: twice }), begin({ handoff_id: twice }), begin()]);
  assert.deepEqual(pressed.map(one => one.status === "fulfilled" ? one.value.stage : (one.reason as { code: string }).code), ["taken", "taken", "sessions.control_changed"]);
  assert.equal(await starts(), 2);
});

test("a read scope withdrawn while the receiver starts hands nothing on, and nothing is left running", async t => {
  const { s, allow, begin, user, starts } = await setup(t);
  await writeFile(path.join(user, "late"), "");
  const beginning = begin({ whole: true });
  while (!await starts()) await new Promise(resolve => setTimeout(resolve, 20));
  await allow(false);
  const failed = await beginning;
  assert.deepEqual([failed.stage, failed.target], ["failed", null]);
  assert.deepEqual(JSON.parse(await readFile(path.join(user, "thread.json"), "utf8")).items, [], "the receiver was told nothing");
  // Allowed again and tried again, the receiver finds the conversation where the message says it is.
  await allow(true);
  await s.service.waitForDiscoveryIdle();
  const taken = await s.service.handoffs.retry({ handoff_id: failed.handoff_id }, PERSON);
  assert.equal(taken.stage, "taken");
  assert.match(await readFile(taken.message!.split("\n").at(-1)!, "utf8"), /The signup button wraps/u);
  await allow(false);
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

test("S-sessions-control-person: only the work a handoff became may ask for it again, for the plugin the person chose and while its read scope covers it", async t => {
  const { s, allow, begin } = await setup(t);
  const to = { kind: "plugin" as const, plugin_id: "chosen" }, { handoff_id, request_id } = await begin({ to, whole: true }), ask = { handoff_id, request_id, to, work_id: "w" };
  // The Assistant can hand its part out before the page has said which work it became.
  assert.match((await s.service.handoffs.brief(ask, PERSON)).conversation!, /The signup button wraps/u);
  await s.service.handoffs.settle({ handoff_id, request_id, work_id: "w" }, PERSON);
  assert.match((await s.service.handoffs.brief(ask, PERSON)).conversation!, /The signup button wraps/u);
  for (const other of [{ ...ask, work_id: "x" }, { ...ask, request_id: randomUUID() }, { ...ask, to: { kind: "plugin" as const, plugin_id: "another" } }, { ...ask, to: { kind: "assistant" as const } }]) {
    await assert.rejects(s.service.handoffs.brief(other, PERSON), { code: "sessions.control_changed" });
  }
  await allow(false);
  await assert.rejects(s.service.handoffs.brief(ask, PERSON), { code: "sessions.not_allowed" });
});

test("S-sessions-control-person: what a handed-over session says goes with a part only to the plugin the person chose, and no record of the part holds it", { timeout: 120_000 }, async t => {
  const SAID = "SESSION_WORDS_7714", brought = (plugin_id?: string) => ({ session_handoff: [{ material_id: "session-one", kind: "text", title: "登录页的会话", text: SAID, explicit: true, source: { surface: "sessions", title: "登录页的会话" }, handed_over: { handoff_id: "h", request_id: "r", ...(plugin_id ? { plugin_id } : {}) } }] });
  await t.test("the one they chose", async t => {
    const asked: unknown[] = [], given: string[] = [];
    const b = await bench(t, { assistant: [said => { assert.match(said, new RegExp(SAID, "u")); return HAND; }, () => "另一段。", () => "交出去了。", () => "都好了。"], maker: [said => { given.push(said); return "改好了。"; }] },
      { handedSession: async (work_id, { material_id, handed_over }) => { asked.push([work_id, material_id, handed_over!.plugin_id]); return SAID; } });
    const id = await b.send("接着做", {}, brought(TAKER));
    const card = await b.card(id);
    assert.ok(card.some(([label, value]) => label === "你附加的内容" && value === "登录页的会话"), JSON.stringify(card));
    assert.doesNotMatch(JSON.stringify(card), new RegExp(SAID, "u"));
    // The person can read it from the card before they answer, as it would go: from its owner, and no card holds it.
    const { review_id } = (await b.read(id)).reviews[0]!, { document } = b.queue.get(review_id)!, at = document.kind === "tool-operation" && document.fields.find(field => field.reads)?.reads;
    assert.ok(at);
    assert.deepEqual(await b.service.outcomes.cardText(id, review_id, at), { text: SAID });
    const before = asked.length, [run, key] = JSON.parse(at);
    for (const other of ["", JSON.stringify([run, key, "another"])]) await assert.rejects(b.service.outcomes.cardText(id, review_id, other), { code: "assistant.stale" });
    const elsewhere = await b.send("另一段对话");
    await b.ended(elsewhere, 1);
    await assert.rejects(b.service.outcomes.cardText(elsewhere, review_id, at), { code: "assistant.scope" });
    assert.equal(asked.length, before, "the owner is not asked for what the card does not name");
    assert.doesNotMatch(JSON.stringify(b.queue.get(review_id)), new RegExp(SAID, "u"));
    await b.allow(id);
    await assert.rejects(b.service.outcomes.cardText(id, review_id, at), { code: "assistant.stale" }, "once it is answered there is nothing to look at any more");
    await b.ended(id, 2);
    assert.match(given[0]!, new RegExp(SAID, "u"));
    assert.match(given[0]!, /external-session/u, "still told as what comes from outside");
    const { session_id } = b.store.get("web-user", id), part = (await b.part(id))!.work_id;
    assert.ok(asked.every(one => JSON.stringify(one) === JSON.stringify([id, "session-one", TAKER])));
    assert.doesNotMatch(JSON.stringify([b.adapter.collaboration!.boards!.handouts.of(session_id!), b.store.rounds(id), b.store.rounds(part)]), new RegExp(SAID, "u"));
  });
  await t.test("the one they chose, also when the first part comes of a later message, and once", async t => {
    const given: string[] = [];
    const b = await bench(t, { assistant: [() => "圆角要多大？", () => HAND, () => "交出去了。", () => "都好了。", () => ({ ...HAND, input: { ...HAND.input, title: "另一件" } }), () => "又交了一件。", () => "都好了。"],
      maker: [said => { given.push(said); return "改好了。"; }, said => { given.push(said); return "也好了。"; }] }, { handedSession: async () => SAID });
    const id = await b.send("接着做", {}, brought(TAKER));
    await b.ended(id, 1);
    await b.say("8px，交给它吧", id);
    const card = await b.card(id);
    assert.ok(card.some(([label, value]) => label === "你附加的内容" && value === "登录页的会话"), JSON.stringify(card));
    await b.allow(id);
    await b.ended(id, 3);
    await b.say("再做一件别的", id);
    await b.ended(id, 5);
    assert.deepEqual(given.map(said => said.includes(SAID)), [true, false]);
    assert.doesNotMatch(JSON.stringify([b.adapter.collaboration!.boards!.handouts.of(b.store.get("web-user", id).session_id!), b.store.rounds(id)]), new RegExp(SAID, "u"));
  });
  await t.test("the one they chose, also when a part it had before never got it", async t => {
    const given: string[] = [];
    const b = await bench(t, { assistant: [() => "圆角要多大？", () => HAND, () => "交出去了。", () => "都好了。", () => ({ ...HAND, input: { ...HAND.input, title: "另一件" } }), () => "交给它了。", () => "都好了。"],
      maker: [said => { given.push(said); return "改好了。"; }, said => { given.push(said); return "也好了。"; }] }, { handedSession: async () => SAID });
    const id = await b.send("接着做", {}, brought(TAKER));
    await b.ended(id, 1);
    await b.service.send({ work_id: id, text: "页面请你改一处", written_by: "page", request_id: randomUUID() } as never, { project_ref: PROJECT });
    const card = await b.card(id);
    assert.doesNotMatch(JSON.stringify(card), /登录页的会话/u, "a round a page opened takes nothing of theirs along");
    await b.allow(id);
    await b.ended(id, 3);
    await b.say("还是交给它做", id);
    await b.ended(id, 5);
    assert.deepEqual(given.map(said => said.includes(SAID)), [false, true]);
  });
  await t.test("the one they chose, never as a remark on a part that is at work or waits: that takes their words alone, and the session waits for one that begins", async t => {
    const given: string[] = [], remarks: string[] = [], held = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    t.after(() => { for (const one of held) one.resolve(); });
    const correct = (id: () => string): Reply => async () => ({ name: "follow-up-delegated-work", input: { work_id: (await b.part(id()))!.work_id } });
    let id = "";
    const b = await bench(t, { assistant: [() => "圆角要多大？", () => HAND, () => "交出去了。", correct(() => id), said => { remarks.push(said); return "转过去了。"; }, correct(() => id), said => { remarks.push(said); return "也转过去了。"; }],
      maker: [async said => { given.push(said); await held[0]!.promise; return { name: "read-file", input: { path: "x" } }; }, said => { given.push(said); return "改好了。"; }] }, { handedSession: async () => SAID });
    id = await b.send("接着做", {}, brought(TAKER));
    await b.ended(id, 1);
    await b.service.send({ work_id: id, text: "页面请你改一处", written_by: "page", request_id: randomUUID() } as never, { project_ref: PROJECT });
    await b.allow(id);
    await b.ended(id, 2);
    for (const [at, text] of ["按钮别用蓝色", "圆角 8px"].entries()) { await b.say(text, id); await until(async () => remarks.length > at ? true : undefined, text); }
    held[0]!.resolve();
    await until(async () => given.length === 2 ? true : undefined, "the part goes on");
    assert.ok(given[1]!.includes("按钮别用蓝色") && given[1]!.includes("圆角 8px"), "both remarks reached it");
    assert.doesNotMatch(given[1]!, new RegExp(SAID, "u"));
  });
  await t.test("the one they chose, also when their remark first found that part ended and it is called back for it", async t => {
    const given: string[] = [];
    let id = "";
    const call = (more: object = {}): Reply => async () => ({ name: "follow-up-delegated-work", input: { work_id: (await b.part(id))!.work_id, ...more } });
    const b = await bench(t, { assistant: [() => "圆角要多大？", () => HAND, () => "交出去了。", () => "都好了。", call(), call({ text: "把颜色改掉" }), () => "转过去了。", () => "都好了。"],
      maker: [said => { given.push(said); return "改好了。"; }, said => { given.push(said); return "也改好了。"; }] }, { handedSession: async () => SAID });
    id = await b.send("接着做", {}, brought(TAKER));
    await b.ended(id, 1);
    await b.service.send({ work_id: id, text: "页面请你改一处", written_by: "page", request_id: randomUUID() } as never, { project_ref: PROJECT });
    await b.allow(id);
    await b.ended(id, 3);
    await b.say("按钮别用蓝色", id);
    await b.ended(id, 5);
    assert.deepEqual(given.map(said => [said.split(SAID).length - 1, said.includes("按钮别用蓝色")]), [[0, false], [1, true]]);
  });
  for (const [whom, chosen] of [["another plugin", "another"], ["the Assistant alone", undefined]] as const) await t.test(`not when they chose ${whom}`, async t => {
    const told: string[] = [];
    const b = await bench(t, { assistant: [() => HAND, said => { told.push(said); return "只能我自己来。"; }], maker: [] }, { handedSession: async () => { throw new Error("not asked for"); } });
    const id = await b.send("接着做", {}, brought(chosen)), view = await b.ended(id, 1);
    assert.match(told[0]!, /only whom they chose for it may be given what it says/u);
    assert.deepEqual([view.delegated ?? [], view.reviews, b.taker.started], [[], [], []]);
  });
  await t.test("nor what may not be read any more once they say yes", async t => {
    const told: string[] = [], open = { on: true };
    const b = await bench(t, { assistant: [() => HAND, said => { told.push(said.slice(-600)); return "没交出去。"; }], maker: [] }, { handedSession: async () => open.on ? SAID : undefined });
    const id = await b.send("接着做", {}, brought(TAKER));
    await b.card(id);
    open.on = false;
    await b.allow(id);
    const view = await b.ended(id, 1);
    assert.match(told[0]!, /no longer there|not_found/u);
    assert.deepEqual([view.delegated ?? [], b.taker.started], [[], []]);
  });
});

test("a stop the Host did not see through is the person's to go on from, and withdrawing the read scope hands nothing on", async t => {
  const { s, allow, begin, busy, latest, reopen, starts, user, id } = await setup(t);
  await busy();
  await begin({ original: "stop" });
  await allow(false);
  await new Promise(resolve => setTimeout(resolve, 1_500));
  assert.equal(await starts(), 0);
  await allow(true);
  assert.equal((await latest())!.stage, "failed");
  await s.service.waitForDiscoveryIdle();
  await busy();
  await begin({ original: "stop" });
  await reopen();
  const left = (await latest())!;
  assert.deepEqual([left.stage, left.original, await starts()], ["failed", "stopped", 0], "a new Host does not take the original for stopped");
  await writeFile(path.join(user, "open.json"), JSON.stringify([{ sessionId: id, status: "busy" }]));
  await assert.rejects(s.service.handoffs.retry({ handoff_id: left.handoff_id }, PERSON), { code: "sessions.open_elsewhere" });
  await rm(path.join(user, "open.json"));
  assert.equal((await s.service.handoffs.retry({ handoff_id: left.handoff_id }, PERSON)).stage, "taken");
  assert.equal(await starts(), 1);
});

test("a handoff goes on in the project it was started in, keeps secrets out, and the work keeps that it came, not what was said", { timeout: 120_000 }, async t => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "molis-handoff-product-"))), user = path.join(root, "user"), id = randomUUID(), said = "ORIGINAL_WORDS_5521";
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  await mkdir(path.join(user, ".claude/projects/p"), { recursive: true });
  await writeFile(path.join(user, ".claude/projects/p", `${id}.jsonl`), `${JSON.stringify({ type: "user", uuid: randomUUID(), sessionId: id, cwd: root, timestamp: "2026-12-21T06:00:00Z", message: { role: "user", content: `${SECRET} ${said}` } })}\n`);
  const h = handsToCoding(() => cogniaModelResponse("Done."));
  const f = await codingProductHost(t, h.respond, { memoryExtractAside: true, sessions: { homeRoot: user, env: { HOME: user } } }), project = f.project.project_id;
  const service = f.host.sessions!.service;
  await service.scopeSet({ sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] }, PERSON);
  await service.waitForDiscoveryIdle();
  const session_key = (await service.list({ view: "all" }, PERSON)).sessions[0]!.session_key, handoff_id = randomUUID();
  const ready = await service.handoffs.begin({ handoff_id, session_key, project_id: project, to: { kind: "plugin", plugin_id: CODING }, original: "stopped", task: "Go on", carried: [], whole: true }, PERSON);
  assert.equal(ready.stage, "ready");
  const send = { request_id: ready.request_id!, hand_to: [{ id: `plugin:${CODING}`, title: "Coding" }], session_handoff: { handoff_id, title: "From Claude Code" } };
  assert.equal((await f.call(f.other.project_id, "/api/assistant/send", { text: "Go on", ...send })).status, 403, "another project's page does not start it there");
  const part = await codingPart(f, "Go on", send);
  // Receiving the model request precedes the final write. Finish the handoff before purging its project and closing the host.
  await untilSetup(async () => { const { work, delegated } = await part.readAbove(); return work.state === "completed" && delegated![0]!.state === "completed" || undefined; }, "the handed-off work completes");
  assert.ok(JSON.stringify(h.asked[0]!.messages).includes(said), "Coding saw the conversation");
  assert.ok(!f.providerRequests.some(body => body.includes(SECRET)), "neither the title nor the conversation carries a key");
  const store = f.host.assistantStore!();
  for (const id of [part.above, part.work_id]) assert.deepEqual(store.rounds(id)[0]!.materials.map(({ kind, text }) => [kind, text]), [["text", undefined]], "what is stored is that it came, by its title");
  service.purgeProject(project);
  assert.equal((await service.handoffs.read({ session_key }, PERSON)).handoff, null, "a deleted project takes its handoffs along");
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

test("S-sessions-control-person: narrowing the source read scope before make never spawns a receiver tool", async t => {
  const { s, allow, begin, latest, busy, starts, controlCalls } = await setup(t);
  await busy();
  const stopping = await begin({ original: "stop" });
  assert.equal(stopping.stage, "stopping");
  // Ignore the original tool's own `ready` check from `busy()` above; assert zero calls after narrowing.
  controlCalls.ready = 0;
  controlCalls.create = 0;
  // Narrow source scope to linked_projects (source remains allowed=true, target codex stays mode=all, session folder is unlinked).
  await allow(true, "linked_projects");
  while (s.service.control.isLive(s.key)) await new Promise(resolve => setTimeout(resolve, 20));
  // Calling retry serializes behind the onEnded/stopped turn on this session and confirms the handoff landed in failed without spawning.
  await assert.rejects(s.service.handoffs.retry({ handoff_id: stopping.handoff_id }, PERSON), { code: "sessions.not_found" });
  assert.deepEqual([controlCalls.ready, controlCalls.create, await starts()], [0, 0, 0], "narrowed source scope must not probe or spawn the receiver");
  // Direct control.create under narrowed source scope also returns without calling port.ready or port.create.
  let madeCalled = 0;
  const created = await s.service.control.create({ from: s.key, entry_id: "codex", message_id: randomUUID(), text: "continue", title: "continue", made: () => { madeCalled++; } });
  assert.deepEqual(created, { failure: null });
  assert.deepEqual([madeCalled, controlCalls.ready, controlCalls.create, await starts()], [0, 0, 0, 0]);
  await allow(true);
  await s.service.waitForDiscoveryIdle();
  const after = await latest();
  assert.deepEqual([after?.stage, after?.target], ["failed", null]);
});

test("S-sessions-control-person: retrying a parallel handoff without a conversation file refuses when scope is narrowed or revoked", async t => {
  const { s, allow, begin, latest, starts, controlCalls } = await setup(t);
  let beforeEffectCalls = 0;
  const trackedPerson = { ...PERSON, beforeEffect: async () => { beforeEffectCalls++; } };

  // Case 1: parallel + whole:false handoff to Assistant (previously bypassed both isOpen and conversation checks).
  const assistantReady = await begin({ to: { kind: "assistant" }, original: "parallel", whole: false });
  const assistantFailed = await s.service.handoffs.settle({ handoff_id: assistantReady.handoff_id, request_id: assistantReady.request_id, work_id: null }, PERSON);
  assert.equal(assistantFailed.stage, "failed");

  await allow(true, "linked_projects");
  await assert.rejects(s.service.handoffs.retry({ handoff_id: assistantFailed.handoff_id }, trackedPerson), { code: "sessions.not_found" });
  assert.equal(beforeEffectCalls, 0, "narrowed scope must refuse before beforeEffect");

  await allow(false);
  await assert.rejects(s.service.handoffs.retry({ handoff_id: assistantFailed.handoff_id }, trackedPerson), { code: "sessions.not_allowed" });
  assert.equal(beforeEffectCalls, 0, "revoked scope must refuse before beforeEffect");

  await allow(true);
  await s.service.waitForDiscoveryIdle();
  assert.equal((await latest())?.stage, "failed", "refused retry must not mutate handoff stage to ready");

  // Case 2: parallel + whole:false handoff to another external tool.
  controlCalls.failNextCreate = true;
  const toolFailed = await begin({ to: { kind: "tool", entry_id: "codex" }, original: "parallel", whole: false });
  assert.equal(toolFailed.stage, "failed");
  const createsBeforeRetry = controlCalls.create;

  await allow(true, "linked_projects");
  await assert.rejects(s.service.handoffs.retry({ handoff_id: toolFailed.handoff_id }, trackedPerson), { code: "sessions.not_found" });
  await allow(false);
  await assert.rejects(s.service.handoffs.retry({ handoff_id: toolFailed.handoff_id }, trackedPerson), { code: "sessions.not_allowed" });
  assert.deepEqual([beforeEffectCalls, controlCalls.create, await starts()], [0, createsBeforeRetry, 0]);

  await allow(true);
  await s.service.waitForDiscoveryIdle();
  assert.equal((await latest())?.stage, "failed", "refused tool retry must keep handoff stage failed");
});

test("S-sessions-redaction (P1-12): >64 KiB JSON with non-prefixed api_key/password is redacted before truncation across prepare, brief, tool file, and hands.read", async t => {
  const apiFixture = "example_handoff_api_9911", passFixture = "example_handoff_pass_7733";
  const largeJson = JSON.stringify({
    api_key: { id: "k1", value: apiFixture },
    password: ["hint", passFixture],
    padding: "p".repeat(70_000),
  });
  assert.ok(Buffer.byteLength(largeJson, "utf8") > 65_536, "fixture payload exceeds 64 KiB truncation boundary");
  // Sanity-check that naive post-truncation redaction on a 64 KiB slice misses nested non-prefixed secrets once JSON breaks.
  const naive = redactSecrets(largeJson.slice(0, 65_536));
  assert.ok(naive.includes(apiFixture) && naive.includes(passFixture), "post-truncation redactSecrets misses nested secrets when JSON is broken");

  const preparedTexts: string[] = [];
  const { s, id, user, begin } = await setup(t, {
    prepare: async (entries, _signal, before) => {
      await before();
      preparedTexts.push(...entries.map(one => one.text));
      return { task: "Check config", items: [] };
    },
  });
  const msgId = randomUUID(), file = path.join(user, ".claude/projects/p", `${id}.jsonl`);
  const record = (type: string, uuid: string, content: string, minute: number) =>
    JSON.stringify({ type, uuid, sessionId: id, cwd: s.folder, timestamp: `2026-12-21T06:0${minute}:00Z`, message: { role: type, content } });
  await appendFile(file, `${record("user", msgId, "Dump the config", 4)}\n${record("assistant", randomUUID(), largeJson, 5)}\n`);

  // 1. Personal direct historyRead keeps the person's own unredacted view.
  const personal = await s.service.historyRead({ session_key: s.key }, PERSON);
  assert.ok(personal.entries.some(e => e.text.includes(apiFixture) && e.text.includes(passFixture)), "person still sees their own raw session");

  // 2. handoffs.prepare passes pre-truncation redacted entries to the model.
  await s.service.handoffs.prepare({ session_key: s.key }, PERSON);
  assert.ok(preparedTexts.some(text => text.includes("[REDACTED]")), "prepared entries are redacted");
  for (const text of preparedTexts) {
    assert.ok(!text.includes(apiFixture) && !text.includes(passFixture), "prepare must never receive non-prefixed secrets from >64 KiB JSON");
  }

  // 3. handoffs.brief (for Assistant / plugin) redacts before 64 KiB truncation.
  const ready = await begin({ to: { kind: "assistant" }, whole: true });
  const brief = await s.service.handoffs.brief({ handoff_id: ready.handoff_id, request_id: ready.request_id!, to: { kind: "assistant" } }, PERSON);
  assert.ok(brief.conversation && brief.conversation.includes("[REDACTED]"));
  assert.ok(!brief.conversation.includes(apiFixture) && !brief.conversation.includes(passFixture), "brief conversation must not leak >64 KiB JSON secrets");
  await s.service.handoffs.settle({ handoff_id: ready.handoff_id, request_id: ready.request_id!, work_id: "w-redact" }, PERSON);

  // 4. handoffs.begin to another tool (whole: true file) redacts before 64 KiB truncation.
  const toolTaken = await begin({ to: { kind: "tool", entry_id: "codex" }, whole: true });
  assert.equal(toolTaken.stage, "taken");
  const handoffFile = toolTaken.message!.split("\n").at(-1)!;
  const fileText = await readFile(handoffFile, "utf8");
  assert.ok(fileText.includes("[REDACTED]"));
  assert.ok(!fileText.includes(apiFixture) && !fileText.includes(passFixture), "handoff file must not leak >64 KiB JSON secrets");

  // 5. hands.read redacts before 64 KiB truncation.
  const handRead = await s.service.hands.read(s.key, msgId, [], PERSON);
  assert.ok(handRead.text && handRead.text.includes("[REDACTED]"));
  assert.ok(!handRead.text.includes(apiFixture) && !handRead.text.includes(passFixture), "hands.read must not leak >64 KiB JSON secrets");
});
