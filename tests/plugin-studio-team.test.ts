import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { AGENT_ROUNDS_ALONE } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { finishSteps } from "./fixtures/board-report.js";
import { act, handTo, openStep, saidIn, studioWorld, type StudioBody, type StudioTurn } from "./fixtures/studio-world.js";

// Batch 114-1: the creation assistant hands parts to the members a task needs, QA's records decide when the team may stop, and a draft
// runs nothing until the person comes back to it. What is refused is in tests/security-invariants-plugin-studio-team.test.ts.

/** A file is read before it is changed, as the runtime asks of every round. */
const look = () => ({ name: "read", input: { path: "src/index.ts" } });
const file = (path: string, text: string) => ({ name: "write", input: { path, text } });
const SERVER = `import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";\nexport const refuse = () => new ActionError("x.y", "Not found");\nexport default { async start() { return {}; } };\n`;
const finish: StudioTurn = body => finishSteps(body.messages as never) ?? "The plugin is ready.";
/** The version the last build answered with, as this round was told it. */
const versionIn = (body: StudioBody): string => [...saidIn(body).matchAll(/latest working build: ([0-9a-f]{16})|version\\*":\s*\\*"([0-9a-f]{16})/gu)].map(([, told, built]) => told ?? built!).at(-1)!;

