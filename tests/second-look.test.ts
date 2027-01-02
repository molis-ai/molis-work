import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import type { AgentRoleDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { agentHostNoticeText, type AgentRunRef, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createSessionIndexStore, fileChange, lookProblem, refuteProblem } from "@molis-ai/molis-work-service-agent-host/testing";
import { LIMIT, run, say, write, type Turn } from "./fixtures/after-write-round.ts";
import { handOut, step, world } from "./fixtures/dispatch-world.ts";
import { finishSteps } from "./fixtures/board-report.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import { finding, handIn, lookedOver, type Next, type Sent } from "./fixtures/second-look-round.ts";

const sdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
const { createNodeHost } = await import(sdk.resolve("@prologue/sdk/node")), { redactText } = await import(sdk.resolve("@prologue/sdk"));

// 115-8: once a piece of work is about to reach the person, another AI looks over what it changed. What it finds goes back to the AI that did the work
// once, and what that changes is looked at once more.

/** A file that is there is read before it is written over. */
const read = (path: string) => ({ tool: "read", input: { path } });
const text = (sent: Sent | undefined) => JSON.stringify(sent);
const stands = (look: Awaited<ReturnType<Awaited<ReturnType<typeof lookedOver>>["look"]>>) => look?.findings.map(one => one.stands);

test("what the look finds goes back once, and what was put right is looked at once more", LIMIT, async t => {
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("I reasoned that one is right."), read("a.txt"), write("a.txt", "two\n"), run("true"), say("It says two now.")],
    looks: [handIn([finding()]), say("Handed in."), handIn([]), say("Handed in.")] });
  const ref = await talk.ask("Say two in a.txt."), view = await talk.ended(ref), look = await talk.look(ref);
  assert.equal(view.phase, "completed", view.stop_reason);
  assert.equal(view.turns.filter(turn => turn.kind === "assistant").at(-1)?.text, "It says two now.");
  assert.deepEqual([look?.state, stands(look), look?.looks.length, look?.missing], ["done", ["fixed"], 2, undefined]);
  // It is given the person's words and the changes, and neither what the other AI said nor anything to change a file with.
  const first = text(talk.looking[0]);
  assert.match(first, /Say two in a\.txt\./);
  assert.match(first, /\+one/);
  assert.doesNotMatch(first, /I reasoned/);
  assert.deepEqual(talk.looking[0]!.tools!.map(tool => tool.name).filter(name => ["write", "edit-file", "ask-user", "dispatch-subagent"].includes(name)), []);
  // The one that did the work hears of the finding, and the page says that it did.
  assert.match(text(talk.doing[3]), /The reader is told the wrong number\./);
  const notice = view.turns.find(turn => turn.reminder?.kind === "second-look")!;
  assert.equal(agentHostNoticeText(notice, (key, args) => `${key} ${JSON.stringify(args)}`), 'common.agent.note.second-look {"findings":1}'.replace("findings", "count"));
  assert.match(text(talk.looking[2]), /It says one\./, "the second time it is given what it had found");
});

test("a result handed in before the start of its round has answered is held against the changes once it has", LIMIT, async t => {
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done."), say("Left as it is.")], looks: [handIn([finding()]), say("Handed in.")] });
  const { adapter } = talk, start = adapter.start.bind(adapter), read = adapter.read.bind(adapter), begun = new Set<string>();
  t.mock.method(adapter, "start", async (...given: Parameters<typeof start>) => {
    const handle = await start(...given);
    if (given[0].role?.role_id === "second-look") await new Promise(resolve => setTimeout(resolve, 300));
    begun.add(handle.ref.run_id);
    return handle;
  });
  t.mock.method(adapter, "read", async (ref: AgentRunRef) => { if (!begun.has(ref.run_id)) throw new Error("Run does not belong to this session"); return read(ref); });
  const ref = await talk.ask("Say one."), look = (await talk.ended(ref), await talk.look(ref));
  assert.deepEqual([look?.state, look?.missing, stands(look)], ["done", undefined, ["left"]]);
});

test("a look that finds nothing lets the round end as it was", LIMIT, async t => {
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done.")], looks: [handIn([], { unverified: ["Whether the reader opens it."] }), say("Nothing.")] });
  const ref = await talk.ask("Say one."), view = await talk.ended(ref), look = await talk.look(ref);
  assert.deepEqual([view.phase, talk.doing.length, look?.state, look?.findings, look?.unverified], ["completed", 3, "done", [], ["Whether the reader opens it."]]);
  assert.ok(look!.files[0]!.digest, "it says which version it is about");
});

test("a finding the AI leaves alone stays, and is not looked at again", LIMIT, async t => {
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done."), say("You asked for one, so I left it.")], looks: [handIn([finding()]), say("Handed in.")] });
  const ref = await talk.ask("Say one."), view = await talk.ended(ref), look = await talk.look(ref);
  assert.deepEqual([view.phase, stands(look), look?.looks.length], ["completed", ["left"], 1]);
});

test("what still holds after the fix, and what the fix brought about, is left for the person", LIMIT, async t => {
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done."), read("a.txt"), write("a.txt", "one!\n"), run("true"), say("Changed.")],
    looks: [handIn([finding(), finding({ problem: "No full stop." })]), say("."), handIn([finding({ problem: "It still says one.", earlier: 1 }), finding({ problem: "It shouts." })]), say(".")] });
  const ref = await talk.ask("Say two."), look = (await talk.ended(ref), await talk.look(ref));
  assert.deepEqual(look?.findings.map(one => [one.problem, one.stands]), [["It still says one.", "left"], ["No full stop.", "fixed"], ["It shouts.", "left"]]);
  assert.equal(talk.doing.length, 7, "the AI that did the work is told no second time");
});

test("a finding that points past the changes, or names a command that was never run, goes back to the look", LIMIT, async t => {
  const talk = await lookedOver(t, { files: { "other.txt": "old\n" }, does: [write("a.txt", "one\n"), run("true"), say("Done."), say("Left.")],
    looks: [handIn([finding({ file: "other.txt" }), finding({ command: "bash -c 'grep two a.txt'" })]), run("grep two a.txt"), handIn([finding({ command: "bash -c 'grep two a.txt'" })]), say(".")] });
  const ref = await talk.ask("Say two."), look = (await talk.ended(ref), await talk.look(ref)), refused = text(talk.looking[1]);
  assert.match(refused, /other\.txt is not one of the changed files/);
  assert.match(refused, /no command of yours is on record/);
  assert.deepEqual(look?.findings.map(one => one.command), ["bash -c 'grep two a.txt'"]);
});

test("the person stopping the round ends the look with it", LIMIT, async t => {
  let begun = () => {};
  const looking = new Promise<void>(resolve => { begun = resolve; });
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done.")], looks: [() => { begun(); return new Promise(() => {}); }] });
  const ref = await talk.ask("Say one.");
  await Promise.race([looking, talk.ended(ref).then(view => { throw new Error(`ended ${view.phase} before it was looked at`); })]);
  await talk.adapter.control(ref, { kind: "stop" });
  const view = await talk.ended(ref), look = await talk.until(async () => { const now = await talk.look(ref); return now?.state === "looking" ? null : now; }, "the look's end");
  assert.deepEqual([view.phase, look.state, look.missing], ["stopped", "not-done", "stopped"]);
  const there = await talk.ended({ session_id: look.session_id!, run_id: look.looks[0]!.run_id! });
  assert.notEqual(there.phase, "completed");
});

test("a look the Host was stopped in reads as one that was stopped", LIMIT, async t => {
  let begun = () => {};
  const looking = new Promise<void>(resolve => { begun = resolve; }), talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done.")], looks: [() => { begun(); return new Promise(() => {}); }] });
  const ref = await talk.ask("Say one.");
  await looking;
  const look = await (await talk.again()).secondLook(ref);
  assert.deepEqual([look?.state, look?.missing], ["not-done", "stopped"]);
});

test("a conversation that is erased takes along what another AI said of its work", LIMIT, async t => {
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done.")], looks: [handIn([]), say(".")] });
  const ref = await talk.ask("Say one."), look = (await talk.ended(ref), await talk.look(ref))!;
  const there = { runtime_id: "prologue", session_id: look.session_id! }, lifecycle = talk.adapter.sessionLifecycle!;
  assert.equal((await lifecycle.readOwner!(there))?.project_id, talk.owner.project_id);
  assert.deepEqual((await talk.adapter.sessionsOf!(talk.owner)).sessions.map(one => one.session_id), [talk.session.session_id], "it is no conversation of its own in a list");
  await lifecycle.erase(talk.session);
  assert.equal(await lifecycle.readOwner!(there), undefined);
});

test("a look that cannot be made lets the round end, and never reads as one that found nothing", LIMIT, async t => {
  const broken = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done.")], looks: [{ broken: true }] });
  const ref = await broken.ask("Say one."), view = await broken.ended(ref), look = await broken.look(ref);
  assert.deepEqual([view.phase, look?.state, look?.missing], ["completed", "not-done", "failed"]);
  const silent = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done.")], looks: [say("It all looks fine.")] });
  const other = await silent.ask("Say one.");
  await silent.ended(other);
  assert.equal((await silent.look(other))?.missing, "no-result");
});

test("nobody looks where no file changed, or where the plugin did not ask for it", LIMIT, async t => {
  const asked = await lookedOver(t, { files: { "a.txt": "one\n" }, does: [run("cat a.txt"), say("It says one.")] }), first = await asked.ask("What does it say?");
  await asked.ended(first);
  const plain = await lookedOver(t, { declares: null, does: [write("a.txt", "one\n"), run("true"), say("Done.")] }), second = await plain.ask("Say one.");
  await plain.ended(second);
  assert.deepEqual([asked.looking.length, await asked.look(first), plain.looking.length, await plain.look(second)], [0, undefined, 0, undefined]);
});

test("files that changed while it looked are on the record", LIMIT, async t => {
  const folder = { at: "" };
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done.")], looks: [async () => { await writeFile(join(folder.at, "a.txt"), "the person's own\n"); return handIn([]); }, say(".")] });
  folder.at = talk.project;
  const ref = await talk.ask("Say one."), look = (await talk.ended(ref), await talk.look(ref));
  assert.deepEqual(look?.changed_since, ["a.txt"]);
});

