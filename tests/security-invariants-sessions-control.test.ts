import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { access, appendFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ExternalSessionControlState, ExternalSessionControlView } from "@molis-ai/molis-work-contracts/services/sessions";
import { createHostSessionsPorts, ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { AgentReviewQueue } from "@molis-ai/molis-work-service-agent-host";
import { SessionsService } from "@molis-ai/molis-work-service-sessions";
import { PRODUCT_VERSION } from "../apps/local-host/dist/product-version.js";
import { createHostSessionAsksPort } from "../apps/local-host/dist/session-asks.js";
import { personNotifications } from "../apps/local-host/dist/notifications/person-notices.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { reviewDecisionStorage } from "./fixtures/review-decision-storage.js";
import { writeSessionTools } from "./fixtures/session-tools.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const PERSON: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };

async function setup(t: TestContext, entry: "claude-code" | "codex") {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "molis-session-control-")));
  const user = path.join(root, "user"), bin = path.join(root, "bin"), folder = path.join(root, "web"), id = randomUUID();
  for (const dir of [path.join(root, "home"), path.join(user, ".claude/projects/p"), bin, folder]) await mkdir(dir, { recursive: true });
  await writeSessionTools(bin);
  await writeFile(path.join(user, ".claude/projects/p", `${id}.jsonl`), `${JSON.stringify({ type: "user", uuid: randomUUID(), sessionId: id, cwd: folder, timestamp: "2026-12-21T06:00:00Z", message: { role: "user", content: "Signup" } })}\n`);
  await writeFile(path.join(user, "thread.json"), JSON.stringify({ id, cwd: folder, items: [] }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store });
  const open = () => new SessionsService(path.join(root, "home"), createHostSessionsPorts(path.join(root, "home"), () => undefined, () => {}, {
    homeRoot: user, env: { PATH: bin, HOME: user, CLAUDECODE: "1", NODE_OPTIONS: "--no-warnings" }, ports: { projects: { read: async op => op({ projects: [], directories: [], bindings: [] }) },
      asks: createHostSessionAsksPort(() => ({ ready: Promise.resolve(), agentHost: { reviews: queue } }) as never) },
  }));
  const s = { service: open(), user, folder, id, key: "" };
  t.after(async () => {
    await s.service.close();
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
  const allow = (directories: "all" | "linked_projects") => s.service.scopeSet({ sources: [{ entry_id: entry, allowed: true, directories: { mode: directories } }] }, PERSON);
  /** The one question that waits among the approvals of the personal space, where a session of no project's is asked about. */
  const asked = async () => {
    await until(view => view.asks_in !== null);
    // The page looks once, when it is told where: the question is there by then.
    const [review, ...more] = queue.list("personal", "pending");
    assert.ok(review, "the page is told of a question before it is there");
    assert.deepEqual(more, []);
    return review;
  };
  const decide = async (decision: "approve" | "reject") => {
    const { review_id, reference } = await asked();
    return queue.respond({ review_id, version: reference.version, decision, actor_id: LOCAL_PERSON_ACTOR_ID });
  };
  return { s, queue, asked, decide, row: rows[0]!, allow, control, send, until, at, lines, alive, reopen: () => { void s.service.close(); s.service = open(); } };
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
    if (entry === "codex") {
      const clients = (await lines("clients")).map(line => JSON.parse(line) as { version: string; cwd: string });
      assert.deepEqual([...new Set(clients.map(client => client.version))], [PRODUCT_VERSION], "Codex is told the product's version, by a read and by a run alike");
      assert.deepEqual([...new Set(clients.map(client => client.cwd))].sort(), [s.folder, s.user].sort(), "a read starts in the person's home, a run in the session's folder");
    }
    const record = await readFile(entry === "codex" ? path.join(s.user, "thread.json") : path.join(s.user, ".claude/projects/p", `${s.id}.jsonl`), "utf8");
    assert.ok(record.includes(JSON.stringify("  Fit it at 320 px too.\n")), "sent exactly as typed");
    assert.equal((await send("  Fit it at 320 px too.\n", id)).delivered, id);
    assert.equal(record.split(id).length, (await readFile(entry === "codex" ? path.join(s.user, "thread.json") : path.join(s.user, ".claude/projects/p", `${s.id}.jsonl`), "utf8")).split(id).length, "the same request twice is one message");
  });

  test(`SRB-11 ${entry}: what the tool asks waits for the person, and the answer goes back once`, async t => {
    const { queue, send, asked, decide, at, lines } = await setup(t, entry);
    for (const decision of ["reject", "approve"] as const) {
      await send("ask");
      const { review_id, reference, document } = await asked();
      assert.ok(document.kind === "operation");
      assert.equal(document.fields[0]!.value, "npm test");
      await decide(decision);
      await assert.rejects(queue.respond({ review_id, version: reference.version, decision: "approve", actor_id: LOCAL_PERSON_ACTOR_ID }), { code: "agent.review_already_decided" });
      await at(resting);
    }
    const answers = (await lines("answers")).map(line => JSON.parse(line));
    assert.deepEqual(answers.map(answer => answer.behavior ?? answer.decision), entry === "codex" ? ["decline", "accept"] : ["deny", "allow"]);
    if (entry === "claude-code") assert.deepEqual(answers[1].updatedInput, { command: "npm test", description: "x" }, "the tool's own arguments, unchanged");
  });

  test(`SRB-18 ${entry}: a stop is over only when the command it was running is gone too`, async t => {
    const { s, control, send, until, at, alive } = await setup(t, entry);
    await send("slow");
    assert.equal((await until(view => view.working_on !== null)).working_on, entry === "codex" ? "Shell" : "Bash", "a name a person reads, not the protocol's");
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

test("SRB-18: a run ends when its tool has left, even while something it started still holds its streams", async t => {
  const { send, at } = await setup(t, "claude-code");
  await send("leaves one");
  assert.equal((await at("idle")).failure, "tool_failed");
});

test("SRB-11 codex: a yes is only asked for one thing that can be shown, and a helper's thread does not end the run", async t => {
  const { s, control, send, until, at, lines, alive } = await setup(t, "codex");
  await send("folder");
  await at("unknown");
  assert.equal(JSON.parse((await lines("answers"))[0]!).code, -32601, "a whole folder is not asked for here");
  await send("helper");
  await until(view => view.working_on !== null);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.deepEqual([(await control().read({ session_key: s.key }, PERSON)).state, await alive()], ["running", 1]);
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

for (const during of [false, true]) test(`SRB-04: words that reached the record ${during ? "during a resend" : "after all"} are not sent a second time`, async t => {
  const { s, control, send, at, lines } = await setup(t, "claude-code");
  const late = randomUUID();
  await send("crash", late);
  await at("idle");
  assert.equal((await control().checkMessage({ session_key: s.key, message_id: late }, PERSON)).messages[0]!.state, "missing");
  const receipt = () => appendFile(path.join(s.user, ".claude/projects/p", `${s.id}.jsonl`), `${JSON.stringify({ type: "user", uuid: late, sessionId: s.id, cwd: s.folder, timestamp: "2026-12-21T06:20:00Z", message: { role: "user", content: "crash" } })}\n`);
  if (!during) await receipt();
  const starts = (await lines("starts")).length;
  const view = await control().send({ session_key: s.key, message_id: randomUUID(), text: "crash", replaces: late }, during ? { ...PERSON, beforeEffect: receipt } : PERSON);
  assert.deepEqual([view.state, view.delivered, view.messages], ["idle", late, []]);
  assert.equal((await lines("starts")).length, starts);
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

for (const stop of [false, true]) test(stop ? "SRB-18: stopping a closing process also stops both queued sends"
  : "SRB-03: a new message while the previous process closes reaches the next turn once", async t => {
  const { s, control, send, at, lines } = await setup(t, "claude-code");
  const first = randomUUID(), second = randomUUID(), started = Promise.withResolvers<void>();
  await send("hold exit", first);
  for (let tries = 0; tries < 200 && !(await lines("closing")).length; tries++) await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(await lines("closing"), [s.id]);
  const { state, delivered } = await control().read({ session_key: s.key }, PERSON);
  assert.deepEqual([state, delivered], ["running", first]);
  const sending = control().send({ session_key: s.key, message_id: second, text: "next" }, {
    ...PERSON, beforeEffect: async () => stop ? started.resolve() : writeFileSync(path.join(s.user, "release"), ""),
  });
  if (stop) {
    await Promise.race([started.promise, sending]);
    const rejected = Promise.all([sending, send("queued")].map(p => assert.rejects(p, { code: "sessions.control_changed" })));
    await control().stop({ session_key: s.key, force: true }, PERSON);
    await rejected;
    return assert.deepEqual([(await at("idle")).messages, (await lines("starts")).length], [[], 1]);
  }
  await sending;
  const after = await at("idle");
  assert.deepEqual([after.delivered, after.messages, after.failure], [second, [], null]);
  const record = await lines(path.join(".claude/projects/p", `${s.id}.jsonl`));
  assert.deepEqual(record.map(line => JSON.parse(line).uuid).filter(id => id === first || id === second), [first, second]);
});

for (const active of [false, true]) test(`SRB-18: another writer prevents a new run from an ${active ? "ending" : "idle"} session`, async t => {
  const { s, control, send, decide, at, lines } = await setup(t, "claude-code");
  if (active) await send("ask");
  await assert.rejects(control().send({ session_key: s.key, message_id: randomUUID(), text: "next" }, {
    ...PERSON, beforeEffect: async () => {
      if (active) { await decide("approve"); await at("idle"); }
      await writeFile(path.join(s.user, "open.json"), JSON.stringify([{ sessionId: s.id, status: "busy" }]));
    },
  }), { code: "sessions.open_elsewhere" });
  assert.deepEqual((await control().read({ session_key: s.key }, PERSON)).messages, []);
  assert.equal((await lines("starts")).length, active ? 1 : 0);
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
  await codex.s.service.discoveryRun({}, PERSON);
  await codex.s.service.waitForDiscoveryIdle();
  assert.equal((await codex.control().read({ session_key: codex.s.key }, PERSON)).state, "unknown", "read again, nobody can tell whether the other writer is still there");
});

test("a missing tool, one that does not run, a missing folder and a signed-out tool are four different answers", async t => {
  const { s, control, send, at } = await setup(t, "claude-code");
  await send("signed out");
  assert.equal((await at("idle")).failure, "needs_login");
  await rm(s.folder, { recursive: true });
  assert.equal((await control().open({ session_key: s.key }, PERSON)).failure, "folder_missing");
  await assert.rejects(send("hello"), { code: "sessions.control_unavailable", details: { failure: "folder_missing" } });
  const program = path.join(s.user, "../bin/claude");
  for (const broken of ["exit 1", "echo no version here"]) {
    await writeFile(program, `#!/bin/sh\n${broken}\n`, { mode: 0o755 });
    assert.equal((await control().open({ session_key: s.key }, PERSON)).failure, "tool_unusable", broken);
    await assert.rejects(send("hello"), { code: "sessions.control_unavailable", details: { failure: "tool_unusable" } });
  }
  assert.deepEqual(await s.service.hands.takes([s.folder]), [], "no Agent is offered a tool that does not run");
  await rm(program);
  assert.equal((await control().open({ session_key: s.key }, PERSON)).failure, "tool_missing");
});

for (const change of ["withdrawal", "narrowing"]) test(`SRB-18: restoring read access does not release sends queued before ${change}`, async t => {
  const { s, control, send, at, lines, allow } = await setup(t, "claude-code");
  const first = control().send({ session_key: s.key, message_id: randomUUID(), text: "prior" }, {
    ...PERSON, beforeEffect: async () => {
      if (change === "narrowing") await allow("linked_projects");
      else await s.service.scopeSet({ sources: [{ entry_id: "claude-code", allowed: false, directories: { mode: "all" } }] }, PERSON);
      await allow("all");
    },
  });
  await Promise.all([first, send("queued")].map(p => assert.rejects(p, { code: "sessions.control_changed" })));
  assert.deepEqual([(await at("idle")).messages, await lines("starts")], [[], []]);
  const current = randomUUID();
  await send("fresh", current);
  assert.deepEqual([(await at("idle")).delivered, (await lines("starts")).length], [current, 1]);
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
      control().checkMessage({ session_key: s.key, message_id: id }, caller)]) {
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

for (const entry of ["claude-code", "codex"] as const) {
  test(`S-sessions-control-person ${entry}: a narrower read scope ends a run it no longer covers, and closing the Host waits until the tool and its commands are gone`, async t => {
    const { s, control, send, until, alive, allow, lines } = await setup(t, entry);
    await send("slow");
    await until(view => view.working_on !== null);
    // Only the folders of projects are allowed now, and this session's is in none.
    await allow("linked_projects");
    for (let i = 0; i < 100 && await alive(); i++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(await alive(), 0);
    await assert.rejects(control().read({ session_key: s.key }, PERSON), { code: "sessions.not_found" });
    await allow("all");
    await s.service.waitForDiscoveryIdle();
    await send("slow");
    await until(view => view.working_on !== null);
    assert.equal(await alive(), 1);
    await s.service.close();
    assert.deepEqual([await alive(), (await lines("commands")).length], [0, 2], "nothing is left by the time the Host may leave");
  });
}

const fileChange = async (fixture: Awaited<ReturnType<typeof setup>>, request: object) => {
  await fixture.send(JSON.stringify(request));
  const { document } = await fixture.asked();
  return document;
};

test("SRB-11 claude-code: a change to a file is asked about with what is there now and what would be", async t => {
  const f = await setup(t, "claude-code");
  await writeFile(path.join(f.s.folder, "notes.md"), "one\ntwo\n");
  const edit = await fileChange(f, { tool_name: "Edit", input: { file_path: path.join(f.s.folder, "notes.md"), old_string: "two", new_string: "2", replace_all: true } });
  assert.ok(edit.kind === "file-changes");
  assert.deepEqual(edit.files.map(({ path: at, before_text, after_text }) => [at, before_text, after_text]), [["notes.md", "two", "2"]]);
  assert.ok(edit.fields!.some(field => field.value_text && "key" in field.value_text && field.value_text.key === "workbench.sessions.control.ask-everywhere"), "that it changes every such place is said");
  await f.decide("approve");
  await f.at("idle");
  const write = await fileChange(f, { tool_name: "Write", input: { file_path: path.join(f.s.folder, "notes.md"), content: "one\n2\n" } });
  assert.ok(write.kind === "file-changes");
  assert.deepEqual([write.files[0]!.before_text, write.files[0]!.after_text], ["one\ntwo\n", "one\n2\n"]);
  await f.decide("reject");
  await f.at("idle");
  // Neither a file elsewhere nor one that keeps keys is read for the comparison, and the card says that there is none.
  await writeFile(path.join(f.s.user, "elsewhere.txt"), "not for the card");
  await writeFile(path.join(f.s.folder, ".env"), "KEY=not-for-the-card");
  await symlink(".env", path.join(f.s.folder, "plain.txt"));
  await symlink(path.join(f.s.user, "elsewhere.txt"), path.join(f.s.folder, "linked.txt"));
  for (const file of [path.join(f.s.user, "elsewhere.txt"), ...[".env", "plain.txt", "linked.txt"].map(name => path.join(f.s.folder, name))]) {
    const unread = await fileChange(f, { tool_name: "Write", input: { file_path: file, content: "new" } });
    assert.ok(unread.kind === "operation");
    assert.ok(!JSON.stringify(unread).includes("for-the-card") && !JSON.stringify(unread).includes("for the card"));
    assert.ok(unread.fields.some(field => field.value_text && "key" in field.value_text && field.value_text.key === "workbench.sessions.control.ask-uncompared"));
    await f.decide("reject");
    await f.at("idle");
  }
  // A tool that only names a file changes none, and what else a command was asked with is on the card.
  const read = await fileChange(f, { tool_name: "Read", input: { file_path: "/etc/hosts" } });
  assert.ok(read.kind === "operation" && JSON.stringify(read.title_text).includes("ask-other"));
  await f.decide("reject");
  await f.at("idle");
  // Emptying a file that cannot be compared is said, and an argument that reads otherwise is not left out.
  const emptied = await fileChange(f, { tool_name: "Write", input: { file_path: path.join(f.s.user, "elsewhere.txt"), content: "" } });
  assert.ok(JSON.stringify(emptied).includes("workbench.agent-review.empty-file"));
  await f.decide("reject");
  await f.at("idle");
  for (const [tool_name, input, shown] of [["Edit", { file_path: "a", old_string: "x", new_string: "y", replace_all: "true" }, "replace_all"], ["Bash", { command: "ls", description: ["why"] }, "why"], ["Write", { file_path: "a", content: "x", mode: "0777" }, "0777"]] as const) {
    assert.ok(JSON.stringify(await fileChange(f, { tool_name, input })).includes(shown), tool_name);
    await f.decide("reject");
    await f.at("idle");
  }
  const command = await fileChange(f, { tool_name: "Bash", input: { command: "npm publish", description: "Publish it", dangerouslyDisableSandbox: true } });
  assert.ok(command.kind === "operation" && ["npm publish", "Publish it", "dangerouslyDisableSandbox"].every(word => JSON.stringify(command.fields).includes(word)));
  await f.decide("reject");
});

test("SRB-11 codex: every file of a change is on the card, and a change that cannot be read is refused rather than asked", async t => {
  const f = await setup(t, "codex");
  await f.send(JSON.stringify([
    { path: path.join(f.s.folder, "a.md"), kind: { type: "update", move_path: null }, diff: "@@ -3,2 +3,2 @@\n same\n-two\n+2\n" },
    { path: path.join(f.s.folder, "b.md"), kind: { type: "add" }, diff: "new\n" }, { path: path.join(f.s.folder, "c.md"), kind: { type: "delete" }, diff: "old\n" },
    { path: path.join(f.s.folder, "d.md"), kind: { type: "update", move_path: path.join(f.s.user, "e.md") }, diff: "@@ -1 +1 @@\n-end\n+end\n\\ No newline at end of file\n" },
  ]));
  const { document } = await f.asked();
  assert.ok(document.kind === "file-changes");
  assert.deepEqual(document.files.map(({ path: at, before_text, after_text }) => [at, before_text, after_text]),
    [["a.md", "@@ -3,2 +3,2 @@\nsame\ntwo", "@@ -3,2 +3,2 @@\nsame\n2"], ["b.md", null, "new\n"], ["c.md", "old\n", null],
      [`d.md → ${path.join(f.s.user, "e.md")}`, "@@ -1 +1 @@\nend", "@@ -1 +1 @@\nend\n\\ No newline at end of file"]]);
  assert.ok(JSON.stringify(document.fields).includes("tidy up"));
  await f.decide("approve");
  await f.at("unknown");
  await f.send(JSON.stringify([{ path: "a.md", kind: { type: "add" }, diff: "x" }, { path: "b.md", kind: { type: "something new" }, diff: "y" }]));
  await f.at("unknown");
  assert.deepEqual((await f.lines("answers")).map(line => JSON.parse(line)).map(answer => answer.decision ?? answer.code), ["accept", -32601]);
});

test("SRB-11 codex: a command that asks for more than its own words says so, and what is no command is not called one", async t => {
  const f = await setup(t, "codex");
  const shown = async (params: object) => {
    await f.send(JSON.stringify(params));
    const { document } = await f.asked();
    await f.decide("reject");
    await f.at("unknown");
    assert.ok(document.kind === "operation" && "key" in document.title_text);
    return { title: document.title_text.key, fields: JSON.stringify(document.fields) };
  };
  const wider = await shown({ kind: "command", command: "curl example.com", additionalPermissions: { network: { enabled: true }, fileSystem: { write: ["/etc"] } }, proposedExecpolicyAmendment: ["curl"], availableDecisions: ["accept", { acceptWithExecpolicyAmendment: {} }], environmentId: "prod-box" });
  assert.match(wider.title, /ask-command$/);
  assert.ok(["curl example.com", "additionalPermissions", "/etc", "prod-box"].every(word => wider.fields.includes(word)) && !/proposedExecpolicyAmendment|availableDecisions/.test(wider.fields), wider.fields);
  const typed = await shown({ kind: "writeStdin", command: "yes" });
  assert.match(typed.title, /ask-other$/);
  assert.ok(typed.fields.includes("writeStdin") && typed.fields.includes("yes"));
});

test("SRB-11: a question the tool takes back, or that nobody could be asked, waits for nobody", async t => {
  const f = await setup(t, "claude-code");
  await f.send("takes back");
  const { review_id } = await f.asked();
  await f.until(view => view.asks_in === null);
  assert.equal(f.queue.receipt(review_id)?.status, "cancelled");
  assert.deepEqual([(await f.control().read({ session_key: f.s.key }, PERSON)).state, await f.lines("answers")], ["running", []]);
  await f.control().stop({ session_key: f.s.key, force: true }, PERSON);
  await f.at("idle");
  f.queue.close();
  await f.send("ask");
  await f.at("idle");
  const unasked = JSON.parse((await f.lines("answers"))[0]!);
  assert.deepEqual([unasked.behavior, /declined/.test(unasked.message)], ["deny", false], "nobody said no, and the tool is not told so");
});

test("S-sessions-control-person: what a tool asks waits in the person's approvals, with a notice and a record; no plugin's page sees or answers it, and withdrawing the read scope takes it back", async t => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "molis-session-asks-"))), user = path.join(root, "user"), bin = path.join(root, "bin"), folder = path.join(root, "web"), id = randomUUID();
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  for (const dir of [path.join(user, ".claude/projects/p"), bin, folder]) await mkdir(dir, { recursive: true });
  await writeSessionTools(bin);
  await writeFile(path.join(user, ".claude/projects/p", `${id}.jsonl`), `${JSON.stringify({ type: "user", uuid: randomUUID(), sessionId: id, cwd: folder, timestamp: "2026-12-21T06:00:00Z", message: { role: "user", content: "Fix the signup button" } })}\n`);
  const home = path.join(root, "home"), sessions = { homeRoot: user, env: { PATH: bin, HOME: user } };
  await mkdir(home);
  const f = await serveHomeRuntime(t, { homeDirectory: home, sessions });
  const json = async <T>(route: string, body?: object, headers: Record<string, string> = {}) => {
    const response = await f.request(route, { ...(body ? { method: "POST", body } : {}), headers });
    return { status: response.status, value: await response.json() as T };
  };
  const scope = (allowed: boolean) => json("/api/sessions/scope", { sources: [{ entry_id: "claude-code", allowed, directories: { mode: "all" } }] });
  assert.equal((await scope(true)).status, 200);
  await f.host.sessions!.service.waitForDiscoveryIdle();
  const [{ session_key }] = (await f.host.sessions!.service.list({ view: "all" }, PERSON)).sessions as unknown as [{ session_key: string }];
  // Filed by the person, so what is asked there waits among that project's approvals.
  const { project_id } = await f.project("Riverside", [builtinPluginUuid("todo")]), space = `/projects/${project_id}`;
  assert.equal((await json("/api/sessions/attribution", { session_key, decision: { kind: "project", project_id } })).status, 200);
  type Reviews = { reviews: Array<{ request: { review_id: string; reference: { version: string } }; receipt: { status: string } }>; html: string };
  const reviews = (headers?: Record<string, string>) => json<Reviews>(`${space}/api/agent/reviews?session_id=${encodeURIComponent(session_key)}`, undefined, headers);
  const pending = async () => {
    for (let tries = 0; tries < 400; tries++) {
      const { value } = await reviews(), found = value.reviews.find(row => row.receipt.status === "pending");
      if (found) return { ...found.request, html: value.html };
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    const { state, failure, messages } = await standing();
    assert.fail(JSON.stringify({ state, failure, messages: messages.map(m => m.state) }));
  };
  const firstId = randomUUID(), secondId = randomUUID();
  const say = (message_id: string) => json("/api/sessions/control/send", { session_key, message_id, text: "ask" });
  const standing = async (after_revision?: number, signal?: AbortSignal) => {
    const response = await f.request("/api/sessions/control", { method: "POST", body: { session_key, after_revision }, signal });
    assert.equal(response.status, 200);
    return await response.json() as ExternalSessionControlView;
  };
  const answers = async () => (await readFile(path.join(user, "answers"), "utf8").catch(() => "")).split("\n").filter(Boolean).map(line => JSON.parse(line).behavior);

  assert.equal((await say(firstId)).status, 200);
  const asked = await pending();
  assert.match(asked.html, /npm test/);
  assert.equal((await standing()).state, "asking");
  const queue = ensureSystemAgentService(f.host, f.home).agentHost.reviews;
  const notices = () => runWithLocale("en", () => personNotifications(f.home, ({ content: { place = "" } }) => { const asks = queue.awaitedAt(place); return asks.length ? { asks } : undefined; })).items.map(({ partition_id, asks, open, text }) => [partition_id, asks, open?.id, text]);
  assert.deepEqual(notices(), [[project_id, [asked.review_id], session_key, { owner: "workbench", key: "workbench.notification.session-waits", args: [{ name: "title", kind: "text", text: "Fix the signup button" }] }]]);
  // No way round the approvals is left, and nobody but the person decides there.
  assert.equal((await json("/api/sessions/control/answer", { session_key, ask_id: "ask-1", decision: "allow" })).status, 400);
  const decide = (review: { review_id: string; reference: { version: string } }, decision: string, headers?: Record<string, string>) => json(space + "/api/agent/reviews/decide", { review_id: review.review_id, version: review.reference.version, decision }, headers);
  const { value: { page_id } } = await json<{ page_id: string }>(space + "/api/host/plugin-pages", { plugin_id: builtinPluginUuid("todo") }), plugin = { "x-molis-context-page": page_id };
  assert.deepEqual((await reviews(plugin)).value.reviews, [], "a plugin's page is not told");
  assert.equal((await decide(asked, "approve", plugin)).status, 404);
  assert.deepEqual(await answers(), []);
  assert.equal((await decide(asked, "approve")).status, 200);
  const signal = AbortSignal.timeout(10_000);
  let turn = await standing(undefined, signal);
  while (turn.state === "running" || turn.state === "asking") turn = await standing(turn.revision, signal);
  assert.deepEqual([turn.state, turn.delivered, turn.messages, turn.failure], ["idle", firstId, [], null]);
  assert.deepEqual(await answers(), ["allow"]);
  assert.notEqual((await decide(asked, "approve")).status, 200, "one answer, once");
  const record = await json("/api/settings/authorizations/reviews?project=" + project_id);
  assert.ok(JSON.stringify(record.value).includes(asked.review_id), JSON.stringify(record).slice(0, 600));

  assert.equal((await say(secondId)).status, 200);
  const second = await pending();
  assert.notEqual(second.review_id, asked.review_id);
  const waiting = await standing();
  assert.deepEqual([waiting.state, waiting.asks_in, waiting.delivered], ["asking", project_id, secondId]);
  assert.equal((await scope(false)).status, 200);
  for (let tries = 0; tries < 200 && queue.receipt(second.review_id)?.status === "pending"; tries++) await new Promise(resolve => setTimeout(resolve, 25));
  assert.notEqual((await decide(second, "approve")).status, 200);
  assert.deepEqual([queue.receipt(second.review_id)?.status, notices()], ["cancelled", []]);
  assert.deepEqual(await answers(), ["allow"], "a question of a run that was ended is answered by nobody");

  // The record outlives this Host: what was decided is still there, and nothing that only waited comes back.
  await new Promise(resolve => f.server.close(resolve));
  await f.host.close();
  const next = await serveHomeRuntime(t, { homeDirectory: home, sessions });
  const kept = await (await next.request("/api/settings/authorizations/reviews?project=" + project_id)).json() as { rows: { id: string; decision: string | null }[] };
  assert.deepEqual(kept.rows.map(({ id: review, decision }) => [review, Boolean(decision)]), [[asked.review_id, true]]);
});
