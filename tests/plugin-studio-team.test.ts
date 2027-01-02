import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { StudioQa } from "@molis-ai/molis-work-plugin-studio";
import { studioHandbookChapters } from "@molis-ai/molis-work-app-local-host/testing";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { boardReport, finishSteps } from "./fixtures/board-report.js";
import { act, file, finish, handTo, look, openStep, saidIn, STUDIO_SERVER, studioWorld, type StudioBody, type StudioTurn } from "./fixtures/studio-world.js";

// Batch 114-1: the creation assistant hands parts to the members a task needs, QA's records decide when the team may stop, and a draft
// runs nothing until the person comes back to it. What is refused is in tests/security-invariants-plugin-studio-team.test.ts.

const add = [{ kind: "invoke", capability_id: "book.add", checks: [{ path: ["added"], equals: true }] }];
const read = [{ kind: "invoke", capability_id: "book.read", checks: [{ path: ["read"], equals: true }] }];

/** The version the last build answered with, as this round was told it. */
const versionIn = (body: StudioBody): string => [...saidIn(body).matchAll(/latest working build: ([0-9a-f]{16})|version\\*":\s*\\*"([0-9a-f]{16})/gu)].map(([, told, built]) => told ?? built!).at(-1)!;

test("114-1 B1 from one message to verified with the one model there is: nobody chooses it, only the members the task needs are at work, what fails goes back and is checked again, and nobody is asked to approve", { timeout: 120_000 }, async t => {
  let draft = "";
  const requirements = [{ via: "action", statement: "Books can be added", expected: "A new book is in the list" }, { via: "action", statement: "Books can be marked read", expected: "The book shows as read" }];
  const record = (second: "passed" | "failed"): StudioTurn => body => act("plugin_builder.qa.record", { build_uuid: draft, version: versionIn(body), findings: [
    { requirement_id: "r1", result: "passed", run: add, evidence: "Added a book and listed it." }, { requirement_id: "r2", result: second, ...(second === "passed" ? { run: read } : {}), evidence: "Marked one read and listed it." }] });
  const world = await studioWorld(t, {
    lead: [() => act("plugin_builder.requirements.save", { build_uuid: draft, requirements }), () => openStep("server"), () => handTo("backend", "Write the actions"), () => "Handed out.",
      finish, finish, () => openStep("check"), () => handTo("qa", "Verify r1 and r2"), () => "QA is on it.",
      look, () => file("src/index.ts", STUDIO_SERVER + "// marks read\n"), () => act("plugin_builder.build", { build_uuid: draft }), finish, finish, () => openStep("again"), () => handTo("qa", "Verify r2 again"), () => "QA checks again.", finish, finish, finish],
    backend: [look, () => file("src/index.ts", STUDIO_SERVER), () => act("plugin_builder.build", { build_uuid: draft }), () => "The actions are written."],
    qa: [() => act("plugin_builder.sandbox.test", { build_uuid: draft }), record("failed"), () => "r2 failed.", () => act("plugin_builder.sandbox.test", { build_uuid: draft }), record("passed"), () => "Both pass."],
  });
  draft = (await world.draft("Reading list")).build_uuid;
  await world.send(draft, "Make me a reading list I can tick off");
  await world.until(async () => (await world.goal(draft))?.state === "met", 60_000);
  assert.deepEqual([...new Set(world.calls.map(call => call.who))].sort(), ["backend", "lead", "qa"], "a plugin with actions alone needs no design and no front end");
  assert.deepEqual([...new Set(world.calls.map(({ body }) => body.model))], ["default-model"]);
  assert.deepEqual(world.asked, [], "writing in the draft, building and testing it are never asked about");
  assert.deepEqual((await world.qa(draft)).requirements.map(({ requirement_id, result }) => [requirement_id, result]), [["r1", "passed"], ["r2", "passed"]]);
  assert.equal((await world.goal(draft))?.description, "Make me a reading list I can tick off");
  assert.equal((await world.call<{ qa: { requirements: Array<{ result: string }> } }>("package", { build_uuid: draft })).qa.requirements.every(item => item.result === "passed"), true);
  assert.deepEqual(world.failures, []);
  const parts = await world.parts(draft);
  assert.equal(parts.length, 3);
  await world.until(() => parts.every(({ part_id }) => world.cleared.includes(`${draft}/${part_id}`)));
  assert.deepEqual([...world.sandboxes.keys()], [], "a member's sandbox goes when its part is over");
  // A member is told what the team shares and what it is, never how the creation assistant leads (the fixture refuses a round given two roles).
  const backend = JSON.stringify(world.calls.find(call => call.who === "backend")!.body);
  assert.match(backend, /You work in the Plugin Studio/u);
  assert.match(backend, /## Development standards/u);
});

test("114-1 what QA did not record is not done, and a new build requires a fresh check even after a page-only edit", { timeout: 90_000 }, async t => {
  let draft = "", first = "";
  const world = await studioWorld(t, {
    lead: [() => act("plugin_builder.requirements.save", { build_uuid: draft, requirements: [{ via: "action", statement: "A", expected: "a" }, { via: "action", statement: "B", expected: "b" }] }), () => act("plugin_builder.build", { build_uuid: draft }),
      () => openStep("check"), () => handTo("qa", "Verify"), () => "Handed out.", () => ({ name: "read", input: { path: "src/client.ts" } }), () => file("src/client.ts", "export default function mount() {}"), () => act("plugin_builder.build", { build_uuid: draft }), () => openStep("again"), () => handTo("qa", "Verify what changed"), () => "Handed out."],
    qa: [() => act("plugin_builder.sandbox.test", { build_uuid: draft }), body => act("plugin_builder.qa.record", { build_uuid: draft, version: first = versionIn(body), findings: [{ requirement_id: "r1", result: "passed", run: add, evidence: "Saw a." }] }), () => "r1 passes.",
      () => act("plugin_builder.sandbox.test", { build_uuid: draft }),
      body => act("plugin_builder.qa.record", { build_uuid: draft, version: versionIn(body), findings: [{ requirement_id: "r1", result: "passed", evidence: "Unchanged since." }, { requirement_id: "r2", result: "unverifiable", evidence: "Needs a real account." }] }),
      body => act("plugin_builder.qa.record", { build_uuid: draft, version: versionIn(body), findings: [{ requirement_id: "r1", result: "passed", run: add, evidence: "Re-verified on new build." }] }),
      () => "r2 cannot be checked here."],
  });
  draft = (await world.draft("Two things")).build_uuid;
  await world.send(draft, "Do A and B");
  await world.until(async () => (await world.qa(draft)).requirements[0]?.result === "passed", 30_000);
  assert.equal((await world.qa(draft)).requirements[1]!.result, null, "nobody checked B");
  await world.until(async () => { const { version } = await world.qa(draft); return version !== null && first !== "" && version !== first; }, 30_000);
  const state = await world.until(async () => { const now = await world.qa(draft); return now.requirements[0]?.result === "passed" && now.requirements[1]?.result === "unverifiable" ? now : undefined; }, 30_000);
  assert.deepEqual(state.requirements.map(({ result }) => result), ["passed", "unverifiable"]);
  assert.ok(state.requirements[0]!.verification, "new build pass must come from a fresh run");
  await world.until(async () => { const { latest_run } = await world.session(draft); return latest_run?.ended_at && !world.slots.reserved((await world.parts(draft)).at(-1)!.part_id); }, 30_000);
  assert.notEqual((await world.goal(draft))?.state, "met", "what cannot be verified is never called done");
});

test("114-3 a lead that would stop before QA looked is told what is still wanted: in its own words, and once when it reports the step blocked, which stands when it says so again", { timeout: 90_000 }, async t => {
  const save = (draft: () => string) => () => act("plugin_builder.requirements.save", { build_uuid: draft(), requirements: [{ via: "action", statement: "Books can be added", expected: "A new book is in the list" }] });
  const blocked: StudioTurn = body => finishSteps(body.messages as never, "blocked", "Waiting for QA") ?? "Waiting for QA.";
  const wants = /QA itself recorded on the latest build[^]*delegate-work/u;
  // Told, it hands the check over, and QA's word ends the work.
  let draft = "";
  const world = await studioWorld(t, {
    lead: [save(() => draft), () => act("plugin_builder.build", { build_uuid: draft }), () => openStep("qa", "QA checks"), blocked, blocked, () => handTo("qa", "Verify r1"), () => "QA is on it.", finish, finish, finish],
    qa: [() => act("plugin_builder.sandbox.test", { build_uuid: draft }), body => act("plugin_builder.qa.record", { build_uuid: draft, version: versionIn(body), findings: [{ requirement_id: "r1", result: "passed", run: add, evidence: "Added a book and listed it." }] }), () => "It passes."],
  });
  draft = (await world.draft("Reading list")).build_uuid;
  await world.send(draft, "Make me a reading list");
  await world.until(async () => (await world.goal(draft))?.state === "met", 60_000);
  assert.match(saidIn(world.calls.filter(({ who }) => who === "lead").at(-1)!.body), wants);
  // It may be the person who has to go on: said a second time, the step is blocked and the turn ends with the goal open.
  let second = "";
  const other = await studioWorld(t, { lead: [save(() => second), () => act("plugin_builder.build", { build_uuid: second }), () => openStep("wait", "Wait for them"), ...Array.from({ length: 8 }, () => blocked)] });
  second = (await other.draft("Another")).build_uuid;
  await other.send(second, "Make one and wait for me");
  const ended = await other.until(async () => { const { latest_run } = await other.session(second); return latest_run?.ended_at ? latest_run : undefined; }, 30_000);
  assert.deepEqual([ended.phase, (await other.goal(second))?.state], ["completed", "open"]);
  const said = saidIn(other.calls.at(-1)!.body);
  assert.match(said, wants);
  assert.match(said, /wait is blocked/u);
});

test("114-3 a part of the lead's goes to a member by its id or to nobody, and the lead is told so beside how a helper is sent", { timeout: 60_000 }, async t => {
  const told: string[] = [], { name, input } = handTo("qa", "Verify");
  const keep = (next: StudioTurn): StudioTurn => body => { told.push(JSON.stringify(body.messages.at(-1)!.content)); return next(body); };
  const world = await studioWorld(t, {
    lead: [() => openStep("check"), () => ({ name, input: { ...input, role: undefined } }), keep(() => ({ name, input: { ...input, role: "qa" } })), keep(() => ({ name, input })), () => "Handed out.", finish, finish],
    qa: [() => "Not verified."],
  });
  const { build_uuid } = await world.draft("Counter");
  await world.send(build_uuid, "Make a counter");
  await world.until(() => world.calls.some(({ who }) => who === "qa"), 30_000);
  assert.match(told[0]!, /role/u); assert.match(told[1]!, /exact ID from Available delegates/u);
  assert.deepEqual((await world.parts(build_uuid)).length, 1, "only the one that named a member went out");
  assert.deepEqual(world.others, [], "nobody else was sent");
  const tool = world.calls[0]!.body.tools!.find(one => one.name === name)! as unknown as { description: string; input_schema: { required?: string[] } };
  assert.match(tool.description, /To a member of your team[^]*To a helper/u);
});

test("114-3 a call that does not fit is told where and by which rule, before all that the action takes", { timeout: 60_000 }, async t => {
  let draft = "", told = "";
  const world = await studioWorld(t, {
    lead: [() => act("plugin_builder.requirements.save", { build_uuid: draft, requirements: [{ via: "page", statement: "It counts" }] }), body => { told = JSON.stringify(body.messages.at(-1)!.content); return "Later."; }, finish],
  });
  draft = (await world.draft("Counter")).build_uuid;
  await world.send(draft, "Make a counter");
  await world.until(() => told, 30_000);
  assert.match(told, /do not fit, each with the rule it breaks: \/requirements\/0\/expected \(required\)[^]*must be a JSON value matching this schema/u);
});

test("114-3 what a member asks the lead is settled by the lead in its own words, also after it reported its step blocked; the person is not asked, and no answer passes for theirs", { timeout: 90_000 }, async t => {
  const asked = Promise.withResolvers<void>();
  t.after(() => asked.resolve());
  /** Answers what the turn was told of, by the ids it was given. */
  const answers = (...facts: string[]): StudioTurn => body => {
    const [, work_id] = /work_id\\*":\s*\\*"([^"\\]+)/u.exec(saidIn(body))!, [, pending_id] = /pending_id\\*":\s*\\*"([^"\\]+)/u.exec(saidIn(body))!;
    return { name: "follow-up-delegated-work", input: { work_id, pending_id, facts } };
  };
  const world = await studioWorld(t, {
    lead: [() => openStep("server"), () => handTo("backend", "Write it"), body => ({ name: "board-read", input: { board: boardReport(saidIn(body), "", "", "").input.board } }),
      body => boardReport(saidIn(body), "server", "blocked", "The person has to choose a rule"), () => "Which rule?",
      answers("Round to the cent", "and one too many"), answers("Round to the cent"), finish, finish, finish],
    backend: [async () => { await asked.promise; return { name: "ask-user", input: { purpose: "information", why: "How are the shares rounded?" } }; }, () => "Written."],
  });
  const { build_uuid } = await world.draft("Shares");
  await world.send(build_uuid, "Make it");
  const first = await world.until(async () => { const { latest_run } = await world.session(build_uuid); return latest_run?.ended_at ? latest_run.ref.run_id : undefined; }, 30_000);
  assert.match(saidIn(world.calls.filter(({ who }) => who === "lead").at(-1)!.body), /server is blocked/u);
  asked.resolve();
  const backend = () => world.calls.filter(({ who }) => who === "backend");
  await world.until(() => backend().length === 2, 30_000);
  assert.match(saidIn(backend()[1]!.body), /Round to the cent/u);
  assert.match(world.calls.filter(({ who }) => who === "lead").map(({ body }) => saidIn(body)).join("\n"), /No answer accepted: it does not fit what was asked/u, "one entry for each thing asked");
  const { runs } = await world.session(build_uuid), [part] = await world.parts(build_uuid), { latest_run } = await world.adapter.readSession({ runtime_id: "prologue", session_id: part!.part_id });
  assert.notEqual(runs.at(-1)!.run_id, first, "the blocked step did not keep it from going on");
  const { activity } = await world.adapter.read(latest_run!.ref);
  assert.deepEqual(activity.flatMap(({ answers: given, answered_by_parent }) => given ? [[given.flatMap(({ values }) => values), answered_by_parent]] : []), [[["Round to the cent"], true]]);
  assert.deepEqual(world.failures, []);
});

test("114-3 a turn that ended because a file was too long for one call: the next is told that nothing of it was written, and only that one", { timeout: 60_000 }, async t => {
  const heard: string[] = [], hear = (next: StudioTurn): StudioTurn => body => { heard.push(saidIn(body)); return next(body); };
  const world = await studioWorld(t, { lead: [() => ({ ...file("src/long.ts", "export const rows = 1;\n".repeat(50)), cut: true }), hear(() => file("src/short.ts", "export const rows = 1;\n")), () => "In parts now.", hear(() => "Still there.")] });
  const { build_uuid } = await world.draft("Long page");
  const ended = (phase: string) => world.until(async () => { const { latest_run } = await world.session(build_uuid); return latest_run?.ended_at && latest_run.phase === phase ? latest_run : undefined; }, 30_000);
  await world.send(build_uuid, "Make it");
  assert.equal((await ended("failed")).model_failure, "output_truncated");
  await world.send(build_uuid, "Go on");
  await ended("completed");
  await world.send(build_uuid, "Is it there?");
  await world.until(() => heard.length === 2, 30_000);
  const note = "nothing of it was written or sent";
  assert.ok(heard[0]!.includes(note));
  assert.equal(heard[1]!.split(note).length, heard[0]!.split(note).length, "it is not said anew");
});

test("114-3 a draft that was built without a requirement list is not done either", { timeout: 60_000 }, async t => {
  let draft = "";
  const world = await studioWorld(t, { lead: [() => act("plugin_builder.build", { build_uuid: draft }), () => "It is ready.", body => saidIn(body).includes("the requirement list saved with")
    ? act("plugin_builder.requirements.save", { build_uuid: draft, requirements: [{ via: "action", statement: "It counts", expected: "One more" }] }) : "It is ready."] });
  draft = (await world.draft("Counter")).build_uuid;
  await world.send(draft, "Make a counter");
  await world.until(async () => (await world.qa(draft)).requirements.length === 1, 30_000);
  assert.equal((await world.goal(draft))?.description, "Make a counter");
});

test("114-1 a turn the restart cut off goes on from where it stopped, on the person's own message", { timeout: 90_000 }, async t => {
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const world = await studioWorld(t, { lead: [() => file("notes.txt", "started"), async () => { await held; return "too late"; }, () => "Went on."] });
  t.after(() => release());
  const { build_uuid } = await world.draft("Cut off");
  await world.send(build_uuid, "Make it please");
  await world.until(() => world.calls.length === 2);
  await world.restart();
  const { run_id } = await world.call<{ run_id: string | null }>("session.continue", { build_uuid });
  assert.ok(run_id, "a round was started");
  await world.until(async () => (await world.session(build_uuid)).latest_run?.ended_at);
  const last = world.calls.at(-1)!;
  assert.match(saidIn(last.body), /Make it please/u);
  assert.equal(world.calls.length, 3);
});

test("114-1 B12 what the person says after the work was cut off, failed or was stopped begins the next turn at the first try", { timeout: 90_000 }, async t => {
  const never = Promise.withResolvers<string>(), hangs: StudioTurn = () => never.promise;
  const world = await studioWorld(t, { "Cut/lead": [hangs, () => "Blue."], "Failed/lead": [() => { throw new Error("no answer"); }, () => "Blue."], "Stopped/lead": [hangs, () => "Blue."] });
  t.after(() => never.resolve("too late"));
  const over = (build_uuid: string) => world.until(async () => (await world.session(build_uuid)).latest_run?.ended_at, 60_000);
  const ends: Record<string, (build_uuid: string, run_id: string) => Promise<unknown>> = {
    Failed: over, Stopped: async (build_uuid, run_id) => { await world.call("session.control", { build_uuid, run_id, control: { kind: "stop" } }); await over(build_uuid); }, Cut: () => world.restart(),
  };
  for (const [title, end] of Object.entries(ends)) {
    const { build_uuid } = await world.draft(title), { run_id } = await world.send(build_uuid, "Make it please"), mine = () => world.calls.filter(({ draft }) => draft === title);
    await world.until(() => mine().length);
    await end(build_uuid, run_id);
    const next = await world.send(build_uuid, "Make it blue");
    assert.notEqual(next.run_id, run_id, title);
    await world.until(async () => (await world.session(build_uuid)).latest_run?.phase === "completed", 30_000);
    assert.match(saidIn(mine().at(-1)!.body), /Make it blue/u, title);
  }
});

test("114-1 a helper that waited for its turn when the Home closed starts once the person goes on with the draft", { timeout: 90_000 }, async t => {
  const world = await studioWorld(t, {
    lead: [() => openStep("look"), () => ({ name: "delegate-work", input: { subagent: { instruction: "HELPER_LOOKS at the folder", background: true, tools: ["read", "list"], idempotencyKey: "look" } } }), () => "A helper looks."] });
  const { build_uuid } = await world.draft("Helped");
  world.allow(0);
  await world.send(build_uuid, "Look around");
  await world.until(async () => (await world.session(build_uuid)).latest_run?.ended_at);
  assert.equal(world.others.length, 0, "it waits for a place");
  await world.restart();
  world.allow(3);
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(world.others.length, 0, "nothing by itself");
  await world.call("session.continue", { build_uuid });
  await world.until(() => world.others.some(body => JSON.stringify(body).includes("HELPER_LOOKS")), 30_000);
  const helperBody = JSON.stringify(world.others.find(body => JSON.stringify(body).includes("HELPER_LOOKS"))!);
  assert.match(helperBody, /You work in the Plugin Studio/u, "PS-11: helper subagents inherit plugin-studio-base via layer: base");
  assert.deepEqual(world.failures, []);
});

test("114-1 what a member asked is asked no more once the draft is deleted", { timeout: 60_000 }, async t => {
  const world = await studioWorld(t, {
    lead: [() => openStep("server"), () => handTo("backend", "Write it"), () => "Handed out."],
    backend: [() => ({ name: "ask-user", input: { purpose: "person", why: "Which one?" } })],
  });
  const standing = () => withPersonNotices(world.home, false, ({ all }) => all.standing("system.platform", "part:").length), { build_uuid } = await world.draft("Asks");
  await world.send(build_uuid, "Make it");
  await world.until(() => standing() === 1);
  await world.call("drafts.delete", { build_uuid });
  assert.equal(standing(), 0);
});

test("114-1 each member works with the model and the rules the person chose for it, and the rest as the creation assistant does", { timeout: 90_000 }, async t => {
  const world = await studioWorld(t, {
    lead: [() => openStep("a"), () => handTo("backend", "Write it"), () => openStep("b"), () => handTo("qa", "Check it"), () => "Handed out."], backend: [() => "Written."], qa: [() => "Checked."] });
  const { build_uuid } = await world.draft("Models");
  await world.call("settings.save", { settings: { agent: { model: { provider_id: "p", model_id: "team-model" } }, roles: { qa: { agent: { model: { provider_id: "p", model_id: "qa-model" } }, custom_instructions: ["Check every date twice."] } } } });
  await world.send(build_uuid, "Make it");
  await world.until(() => ["backend", "qa"].every(who => world.calls.some(call => call.who === who)), 30_000);
  const first = (who: string) => world.calls.find(call => call.who === who)!.body;
  assert.deepEqual(["lead", "backend", "qa"].map(who => first(who).model), ["team-model", "team-model", "qa-model"]);
  assert.match(JSON.stringify(first("qa")), /Check every date twice\./u);
  assert.doesNotMatch(JSON.stringify(first("backend")), /Check every date twice\./u);
  assert.ok(!first("qa").tools!.some(tool => ["write", "edit-file", "edit"].includes(tool.name)), "QA changes no files");
});

test("S-continuation-start what a draft waited for is back and its next turn cannot start, with no model: it is refused once, waits for the person, and they are told", { timeout: 60_000 }, async t => {
  const over = Promise.withResolvers<void>(), told: string[] = [];
  t.after(() => over.resolve());
  const world = await studioWorld(t, { lead: [() => openStep("check"), () => handTo("qa", "Verify"), () => "Handed out.", body => { told.push(saidIn(body)); return finish(body); }, finish, finish], qa: [async () => { await over.promise; return "Verified."; }] });
  const { build_uuid } = await world.draft("Counter"), { session_id } = await world.send(build_uuid, "Make a counter");
  await world.until(async () => (await world.session(build_uuid)).latest_run?.ended_at);
  let tried = 0;
  const started = t.mock.method(world.host, "start", async () => { tried++; throw new ActionError("actions.model_required", "No model configured", { text_key: "common.error.model-required" }); });
  const notices = () => withPersonNotices(world.home, false, ({ all }) => all.current().filter(({ content: { open } }) => open?.id === build_uuid).map(({ content: { text } }) => "key" in text ? text.key : ""));
  // Observe retry timers scheduled by `askLater` (e.g. AGAIN_MS.first = 2_000ms) instead of sleeping >500ms.
  const delayedTimers: Array<{ fire: () => void; timer: ReturnType<typeof setTimeout> }> = [];
  const realSetTimeout = globalThis.setTimeout;
  const patchedSetTimeout = ((fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
    const timer = realSetTimeout(fn, delay, ...args);
    if (typeof fn === "function" && typeof delay === "number" && delay >= 1_000 && delay <= 30_000 && new Error().stack?.includes("prologue-collaboration")) {
      delayedTimers.push({ timer, fire: () => { clearTimeout(timer); fn(...args); } });
    }
    return timer;
  }) as typeof globalThis.setTimeout;
  globalThis.setTimeout = patchedSetTimeout;
  try {
    over.resolve();
    const view = async () => (await world.adapter.collaboration!.read("personal", session_id))[0]?.continuation?.reason?.code;
    await world.until(async () => await view());
    assert.equal(await view(), "actions.model_required");
    await world.until(() => notices()!.length === 1);
    assert.equal(delayedTimers.length, 0, "a refused continuation must not arm a retry timer");
    await new Promise(resolve => realSetTimeout(resolve, 100));
    assert.deepEqual([tried, notices()!.length], [1, 1], "asked for once, told once");
  } finally {
    if (globalThis.setTimeout === patchedSetTimeout) globalThis.setTimeout = realSetTimeout;
    for (const item of delayedTimers) clearTimeout(item.timer);
  }
  started.mock.restore();
  await world.send(build_uuid, "Go on");
  await world.until(() => told.length);
  assert.match(told[0]!, /Verified/u);
  await world.until(() => notices()!.length === 0);
});

test("114-1 a draft cut off by an ungraceful crash recovers via session.continue instead of deadlocking", { timeout: 90_000 }, async t => {
  const entered = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
  const world = await studioWorld(t, {
    lead: [
      () => file("notes.txt", "before crash"),
      async () => { entered.resolve(); await held.promise; return "never reached"; },
      () => "Recovered cleanly.",
      () => "Follow up ok.",
    ],
  });
  t.after(() => held.resolve());
  const { build_uuid } = await world.draft("Crashed");
  await world.send(build_uuid, "Build after crash");
  await entered.promise;
  // Snapshot runtime state while the turn is still live (simulating SIGKILL before adapter.close writes terminal markers).
  const snapshotDir = mkdtempSync(join(tmpdir(), "molis-studio-crash-snap-"));
  t.after(() => rmSync(snapshotDir, { recursive: true, force: true }));
  cpSync(join(world.home, "runtime"), join(snapshotDir, "runtime"), { recursive: true });
  await world.adapter.close();
  rmSync(join(world.home, "runtime"), { recursive: true, force: true });
  cpSync(join(snapshotDir, "runtime"), join(world.home, "runtime"), { recursive: true });
  await world.restart();

  const crashed = await world.session(build_uuid);
  assert.equal(crashed.recovery?.required, true, "crashed session restores with recovery required");
  assert.equal(crashed.latest_run?.phase, "reconcile-required");
  await assert.rejects(world.send(build_uuid, "Blocked before recovery"), { code: "agent.session_busy" });

  const resumed = await world.call<{ session_id: string; run_id: string | null }>("session.continue", { build_uuid });
  assert.ok(resumed.run_id, "session.continue closes the cleanly interrupted turn and resumes");
  await world.until(async () => (await world.session(build_uuid)).latest_run?.phase === "completed", 30_000);
  assert.equal((await world.session(build_uuid)).recovery, undefined);

  await world.send(build_uuid, "Now follow up");
  await world.until(() => world.calls.length === 4, 30_000);
  await world.until(async () => (await world.session(build_uuid)).latest_run?.phase === "completed", 30_000);
});

test("114-2 what the person says while a turn is on goes to that turn, under the name the page gave it; the work is done when it ends by itself, not when they stop it", { timeout: 90_000 }, async t => {
  const entered = Promise.withResolvers<void>(), held = Promise.withResolvers<void>(), stuck = Promise.withResolvers<void>();
  const world = await studioWorld(t, { lead: [async () => { entered.resolve(); await held.promise; return file("notes.txt", "one"); }, () => "Both are in.", async () => { stuck.resolve(); await new Promise(() => {}); return "never"; }] });
  t.after(() => held.resolve());
  let done = 0;
  const send = world.rounds.send.bind(world.rounds);
  t.mock.method(world.rounds, "send", (round: Parameters<typeof send>[0]) => send({ ...round, finished: () => { done += 1; } }));
  const { build_uuid } = await world.draft("Said twice");
  const first = await world.call<{ run_id: string }>("session.send", { build_uuid, text: "Make it green", request_id: "page-1" });
  await entered.promise;
  const second = await world.call<{ run_id: string }>("session.send", { build_uuid, text: "and add a search box", request_id: "page-2" });
  assert.equal(second.run_id, first.run_id, "no other turn begins beside the one that is on");
  assert.equal(done, 0);
  held.resolve();
  await world.until(async () => (await world.session(build_uuid)).latest_run?.phase === "completed", 30_000);
  assert.match(saidIn(world.calls.at(-1)!.body), /and add a search box/u);
  const { round } = await world.call<{ round: { original_input?: { ref: { input_id: string } }; turns: { steer?: { key?: string } }[] } }>("session.round", { build_uuid, run_id: first.run_id });
  assert.equal(round.original_input?.ref.input_id, "page-1");
  assert.ok(round.turns.some(turn => turn.steer?.key === "page-2"), "a page that lost the answer finds its message here");
  await world.until(() => done === 1);

  const stopped = await world.call<{ run_id: string }>("session.send", { build_uuid, text: "Now a chart" });
  assert.notEqual(stopped.run_id, first.run_id);
  await stuck.promise;
  await world.call("session.control", { build_uuid, run_id: stopped.run_id, control: { kind: "stop" } });
  await world.until(async () => (await world.session(build_uuid)).latest_run?.ended_at, 30_000);
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(done, 1, "what they stopped is not done");
});

test("114-2 the page shows what the team waits for: the person answers a member's question there, and only the person does", { timeout: 90_000 }, async t => {
  const world = await studioWorld(t, {
    lead: [() => openStep("server"), () => handTo("backend", "Write it"), () => "Handed out."],
    backend: [() => ({ name: "ask-user", input: { purpose: "person", why: "Which day does the month start?" } }), () => "Written."],
  });
  const { build_uuid } = await world.draft("Asks on the page");
  const { run_id } = await world.send(build_uuid, "Make it");
  type Waits = { waits: { wait?: object; asks?: { subagent_id: string; question: { pending_id: string; pending_revision: number; prompt: string } }[] } | null };
  const read = () => world.call<Waits>("session.get", { build_uuid });
  const asks = await world.until(async () => (await read()).waits?.asks?.[0], 30_000);
  assert.match(asks.question.prompt, /Which day does the month start\?/u);
  const answer = { build_uuid, run_id, control: { kind: "answer", subagent_id: asks.subagent_id, pending_id: asks.question.pending_id, pending_revision: asks.question.pending_revision, text: "The first" } };
  await assert.rejects(world.call("session.control", answer, { ...world.person, audience: "workflow", principal: { kind: "system" } }), { code: "plugin_builder.answer_person_only" });
  await assert.rejects(world.call("session.control", { ...answer, control: { ...answer.control, pending_id: "another" } }), { code: "plugin_builder.control_invalid" });
  await world.call("session.control", answer);
  await world.until(() => world.calls.filter(call => call.who === "backend").length === 2, 30_000);
  assert.match(JSON.stringify(world.calls.filter(call => call.who === "backend").at(-1)!.body), /The first/u);
  assert.equal((await read()).waits?.asks?.length ?? 0, 0);
});

test("114-2 a question that was open when Molis Work closed is still there afterwards, and the answer is gone on with", { timeout: 90_000 }, async t => {
  const world = await studioWorld(t, { lead: [() => ({ name: "ask-user", input: { purpose: "person", why: "Which day does the month start?" } }), () => "It starts on the first."] });
  const { build_uuid } = await world.draft("Asked before closing");
  await world.send(build_uuid, "Make it");
  await world.until(async () => (await world.session(build_uuid)).latest_run?.awaiting_input.length, 30_000);
  await world.restart();
  type Latest = { session: { latest_run: { ref: { run_id: string }; awaiting_input: { pending_id: string; pending_revision: number; parked?: true }[] } } };
  const { ref: { run_id }, awaiting_input: [question] } = await world.until(async () => {
    const { session: { latest_run } } = await world.call<Latest>("session.get", { build_uuid });
    return latest_run.awaiting_input[0]?.parked ? latest_run : undefined;
  }, 30_000);
  const { pending_id, pending_revision } = question!;
  // Their answer is their word as a message is: what failed before it is counted no more.
  const qa = new StudioQa(world.home), [need] = qa.save(build_uuid, [{ via: "page", statement: "It counts", expected: "One more" }]), stuck = () => qa.state(build_uuid, "3").requirements[0]!.stuck;
  for (const version of ["1", "2", "3"]) qa.record(build_uuid, version, "qa", [{ requirement_id: need!.requirement_id, result: "failed", evidence: "It did not." }]);
  assert.equal(stuck(), 3);
  await world.call("session.control", { build_uuid, run_id, control: { kind: "answer", pending_id, pending_revision, text: "The first" } });
  assert.equal(stuck(), undefined);
  await world.call("session.control", { build_uuid, run_id, control: { kind: "take-up", pending_id } });
  await world.until(async () => (await world.session(build_uuid)).latest_run?.phase === "completed", 30_000);
  assert.match(JSON.stringify(world.calls.at(-1)!.body), /The first/u);
});

test("114-2 QA is told why a page does not open, so that it is not taken for a browser that is not there", { timeout: 60_000 }, async t => {
  let draft = "", told = "";
  const offered: string[][] = [], see = (body: object) => { offered.push((body as { tools: { name: string }[] }).tools.map(({ name }) => name)); };
  const world = await studioWorld(t, {
    lead: [body => { see(body); return openStep("check"); }, () => handTo("qa", "Look at it"), () => "Handed out."],
    qa: [body => { see(body); return act("plugin_builder.qa.browser.look", { build_uuid: draft }, false); }, body => { told = JSON.stringify(body.messages.at(-1)!.content); return "Done."; }],
  });
  draft = (await world.draft("Broken")).build_uuid;
  await world.send(draft, "Make it");
  await world.until(() => told !== "", 30_000);
  assert.match(told, /No preview here/u);
  // Nobody confirms anything on a draft's page: a tool that asks for it would leave the member waiting for good.
  for (const names of offered) assert.deepEqual([names.includes("change-reversible"), names.includes("change-capability")], [true, false]);
  assert.equal(offered.length, 2);
});

test("PS-10: Studio handbook chapter resolution scopes to plugin-development and fails loudly on missing chapters", () => {
  const resolved = studioHandbookChapters(["plugin-overview", "design-system", "interface-design"]);
  assert.deepEqual(resolved, [
    { source: { kind: "plugin", plugin_id: "cc7c9cdf-4bc1-46a9-a563-db3afa45314f" }, skill_id: "plugin-overview" },
    { source: { kind: "plugin", plugin_id: "cc7c9cdf-4bc1-46a9-a563-db3afa45314f" }, skill_id: "design-system" },
    { source: { kind: "plugin", plugin_id: "cc7c9cdf-4bc1-46a9-a563-db3afa45314f" }, skill_id: "interface-design" },
  ]);
  assert.throws(() => studioHandbookChapters(["nonexistent-handbook-chapter"]), /Missing Studio handbook chapter skill/);
});