test("a look asks the person nothing: a command that needs their yes is not run", LIMIT, async t => {
  const talk = await lookedOver(t, { tier: "cautious", does: [write("a.txt", "one\n"), say("Done."), say("Nothing to run.")], looks: [run("touch b.txt"), handIn([], { unverified: ["touch was not allowed"] }), say(".")] });
  const ref = await talk.ask("Say one."), view = await talk.ended(ref), look = await talk.look(ref);
  assert.deepEqual([view.phase, look?.state, look?.unverified], ["completed", "done", ["touch was not allowed"]]);
  assert.deepEqual(talk.queue.list(talk.owner.project_id, "pending"), []);
  const there = await talk.adapter.read({ session_id: look!.session_id!, run_id: look!.looks[0]!.run_id! });
  assert.notEqual(there.activity.find(item => item.activity_kind === "command")?.state, "completed");
});

test("the look works with the prompts of the role the plugin named, and holds no tool that role lacks", LIMIT, async t => {
  const talk = await lookedOver(t, { declares: { role_id: "reader" }, roles: [{ role_id: "builder", name: "Builder", execution: "operate", prompts: [], host_tools: ["read-file", "write", "run-command"] },
    { role_id: "reader", name: "Reader", execution: "read-only", prompts: [], host_tools: ["ask-user", "read-file", "search"] }], does: [write("a.txt", "one\n"), run("true"), say("Done.")], looks: [handIn([]), say(".")] });
  await talk.ended(await talk.ask("Say one."));
  const names = talk.looking[0]!.tools!.map(tool => tool.name);
  assert.deepEqual([names.includes("read"), names.includes("submit-result"), names.includes("run-command"), names.includes("ask-user")], [true, true, false, false]);
});

test("what the Host gives the look is held to what the round's own tools may read", LIMIT, async t => {
  const talk = await lookedOver(t, { files: { ".env": "KEY=IN-THE-FOLDER\n" }, does: [write("a.txt", "one\n"), write("b.txt", "one\n"), run("rm a.txt b.txt && ln -s ../away/notes.txt a.txt && ln -s .env b.txt"), say("Done.")], looks: [handIn([]), say(".")] });
  const away = join(dirname(talk.project), "away");
  await mkdir(away);
  await writeFile(join(away, "notes.txt"), "OUTSIDE-THE-FOLDER\n");
  const ref = await talk.ask("Say one."), look = (await talk.ended(ref), await talk.look(ref));
  assert.doesNotMatch(talk.looking.map(text).join(), /OUTSIDE-THE-FOLDER|IN-THE-FOLDER/);
  assert.match(text(talk.looking[0]), /--- b\.txt\\+n\(it cannot be given as text\)/);
  assert.deepEqual(look?.files, [{ path: "a.txt" }, { path: "b.txt" }], "nor is a digest of it kept");
});

test("files that were put back as they were are not looked over", LIMIT, async t => {
  const talk = await lookedOver(t, { files: { "a.txt": "one\n" }, does: [read("a.txt"), write("a.txt", "two\n"), read("a.txt"), write("a.txt", "one\n"), run("true"), say("Back as it was.")] });
  const ref = await talk.ask("Try two, then put it back.");
  await talk.ended(ref);
  assert.deepEqual([talk.looking.length, await talk.look(ref)], [0, undefined]);
});

test("what the person adds while it is looked over is work that is looked over too", LIMIT, async t => {
  const adds: { send?: () => Promise<unknown> } = {};
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done."), write("b.txt", "b\n"), run("true"), say("Both."), say("I left that.")],
    looks: [async () => { await adds.send!(); return handIn([]); }, say("."), handIn([finding({ file: "b.txt" })]), say(".")] });
  const ref = await talk.ask("Say one.");
  adds.send = () => talk.adapter.inputs!.send(ref, { text: "Also b.txt.", key: `send.${randomUUID()}`, source: "person" });
  const view = await talk.ended(ref), look = await talk.look(ref);
  assert.match(text(talk.looking[2]), /Also b\.txt\./);
  assert.deepEqual([view.phase, look?.files.map(file => file.path), stands(look), look?.looks.length, look?.again], ["completed", ["a.txt", "b.txt"], ["left"], 2, undefined]);
});

test("a round that was told something else as well still hears what was found before it ends", LIMIT, async t => {
  const board = ["read-file", "write", "run-command", "board-read", "board-open", "board-plan", "board-report"], outside = { entry_id: "e1", session_key: "k1" };
  const moves: { now?: () => Promise<unknown> } = {};
  const talk = await lookedOver(t, { roles: [{ role_id: "builder", name: "Builder", execution: "operate", prompts: [], host_tools: board }],
    does: [write("a.txt", "one\n"), run("true"), say("Done."), read("a.txt"), write("a.txt", "two\n"), run("true"), say("Two now.")], looks: [async () => { await moves.now!(); return handIn([finding()]); }, say("."), handIn([]), say(".")] });
  const { followed } = talk.adapter.conversationBoard!;
  await followed.follow(outside, { session_id: talk.session.session_id, title: "Outside", state: "running" });
  moves.now = () => followed.report(outside, "held");
  const ref = await talk.ask("Say two."), view = await talk.ended(ref), look = await talk.look(ref);
  assert.deepEqual([view.phase, stands(look), look?.looks.length], ["completed", ["fixed"], 2]);
});

test("a look is no conversation: it is on no board of the project, and one that never began goes with the conversation as well", LIMIT, async t => {
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done.")], looks: [handIn([]), say(".")] }), only = [talk.session.session_id];
  await talk.ended(await talk.ask("Say one."));
  assert.deepEqual((await talk.adapter.projectBoard!.read(talk.owner.project_id)).items.map(item => item.session_id), only);
  assert.deepEqual((await talk.adapter.conversationBoard!.followed.latest(talk.owner.project_id, [talk.owner.plugin_id]))?.session_id, only[0]);

  const cut = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done.")] }), create = cut.adapter.createSession.bind(cut.adapter), made: string[] = [];
  const begun = { stop: async () => {} };
  // The person stops the round just as the look's conversation is made.
  cut.adapter.createSession = async (...given) => { const session = await create(...given); made.push(session.session_id); await begun.stop(); return session; };
  const ref = await cut.ask("Say one.");
  begun.stop = async () => { await cut.adapter.control(ref, { kind: "stop" }); };
  const view = await cut.ended(ref), look = await cut.until(async () => { const now = await cut.look(ref); return now?.state === "looking" ? null : now; }, "the look's end"), there = { runtime_id: "prologue", session_id: made[0]! };
  assert.deepEqual([view.phase, look.state, look.missing, look.ended_at, cut.looking.length], ["stopped", "not-done", "stopped", undefined, 0], "once the round is stopped nothing more is written of it");
  assert.deepEqual((await cut.adapter.sessionsOf!(cut.owner)).sessions.map(one => one.session_id), [cut.session.session_id]);
  assert.ok(await cut.adapter.sessionLifecycle!.readOwner!(there));
  await cut.adapter.sessionLifecycle!.erase(cut.session);
  assert.equal(await cut.adapter.sessionLifecycle!.readOwner!(there), undefined);
});

test("a look that cannot be followed is not left running", LIMIT, async t => {
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done.")], looks: [() => new Promise(() => {})] }), observe = talk.adapter.observe.bind(talk.adapter);
  talk.adapter.observe = (run, listener) => { if (run.session_id !== talk.session.session_id) throw new Error("cannot be followed"); return observe(run, listener); };
  const ref = await talk.ask("Say one."), view = await talk.ended(ref), look = (await talk.look(ref))!;
  assert.deepEqual([view.phase, look.state, look.missing], ["completed", "not-done", "failed"]);
  const there = await talk.ended({ session_id: look.session_id!, run_id: look.looks[0]!.run_id! });
  assert.notEqual(there.phase, "completed");
});

test("a plugin whose leave to run Agents was taken back while it worked has none look either", LIMIT, async t => {
  const leave = { taken: false };
  const talk = await lookedOver(t, { mayStart: () => { if (leave.taken) throw new Error("taken back"); }, does: [write("a.txt", "one\n"), run("true"), () => { leave.taken = true; return say("Done."); }] });
  const ref = await talk.ask("Say one."), view = await talk.ended(ref), look = await talk.look(ref);
  assert.deepEqual([view.phase, look?.state, look?.missing, talk.looking.length], ["completed", "not-done", "failed", 0]);
});

test("the look is given what the person answered, with what they were asked", LIMIT, async t => {
  const talk = await lookedOver(t, { roles: [{ role_id: "builder", name: "Builder", execution: "operate", prompts: [], host_tools: ["ask-user", "read-file", "write", "run-command"] }],
    does: [{ tool: "ask-user", input: { why: "It was not said.", questions: [{ id: "which", type: "choice", prompt: "Which number?", options: [{ id: "one", label: "The first" }, { id: "two", label: "The second" }] }] } }, write("a.txt", "two\n"), run("true"), say("Done.")], looks: [handIn([]), say(".")] });
  const ref = await talk.ask("Write a number.");
  const question = await talk.until(async () => (await talk.adapter.read(ref)).awaiting_input.find(item => item.answerable), "the question");
  await talk.adapter.control(ref, { kind: "answer", pending_id: question.pending_id, pending_revision: question.pending_revision, answers: [{ question: 0, indexes: [1] }] });
  await talk.ended(ref);
  const given = text(talk.looking[0]);
  assert.match(given, /Which number\?/);
  assert.match(given, /\\+"text\\+":\\+"The second\\+"/);
});