test("114-1 from one message to verified: only the members the task needs, what fails goes back and is checked again, and nobody is asked to approve", { timeout: 120_000 }, async t => {
  let draft = "";
  const requirements = [{ statement: "Books can be added", expected: "A new book is in the list" }, { statement: "Books can be marked read", expected: "The book shows as read" }];
  const record = (second: "passed" | "failed"): StudioTurn => body => act("plugin_builder.qa.record", { build_uuid: draft, version: versionIn(body), findings: [
    { requirement_id: "r1", result: "passed", evidence: "Added a book and listed it." }, { requirement_id: "r2", result: second, evidence: "Marked one read and listed it." }] });
  const world = await studioWorld(t, {
    lead: [() => act("plugin_builder.requirements.save", { build_uuid: draft, requirements }), () => openStep("server"), () => handTo("backend", "Write the actions"), () => "Handed out.",
      finish, finish, () => openStep("check"), () => handTo("qa", "Verify r1 and r2"), () => "QA is on it.",
      look, () => file("src/index.ts", SERVER + "// marks read\n"), () => act("plugin_builder.build", { build_uuid: draft }), finish, finish, () => openStep("again"), () => handTo("qa", "Verify r2 again"), () => "QA checks again.", finish, finish, finish],
    backend: [look, () => file("src/index.ts", SERVER), () => act("plugin_builder.build", { build_uuid: draft }), () => "The actions are written."],
    qa: [() => act("plugin_builder.sandbox.test", { build_uuid: draft }), record("failed"), () => "r2 failed.", () => act("plugin_builder.sandbox.test", { build_uuid: draft }), record("passed"), () => "Both pass."],
  });
  draft = (await world.draft("Reading list")).build_uuid;
  await world.send(draft, "Make me a reading list I can tick off");
  await world.until(async () => (await world.goal(draft))?.state === "met", 60_000);
  assert.deepEqual([...new Set(world.calls.map(call => call.who))].sort(), ["backend", "lead", "qa"], "a plugin with actions alone needs no design and no front end");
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

test("114-1 what QA did not record is not done, a new build needs a new check, and an earlier pass counts only by QA's own word", { timeout: 90_000 }, async t => {
  let draft = "", first = "";
  const world = await studioWorld(t, {
    lead: [() => act("plugin_builder.requirements.save", { build_uuid: draft, requirements: [{ statement: "A", expected: "a" }, { statement: "B", expected: "b" }] }), () => act("plugin_builder.build", { build_uuid: draft }),
      () => openStep("check"), () => handTo("qa", "Verify"), () => "Handed out.", look, () => file("src/index.ts", SERVER), () => act("plugin_builder.build", { build_uuid: draft }), () => openStep("again"), () => handTo("qa", "Verify what changed"), () => "Handed out."],
    qa: [() => act("plugin_builder.sandbox.test", { build_uuid: draft }), body => act("plugin_builder.qa.record", { build_uuid: draft, version: first = versionIn(body), findings: [{ requirement_id: "r1", result: "passed", evidence: "Saw a." }] }), () => "r1 passes.",
      body => act("plugin_builder.qa.record", { build_uuid: draft, version: versionIn(body), findings: [{ requirement_id: "r1", result: "passed", evidence: "Unchanged since.", carried_from: first }, { requirement_id: "r2", result: "unverifiable", evidence: "Needs a real account." }] }), () => "r2 cannot be checked here."],
  });
  draft = (await world.draft("Two things")).build_uuid;
  await world.send(draft, "Do A and B");
  await world.until(async () => (await world.qa(draft)).requirements[0]?.result === "passed", 30_000);
  assert.equal((await world.qa(draft)).requirements[1]!.result, null, "nobody checked B");
  await world.until(async () => { const { version } = await world.qa(draft); return version !== null && first !== "" && version !== first; }, 30_000);
  const state = await world.until(async () => { const now = await world.qa(draft); return now.requirements[1]?.result ? now : undefined; }, 30_000);
  assert.deepEqual(state.requirements.map(({ result, carried_from }) => [result, carried_from]), [["passed", first], ["unverifiable", undefined]]);
  await world.until(async () => { const { latest_run } = await world.session(draft); return latest_run?.ended_at && !world.slots.reserved((await world.parts(draft)).at(-1)!.part_id); }, 30_000);
  assert.notEqual((await world.goal(draft))?.state, "met", "what cannot be verified is never called done");
});

test("114-1 after a restart nothing of a draft runs until the person goes on with it, and then only that draft", { timeout: 120_000 }, async t => {
  const ids: Record<string, string> = {};
  const world = await studioWorld(t, Object.fromEntries(["One", "Two"].flatMap(title => [
    [`${title}/lead`, [() => openStep("server"), () => handTo("backend", `Write it for ${ids[title]}`), () => "Handed out.", finish, finish] as StudioTurn[]],
    [`${title}/backend`, [look, () => file("src/index.ts", SERVER), () => "Written."] as StudioTurn[]]])));
  world.allow(0);
  for (const title of ["One", "Two"]) {
    ids[title] = (await world.draft(title)).build_uuid;
    await world.send(ids[title]!, `Make ${title}`);
    await world.until(async () => (await world.session(ids[title]!)).latest_run?.ended_at);
  }
  assert.ok(world.calls.every(call => call.who === "lead"), "no room, so neither part has started");
  await world.restart();
  world.allow(3);
  const before = world.calls.length;
  // Longer than the platform takes to hand a waiting part its turn, which the draft that is taken up below shows.
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(world.calls.length, before, "no model call by itself");
  await world.call("session.continue", { build_uuid: ids.One });
  await world.until(() => world.calls.slice(before).some(call => call.who === "lead"), 30_000);
  assert.deepEqual([...new Set(world.calls.slice(before).map(call => call.draft))], ["One"]);
  assert.match(readFileSync(join(world.drafts.folders(ids.One!).draft, "src/index.ts"), "utf8"), /Not found/u);
  assert.doesNotMatch(readFileSync(join(world.drafts.folders(ids.Two!).draft, "src/index.ts"), "utf8"), /Not found/u);
  assert.deepEqual(world.failures, []);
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

test("114-1 deleting a draft while its team works stops every member and leaves nothing behind", { timeout: 90_000 }, async t => {
  let draft = "", release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const world = await studioWorld(t, {
    lead: [() => openStep("server"), () => handTo("backend", "Write it"), () => "Handed out."],
    backend: [() => act("plugin_builder.build", { build_uuid: draft }), () => act("plugin_builder.sandbox.test", { build_uuid: draft }), async () => { await held; return file("late.txt", "written late"); }],
  });
  t.after(() => release());
  draft = (await world.draft("Gone")).build_uuid;
  await world.send(draft, "Make it");
  await world.until(() => world.calls.filter(call => call.who === "backend").length === 3, 30_000);
  const [part] = await world.parts(draft), lead = world.drafts.session(draft)!, folders = world.drafts.folders(draft);
  assert.deepEqual([...world.sandboxes.keys()], [`${draft}/${part!.part_id}`], "the member tests in a sandbox of its own");
  assert.deepEqual(await world.call("drafts.delete", { build_uuid: draft }), { removed: true });
  release();
  await world.until(async () => (await world.phases(part!.part_id)).every(phase => ["stopped", "cancelled", "failed"].includes(phase)));
  assert.ok(!(await world.phases(lead)).includes("running"));
  for (const folder of [folders.draft, folders.build]) assert.equal(existsSync(folder), false);
  assert.deepEqual([...world.sandboxes.keys()], []);
  assert.equal(world.rounds.holdFolder(folders.draft), undefined);
  assert.equal(world.slots.reserved(part!.part_id), false, "its place is the next one's");
});

test("114-1 a helper that waited for its turn when the Home closed starts once the person goes on with the draft", { timeout: 90_000 }, async t => {
  const world = await studioWorld(t, {
    lead: [() => ({ name: "delegate-work", input: { subagent: { instruction: "HELPER_LOOKS at the folder", background: true, tools: ["read", "list"], idempotencyKey: "look" } } }), () => "A helper looks."] });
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
  assert.deepEqual(world.failures, []);
});

test("114-1 a team goes on by itself only so far, and not at all once the person stopped it", { timeout: 60_000 }, async t => {
  const world = await studioWorld(t, { lead: [() => "Nothing to do yet."] });
  const { build_uuid } = await world.draft("Endless"), { session_id } = await world.send(build_uuid, "Wait");
  await world.until(async () => (await world.session(build_uuid)).latest_run?.ended_at);
  const goOn = [...world.starters.values()][0]!, request = { runtime_id: "prologue", project_id: "personal", session_id, owner: { plugin_id: "", install_id: "" }, request_key: "k", wait_id: "w", taskboard_id: "b", node_id: "n" };
  assert.deepEqual(await goOn({ ...request, rounds_alone: AGENT_ROUNDS_ALONE }), { refused: { code: "agent.auto_round_cap" } });
  assert.deepEqual(await goOn({ ...request, rounds_alone: 0, stopped: true }), { refused: { code: "agent.stopped_by_person" } });
  assert.equal(world.calls.length, 1, "no model call");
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
