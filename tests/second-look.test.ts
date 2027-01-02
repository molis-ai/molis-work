import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { agentHostNoticeText, type AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createSessionIndexStore, fileChange, lookProblem } from "@molis-ai/molis-work-service-agent-host/testing";
import { LIMIT, run, say, write } from "./fixtures/after-write-round.ts";
import { handOut, step, world } from "./fixtures/dispatch-world.ts";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import { finding, handIn, lookedOver, type Sent } from "./fixtures/second-look-round.ts";

const { createNodeHost } = await import(createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url)).resolve("@prologue/sdk/node"));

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
  assert.match(refused, /no command of yours in this look is on record/);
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
  const there = await talk.ended({ session_id: look.session_id!, run_id: look.looks[0]!.run_id });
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
  const there = await talk.adapter.read({ session_id: look!.session_id!, run_id: look!.looks[0]!.run_id });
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
  const there = await talk.ended({ session_id: look.session_id!, run_id: look.looks[0]!.run_id });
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

test("a finding may point at a changed line or one beside it, as the file is now", () => {
  const lines = Array.from({ length: 20 }, (_, at) => `line ${at + 1}`), after = [...lines.slice(0, 9), "new", ...lines.slice(10)];
  const change = fileChange("a.ts", lines.join("\n"), after.join("\n")), at = (line: number) => lookProblem({ findings: [{ ...finding(), file: "a.ts", line } as never], covered: "", unverified: [] }, [change], []);
  assert.deepEqual([6, 7, 10, 13, 14].map(line => at(line) === undefined), [false, true, true, true, false]);
  assert.match(change.text, /-line 10\n\+new/);
  assert.deepEqual([...fileChange("new.ts", null, "a\nb\n").lines!], [1, 2]);
  assert.deepEqual([...fileChange("cut.ts", "a\nb\nc\n", "a\n").lines!], [1], "where only lines went, the one beside them");
  assert.equal(fileChange("gone.ts", undefined, "x").lines, undefined, "with no text from before, any line is taken");
});