/** A space whose agent hands work out, and the look at what came of it: of the part's where there is one, else of the round's own. Writes the person is asked about are allowed on the way. */
async function inSpace(t: TestContext, script: Parameters<typeof world>[1], task: string, meanwhile: (space: Awaited<ReturnType<typeof world>>, ref: AgentRunRef) => Promise<unknown> = async () => {}) {
  const space = await world(t, script, { looks: "scripted" });
  space.holds({ manifest: { roles: [{ role_id: "editor", name: "Editor", execution: "operate", prompts: ["editor"], host_tools: ["ask-user", "board-read", "board-open", "board-plan", "board-revise", "board-report", "board-wait", "read-file", "write", "dispatch-subagent", "await-subagents", "steer-subagent"] }], conversation: { second_look: {} } } });
  const { ref } = await space.start(task), { reviews } = space.host;
  const look = await until(async () => {
    for (const review of reviews!.list("space", "pending")) await reviews!.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "person" }).catch(() => undefined);
    await meanwhile(space, ref);
    for (const round of [ref, ...(await Promise.all((await space.parts()).map(part => space.rounds(part.part_id)))).flat().map(view => view.ref)]) { const found = await space.adapter.secondLook(round); if (found && found.state !== "looking") return found; }
    return undefined;
  });
  return { space, look };
}
const figures = () => ({ name: "write", input: { path: "figures.txt", text: "1\n" } }), nothingFound = () => ({ name: "submit-result", input: { findings: [], covered: "The figures.", unverified: [] } });
const handedTask = (words: string) => new RegExp(`\\\\+"from\\\\+":\\\\+"handed-over\\\\+"[^}]*${words}`, "u");

test("what a role was handed is looked over where it was done, against the task it was given", LIMIT, async t => {
  const { space, look } = await inSpace(t, { parent: [() => step, () => handOut(), () => "Handed out."], part: [figures, () => "Checked.", nothingFound, () => "."] }, "WRITE_THE_REPORT");
  assert.deepEqual([look.state, look.covered, look.files.map(file => file.path)], ["done", "The figures.", ["figures.txt"]]);
  assert.match(JSON.stringify(space.seen.part[2]), handedTask("CHECK_THE_FIGURES"));
});

test("a part is not looked over once the plugin's leave to run Agents was taken back", LIMIT, async t => {
  const leave = { take: () => {} };
  const { space, look } = await inSpace(t, { parent: [() => step, () => handOut(), () => "Handed out."], part: [figures, () => { leave.take(); return "Checked."; }] }, "WRITE_THE_REPORT", async space => { leave.take = () => { space.letStart(false); }; });
  assert.deepEqual([look.state, look.missing, space.seen.part.length], ["not-done", "failed", 2]);
});

test("work nobody typed is looked over against its task, also where the person answered something in it", LIMIT, async t => {
  const ask = () => ({ name: "ask-user", input: { why: "It was not said.", questions: [{ id: "which", type: "choice", prompt: "Which number?", options: [{ id: "one", label: "The first" }, { id: "two", label: "The second" }] }] } });
  const { space } = await inSpace(t, { parent: [ask, figures, () => "Done.", nothingFound, () => "."], part: [] }, "WRITE_THE_REPORT in metric units", async ({ adapter }, ref) => {
    const question = (await adapter.read(ref)).awaiting_input.find(item => item.answerable);
    if (question) await adapter.control(ref, { kind: "answer", pending_id: question.pending_id, pending_revision: question.pending_revision, answers: [{ question: 0, indexes: [1] }] });
  });
  const given = JSON.stringify(space.seen.parent[3]);
  assert.match(given, handedTask("metric units"));
  assert.match(given, /Which number\?/);
});

test("what a sub-task wrote once it was asked again is looked over with what it wrote before", LIMIT, async t => {
  const talk = await lookedOver(t, { looksWanted: () => false, roles: [{ role_id: "builder", name: "Builder", execution: "operate", prompts: [], host_tools: ["read-file", "write", "dispatch-subagent", "await-subagents"] }], files: { "b.txt": "before\n" },
    does: [{ tool: "dispatch-subagent", input: { instruction: "Write the notes.", idempotencyKey: "notes" } }, write("a.txt", "one\n"), say("Written."), say("Handed out."), read("b.txt"), write("b.txt", "after\n"), say("Written too.")], looks: [handIn([]), say("Nothing.")] });
  const ref = await talk.ask("Write the notes."), helpers = talk.adapter.subagents!, helper = async () => (await helpers.list(ref))[0]!, words = "Put it in b.txt too.";
  assert.equal((await talk.ended(ref)).phase, "completed");
  const { subagent_id, child_run } = await helper();
  await helpers.command!(ref, subagent_id, { kind: "continue", child_run: child_run!, text: words, request_id: "again" }, { actor_id: "user", by_person: true, original_text: words, execution: {} } as never);
  await talk.until(async () => { const now = await helper(); return now.child_run?.run_id !== child_run!.run_id && now.state === "completed"; }, "the sub-task's second answer");
  await talk.lookOver(ref);
  await talk.until(() => talk.looking[0], "the look");
  const given = text(talk.looking[0]);
  assert.match(given, /\+one/);
  assert.match(given, /-before[^]*\+after/, "its text before the second attempt is on record as well");
});

/** The person sends the sub-task of a round on once it has ended; answers once it has ended again. */
async function sendOn(talk: Awaited<ReturnType<typeof lookedOver>>, ref: AgentRunRef, words: string) {
  const helpers = talk.adapter.subagents!, helper = async () => (await helpers.list(ref))[0]!, { subagent_id, child_run } = await helper();
  await helpers.command!(ref, subagent_id, { kind: "continue", child_run: child_run!, text: words, request_id: "again" }, { actor_id: "user", by_person: true, original_text: words, execution: {} } as never);
  await talk.until(async () => { const now = await helper(); return now.child_run?.run_id !== child_run!.run_id && now.state === "completed"; }, "the sub-task's second answer");
}
const HANDS_OUT: AgentRoleDeclaration = { role_id: "builder", name: "Builder", execution: "operate", prompts: [], host_tools: ["read-file", "write", "dispatch-subagent", "await-subagents"] };
const handsOut = { tool: "dispatch-subagent", input: { instruction: "Write the notes.", idempotencyKey: "notes" } };

test("what a sub-task changes when the person sends it on is said of a look that has not seen it, and can be looked at alone", LIMIT, async t => {
  const talk = await lookedOver(t, { roles: [HANDS_OUT], does: [handsOut, write("a.txt", "one\n"), say("Written."), say("Handed out."), write("b.txt", "later\n"), say("Written too.")], looks: [handIn([]), say("."), handIn([]), say(".")] });
  const ref = await talk.ask("Write the notes."), first = (await talk.ended(ref), await talk.look(ref));
  assert.deepEqual([first?.state, first?.files.map(one => one.path), first?.changed_since], ["done", ["a.txt"], undefined]);
  await sendOn(talk, ref, "Put it in b.txt too.");
  assert.deepEqual((await talk.look(ref))?.changed_since, ["b.txt"]);
  await talk.lookOver(ref, { only: "changed" });
  const look = await talk.until(async () => { const look = await talk.look(ref); return look?.state === "done" && look.files.length === 2 ? look : undefined; }, "the second look");
  assert.equal(look.changed_since, undefined);
  const given = JSON.stringify(talk.looking[2]!.messages.at(-1));
  assert.match(given, /\+later/);
  assert.doesNotMatch(given, /\+one/);
});

const finished = (sent: Sent): Turn | undefined => { const next = finishSteps(sent.messages as never); return next ? { tool: next.name, input: next.input as never } : undefined; };
test("work that was left waiting for a sub-task in the background is looked over with what the person has done after it", LIMIT, async t => {
  const held = Promise.withResolvers<void>();
  const talk = await lookedOver(t, { roles: [{ ...HANDS_OUT, host_tools: [...HANDS_OUT.host_tools!, "run-command", "board-read", "board-open", "board-plan", "board-revise", "board-report", "board-wait"] }], does: Array.from({ length: 20 }, () => async (sent: Sent): Promise<Turn> => {
    const said = JSON.stringify(sent.messages), did = (word: string) => said.includes(`"name":"${word}"`), wrote = (file: string) => said.includes(`"path":"${file}"`);
    if (!sent.tools!.some(tool => tool.name === "dispatch-subagent")) { if (did("write")) return say("Written."); await held.promise; return write("helper.txt", "later\n"); }
    return !did("board-open") ? { tool: "board-open", input: { id: "notes", title: "Write the notes", onFailure: "block-for-human" } } : !wrote("own.txt") ? write("own.txt", "own\n") : !did("dispatch-subagent") ? { tool: "dispatch-subagent", input: { ...handsOut.input, background: true } }
      : !said.includes("Now c.txt") ? say("Said.") : !wrote("c.txt") ? write("c.txt", "c\n") : !did("run-command") ? run("true") : finished(sent) ?? say("And c.");
  }), looks: [handIn([]), say(".")] });
  const ref = await talk.ask("Have it done."), question = (await talk.ended(ref), await talk.ask("What time is it?"));
  await talk.ended(question);
  assert.deepEqual([await talk.look(ref), await talk.look(question)], [undefined, undefined]);
  held.resolve();
  await talk.until(async () => (await talk.adapter.subagents!.list(ref))[0]!.ended_at, "the sub-task's end");
  const next = await talk.ask("Now c.txt.");
  await talk.ended(next);
  assert.deepEqual([...(await talk.look(next))?.files.map(one => one.path) ?? []].sort(), ["c.txt", "helper.txt", "own.txt"]);
});

// A round that was cut off ends without anybody having looked; a sub-task sent on later is still named by the round that first sent it off.
const CUT = { broken: true } as unknown as Next;
test("what a round that was cut off had changed is looked over with what comes of it, also past a question, and then no more", LIMIT, async t => {
  const talk = await lookedOver(t, { files: { "a.txt": "zero\n" }, does: [read("a.txt"), write("a.txt", "one\n"), CUT, say("It was cut off."), write("b.txt", "b\n"), run("true"), say("Done."), write("c.txt", "c\n"), run("true"), say("And c.")], looks: [handIn([]), say("."), handIn([]), say(".")] });
  const cut = await talk.ask("Say one in a.txt and b in b.txt."), first = await talk.ended(cut);
  assert.deepEqual([first.phase, await talk.look(cut)], ["failed", undefined]);
  const question = await talk.ask("What happened?");
  await talk.ended(question);
  assert.deepEqual([await talk.look(question), talk.looking.length], [undefined, 0], "an answer is not kept waiting for it");
  const on = await talk.ask("Go on.");
  await talk.ended(on);
  const look = await talk.look(on), given = text(talk.looking[0]);
  assert.deepEqual([look?.state, look?.files.map(one => one.path)], ["done", ["a.txt", "b.txt"]]);
  assert.match(given, /-zero[^]*\+one/);
  assert.match(given, /Say one in a\.txt[^]*Go on\./);
  const next = await talk.ask("Say c.");
  await talk.ended(next);
  assert.deepEqual((await talk.look(next))?.files.map(one => one.path), ["c.txt"], "what was seen once is not looked over again");
});

