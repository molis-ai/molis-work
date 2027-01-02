import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { agentHostNoticeText } from "@molis-ai/molis-work-contracts/services/agent-host";
import { fileChange, lookProblem } from "@molis-ai/molis-work-service-agent-host/testing";
import { LIMIT, run, say, write } from "./fixtures/after-write-round.ts";
import { handOut, step, world } from "./fixtures/dispatch-world.ts";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import { finding, handIn, lookedOver, type Sent } from "./fixtures/second-look-round.ts";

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
  assert.deepEqual([look?.state, stands(look), look?.run_ids.length, look?.missing], ["done", ["fixed"], 2, undefined]);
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

test("a look that finds nothing lets the round end as it was", LIMIT, async t => {
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done.")], looks: [handIn([], { unverified: ["Whether the reader opens it."] }), say("Nothing.")] });
  const ref = await talk.ask("Say one."), view = await talk.ended(ref), look = await talk.look(ref);
  assert.deepEqual([view.phase, talk.doing.length, look?.state, look?.findings, look?.unverified], ["completed", 3, "done", [], ["Whether the reader opens it."]]);
  assert.ok(look!.files[0]!.digest, "it says which version it is about");
});

test("a finding the AI leaves alone stays, and is not looked at again", LIMIT, async t => {
  const talk = await lookedOver(t, { does: [write("a.txt", "one\n"), run("true"), say("Done."), say("You asked for one, so I left it.")], looks: [handIn([finding()]), say("Handed in.")] });
  const ref = await talk.ask("Say one."), view = await talk.ended(ref), look = await talk.look(ref);
  assert.deepEqual([view.phase, stands(look), look?.run_ids.length], ["completed", ["left"], 1]);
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
  const there = await talk.ended({ session_id: look.session_id!, run_id: look.run_ids[0]! });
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
  const there = await talk.adapter.read({ session_id: look!.session_id!, run_id: look!.run_ids[0]! });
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
  assert.deepEqual([view.phase, look?.files.map(file => file.path), stands(look), look?.run_ids.length, look?.again], ["completed", ["a.txt", "b.txt"], ["left"], 2, undefined]);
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
  assert.deepEqual([view.phase, stands(look), look?.run_ids.length], ["completed", ["fixed"], 2]);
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
  const there = await talk.ended({ session_id: look.session_id!, run_id: look.run_ids[0]! });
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

test("what a role was handed is looked over where it was done, against the task it was given", LIMIT, async t => {
  const space = await world(t, { parent: [() => step, () => handOut(), () => "Handed out."],
    part: [() => ({ name: "write", input: { path: "figures.txt", text: "1\n" } }), () => "Checked.", () => ({ name: "submit-result", input: { findings: [], covered: "The figures.", unverified: [] } }), () => "."] });
  space.holds({ manifest: { roles: [{ role_id: "editor", name: "Editor", execution: "operate", prompts: ["editor"], host_tools: ["ask-user", "board-read", "board-open", "board-plan", "board-revise", "board-report", "board-wait", "read-file", "write", "dispatch-subagent", "await-subagents", "steer-subagent"] }], conversation: { second_look: {} } } });
  const { ref } = await space.start("WRITE_THE_REPORT"), { reviews } = space.host;
  await space.ended(ref);
  const looked = async () => {
    for (const review of reviews!.list("space", "pending")) await reviews!.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "person" }).catch(() => undefined);
    for (const part of await space.parts()) for (const round of await space.rounds(part.part_id)) { const look = await space.adapter.secondLook(round.ref); if (look && look.state !== "looking") return look; }
    return undefined;
  };
  const look = await until(looked, "the part's look");
  assert.deepEqual([look.state, look.covered, look.files.map(file => file.path)], ["done", "The figures.", ["figures.txt"]]);
  assert.match(JSON.stringify(space.seen.part[2]), /\\+"from\\+":\\+"handed-over\\+"[^}]*CHECK_THE_FIGURES/);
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