test("what had been found before a round was cut off is asked about again, and told to whoever goes on with it", LIMIT, async t => {
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done."), CUT, read("a.txt"), write("a.txt", "two\n"), run("true"), say("Two."), say("Left.")],
    looks: [handIn([finding(), finding({ problem: "No full stop." })]), say("."), handIn([finding({ problem: "Still no full stop.", earlier: 2 })]), say(".")] });
  const cut = await talk.ask("Say two.");
  assert.equal((await talk.ended(cut)).phase, "failed");
  const on = await talk.ask("Go on.");
  await talk.ended(on);
  assert.match(text(talk.looking[2]), /No full stop\./);
  assert.match(text(talk.doing.at(-1)), /Still no full stop\./);
  assert.deepEqual((await talk.look(on))?.findings.map(one => [one.problem, one.stands]), [["It says one.", "fixed"], ["Still no full stop.", "left"]]);
});

test("what had been found is asked about again also where the round after was cut off before anybody began to look", LIMIT, async t => {
  const adds: { send?: () => Promise<unknown> } = {};
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done."), CUT, write("b.txt", "b\n"), run("true"), async () => { await adds.send!(); return say("Done."); }, CUT, write("c.txt", "c\n"), run("true"), say("And c."), say("Left.")],
    looks: [handIn([finding()]), say("."), handIn([finding({ earlier: 1 })]), say(".")] });
  await talk.ended(await talk.ask("Say two."));
  const second = await talk.ask("Say b.");
  adds.send = () => talk.adapter.inputs!.send(second, { text: "And be quick.", key: `send.${randomUUID()}`, source: "person" });
  assert.deepEqual([(await talk.ended(second)).phase, (await talk.look(second))?.missing], ["failed", "not-begun"]);
  const on = await talk.ask("Say c.");
  await talk.ended(on);
  const look = await talk.look(on);
  assert.deepEqual([look?.files.map(one => one.path), look?.findings.map(one => one.problem)], [["a.txt", "b.txt", "c.txt"], ["It says one."]]);
});

test("the person can have the work of a round that was cut off looked over, and then it is seen", LIMIT, async t => {
  let wanted = false;
  const talk = await lookedOver(t, { looksWanted: () => wanted, does: [write("a.txt", "one\n"), CUT, say("It was cut off."), write("b.txt", "b\n"), run("true"), say("And b.")], looks: [handIn([]), say("."), handIn([]), say(".")] });
  const cut = await talk.ask("Say one.");
  await talk.ended(cut);
  const question = await talk.ask("What happened?");
  await talk.ended(question);
  await talk.lookOver(question);
  const look = await talk.until(async () => { const look = await talk.look(question); return look?.state === "done" ? look : undefined; }, "the look");
  assert.deepEqual(look.files.map(one => one.path), ["a.txt"]);
  wanted = true;
  const next = await talk.ask("Say b.");
  await talk.ended(next);
  assert.deepEqual((await talk.look(next))?.files.map(one => one.path), ["b.txt"]);
});

test("what the person stopped is not looked over with what they have done next; what the Host's end cut off is", LIMIT, async t => {
  for (const by of ["person", "Host"] as const) await t.test(by, LIMIT, async t => {
    const held = Promise.withResolvers<Turn>(), talk = await lookedOver(t, { does: [write("a.txt", "one\n"), () => held.promise, write("b.txt", "b\n"), run("true"), say("And b.")], looks: [handIn([]), say(".")] });
    const cut = await talk.ask("Say one.");
    await talk.until(() => talk.doing.length === 2, "the second step");
    if (by === "person") { await talk.adapter.control(cut, { kind: "stop" }); await talk.ended(cut); }
    const adapter = by === "Host" ? await talk.again() : talk.adapter;
    held.resolve(say("Too late.") as Turn);
    const next = await talk.ask("Say b.", "builder", adapter);
    await talk.until(async () => (await adapter.read(next)).phase === "completed", "its end");
    assert.deepEqual((await adapter.secondLook(next))?.files.map(one => one.path), by === "person" ? ["b.txt"] : ["a.txt", "b.txt"]);
  });
});

test("what a later round has a sub-task of an earlier one change is looked over with that round, and only that", LIMIT, async t => {
  const talk = await lookedOver(t, { roles: [HANDS_OUT], files: { "b.txt": "before\n" },
    does: [handsOut, write("a.txt", "one\n"), say("Written."), say("Handed out."), async () => { await sendOn(talk, ref, "Put it in b.txt too."); return say("Sent on."); }, read("b.txt"), write("b.txt", "after\n"), say("Written too.")], looks: [handIn([]), say("."), handIn([]), say(".")] });
  const ref = await talk.ask("Write the notes.");
  await talk.ended(ref);
  assert.deepEqual((await talk.look(ref))?.files.map(one => one.path), ["a.txt"]);
  const later = await talk.ask("Have it in b.txt as well.");
  await talk.ended(later);
  const look = await talk.look(later), given = text(talk.looking[2]);
  assert.deepEqual([look?.state, look?.files.map(one => one.path)], ["done", ["b.txt"]]);
  assert.match(given, /-before[^]*\+after/);
});

test("what a sub-task changes when it is sent on is looked over once, whoever sent it on and whatever comes between", LIMIT, async t => {
  const first = [handsOut, write("a.txt", "one\n"), say("Written."), say("Handed out.")], sent = [write("b.txt", "later\n"), say("Written too.")], then = [write("c.txt", "c\n"), say("And c.")], looks = Array.from({ length: 8 }, (_, at) => at % 2 ? say(".") : handIn([]));
  const next = async (talk: Awaited<ReturnType<typeof lookedOver>>) => { const ref = await talk.ask("Say c."); await talk.ended(ref); return [...(await talk.look(ref))?.files.map(one => one.path) ?? []].sort(); };
  await Promise.all([
    t.test("by a round that was then cut off", LIMIT, async t => {
      const talk = await lookedOver(t, { roles: [HANDS_OUT], does: [...first, async () => { await sendOn(talk, ref, "Put it in b.txt too."); return CUT as Turn; }, ...sent, ...then], looks }), ref = await talk.ask("Write the notes.");
      await talk.ended(ref);
      const cut = await talk.ask("Have it in b.txt as well.");
      assert.deepEqual([(await talk.ended(cut)).phase, await talk.look(cut)], ["failed", undefined]);
      assert.deepEqual(await next(talk), ["b.txt", "c.txt"]);
    }),
    t.test("by the person, and a question after it", LIMIT, async t => {
      const talk = await lookedOver(t, { roles: [HANDS_OUT], does: [...first, ...sent, say("It is noon."), ...then], looks }), ref = await talk.ask("Write the notes.");
      await talk.ended(ref);
      await sendOn(talk, ref, "Put it in b.txt too.");
      await talk.ended(await talk.ask("What time is it?"));
      assert.deepEqual(await next(talk), ["b.txt", "c.txt"]);
    }),
    t.test("by the person, as the round's own look goes on", LIMIT, async t => {
      const held = Promise.withResolvers<void>(), talk = await lookedOver(t, { roles: [HANDS_OUT], does: [...first, ...sent, ...then], looks: [async () => { await held.promise; return handIn([]); }, ...looks.slice(1)] }), ref = await talk.ask("Write the notes.");
      await talk.until(() => talk.looking.length === 1, "the look");
      await sendOn(talk, ref, "Put it in b.txt too.");
      held.resolve();
      await talk.ended(ref);
      assert.deepEqual((await talk.look(ref))?.files.map(one => one.path), ["a.txt"]);
      assert.deepEqual(await next(talk), ["b.txt", "c.txt"]);
    }),
    t.test("by the person, who had it looked over", LIMIT, async t => {
      const talk = await lookedOver(t, { roles: [HANDS_OUT], does: [...first, ...sent, ...then], looks }), ref = await talk.ask("Write the notes.");
      await talk.ended(ref);
      await sendOn(talk, ref, "Put it in b.txt too.");
      await talk.lookOver(ref, { only: "changed" });
      await talk.until(async () => { const look = await talk.look(ref); return look?.state === "done" && look.files.length === 2; }, "the second look");
      assert.deepEqual(await next(talk), ["c.txt"]);
    })]);
});

test("while the person has work that was cut off looked over, the next work is looked over by itself, and both come to an end", LIMIT, async t => {
  const held = Promise.withResolvers<void>();
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), CUT, write("b.txt", "b\n"), run("true"), say("And b.")], looks: [async () => { await held.promise; return handIn([]); }, handIn([]), say("."), say(".")] });
  const cut = await talk.ask("Say one.");
  await talk.ended(cut);
  await talk.lookOver(cut);
  await talk.until(() => talk.looking.length === 1, "the person's look");
  const next = await talk.ask("Say b.");
  await talk.ended(next);
  const look = await talk.look(next);
  assert.deepEqual([look?.state, look?.files.map(one => one.path), (await talk.look(cut))?.state], ["done", ["b.txt"], "looking"]);
  held.resolve();
  const theirs = await talk.until(async () => { const look = await talk.look(cut); return look?.state === "done" ? look : undefined; }, "its end");
  assert.deepEqual(theirs.files.map(one => one.path), ["a.txt"]);
  assert.notEqual(theirs.session_id, look!.session_id);
});

test("what the person adds as the last reply is written is read before anybody looks", LIMIT, async t => {
  const adds: { send?: () => Promise<unknown> } = {};
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), async () => { await adds.send!(); return say("Done."); }, write("b.txt", "b\n"), run("true"), say("Both.")], looks: [handIn([]), say(".")] });
  const ref = await talk.ask("Say one.");
  adds.send = () => talk.adapter.inputs!.send(ref, { text: "Also b.txt.", key: `send.${randomUUID()}`, source: "person" });
  const view = await talk.ended(ref), look = await talk.look(ref);
  assert.deepEqual([view.phase, look?.files.map(file => file.path), look?.looks.length, look?.changed_since], ["completed", ["a.txt", "b.txt"], 1, undefined]);
});

test("what the person adds and the last reply already answers does not keep the work from being looked over, the first time or the second", LIMIT, async t => {
  const adds: { send?: (text: string) => Promise<unknown> } = {};
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), async () => { await adds.send!("Keep it short."); return run("true"); }, say("Done, and short."), read("a.txt"), write("a.txt", "two\n"), async () => { await adds.send!("Thanks."); return run("true"); }, say("It says two now.")],
    looks: [handIn([finding()]), say("."), handIn([]), say(".")] });
  const ref = await talk.ask("Say two.");
  adds.send = text => talk.adapter.inputs!.send(ref, { text, key: `send.${randomUUID()}`, source: "person" });
  const view = await talk.ended(ref), look = await talk.look(ref);
  assert.deepEqual([view.phase, look?.state, stands(look), look?.looks.length], ["completed", "done", ["fixed"], 2]);
});

test("what was found stays on the record when the person adds something while it is put right", LIMIT, async t => {
  const adds: { send?: () => Promise<unknown> } = {};
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done."), async () => { await adds.send!(); return read("a.txt"); }, write("a.txt", "two\n"), write("b.txt", "b\n"), run("true"), say("Both.")],
    looks: [handIn([finding(), finding({ problem: "No full stop." })]), say("."), handIn([finding({ problem: "Still no full stop.", earlier: 2 })]), say(".")] });
  const ref = await talk.ask("Say two.");
  adds.send = () => talk.adapter.inputs!.send(ref, { text: "Also b.txt.", key: `send.${randomUUID()}`, source: "person" });
  const view = await talk.ended(ref), look = await talk.look(ref);
  assert.match(text(talk.looking[2]), /Also b\.txt\./);
  assert.match(text(talk.looking[2]), /No full stop\./);
  assert.deepEqual([view.phase, look?.findings.map(one => [one.problem, one.stands]), talk.doing.length], ["completed", [["It says one.", "fixed"], ["Still no full stop.", "left"]], 8]);
});

test("what shows a finding is kept with it: what the command printed, or the lines it points at", LIMIT, async t => {
  const talk = await lookedOver(t, { files: { "a.txt": "zero\nold\nlast\n" }, does: [read("a.txt"), write("a.txt", "zero\none\nlast\n"), run("true"), say("Done."), say("Left.")],
    looks: [run("echo printed-by-the-look"), handIn([finding({ line: 2 }), finding({ line: 2, command: "echo printed-by-the-look" })]), say(".")] });
  const ref = await talk.ask("Say two."), look = (await talk.ended(ref), await talk.look(ref))!;
  assert.deepEqual(look.findings[0]!.lines, [{ kind: "same", text: "zero" }, { kind: "removed", text: "old" }, { kind: "added", text: "one" }, { kind: "same", text: "last" }]);
  assert.match(look.findings[1]!.output!, /printed-by-the-look/);
  assert.equal(look.findings[1]!.lines, undefined);
  assert.ok(look.looks[0]!.ended_at);
  assert.equal(look.looks[0]!.found, 2);
});

test("what a command printed is kept from where no key is cut, for \"fix this\" takes it into what other devices read (C-02)", LIMIT, async t => {
  const lines = Array.from({ length: 30 }, (_, at) => createHash("sha512").update(`made-up ${at}`).digest("base64").slice(0, 64)), edge = (word: string) => ["-----", word, " RSA PRIVATE ", "KEY", "-----"].join("");
  const talk = await lookedOver(t, { files: { "log.txt": [edge("BEGIN"), ...lines, edge("END"), "expected 2", "got 1"].join("\n") }, does: [write("a.txt", "one\n"), run("true"), say("Done."), say("Left.")],
    looks: [run("cat log.txt"), handIn([finding({ command: "cat log.txt" })]), say(".")] });
  const ref = await talk.ask("Say two."), { output } = (await talk.ended(ref), await talk.look(ref))!.findings[0]!;
  assert.match(output!, /expected 2\ngot 1$/);
  assert.deepEqual(lines.filter(line => output!.includes(line)), []);
});

test("where the lines of it are too long to be kept whole, no key is cut either (C-02)", LIMIT, async t => {
  // Most of every row is the password: the cut, at 4,000 characters from the end, falls inside one.
  const secret = "Ab3".repeat(90), log = Array.from({ length: 30 }, (_, at) => `row ${at + 10} ${["https://me", `${secret}@h.test/`].join(":")}`).join("\n");
  const talk = await lookedOver(t, { files: { "log.txt": log }, does: [write("a.txt", "one\n"), run("true"), say("Done."), say("Left.")],
    looks: [run("cat log.txt"), handIn([finding({ command: "cat log.txt" })]), say(".")] });
  const ref = await talk.ask("Say two."), { output } = (await talk.ended(ref), await talk.look(ref))!.findings[0]!;
  assert.match(output!, /row 39/);
  assert.doesNotMatch(redactText(output!), /Ab3/);
});

/** More than the steps of a round keep of a command, and more than the runtime itself gives a model; what matters stands at the end. */
const LONG = [300, 6_000].map(rows => [...Array.from({ length: rows }, (_, at) => `row ${at} says nothing that anybody would have to look at twice`), "expected 2", "got 1"].join("\n"));
for (const [at, log] of LONG.entries()) for (const asked of [false, true]) test(`of a command that printed ${at ? "very much" : "much"}, what goes with a finding is its end${asked ? ", also where a review was asked for" : ""}`, LIMIT, async t => {
  const shows = finding({ command: "cat log.txt" });
  const talk = await lookedOver(t, asked ? { declares: null, roles: [BUILDER, REVIEWER], files: { "a.txt": "one\n", "log.txt": log }, does: [], looks: [run("cat log.txt"), reviewed(["a.txt"], [shows]), say("One thing.")] }
    : { files: { "log.txt": log }, does: [write("a.txt", "one\n"), run("true"), say("Done."), say("Left.")], looks: [run("cat log.txt"), handIn([shows]), say(".")] });
  const ref = await talk.ask("Say two.", asked ? "reviewer" : "builder"), { output } = (await talk.ended(ref), await talk.look(ref))!.findings[0]!;
  assert.ok(output!.endsWith(log.split("\n").slice(-15).join("\n")), output);
});

test("the output that goes with a finding is that of the command it names, as it came out last", LIMIT, async t => {
  const count = "echo x >> n; wc -l < n", talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done."), say("Left.")],
    looks: [run("echo one two"), run("echo one"), run(count), run(count), handIn([finding({ command: "echo one" }), finding({ command: count })]), say(".")] });
  const ref = await talk.ask("Say two."), look = (await talk.ended(ref), await talk.look(ref))!;
  assert.deepEqual(look.findings.map(one => one.output?.trim()), ["one", "2"]);
});

test("a file a long listing names at its end counts as one the changes took away", LIMIT, async t => {
  const names = Array.from({ length: 600 }, (_, at) => ` M some/folder/of/the/project/file-${at}.txt`), listing = [...names.slice(0, 300), " D gone.txt", ...names.slice(300)].join("\n");
  const talk = await lookedOver(t, { declares: null, roles: [BUILDER, REVIEWER], files: { "a.txt": "one\n", s: listing }, does: [], looks: [run("git() { cat s; }; git status --short"), reviewed(["a.txt", "gone.txt"]), say("Fine.")] });
  const ref = await talk.ask("Is this ready?", "reviewer"), look = (await talk.ended(ref), await talk.look(ref));
  assert.deepEqual(look?.files.map(one => one.path), ["a.txt", "gone.txt"]);
});

test("whoever follows the round hears of the look as it goes on", LIMIT, async t => {
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done.")], looks: [handIn([]), say(".")] }), heard = new Set<string>();
  const ref = await talk.ask("Say one."), off = talk.adapter.observe(ref, view => { if (view.second_look) heard.add(view.second_look.state); });
  await talk.ended(ref);
  off();
  assert.deepEqual([...heard], ["looking", "done"]);
});

test("nobody looks while the person has it turned off", LIMIT, async t => {
  const talk = await lookedOver(t, { looksWanted: () => false, does: [write("a.txt", "one\n"), run("true"), say("Done.")] }), ref = await talk.ask("Say one.");
  await talk.ended(ref);
  assert.deepEqual([talk.looking.length, await talk.look(ref)], [0, undefined]);
});

test("what the person says to leave is not raised again in the conversation, until they say otherwise", LIMIT, async t => {
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done."), say("Left."), write("b.txt", "b\n"), run("true"), say("Done.")], looks: [handIn([finding()]), say("."), handIn([]), say(".")] });
  const ref = await talk.ask("Say two."), { id } = (await talk.ended(ref), await talk.look(ref))!.findings[0]!;
  await talk.adapter.settleFinding(ref, id, true);
  assert.deepEqual(stands(await talk.look(ref)), ["waived"]);
  await talk.ended(await talk.ask("Write b as well."));
  assert.match(text(talk.looking[2]), /\\+"file\\+":\\+"a\.txt\\+",\\+"problem\\+":\\+"It says one\.\\+"/);
  await talk.adapter.settleFinding(ref, id, false);
  assert.deepEqual(stands(await talk.look(ref)), ["left"]);
  await assert.rejects(talk.adapter.settleFinding(ref, "none", true), { code: "agent.run_unknown" });
});

test("what changed after the look is said, and the person can have only that looked at", LIMIT, async t => {
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), write("b.txt", "b\n"), run("true"), say("Done."), say("Left.")], looks: [handIn([finding()]), say("."), handIn([finding({ file: "b.txt" })]), say(".")] });
  const ref = await talk.ask("Say one.");
  await talk.ended(ref);
  assert.equal((await talk.look(ref))?.changed_since, undefined);
  await writeFile(join(talk.project, "b.txt"), "the person's own\n");
  assert.deepEqual((await talk.look(ref))?.changed_since, ["b.txt"]);
  await talk.lookOver(ref, { only: "changed" });
  assert.equal((await talk.look(ref))?.state, "looking");
  await assert.rejects(talk.lookOver(ref), { code: "agent.session_busy" });
  const look = await talk.until(async () => { const now = await talk.look(ref); return now?.state === "looking" ? null : now; }, "the look's end");
  assert.deepEqual([look.by_person, look.changed_since, look.findings.map(one => [one.file, one.stands]), look.looks.length], [true, undefined, [["a.txt", "left"], ["b.txt", "left"]], 2]);
  assert.match(text(talk.looking[2]), /\+\+\+ b\.txt/);
  assert.doesNotMatch(text(talk.looking[2]).slice(text(talk.looking[2]).lastIndexOf("The changes")), /\+\+\+ a\.txt/);
  assert.equal(talk.doing.length, 5, "the AI that did the work is told nothing of it");
});

test("the person can end a look they asked for, and what was known before stands as it was, also where the look came to nothing by itself", LIMIT, async t => {
  let begun = () => {};
  const looking = new Promise<void>(resolve => { begun = resolve; });
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done."), say("Left.")], looks: [handIn([finding()]), say("."), () => { begun(); return new Promise(() => {}); }, { broken: true }] });
  const ref = await talk.ask("Say two.");
  await talk.ended(ref);
  const before = await talk.look(ref);
  await talk.lookOver(ref);
  await looking;
  await talk.adapter.stopLook(ref);
  assert.deepEqual(await talk.look(ref), before);
  await talk.lookOver(ref);
  const look = await talk.until(async () => { const now = await talk.look(ref); return now?.state === "looking" ? null : now; }, "the look's end");
  assert.deepEqual([look.state, look.missing, look.covered, stands(look)], ["done", "failed", "The changed files.", ["left"]], "that it failed is said beside it");
});

test("a look the person asks for outlives the call it was asked in, whose leave to write ends as it answers", LIMIT, async t => {
  let free = () => {};
  const held = new Promise<void>(resolve => { free = resolve; });
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done.")], looks: [handIn([]), say("."), async () => { await held; return handIn([finding()]); }, say(".")] });
  const ref = await talk.ask("Say two.");
  await talk.ended(ref);
  let over = false;
  const check = () => { if (over) throw new Error("Action execution has ended"); };
  await talk.adapter.withEffect({ beforeEffect: async () => check(), assert_current: check }, () => talk.lookOver(ref));
  over = true;
  free();
  const look = await talk.until(async () => { const now = await talk.look(ref); return now?.state === "looking" ? null : now; }, "the look's end");
  assert.deepEqual([look.state, look.missing, stands(look), look.looks.length], ["done", undefined, ["left"], 2]);
});

test("nothing is written once a look was ended (C-09): what was known before is kept with it from the start, and stands again also where the Host went away meanwhile", LIMIT, async t => {
  let begun = () => {};
  const looking = new Promise<void>(resolve => { begun = resolve; });
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done."), say("Left.")], looks: [handIn([finding()]), say("."), () => { begun(); return new Promise(() => {}); }] });
  const ref = await talk.ask("Say two.");
  await talk.ended(ref);
  const before = await talk.look(ref);
  await talk.lookOver(ref);
  await looking;
  assert.equal("before" in (await talk.look(ref))!, false, "nobody is shown what is kept for that");
  await talk.adapter.stopLook(ref);
  await talk.adapter.close();
  const host = createNodeHost({ storageRoot: join(dirname(talk.project), "sdk") }), saved = (await createSessionIndexStore(host, "molis.second-look.test").read(talk.session.session_id))!.attempts[0]!.second_look!;
  await host.close?.();
  assert.deepEqual([saved.state, saved.before?.state], ["looking", "done"], "it is as it was written while the look went on");
  assert.deepEqual(await (await talk.again()).secondLook(ref), before);
});

test("the person's look ends with the conversation it is of: nothing more is run, asked or kept once that was ended, put away or deleted", LIMIT, async t => {
  for (const how of ["end", "archive", "remove"] as const) await t.test(how, LIMIT, async t => {
    const held = Promise.withResolvers<void>();
    const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done.")], looks: [handIn([]), say("."), async () => { await held.promise; return run("echo late > late.txt"); }, handIn([finding()]), say(".")] });
    const ref = await talk.ask("Say one.");
    await talk.ended(ref);
    await talk.lookOver(ref);
    await talk.until(() => talk.looking.length === 3, "the person's look");
    await talk.adapter.sessionLifecycle![how](talk.session);
    const ended = await talk.look(ref), its = talk.adapter.stopLook(ref);
    held.resolve();
    await its;
    await new Promise(resolve => setTimeout(resolve, 200));
    const later = await talk.look(ref);
    assert.deepEqual([ended?.state, later?.state, later?.findings.length, talk.looking.length], ["done", "done", 0, 3], "what was known before stands");
    await assert.rejects(access(join(talk.project, "late.txt")));
    if (how === "archive") await assert.rejects(talk.lookOver(ref), { code: "agent.run_unknown" }, "none begins once it was put away");
  });
});

test("who reads a round back while another AI looks at its work is shown that", LIMIT, async t => {
  const held = Promise.withResolvers<void>(), clock = t.mock.timers;
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done.")], looks: [handIn([]), say("."), async () => { await held.promise; return handIn([]); }, say(".")] });
  const ref = await talk.ask("Say one.");
  await talk.ended(ref);
  await talk.lookOver(ref);
  await talk.until(() => talk.looking.length === 3, "the person's look");
  // Nobody reads the conversation for a while, and the Host lets go of it.
  clock.enable({ apis: ["Date"], now: Date.now() + 10 * 60_000 });
  await talk.adapter.readSession({ runtime_id: "prologue", session_id: (await talk.look(ref))!.session_id! });
  clock.reset();
  let seen: AgentRunView | undefined;
  await talk.adapter.readSession(talk.session);
  const off = talk.adapter.observe(ref, view => { seen = view; });
  await talk.until(() => seen, "the round as it is read back");
  assert.equal(seen!.second_look?.state, "looking");
  held.resolve();
  await talk.until(() => seen!.second_look?.state === "done", "its end, heard by who follows");
  off();
});

test("work whose look the Host was killed in the middle of can be looked over after all, by itself and as the person asks", LIMIT, async t => {
  for (const asked of [false, true]) await t.test(asked ? "one the person had asked for" : "the round's own", LIMIT, async t => {
    const begun = Promise.withResolvers<void>(), dies = () => { begun.resolve(); return new Promise<Turn>(() => {}); };
    const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done."), write("b.txt", "two\n"), run("true"), say("And two.")], looks: [...(asked ? [handIn([]), say(".")] : []), dies, handIn([]), say("."), handIn([]), say(".")] });
    const first = await talk.ask("Say one.");
    if (asked) { await talk.ended(first); await talk.lookOver(first); }
    await begun.promise;
    const over = await talk.killed();
    const done = (ref: AgentRunRef) => talk.until(async () => { const look = await over.secondLook(ref); return look?.state === "looking" ? undefined : look; }, "the look's end");
    if (asked) {
      await talk.lookOver(first, {}, over);
      const look = await done(first);
      assert.deepEqual([look.state, look.missing, look.files.map(one => one.path)], ["done", undefined, ["a.txt"]]);
      return;
    }
    const next = await talk.ask("Say two.", "builder", over);
    await talk.until(async () => (await over.read(next)).phase === "completed", "its end");
    const look = await done(next);
    assert.deepEqual([look.state, look.missing, look.files.map(one => one.path)], ["done", undefined, ["a.txt", "b.txt"]]);
  });
});

test("work that ends while the person has what was done before looked over again is looked over too: neither takes the other's place, and ending the one leaves the other", LIMIT, async t => {
  const WORDS = ["one", "two", "three"] as const, held = new Map<string, PromiseWithResolvers<void>>(), begun = new Set<string>(), last = (sent: Sent) => JSON.stringify(sent.messages.at(-1));
  // Each round writes a file of its own. A look is told apart by the newest thing that was asked for in what it is given, and waits where it is held.
  const work = (sent: Sent) => { const asked = /Say (one|two|three)\./.exec(last(sent)); return asked && !/"type":"tool_result"/.test(last(sent)) ? write(`${asked[1]}.txt`, "1\n") : say("Done."); };
  const look = async (sent: Sent) => {
    if (/"type":"tool_result"/.test(last(sent))) return say(".");
    const of = WORDS.findLast(word => text(sent).includes(`Say ${word}.`))!;
    begun.add(of);
    await held.get(of)?.promise;
    return handIn([]);
  };
  const talk = await lookedOver(t, { does: Array.from({ length: 20 }, () => work), looks: Array.from({ length: 20 }, () => look) });
  const state = async (ref: AgentRunRef) => (await talk.look(ref))?.state, hold = (...words: string[]) => { begun.clear(); for (const word of words) held.set(word, Promise.withResolvers()); }, both = () => talk.until(() => begun.size === 2, "both looks");
  const first = await talk.ask("Say one.");
  await talk.ended(first);
  // The person's is done first; the round that ended meanwhile goes on to its own end.
  hold("one", "two");
  await talk.lookOver(first);
  const second = await talk.ask("Say two.");
  await both();
  assert.deepEqual([await state(first), await state(second)], ["looking", "looking"]);
  held.get("one")!.resolve();
  await talk.until(async () => await state(first) === "done", "the person's look's end");
  assert.equal(await state(second), "looking");
  held.get("two")!.resolve();
  assert.deepEqual([(await talk.ended(second)).phase, await state(second)], ["completed", "done"]);
  // Ending the person's own ends nothing of the round's.
  hold("two", "three");
  await talk.lookOver(second);
  const third = await talk.ask("Say three.");
  await both();
  await talk.adapter.stopLook(second);
  assert.deepEqual([await state(second), await state(third)], ["done", "looking"]);
  held.get("three")!.resolve();
  assert.deepEqual([(await talk.ended(third)).phase, await state(third)], ["completed", "done"]);
});

test("where the person's choice cannot be read, nobody looks and the round ends as it would have", LIMIT, async t => {
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), say("Done.")], looksWanted: () => { throw new Error("database is locked"); } });
  const ref = await talk.ask("Say one.");
  assert.deepEqual([(await talk.ended(ref)).phase, await talk.look(ref), talk.looking.length], ["completed", undefined, 0]);
});

/** What each AI of a deeper look answers, whichever begins first: by the angle it is told, or as the one that argues against the others. */
const fromAngles = (found: Readonly<Record<string, object[]>>, verdicts: (told: readonly { number: number; problem: string }[]) => object[]) => (sent: Sent) => {
  const body = text(sent)!;
  if (/"name":"submit-result"[^]*tool_result|tool_use_id/.test(body) && body.includes("tool_result")) return say(".");
  if (!body.includes("Argue against each of these findings.")) return handIn(Object.entries(found).find(([words]) => body.includes(`Your angle: ${words}`))?.[1] ?? []);
  const told = [...body.replaceAll("\\", "").matchAll(/"number":(\d+),[^}]*?"problem":"([^"]*)"/g)].map(([, number, problem]) => ({ number: Number(number), problem: problem! }));
  return { tool: "submit-result", input: { verdicts: verdicts(told) } };
};

test("a deeper look has an AI for each angle and one that argues against them: what does not hold is set apart with why, what says the same is one", LIMIT, async t => {
  const answers = fromAngles({ "security": [finding({ problem: "Anyone can change it." })], "whether it works": [finding({ problem: "Two at once break it." }), finding({ problem: "It is changed by anyone." })], "failures": [finding({ problem: "It is slow." })] },
    told => told.map(({ number, problem }) => ({ finding: number, holds: problem !== "It is slow." && problem !== "It still says one.", why: `About ${problem}`, ...(problem === "It is changed by anyone." ? { same_as: told.find(one => one.problem === "Anyone can change it.")!.number } : {}) })));
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done."), say("Left.")], looks: [handIn([finding({ problem: "It still says one." })]), say("."), ...Array.from({ length: 12 }, () => answers)] });
  const ref = await talk.ask("Say two.");
  await talk.ended(ref);
  await talk.lookOver(ref, { angles: ["safe", "logic", "quiet"] });
  const going = await talk.look(ref);
  assert.deepEqual([going?.state, going?.deeper?.state, stands(going)], ["done", "looking", ["left"]], "what was known stands until this is over");
  const look = await talk.until(async () => { const now = await talk.look(ref); return now?.deeper?.state === "looking" ? null : now; }, "the deeper look's end");
  assert.deepEqual(look.findings.map(one => [one.problem, one.angle, one.stands]).sort(), [["Anyone can change it.", "safe", "left"], ["Two at once break it.", "logic", "left"]]);
  // What is the same as another is there as well, with which one that is: nothing anybody found goes without a word.
  const safe = look.findings.find(one => one.angle === "safe")!.id;
  assert.deepEqual(look.deeper?.refuted.map(one => [one.problem, one.why, one.same_as]).sort(), [["It is changed by anyone.", "About It is changed by anyone.", safe], ["It is slow.", "About It is slow.", undefined], ["It still says one.", "About It still says one.", undefined]]);
  assert.equal(look.deeper?.unargued, undefined);
  assert.deepEqual(look.deeper?.looks.map(one => [one.part, one.found]).sort(), [["logic", 2], ["quiet", 1], ["refute", 2], ["safe", 1]]);
  assert.ok(look.deeper!.looks.every(one => one.ended_at));
  assert.deepEqual((await talk.adapter.sessionsOf!(talk.owner)).sessions.map(one => one.session_id), [talk.session.session_id]);
  assert.equal(talk.doing.length, 4, "the AI that did the work is told nothing of it");
});

test("a deeper look the person ends leaves what was known before, and one that came to nothing says so", LIMIT, async t => {
  let begun = () => {}, lanes = 0;
  const looking = new Promise<void>(resolve => { begun = resolve; }), stuck = () => { if (++lanes === 2) begun(); return new Promise<never>(() => {}); };
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done."), say("Left.")], looks: [handIn([finding()]), say("."), stuck, stuck, { broken: true }, { broken: true }] });
  const ref = await talk.ask("Say two."), before = (await talk.ended(ref), await talk.look(ref));
  await talk.lookOver(ref, { angles: ["safe", "logic"] });
  await looking;
  await talk.adapter.stopLook(ref);
  assert.deepEqual(await talk.look(ref), before);
  await talk.lookOver(ref, { angles: ["safe", "logic"] });
  const look = await talk.until(async () => { const now = await talk.look(ref); return now?.deeper?.state === "looking" ? null : now; }, "the deeper look's end");
  assert.deepEqual([look.state, stands(look), look.deeper?.state, look.deeper?.refuted], ["done", ["left"], "not-done", []]);
});

test("an angle whose look could not begin is on the record as one nobody came back from, and where nobody came to argue the record says so", LIMIT, async t => {
  const answers = fromAngles({ "whether it works": [finding({ problem: "Two at once break it." })] }, () => []), argue = (sent: Sent): Next => text(sent).includes("Argue against each of these findings.") ? { broken: true } : answers(sent);
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done.")], looks: [handIn([]), say("."), ...Array.from({ length: 8 }, () => argue as never)] });
  const ref = await talk.ask("Say two."), create = (await talk.ended(ref), talk.adapter.createSession.bind(talk.adapter));
  let opened = 0;
  t.mock.method(talk.adapter, "createSession", async (...given: Parameters<typeof create>) => { if (++opened === 1) throw new Error("No room"); return create(...given); });
  await talk.lookOver(ref, { angles: ["safe", "logic"] });
  const look = await talk.until(async () => { const now = await talk.look(ref); return now?.deeper?.state === "looking" ? null : now; }, "the deeper look's end");
  const safe = look.deeper!.looks.find(one => one.part === "safe")!;
  assert.deepEqual([safe.run_id, safe.found, Boolean(safe.ended_at)], [undefined, undefined, true]);
  assert.deepEqual([look.deeper?.state, look.deeper?.unargued, look.findings.map(one => one.problem)], ["done", true, ["Two at once break it."]]);
});

test("a deeper look that is ended while the same work goes on reads as ended, and leaves what an earlier one had set apart", LIMIT, async t => {
  const answers = fromAngles({ "security": [finding({ problem: "It is slow." })] }, told => told.map(({ number }) => ({ finding: number, holds: false, why: "It is not." })));
  let hold = false, begun = () => {};
  const looking = new Promise<void>(resolve => { begun = resolve; }), held = (sent: Sent) => { if (!hold) return answers(sent); begun(); return new Promise<never>(() => {}); };
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done.")], looks: [handIn([]), say("."), ...Array.from({ length: 8 }, () => held)] });
  const ref = await talk.ask("Say two."), over = () => talk.until(async () => { const now = await talk.look(ref); return now?.deeper?.state === "looking" ? null : now; }, "the deeper look's end");
  await talk.ended(ref);
  await talk.lookOver(ref, { angles: ["safe"] });
  const before = await over();
  assert.equal(before.deeper?.refuted.length, 1);
  hold = true;
  await talk.lookOver(ref, { angles: ["logic"] });
  await looking;
  assert.equal((await talk.look(ref))?.deeper?.state, "looking");
  await talk.adapter.stopLook(ref);
  assert.deepEqual(await talk.look(ref), before);
});

test("what the one that looks at packages found stands beside what the first found at the same line, and also where the first came to nothing", LIMIT, async t => {
  const added = { files: { "package.json": '{ "name": "x", "dependencies": {} }\n' }, does: [read("package.json"), write("package.json", '{ "name": "x", "dependencies": { "left-pad": "1.0.0" } }\n'), run("true"), say("Done."), say("Left.")] }, both = finding({ file: "package.json", line: 1, problem: "There is one already." });
  for (const first of ["found", "failed"] as const) await t.test(first, LIMIT, async t => {
    const answers = (sent: Sent): Next => text(sent).includes("tool_result") ? say(".") : text(sent).includes("Your angle: what was added") ? handIn([both]) : first === "found" ? handIn([{ ...both, problem: "It is not pinned." }]) : { broken: true };
    const talk = await lookedOver(t, { ...added, looks: Array.from({ length: 6 }, () => answers as never) });
    const ref = await talk.ask("Pad it."), look = (await talk.ended(ref), await talk.look(ref))!;
    assert.deepEqual([look.state, look.findings.map(one => [one.problem, one.angle, one.stands]).sort()], first === "found" ? ["done", [["It is not pinned.", undefined, "left"], ["There is one already.", "structure", "left"]]] : ["not-done", [["There is one already.", "structure", "left"]]]);
  });
});

test("where a package or a dependency was added, one more looks at that alone beside the first", LIMIT, async t => {
  const answers = (sent: Sent) => text(sent)!.includes("tool_result") ? say(".") : handIn(text(sent)!.includes("Your angle: what was added") ? [finding({ file: "package.json", line: 1, problem: "There is one already." })] : []);
  const talk = await lookedOver(t, { files: { "package.json": '{ "name": "x", "dependencies": {} }\n' }, does: [read("package.json"), write("package.json", '{ "name": "x", "dependencies": { "left-pad": "1.0.0" } }\n'), run("true"), say("Done."), say("Left.")], looks: Array.from({ length: 6 }, () => answers) });
  const ref = await talk.ask("Pad it."), look = (await talk.ended(ref), await talk.look(ref))!;
  assert.deepEqual([look.looks.map(one => one.part).sort(), look.findings.map(one => [one.problem, one.angle])], [["structure", undefined], [["There is one already.", "structure"]]]);
});

test("what was added to the project after that was looked at is looked at as well, by itself, and what was only taken out is not", LIMIT, async t => {
  const pack = (...names: string[]) => `${JSON.stringify({ name: "x", dependencies: Object.fromEntries(names.map(name => [name, "1.0.0"])) })}\n`, told: string[] = [], adds: { send?: () => Promise<unknown> } = {};
  const answers = async (sent: Sent): Promise<Turn> => {
    if (JSON.stringify(sent.messages.at(-1)).includes("tool_result")) return say(".");
    if (text(sent).includes("Your angle: what was added")) { told.push(text(sent)); await adds.send?.(); delete adds.send; }
    return handIn([]);
  };
  const talk = await lookedOver(t, { files: { "package.json": pack("old") }, looks: Array.from({ length: 20 }, () => answers),
    does: [read("package.json"), write("package.json", pack("old", "one")), run("true"), say("One."), read("package.json"), write("package.json", pack("old", "one", "two")), run("true"), say("Two as well."), read("package.json"), write("package.json", pack("one", "two")), run("true"), say("Gone.")] });
  const ref = await talk.ask("Add one.");
  // Asked for in the same piece of work, as that was being looked at.
  adds.send = () => talk.adapter.inputs!.send(ref, { text: "And two.", key: `send.${randomUUID()}`, source: "person" });
  await talk.ended(ref);
  const added = told.map(one => [...one.replaceAll("\\", "").matchAll(/"added":\["(\w+)"\]/g)].map(([, name]) => name));
  assert.deepEqual(added, [["one"], ["two"]], "the second time it is given only what came since");
  // Looked at again with nothing new of that kind: it is not asked about once more.
  await talk.lookOver(ref);
  await talk.until(async () => { const now = await talk.look(ref); return now?.state === "done" && now.by_person; }, "the look's end");
  await talk.ended(await talk.ask("Take the old one out."));
  assert.equal(told.length, 2);
});

test("every finding gets one verdict, and is the same as one that holds by itself", () => {
  const verdict = (finding: number, more: object = {}) => ({ finding, holds: true, why: "So.", ...more });
  assert.equal(refuteProblem({ verdicts: [verdict(1), verdict(2, { same_as: 1 })] }, 2), undefined);
  for (const verdicts of [[verdict(1)], [verdict(1), verdict(2), verdict(2)], [verdict(1, { holds: false }), verdict(2, { same_as: 1 })], [verdict(1, { same_as: 2 }), verdict(2, { same_as: 1 })], [verdict(1), verdict(2), verdict(3)]]) assert.ok(refuteProblem({ verdicts }, 2));
});

test("another conversation's record that cannot be read keeps none from being erased", LIMIT, async t => {
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done.")], looks: [handIn([]), say(".")] });
  const ref = await talk.ask("Say one."), look = (await talk.ended(ref), await talk.look(ref))!;
  await talk.adapter.close();
  const host = createNodeHost({ storageRoot: join(dirname(talk.project), "sdk") });
  await createSessionIndexStore(host, "molis.second-look.test").save({ schema: 1, ref: { kind: "session", id: "broken" }, title: 5, attempts: [], owner: talk.owner } as never);
  await host.close?.();
  const { sessionLifecycle } = await talk.again();
  await sessionLifecycle!.erase(talk.session);
  assert.equal(await sessionLifecycle!.readOwner!(talk.session), undefined);
  assert.equal(await sessionLifecycle!.readOwner!({ runtime_id: "prologue", session_id: look.session_id! }), undefined);
});

test("a command the record has only the end mark of is not taken for the one the look names", () => {
  const named = (target: string) => lookProblem({ findings: [{ ...finding(), command: "npm test" } as never], covered: "", unverified: [] }, [], [{ call_id: "c", name: "run-command", activity_kind: "command", target, state: "completed", command_end: 1 }]);
  assert.equal(named("npm …"), named("npm test"));
  assert.notEqual(named("…"), named("npm test"));
});

test("a finding may point at a changed line or one beside it, as the file is now", () => {
  const lines = Array.from({ length: 20 }, (_, at) => `line ${at + 1}`), after = [...lines.slice(0, 9), "new", ...lines.slice(10)];
  const change = fileChange("a.ts", lines.join("\n"), after.join("\n")), at = (line: number) => lookProblem({ findings: [{ ...finding(), file: "a.ts", line } as never], covered: "", unverified: [] }, [change], []);
  assert.deepEqual([6, 7, 10, 13, 14].map(line => at(line) === undefined), [false, true, true, true, false]);
  assert.match(change.text, /-line 10\n\+new/);
  assert.deepEqual([...fileChange("new.ts", null, "a\nb\n").lines!], [1, 2]);
  assert.deepEqual([...fileChange("cut.ts", "a\nb\nc\n", "a\n").lines!], [1], "where only lines went, the one beside them");
  assert.equal(fileChange("gone.ts", undefined, "x").lines, undefined, "with no text from before, any line is taken");
});

// A round that is itself asked to review (`AgentRoleDeclaration.reviews`): what it hands in is the same, held to the files it names.
const REVIEWER = { role_id: "reviewer", name: "Reviewer", execution: "operate" as const, prompts: [], host_tools: ["read-file", "run-command"], reviews: true as const };
const BUILDER = { role_id: "builder", name: "Builder", execution: "operate" as const, prompts: [], host_tools: ["read-file", "write", "run-command"] };
const reviewed = (files: readonly string[], findings: readonly object[] = [], more: object = {}) => handIn(findings, { files, ...more });

test("a round that was asked to review hands in what it found in the one form, and the record says which version that was", LIMIT, async t => {
  const talk = await lookedOver(t, { declares: null, roles: [BUILDER, REVIEWER], files: { "src/a.txt": "one\ntwo\nthree\n", "b.txt": "b\n" }, does: [],
    looks: [read("src/a.txt"), reviewed(["src/a.txt", "gone.txt"], [finding({ file: "src/a.txt", line: 9 }), finding({ file: "b.txt" }), finding({ file: "src/a.txt", line: 2, command: "pnpm test" })], { committed: false }),
      run("echo 1"), reviewed(["src/a.txt"], [finding({ file: "src/a.txt", line: 2, command: "echo 1" }), finding({ file: "./src/a.txt", line: 3 })]), say("Two things to put right first.")] });
  const ref = await talk.ask("Is this ready?", "reviewer"), view = await talk.ended(ref), look = await talk.look(ref);
  assert.equal(view.phase, "completed", view.stop_reason);
  const told = text(talk.looking[2]);
  for (const why of [/`files`: nothing to read at gone\.txt/, /`committed`: no git command of yours that shows it is on record/]) assert.match(told, why);
  assert.deepEqual([look?.state, look?.review, stands(look), look?.looks, look?.files.map(one => one.path), look?.changed_since], ["done", {}, ["left", "left"], [], ["src/a.txt"], undefined]);
  assert.deepEqual([look!.findings[0]!.output?.split("\n").at(-1), look!.findings[1]!.file, look!.findings[1]!.lines?.map(one => one.text)], ["1", "src/a.txt", ["one", "two", "three", ""]]);
  assert.equal(talk.looking[0]!.tools!.some(tool => tool.name === "write"), false);
  assert.match(text(talk.looking[0]), /You review\./);
  // Changed by hand since, the record says so; the person leaves one of the two as it is.
  await writeFile(join(talk.project, "src/a.txt"), "one\n");
  assert.deepEqual((await talk.look(ref))?.changed_since, ["src/a.txt"]);
  await talk.adapter.settleFinding(ref, look!.findings[0]!.id, true);
  assert.deepEqual(stands(await talk.look(ref)), ["waived", "left"]);
});

test("whether it is committed is said only where git showed it, and a file the changes took away counts where git names it", LIMIT, async t => {
  const talk = await lookedOver(t, { declares: null, roles: [BUILDER, REVIEWER], files: { "a.txt": "one\n", ".env": "KEY=1\n" }, does: [],
    looks: [run("git status --nonsense"), reviewed(["a.txt", "gone.txt"], [], { committed: false }), run("echo ' D gone.txt M .env D ../away.txt' > s; git() { cat s; }; git status --short"), reviewed(["a.txt", "gone.txt"], [finding({ file: "gone.txt" })], { committed: false }), reviewed(["a.txt", ".env", "../away.txt"]), reviewed(["a.txt", "gone.txt"], [], { committed: false }), say("One file goes.")] });
  const ref = await talk.ask("Is this ready?", "reviewer"), look = (await talk.ended(ref), await talk.look(ref));
  assert.match(text(talk.looking[2]), /`files`: nothing to read at gone\.txt[^]*`committed`: no git command of yours that shows it is on record/);
  assert.match(JSON.stringify(talk.looking[4]!.messages.at(-1)), /gone\.txt is not there any more/);
  assert.match(JSON.stringify(talk.looking[5]!.messages.at(-1)), /`files`: nothing to read at \.env[^]*`files`: nothing to read at \.\.\/away\.txt/, "git naming it makes neither a file that may not be read, nor one outside this folder, one that was taken away");
  assert.deepEqual([look?.review, look?.files.map(one => one.path), look?.changed_since], [{ committed: false }, ["a.txt", "gone.txt"], undefined]);
});

test("what changed after a review is still said once something more was asked in that conversation", LIMIT, async t => {
  const talk = await lookedOver(t, { declares: null, roles: [BUILDER, REVIEWER], files: { "a.txt": "one\n" }, does: [], looks: [reviewed(["a.txt"]), say("Nothing to put right."), say("You are welcome.")] });
  const ref = await talk.ask("Is this ready?", "reviewer");
  await talk.ended(ref);
  await writeFile(join(talk.project, "a.txt"), "two\n");
  await talk.ended(await talk.ask("Thank you.", "reviewer"));
  assert.deepEqual((await talk.look(ref))?.changed_since, ["a.txt"]);
});

test("a review says what it did not see: a file somebody changed while it read", LIMIT, async t => {
  const talk = await lookedOver(t, { declares: null, roles: [BUILDER, REVIEWER], files: { "a.txt": "one\n" }, does: [],
    looks: [async () => { await writeFile(join(talk.project, "a.txt"), "two\n"); return reviewed(["a.txt"]); }, say("Nothing to put right.")] });
  const ref = await talk.ask("Review a.txt.", "reviewer"), look = (await talk.ended(ref), await talk.look(ref));
  assert.deepEqual([look?.findings, look?.changed_since], [[], ["a.txt"]]);
});

test("a question to the reviewer is answered without a review", LIMIT, async t => {
  const talk = await lookedOver(t, { declares: null, roles: [BUILDER, REVIEWER], files: { "a.txt": "one\n" }, does: [], looks: [say("Line 1 is the count.")] });
  const ref = await talk.ask("What did you mean by the first one?", "reviewer"), view = await talk.ended(ref);
  assert.deepEqual([view.phase, await talk.look(ref)], ["completed", undefined]);
});
